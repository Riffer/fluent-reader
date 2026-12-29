const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const ts = require("typescript")

require.extensions[".ts"] = (module, filename) => {
    module._compile(ts.transpileModule(fs.readFileSync(filename, "utf8"), {
        compilerOptions: { module: ts.ModuleKind.CommonJS },
    }).outputText, filename)
}

const { getPeerTubeEmbedUrl } = require("../src/scripts/peertube.ts")
const youtube = require("../src/scripts/youtube.ts")
const peerTube = require("../src/scripts/peertube.ts")
const feed = "https://tube.funfacts.de/feeds/videos.xml?videoChannelId=3"
const id = "tccheFsLXNMx9Z4pEc2YxJ"
const link = `https://tube.funfacts.de/w/${id}`
const embed = `https://tube.funfacts.de/videos/embed/${id}?autoplay=1`

test("recognizes PeerTube feed videos without capturing unrelated URLs", () => {
    assert.equal(getPeerTubeEmbedUrl(link, feed), embed)
    assert.equal(getPeerTubeEmbedUrl(`https://tube.funfacts.de/videos/watch/${id}`, feed), embed)
    assert.equal(getPeerTubeEmbedUrl(`https://tube.funfacts.de/videos/embed/${id}`, feed), embed)
    assert.equal(
        getPeerTubeEmbedUrl("https://tube.funfacts.de/videos/watch/dc36e075-7e36-4b75-9a2f-39310a1282e8", feed),
        "https://tube.funfacts.de/videos/embed/dc36e075-7e36-4b75-9a2f-39310a1282e8?autoplay=1"
    )
    for (const [video, source] of [
        [link, "https://example.org/feeds/videos.xml"],
        [link, "https://tube.funfacts.de/news.xml"],
        [`https://tube.funfacts.de/w/invalid`, feed],
        [`https://tube.funfacts.de/w/${id}/extra`, feed],
        [`https://tube.funfacts.de.evil.test/w/${id}`, feed],
        ["javascript:alert(1)", feed],
    ]) assert.equal(getPeerTubeEmbedUrl(video, source), null)
})

function createArticle() {
    const calls = []
    const contentViewPool = {
        providePrefetchInfo: (...args) => calls.push(args),
        providePrefetchInfoById: (...args) => calls.push(args),
        setVisible() {},
        navigateToArticle: (...args) => { calls.push(args); return Promise.resolve() },
    }
    const window = {
        settings: new Proxy({}, { get: () => () => false }),
        contentViewPool,
    }
    const item = { _id: 1, source: 1, title: "Video", link, date: new Date(), content: "<p>Example</p>", thumb: "https://tube.funfacts.de/image.jpg" }
    const source = { sid: 1, url: feed, openTarget: 1 }
    const sourceCode = fs.readFileSync(path.join(__dirname, "..", "src", "components", "article.tsx"), "utf8")
    const compiled = ts.transpileModule(sourceCode, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, jsx: ts.JsxEmit.React, esModuleInterop: true },
    }).outputText
    const module = { exports: {} }
    const imports = {
        react: { Component: class { constructor(props) { this.props = props } } },
        "react-intl-universal": { get: key => key },
        "../scripts/youtube": youtube,
        "../scripts/peertube": peerTube,
        "../scripts/models/source": {
            SourceOpenTarget: { Local: 0, Webpage: 1, External: 2, FullContent: 3 },
            SourceTextDirection: { LTR: 0, RTL: 1, Vertical: 2 },
            TranslationMode: { Inline: 0, GoogleUrl: 1 },
        },
        "../scripts/overlay-visibility": { OverlayStateManager: class {} },
    }
    vm.runInNewContext(compiled, {
        exports: module.exports,
        require: name => imports[name] || {},
        window, console, URL, Date, btoa, unescape, encodeURIComponent,
        setTimeout, clearTimeout,
    })
    const article = new module.exports.default({
        item, source, locale: "en-US", articleIds: [1], items: { 1: item }, sources: { 1: source },
    })
    article.scheduleBoundsUpdates = () => {}
    return { article, item, source, calls }
}

function htmlFromDataUrl(url) {
    assert.ok(url.startsWith("data:text/html;base64,"))
    return Buffer.from(url.split(",")[1], "base64").toString("utf8")
}

test("PeerTube previews wait for a click when autoplay is disabled", () => {
    const { article, item, source } = createArticle()
    const html = htmlFromDataUrl(article.generateArticleHtml(item, source))
    assert.match(html, /https:\/\/tube\.funfacts\.de\/image\.jpg/)
    const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
    const events = {}
    const frames = []
    const button = {
        hidden: false,
        getAttribute: () => "Play PeerTube video",
        addEventListener: (name, callback) => { events[name] = callback },
        parentElement: { appendChild: frame => frames.push(frame) },
    }
    const document = {
        querySelector: () => button,
        querySelectorAll: () => [],
        addEventListener: (name, callback) => { events[name] = callback },
        createElement: tag => tag === "iframe" ? { dataset: {} } : { setAttribute() {} },
        head: { append() {} },
        body: { classList: { contains: () => false } },
    }
    vm.runInNewContext(script, { document })
    assert.equal(frames.length, 0)
    events.click()
    assert.equal(frames.length, 1)
    assert.equal(frames[0].src, embed)
    assert.equal(frames[0].dataset.peerTubePreview, "true")
    events.click()
    assert.equal(frames.length, 1)
})

test("YouTube and PeerTube use distinct play buttons and respond to autoplay", () => {
    const { article, item, source } = createArticle()
    for (const [videoLink, icon, dataKey] of [
        [link, "peertube-play-icon", "peerTubePreview"],
        ["https://www.youtube.com/watch?v=vHQyf04D36A", "youtube-play-icon", "youtubePreview"],
    ]) {
        const html = htmlFromDataUrl(article.generateArticleHtml({ ...item, link: videoLink }, source))
        assert.match(html, new RegExp(`<span class="video-play-icon ${icon}"`))
        const events = {}
        const frames = []
        const button = {
            hidden: false,
            getAttribute: () => "Play video",
            addEventListener: (name, callback) => { events[name] = callback },
            parentElement: { appendChild: frame => frames.push(frame) },
        }
        const document = {
            querySelector: () => button,
            querySelectorAll: () => [],
            addEventListener: (name, callback) => { events[name] = callback },
            createElement: tag => tag === "iframe" ? { dataset: {} } : { setAttribute() {} },
            head: { append() {} },
            body: { classList: { contains: () => false } },
        }
        vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], { document })
        assert.equal(frames.length, 0)
        events["cvp-start-video-preview"]()
        assert.equal(frames.length, 1)
        assert.equal(frames[0].dataset[dataKey], "true")
        events["cvp-start-video-preview"]()
        assert.equal(frames.length, 1)
    }
})

test("navigation and both prefetch paths use the preview in webpage and full-content modes", () => {
    const { article, item, source, calls } = createArticle()
    for (const mode of [1, 3]) {
        source.openTarget = mode
        article.state.contentMode = mode
        htmlFromDataUrl(article.articleView())
        article.navigateToContent(item.link)
        htmlFromDataUrl(calls.pop()[1])
        article.handlePrefetchRequest(0)
        const byIndex = calls.pop()
        htmlFromDataUrl(byIndex[2])
        assert.equal(byIndex[5], null)
        article.handlePrefetchRequestById("1")
        const byId = calls.pop()
        htmlFromDataUrl(byId[1])
        assert.equal(byId[4], null)
    }
})

test("external mode is not prefetched", () => {
    const { article, source, calls } = createArticle()
    source.openTarget = 2
    article.handlePrefetchRequest(0)
    assert.equal(calls.pop()[1], null)
    article.handlePrefetchRequestById("1")
    assert.equal(calls.pop()[1], null)
})
