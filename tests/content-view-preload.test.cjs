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
