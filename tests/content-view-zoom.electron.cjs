const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const vm = require("node:vm")
const electron = require("electron")
const ts = require("typescript")

if (!process.env.FLUENT_READER_TEST_PROFILE) {
    throw new Error("Run this fixture through content-view-preload.test.cjs")
}
electron.app.setPath("userData", process.env.FLUENT_READER_TEST_PROFILE)

function loadCachedContentView() {
    const sourcePath = path.join(__dirname, "..", "src", "main", "cached-content-view.ts")
    const source = fs.readFileSync(sourcePath, "utf8")
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true },
    }).outputText
    const exports = {}
    const settings = {
        isVisualZoomEnabled: () => false,
        isZoomOverlayEnabled: () => false,
        isNsfwCleanupEnabled: () => false,
        isAutoCookieConsentEnabled: () => false,
        isRedditGalleryExpandEnabled: () => false,
        isRedditSingleImageExpandEnabled: () => false,
    }
    vm.runInNewContext(compiled, {
        exports,
        process,
        console,
        performance,
        setTimeout,
        clearTimeout,
        require: name => {
            if (name === "electron") {
                return { ...electron, app: { getAppPath: () => path.join(__dirname, "..", "src", "renderer") } }
            }
            if (name === "path") return path
            if (name === "./logger") return { createScopedLogger: () => ({ debug() {}, error: console.error, warn: console.warn }) }
            if (name === "./settings") return settings
            throw new Error(`Unexpected import: ${name}`)
        },
    })
    return exports.CachedContentView
}

async function waitFor(check, description) {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
        if (await check()) return
        await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error(`Timed out waiting for ${description}`)
}

async function dimensions(view) {
    return view.getWebContents().executeJavaScript(`(() => {
        const container = document.getElementById('fr-zoom-container')
        const main = document.getElementById('main')
        const rect = container.getBoundingClientRect()
        return {
            width: container.parentElement.clientWidth,
            height: container.parentElement.clientHeight,
            containerWidth: container.style.width,
            containerHeight: container.style.height,
            renderedWidth: rect.width,
            renderedHeight: rect.height,
            minWidth: container.style.minWidth,
            mainWidth: main.getBoundingClientRect().width,
            mainHeight: main.getBoundingClientRect().height,
        }
    })()`)
}

async function expectSize(view, width, height, zoomFactor = 1) {
    let size
    try {
        await waitFor(async () => {
            size = await dimensions(view)
            return Math.abs(size.width - width) < 0.1 &&
                Math.abs(size.height - height) < 0.1 &&
                size.containerWidth.endsWith("%") && size.containerHeight.endsWith("%") &&
                Math.abs(parseFloat(size.containerWidth) - 100 / zoomFactor) < 0.1 &&
                Math.abs(parseFloat(size.containerHeight) - 100 / zoomFactor) < 0.1 &&
                Math.abs(size.renderedWidth - width * Math.max(zoomFactor, 1)) < 1 &&
                Math.abs(size.renderedHeight - height) < 1 &&
                size.minWidth === (zoomFactor > 1 ? "100%" : "") &&
                size.mainWidth > 0 && size.mainHeight > 0
        }, `content size ${width}x${height}`)
    } catch (error) {
        throw new Error(`${error.message}: ${JSON.stringify(size)}`)
    }
}

electron.app.whenReady().then(async () => {
    const CachedContentView = loadCachedContentView()
    const window = new electron.BrowserWindow({ width: 900, height: 700, show: false })
    window.showInactive()
    const bounds = { x: 100, y: 80, width: 700, height: 500 }
    const settings = { zoomFactor: 1, visualZoom: false, mobileMode: false, showZoomOverlay: false }
    const views = []
    const html = '<html><body style="margin:0"><main id="main" style="width:300px;height:2000px;background:rgb(255,0,0)">Article content</main></body></html>'
    const url = "data:text/html;base64," + Buffer.from(html).toString("base64")

    try {
        for (const id of ["current", "forward", "backward"]) {
            const view = new CachedContentView(id)
            views.push(view)
            view.create(window)
            view.setBounds(bounds)
            if (id === "current") view.setVisible(true, bounds)
            await view.load(url, id, "feed", settings)
        }

        await expectSize(views[0], 700, 500)
        views[0].setVisible(false, bounds)
        views[1].setRenderPosition(bounds)
        views[1].setActive(true)
        views[1].setVisible(true, bounds)
        await expectSize(views[1], 700, 500)

        await waitFor(async () => {
            const image = await views[1].getWebContents().capturePage()
            const pixels = image.toBitmap()
            let redPixels = 0
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i] < 20 && pixels[i + 1] < 20 && pixels[i + 2] > 230) redPixels++
            }
            return redPixels > 1000
        }, "visible prefetched article pixels")

        views[1].setCssZoom(2)
        await expectSize(views[1], 700, 500, 1.2)
        await views[1].getWebContents().executeJavaScript("document.getElementById('fr-zoom-container').scrollTop = 100")
        const resizedBounds = { ...bounds, width: 600, height: 400 }
        views[1].setBounds(resizedBounds)
        await expectSize(views[1], 600, 400, 1.2)
        const scrollTop = await views[1].getWebContents().executeJavaScript("document.getElementById('fr-zoom-container').scrollTop")
        assert.equal(scrollTop, 100)

        views[1].setCssZoom(-2)
        await expectSize(views[1], 600, 400, 0.8)
        views[1].setVisible(false, resizedBounds)
        views[2].setActive(true)
        views[2].setVisible(true, resizedBounds)
        await expectSize(views[2], 600, 400)
        console.log("Electron content-view zoom regression passed")
    } finally {
        for (const view of views) view.destroy()
        window.destroy()
    }
}).then(() => {
    electron.app.quit()
}).catch(error => {
    console.error(error)
    electron.app.exit(1)
})
