const test = require("node:test")
const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const Module = require("node:module")
const path = require("node:path")
const ts = require("typescript")
const fs = require("node:fs")

function loadTypeScript(relativePath, mocks) {
    const filename = path.resolve(__dirname, "..", relativePath)
    const source = fs.readFileSync(filename, "utf8")
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true }
    }).outputText
    const module = new Module(filename)
    module.filename = filename
    module.require = id => Object.prototype.hasOwnProperty.call(mocks, id) ? mocks[id] : require(id)
    module._compile(compiled, filename)
    return module.exports
}

function deferred() {
    let resolve
    let reject
    const promise = new Promise((res, rej) => { resolve = res; reject = rej })
    return { promise, resolve, reject }
}

function createCookieService(snapshots, initial = []) {
    const jar = new EventEmitter()
    const entries = [...initial]
    const calls = []
    jar.get = async () => [...entries]
    jar.set = async details => {
        calls.push(details)
        const cookie = {
            ...details,
            domain: details.domain || new URL(details.url).hostname,
            hostOnly: !details.domain
        }
        entries.push(cookie)
        jar.emit("changed", {}, cookie)
    }
    const fakeFs = {
        existsSync: file => file.endsWith(".json") ? Object.hasOwn(snapshots, path.basename(file)) : true,
        readFileSync: file => JSON.stringify({ cookies: snapshots[path.basename(file)] })
    }
    const ses = { cookies: jar }
    const service = loadTypeScript("src\\main\\cookie-persist.ts", {
        electron: { app: { getPath: () => "profile" }, session: { fromPartition: () => ses } },
        fs: fakeFs
    })
    return { service, jar, entries, calls }
}

test("restores cookies once, preserving scope and live session values", async () => {
    const cookie = (name, value, extra = {}) => ({
        name, value, domain: "example.com", path: "/", hostOnly: true,
        secure: false, httpOnly: true, sameSite: "lax", ...extra
    })
    const live = cookie("live", "new")
    const { service, jar, entries, calls } = createCookieService({
        "example.com.json": [
            cookie("live", "old"),
            cookie("host", "token"),
            cookie("domain", "token", { domain: ".example.com", hostOnly: false, secure: true }),
            cookie("expired", "token", { expirationDate: 1 })
        ],
        "other.com.json": [cookie("host", "old-token")]
    }, [live])

    await Promise.all([
        service.restoreCookiesForUrl("https://example.com/a"),
        service.restoreCookiesForUrl("https://example.com/b")
    ])
    assert.equal(calls.length, 2)
    assert.equal(calls[0].name, "host")
    assert.equal(calls[0].url, "http://example.com/")
    assert.equal(calls[0].secure, false)
    assert.equal("domain" in calls[0], false)
    assert.equal(calls[1].domain, ".example.com")
    assert.equal(calls[1].secure, true)
    assert.equal(service.getCookieRestoreRevision(), 2)
    entries.splice(entries.findIndex(entry => entry.name === "host"), 1)
    jar.emit("changed", {}, cookie("host", "token"), "explicit", true)
    await service.restoreCookiesForUrl("https://other.com/")
    assert.equal(calls.length, 2)
})

test("restores different hosts serially without overwriting imported cookies", async () => {
    const cookie = {
        name: "login", value: "token", domain: "shared.example", path: "/",
        hostOnly: true, secure: true, httpOnly: true, sameSite: "lax"
    }
    const { service, jar, calls } = createCookieService({
        "first.example.json": [cookie],
        "second.example.json": [{ ...cookie, value: "old" }]
    })
    const gate = deferred()
    const set = jar.set
    jar.set = async details => { await gate.promise; return set(details) }
    const first = service.restoreCookiesForUrl("https://first.example/")
    const second = service.restoreCookiesForUrl("https://second.example/")
    gate.resolve()
    assert.deepEqual(await Promise.all([first, second]), [1, 0])
    assert.equal(calls.length, 1)
    assert.equal(calls[0].value, "token")
})

test("a failed restore is reported and may be retried", async () => {
    const { service, jar, calls } = createCookieService({
        "example.com.json": [{
            name: "login", value: "token", domain: "example.com", path: "/",
            hostOnly: true, secure: true, httpOnly: true, sameSite: "lax"
        }]
    })
    const set = jar.set
    let fail = true
    jar.set = async details => {
        if (fail) { fail = false; throw new Error("storage failure") }
        return set(details)
    }
    const originalError = console.error
    console.error = () => {}
    try {
        await assert.rejects(service.restoreCookiesForUrl("https://example.com/"), /Failed to restore/)
        await service.restoreCookiesForUrl("https://example.com/")
    } finally {
        console.error = originalError
    }
    assert.equal(calls.length, 1)
})

function createPool(restore, revision, electron = {}) {
    const logger = { debug() {}, verbose() {}, info() {}, warn() {}, error() {} }
    const { ContentViewPool } = loadTypeScript("src\\main\\content-view-pool.ts", {
        electron: { app: { isPackaged: true }, ...electron },
        "./cached-content-view": {},
        "./settings": { isMobileUserAgentEnabled: () => false },
        "@extractus/article-extractor": {},
        "./article-html-generator": {},
        "./translation-service": {},
        "./logger": { createScopedLogger: () => logger },
        "./cookie-persist": { restoreCookiesForUrl: restore, getCookieRestoreRevision: revision }
    })
    const pool = Object.create(ContentViewPool.prototype)
    Object.assign(pool, {
        config: { enabled: true },
        navigationGeneration: 0,
        prefetchGeneration: 0,
        awaitingFirstNavigationAfterNuke: false,
        views: [],
        pendingPrefetchArticleIds: new Set(),
        protectedArticleIds: new Set(),
        prefetchTargetIds: [],
        visibleBounds: {},
        isPoolVisible: false,
        cancelPrefetch() { this.prefetchGeneration++ },
        updateReadingDirection() {},
        validatePoolAlignment() { return { isAligned: true } },
        getActiveView() { return null },
        sendToRenderer() {},
        schedulePrefetch() {},
        onPrefetchComplete() {},
        roundZoom(value) { return value }
    })
    return pool
}

const settings = {
    zoomFactor: 1, visualZoom: false, mobileMode: false,
    showZoomOverlay: false, cookieUrl: "https://example.com/article"
}

test("navigation waits for restoration and discards a stale prefetched view", async () => {
    const gate = deferred()
    let revision = 0
    let recycled = false
    let loaded = false
    const pool = createPool(() => gate.promise, () => revision)
    const stale = { cookieRestoreRevision: 0, hasLoadedOnce: true, recycle() { recycled = true } }
    const view = {
        id: "new", webContentsId: 1, articleId: null,
        setActive() {}, setBounds() {},
        async load(url, id) { loaded = true; this.articleId = id }
    }
    pool.getViewByArticleId = () => stale
    pool.getOrCreateView = () => view
    const navigation = pool.navigateToArticle("1", settings.cookieUrl, "feed", settings, 0, 1)
    assert.equal(loaded, false)
    assert.equal(recycled, false)
    revision = 1
    gate.resolve()
    assert.equal(await navigation, true)
    assert.equal(recycled, true)
    assert.equal(loaded, true)
    assert.equal(view.cookieRestoreRevision, 1)
})

test("a later navigation supersedes one waiting for cookies", async () => {
    const gate = deferred()
    const loaded = []
    const pool = createPool(() => gate.promise, () => 0)
    pool.getViewByArticleId = () => null
    pool.getOrCreateView = id => ({
        id, webContentsId: id, articleId: null,
        setActive() {}, setBounds() {},
        async load(url, articleId) { loaded.push(articleId); this.articleId = articleId }
    })
    const first = pool.navigateToArticle("1", settings.cookieUrl, "feed", settings, 0, 2)
    const second = pool.navigateToArticle("2", "https://other.example/", "feed", {
        ...settings, cookieUrl: undefined
    }, 1, 2)
    assert.equal(await second, true)
    gate.resolve()
    assert.equal(await first, false)
    assert.deepEqual(loaded, ["2"])
})

test("a cookie restoration failure prevents navigation", async () => {
    const errors = []
    const pool = createPool(() => Promise.reject(new Error("storage failure")), () => 0)
    pool.sendToRenderer = (...args) => errors.push(args)
    pool.getViewByArticleId = () => { throw new Error("navigation must not start") }
    assert.equal(await pool.navigateToArticle("1", settings.cookieUrl, "feed", settings, 0, 1), false)
    assert.equal(errors[0][0], "cvp-error")
    assert.match(errors[0][2], /storage failure/)
})

test("prefetch waits for restoration and does not resume after cancellation", async () => {
    const gate = deferred()
    let loaded = false
    const pool = createPool(() => gate.promise, () => 0)
    pool.getViewByArticleId = () => null
    pool.findFreeView = () => ({
        id: "prefetch", isEmpty: true, view: {},
        async load() { loaded = true }
    })
    const prefetch = pool.prefetchById("2", settings.cookieUrl, "feed", settings)
    assert.equal(loaded, false)
    pool.cancelPrefetch()
    gate.resolve()
    await prefetch
    assert.equal(loaded, false)
})

test("prefetch starts only after restoration finishes", async () => {
    const gate = deferred()
    let loaded = false
    const pool = createPool(() => gate.promise, () => 0)
    pool.getViewByArticleId = () => null
    pool.findFreeView = () => ({
        id: "prefetch", isEmpty: true, view: {},
        async load() { loaded = true }
    })
    const prefetch = pool.prefetchById("3", settings.cookieUrl, "feed", settings)
    assert.equal(loaded, false)
    gate.resolve()
    await prefetch
    assert.equal(loaded, true)
})

test("full-content prefetch uses the cookie session only when enabled", async () => {
    const requests = []
    const net = {
        request(options) {
            requests.push(options)
            const request = new EventEmitter()
            request.end = () => {
                const response = new EventEmitter()
                response.statusCode = 200
                request.emit("response", response)
                response.emit("data", "article")
                response.emit("end")
            }
            return request
        }
    }
    const pool = createPool(() => Promise.resolve(), () => 0, { net })
    assert.equal(await pool.fetchWebpage("https://example.com/", true), "article")
    assert.deepEqual(requests[0], {
        url: "https://example.com/", partition: "sandbox", useSessionCookies: true
    })
    assert.equal(await pool.fetchWebpage("https://example.com/", false), "article")
    assert.equal(requests[1], "https://example.com/")
})
