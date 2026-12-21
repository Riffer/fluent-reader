const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const ts = require("typescript")

function createSync(initialSources, remoteSources, groupsMap) {
    const state = {
        sources: Object.fromEntries(initialSources.map(source => [source.sid, source])),
        service: { type: 1 },
        app: { settings: { saving: true } },
        groups: [],
        items: {},
    }
    const rows = new Map(initialSources.map(source => [source.url, { ...source }]))
    const calls = { inserts: 0, deletes: 0, updates: 0, groups: 0, failures: 0 }
    let nextId = 100
    const hooks = {
        updateSources: () => async () => [remoteSources, groupsMap],
        syncItems: () => async () => [new Set(), new Set()],
        fetchItems: () => async () => [[], state.service],
    }
    const sourceModule = {
        insertSource: source => async () => {
            calls.inserts++
            if (rows.has(source.url)) throw new Error("UNIQUE constraint failed: sources.url")
            source.sid = nextId++
            rows.set(source.url, { ...source })
            return source
        },
        addSourceSuccess: source => ({ type: "ADD", source }),
        updateFavicon: () => () => {},
        updateSource: source => async () => {
            calls.updates++
            rows.set(source.url, { ...source })
            state.sources[source.sid] = source
        },
        deleteSource: source => async () => {
            calls.deletes++
            rows.delete(source.url)
            delete state.sources[source.sid]
        },
    }
    const window = {
        db: {
            sources: { getByUrl: async url => rows.get(url) },
            items: {
                query: async () => [],
                deleteBySource: async () => { calls.deletes++ },
            },
        },
        settings: { saveGroups() {}, setServiceConfigs() {} },
    }
    const imports = {
        "../../schema-types": { SyncService: { GReader: 1 } },
        "../utils": { ActionStatus: { Request: 0, Success: 1, Failure: 2 } },
        "./item": {},
        "./app": { saveSettings: () => () => {} },
        "./source": sourceModule,
        "./group": {
            createSourceGroup: () => () => { calls.groups++; return 0 },
            addSourceToGroup: () => () => {},
        },
        "./services/fever": {},
        "./services/feedbin": {},
        "./services/greader": { gReaderServiceHooks: hooks },
        "./services/miniflux": {},
        "./services/nextcloud": {},
    }
    const source = fs.readFileSync(path.join(__dirname, "..", "src", "scripts", "models", "service.ts"), "utf8")
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
    }).outputText
    const module = { exports: {} }
    vm.runInNewContext(compiled, {
        exports: module.exports,
        require: name => {
            if (!(name in imports)) throw new Error(`Unexpected import: ${name}`)
            return imports[name]
        },
        window,
        console: { log() {}, warn() {} },
    })
    const dispatch = action => {
        if (typeof action === "function") return action(dispatch, () => state)
        if (action.type === "ADD") state.sources[action.source.sid] = action.source
        if (action.type === "SYNC_SERVICE" && action.status === 2) calls.failures++
        return action
    }
    return { run: () => dispatch(module.exports.syncWithService()), state, rows, calls }
}

test("keeps local feeds and articles when the server has the same URL", async () => {
    const local = { sid: 1, url: "https://example.test/feed", name: "Local", serviceRef: null }
    const remote = { url: local.url, serviceRef: "feed/1" }
    const sync = createSync([local], [remote], new Map([["feed/1", "Remote group"]]))
    await sync.run()
    assert.equal(sync.rows.get(local.url).name, "Local")
    assert.equal(sync.rows.get(local.url).serviceRef, null)
    assert.equal(sync.state.sources[1], local)
    assert.deepEqual(sync.calls, { inserts: 0, deletes: 0, updates: 0, groups: 0, failures: 0 })
})

test("inserts a duplicated server URL only once", async () => {
    const remote = [
        { url: "https://example.test/feed", serviceRef: "feed/1" },
        { url: "https://example.test/feed", serviceRef: "feed/2" },
    ]
    const sync = createSync([], remote)
    await sync.run()
    assert.equal(sync.calls.inserts, 1)
    assert.equal(sync.calls.failures, 0)
    assert.equal(sync.rows.get(remote[0].url).serviceRef, "feed/1")
})

test("retains the existing server reference when duplicate URLs are returned", async () => {
    const existing = { sid: 1, url: "https://example.test/feed", serviceRef: "feed/2" }
    const remote = [
        { url: existing.url, serviceRef: "feed/1" },
        { url: existing.url, serviceRef: "feed/2" },
    ]
    const sync = createSync([existing], remote)
    await sync.run()
    assert.equal(sync.rows.get(existing.url).serviceRef, "feed/2")
    assert.equal(sync.calls.inserts, 0)
    assert.equal(sync.calls.deletes, 0)
    assert.equal(sync.calls.failures, 0)
})
