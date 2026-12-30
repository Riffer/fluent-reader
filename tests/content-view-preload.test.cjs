const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const { spawnSync } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const ts = require("typescript")

function loadTypeScript(file, imports) {
    const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8")
    const compiled = ts.transpileModule(source, {
        compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2019,
            esModuleInterop: true,
        },
    }).outputText
    const module = { exports: {} }
    vm.runInNewContext(compiled, {
        exports: module.exports,
        require: name => {
            if (!(name in imports)) throw new Error(`Unexpected import: ${name}`)
            return imports[name]
        },
        console,
        performance,
        setTimeout,
        clearTimeout,
    })
    return module.exports
}

test("activating a prefetched view keeps it visible after bounds change", () => {
    const { CachedContentView } = loadTypeScript(path.join("src", "main", "cached-content-view.ts"), {
        electron: {},
        path,
        "./logger": { createScopedLogger: () => ({ warn() {}, error() {} }) },
        "./settings": {},
    })
    const view = new CachedContentView("view-1")
    const nativeView = {
        bounds: null,
        setBounds(bounds) { this.bounds = { ...bounds } },
        setVisible() {},
    }
    view._view = nativeView
    view.parentWindow = { isDestroyed: () => false }
    const initialBounds = { x: 200, y: 80, width: 800, height: 600 }
    const resizedBounds = { x: 210, y: 80, width: 900, height: 600 }

    view.setRenderPosition(initialBounds)
    assert.equal(view.isAtRenderPosition, true)
    view.setVisible(true, initialBounds)
    assert.equal(view.isAtRenderPosition, false)
    view.setBounds(resizedBounds)
    assert.deepEqual(nativeView.bounds, resizedBounds)
})

test("recycling a loading view settles the old load without corrupting its next use", async () => {
    const { CachedContentView } = loadTypeScript(path.join("src", "main", "cached-content-view.ts"), {
        electron: {},
        path,
        "./logger": { createScopedLogger: () => ({ warn() {}, error() {} }) },
        "./settings": {},
    })
    const view = new CachedContentView("view-1")
    const wc = new EventEmitter()
    let rejectLoad
    let destroyed = false
    wc.isDestroyed = () => destroyed
    wc.setUserAgent = () => {}
    wc.stop = () => {}
    wc.loadURL = url => url === "about:blank"
        ? Promise.resolve()
        : new Promise((resolve, reject) => { rejectLoad = reject })
    wc.close = () => { destroyed = true; wc.emit("destroyed") }
    view._view = { webContents: wc }

    const loading = view.load("https://example.com", "first", null, { zoomFactor: 1 })
    view.recycle()
    await loading
    view._articleId = "second"
    view._status = "ready"
    rejectLoad(new Error("destroyed during load"))
    await Promise.resolve()
    assert.equal(view.articleId, "second")
    assert.equal(view.status, "ready")
    assert.equal(wc.listenerCount("did-fail-load"), 0)
})

test("clearing an active article invalidates its cache so it can be reopened", async () => {
    const logger = { warn() {}, error() {}, debug() {}, verbose() {}, info() {} }
    const { CachedContentView } = loadTypeScript(path.join("src", "main", "cached-content-view.ts"), {
        electron: {},
        path,
        "./logger": { createScopedLogger: () => logger },
        "./settings": {},
    })
    const ipcMain = new EventEmitter()
    ipcMain.handle = () => {}
    const { ContentViewPool } = loadTypeScript(path.join("src", "main", "content-view-pool.ts"), {
        electron: { ipcMain, app: { isPackaged: true } },
        "./cached-content-view": { CachedContentView },
        "./settings": { isMobileUserAgentEnabled: () => false },
        "@extractus/article-extractor": {},
        "./article-html-generator": {},
        "./translation-service": {},
        "./logger": { createScopedLogger: () => logger },
        "./cookie-persist": { getCookieRestoreRevision: () => 0 },
        https: require("https"),
        http: require("http"),
        fs,
        path,
    })
    const pool = ContentViewPool.getInstance()
    const view = new CachedContentView("view-1")
    let closed = false
    view._view = {
        webContents: {
            id: 42, isDestroyed: () => false, stop() {},
            loadURL() {}, close() { closed = true },
        },
    }
    view._articleId = "last-article"
    view._articleIndex = 0
    view._hasLoadedOnce = true
    view._isActive = true
    view._status = "ready"
    pool.views = [view]
    pool.activeViewId = view.id
    pool.currentArticleId = view.articleId
    pool.viewsByWebContentsId.set(42, view)

    ipcMain.emit("cvp-clear", {})
    assert.equal(closed, true)
    assert.equal(pool.getActiveView(), null)
    assert.equal(pool.getViewByArticleId("last-article"), null)
    assert.equal(pool.viewsByWebContentsId.has(42), false)
    assert.equal(view.hasLoadedOnce, false)

    let loadCount = 0
    view.load = async (url, articleId) => {
        loadCount++
        view._articleId = articleId
        view._hasLoadedOnce = true
    }
    pool.getOrCreateView = () => view
    pool.validatePoolAlignment = () => ({ isAligned: true })
    pool.schedulePrefetch = () => {}
    assert.equal(await pool.navigateToArticle("last-article", "https://example.com", null, { zoomFactor: 1 }, 0, 1), true)
    assert.equal(loadCount, 1)
    assert.equal(pool.getViewByArticleId("last-article"), view)

    const makeNativeView = id => ({
        setBounds() {},
        webContents: {
            id, isDestroyed: () => false, stop() {}, loadURL() {}, close() {},
            send() {}, setAudioMuted() {},
        },
    })
    view._view = makeNativeView(43)
    let finishOldLoad
    view.load = (url, articleId) => {
        view._articleId = articleId
        if (url === "old") return new Promise(resolve => { finishOldLoad = resolve })
        return Promise.resolve()
    }
    pool.getOrCreateView = () => {
        if (!view._view) view._view = makeNativeView(44)
        return view
    }
    const events = []
    pool.sendToRenderer = (...args) => events.push(args)
    const oldLoad = pool.navigateToArticle("old-article", "old", null, { zoomFactor: 1 }, 0, 1)
    ipcMain.emit("cvp-clear", {})
    await pool.navigateToArticle("new-article", "new", null, { zoomFactor: 1 }, 0, 1)
    finishOldLoad()
    await oldLoad
    assert.deepEqual(events.filter(event => event[0] === "cvp-navigation-complete"), [
        ["cvp-navigation-complete", "new-article"],
    ])
})

test("preload subscriptions remove only their own wrapped listeners", () => {
    const ipc = new EventEmitter()
    const exposed = {}
    const empty = { default: {} }
    loadTypeScript(path.join("src", "preload.ts"), {
        electron: {
            ipcRenderer: ipc,
            contextBridge: { exposeInMainWorld: (name, value) => { exposed[name] = value } },
        },
        "./bridges/settings": empty,
        "./bridges/utils": empty,
        "./bridges/db": empty,
        "./bridges/article-extractor": { createArticleExtractorBridge: () => ({}) },
        "./bridges/p2p": {},
        "./bridges/p2p-lan": {},
        "./bridges/content-view-pool": {},
        "./bridges/translation": empty,
    })

    const received = []
    const first = (_, value) => received.push(`first:${value}`)
    const second = (_, value) => received.push(`second:${value}`)
    const unsubscribeFirst = exposed.ipcRenderer.on("cvp-request-neighbors", first)
    const unsubscribeSecond = exposed.ipcRenderer.on("cvp-request-neighbors", second)
    unsubscribeFirst()
    unsubscribeFirst()
    ipc.emit("cvp-request-neighbors", {}, "current")
    assert.deepEqual(received, ["second:current"])
    unsubscribeSecond()
    assert.equal(ipc.listenerCount("cvp-request-neighbors"), 0)

    const unsubscribeBounds = exposed.ipcRenderer.on("cvp-request-bounds", first)
    unsubscribeBounds()
    assert.equal(ipc.listenerCount("cvp-request-bounds"), 0)
})

test("Electron renders preloaded articles and resizes their zoom containers", () => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "fluent-reader-zoom-test-"))
    const env = { ...process.env, FLUENT_READER_TEST_PROFILE: profile }
    delete env.ELECTRON_RUN_AS_NODE
    try {
        const result = spawnSync(require("electron"), [path.join(__dirname, "content-view-zoom.electron.cjs")], {
            env,
            encoding: "utf8",
            timeout: 45000,
        })
        if (result.error) throw result.error
        assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
        assert.match(result.stdout, /Electron content-view zoom regression passed/)
    } finally {
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
    }
})
