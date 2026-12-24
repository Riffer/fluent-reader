const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const ts = require("typescript")

function createGReader(responses, options = {}) {
    class RSSSource {
        constructor(url, name) {
            this.url = url
            this.name = name
        }
    }
    const calls = []
    const imports = {
        "react-intl-universal": { default: { get: key => key } },
        "../../../schema-types": { SyncService: { GReader: 3, Inoreader: 4 } },
        "../group": {},
        "../source": { RSSSource },
        "../item": {},
        "../../utils": options.utils || {},
        "../rule": options.rule || {},
    }
    const source = fs.readFileSync(path.join(__dirname, "..", "src", "scripts", "models", "services", "greader.ts"), "utf8")
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
    }).outputText
    const exports = {}
    vm.runInNewContext(compiled, {
        exports,
        require: name => {
            if (!(name in imports)) throw new Error(`Unexpected import: ${name}`)
            return imports[name]
        },
        Headers,
        URLSearchParams,
        console,
        fetch: async (url, options) => {
            calls.push({ url, options })
            assert.ok(responses.length, `Unexpected request: ${url}`)
            return responses.shift()
        },
    })
    const configs = { type: 3, endpoint: "https://example.test/api", auth: "test-auth", fetchLimit: 100 }
    const run = thunk => thunk(() => {}, () => ({ service: configs, sources: options.sources || {} }))
    return { hooks: exports.gReaderServiceHooks, run, calls, configs }
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
const text = (body, status = 200) => new Response(body, { status })

test("creates a server subscription using an action token", async () => {
    const client = createGReader([
        json({ subscriptions: [] }),
        text("action-token\n"),
        json({ numResults: 1, streamId: "feed/42", streamName: "Example", query: "https://example.test/feed" }),
    ])
    const source = await client.run(client.hooks.subscribeSource("https://example.test/feed"))
    assert.equal(source.serviceRef, "feed/42")
    assert.equal(source.name, "Example")
    assert.equal(client.calls[2].options.method, "POST")
    assert.equal(client.calls[2].options.body.get("quickadd"), "https://example.test/feed")
    assert.equal(client.calls[2].options.body.get("T"), "action-token")
})

test("reuses an existing server subscription without creating a duplicate", async () => {
    const client = createGReader([json({
        subscriptions: [{ id: "feed/42", url: "https://example.test/feed", title: "Existing" }],
    })])
    const source = await client.run(client.hooks.subscribeSource("https://example.test/feed"))
    assert.equal(source.serviceRef, "feed/42")
    assert.equal(client.calls.length, 1)
})

test("reports a quickadd failure even when the server returns HTTP 200", async () => {
    const client = createGReader([json({ subscriptions: [] }), text("token"), json({ numResults: 0, error: "Feed unavailable" })])
    await assert.rejects(client.run(client.hooks.subscribeSource("https://example.test/feed")), /Feed unavailable/)
})

test("sends group moves and removals to subscription edit", async () => {
    const client = createGReader([text("token"), text("OK"), text("token"), text("OK")])
    await client.run(client.hooks.setSourceGroup("feed/42", "News & Technik", "Old"))
    assert.equal(client.calls[1].options.body.get("a"), "user/-/label/News & Technik")
    assert.equal(client.calls[1].options.body.get("r"), "user/-/label/Old")
    await client.run(client.hooks.setSourceGroup("feed/42", null, "News & Technik"))
    assert.equal(client.calls[3].options.body.get("a"), null)
    assert.equal(client.calls[3].options.body.get("r"), "user/-/label/News & Technik")
})

test("reports rejected server group changes", async () => {
    const client = createGReader([text("token"), text("Not OK", 400)])
    await assert.rejects(client.run(client.hooks.setSourceGroup("feed/42", "News", null)), /service.failure/)
})

test("returns GReader groups on every sync and distinguishes missing category data", async () => {
    const client = createGReader([json({ subscriptions: [
        { id: "feed/1", url: "https://example.test/1", categories: [{ label: "News" }] },
        { id: "feed/2", url: "https://example.test/2", categories: [] },
        { id: "feed/3", url: "https://example.test/3" },
        { id: "feed/4", url: "https://example.test/4", categories: [null] },
    ] })])
    const [sources, groups] = await client.run(client.hooks.updateSources())
    assert.equal(sources.length, 4)
    assert.equal(groups.get("feed/1"), "News")
    assert.equal(groups.get("feed/2"), null)
    assert.equal(groups.has("feed/3"), false)
    assert.equal(groups.has("feed/4"), false)
})

test("does not enable automatic group sync for the separate Inoreader integration", async () => {
    const client = createGReader([json({ subscriptions: [
        { id: "feed/1", url: "https://example.test/1", categories: [{ label: "News" }] },
    ] })])
    client.configs.type = 4
    const [, groups] = await client.run(client.hooks.updateSources())
    assert.equal(groups, undefined)
})

test("sends GReader rule changes only for articles actually inserted", async () => {
    const dom = {
        body: { innerHTML: "Article" },
        documentElement: { textContent: "Article" },
        createElement: () => ({ setAttribute() {} }),
        head: { append() {} },
        querySelector: () => null,
    }
    const makeEntry = id => ({
        id: `tag:example/item/${id}`, origin: { streamId: "feed/1" },
        summary: { content: "Article" }, title: "Article",
        canonical: [{ href: "https://example.test/article" }],
        published: 1735689600, crawlTimeMsec: "1735689600000", categories: [],
    })
    const client = createGReader([
        json({ items: [makeEntry("42"), makeEntry("43")] }),
        text("OK"),
    ], {
        sources: { 1: { sid: 1, serviceRef: "feed/1", rules: [{}] } },
        utils: { domParser: { parseFromString: () => dom } },
        rule: { SourceRule: { applyAll: (_, entry) => { entry.hasRead = true } } },
    })
    const [items, , onInserted] = await client.run(client.hooks.fetchItems())
    assert.equal(items.length, 2)
    assert.equal(client.calls.length, 1)
    onInserted(items[1])
    assert.equal(client.calls.length, 2)
    assert.equal(client.calls[1].options.body.get("i"), "43")
    assert.equal(client.calls[1].options.body.get("a"), "user/-/state/com.google/read")
})
