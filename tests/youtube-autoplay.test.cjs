const assert = require("node:assert/strict")
const { EventEmitter } = require("node:events")
const fs = require("node:fs")
const Module = require("node:module")
const test = require("node:test")
const ts = require("typescript")
const vm = require("node:vm")

require.extensions[".ts"] = (module, filename) => {
    const source = fs.readFileSync(filename, "utf8")
    module._compile(ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
    }).outputText, filename)
}

let autoplayEnabled = false
const originalLoad = Module._load
Module._load = function (request, parent, ...args) {
    if (parent?.filename.endsWith("cached-content-view.ts")) {
        if (request === "electron") return {}
        if (request === "./settings") return { isYouTubeAutoplayEnabled: () => autoplayEnabled }
        if (request === "./logger") return { createScopedLogger: () => ({ warn() {}, debug() {} }) }
    }
    return originalLoad.call(this, request, parent, ...args)
}
const { CachedContentView } = require("../src/main/cached-content-view.ts")
Module._load = originalLoad

function createView() {
    const scripts = []
    const wc = new EventEmitter()
    wc.isDestroyed = () => false
    wc.send = () => {}
    wc.setAudioMuted = () => {}
    wc.getURL = () => "data:text/html;base64,dGVzdA=="
    wc.executeJavaScript = script => {
        scripts.push(script)
        return Promise.resolve()
    }
    const view = new CachedContentView("test")
    view._view = {
        webContents: wc,
        setBounds() {},
        setVisible() {},
        getBounds: () => ({ x: 0, y: 0, width: 800, height: 600 }),
    }
    view.parentWindow = { isDestroyed: () => false }
    view.injectScripts = () => {}
    view.setupWebContentsEvents()
    return { view, wc, scripts }
}

function starts(scripts) {
    return scripts.filter(script => script.includes("cvp-start-video-preview")).length
}

test("manual playback remains the default on activation", () => {
    autoplayEnabled = false
    const { view, scripts } = createView()
    view._status = "ready"
    view.setActive(true)
    view.setVisible(true)
    assert.equal(starts(scripts), 0)
})

test("prefetch and render position do not start playback; activation starts once", () => {
    autoplayEnabled = true
    const { view, wc, scripts } = createView()
    view._status = "loading"
    view.setRenderPosition({ x: 0, y: 0, width: 800, height: 600 })
    wc.emit("dom-ready")
    assert.equal(starts(scripts), 0)

    view.setActive(true)
    assert.equal(starts(scripts), 0)
    view.setVisible(true)
    view.setVisible(true)
    assert.equal(starts(scripts), 1)

    view.setActive(false)
    view.setVisible(false)
    view.setActive(true)
    view.setVisible(true)
    assert.equal(starts(scripts), 2)
})

test("waits for the active view to finish loading and honors the current setting", () => {
    autoplayEnabled = false
    const { view, wc, scripts } = createView()
    view._status = "loading"
    view.setActive(true)
    view.setVisible(true)
    assert.equal(starts(scripts), 0)
    autoplayEnabled = true
    wc.emit("dom-ready")
    assert.equal(starts(scripts), 1)
})

test("does not start if navigation changes before the view is ready", () => {
    autoplayEnabled = true
    const { view, wc, scripts } = createView()
    view._status = "loading"
    view.setActive(true)
    view.setVisible(true)
    view.setActive(false)
    view.setVisible(false)
    wc.emit("dom-ready")
    assert.equal(starts(scripts), 0)
})

test("deactivation removes video previews and restores their play buttons", () => {
    const { view, scripts } = createView()
    view.setActive(true)
    view.setActive(false)
    const button = { hidden: true }
    let removed = false
    const frame = {
        parentElement: { querySelector: selector => {
            assert.equal(selector, ".video-play")
            return button
        } },
        remove: () => { removed = true },
    }
    vm.runInNewContext(scripts[0], {
        document: {
            querySelectorAll: selector => {
                if (selector === "video, audio") return []
                assert.ok(selector.includes("iframe[data-youtube-preview]"))
                assert.ok(selector.includes("iframe[data-peer-tube-preview]"))
                return [frame]
            },
        },
    })
    assert.equal(removed, true)
    assert.equal(button.hidden, false)
})
