const assert = require("node:assert/strict")
const fs = require("node:fs")
const test = require("node:test")
const ts = require("typescript")
const Parser = require("rss-parser")

require.extensions[".ts"] = (module, filename) => {
    const source = fs.readFileSync(filename, "utf8")
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS },
    })
    module._compile(compiled.outputText, filename)
}

const { getYouTubeVideoId } = require("../src/scripts/youtube.ts")
const { mediaRssFields, getMediaRssThumbnail, getMediaRssDescription } = require("../src/scripts/media-rss.ts")

test("recognizes YouTube videos and Shorts without accepting unrelated hosts", () => {
    const id = "vHQyf04D36A"
    for (const url of [
        `https://www.youtube.com/watch?v=${id}&t=5`,
        `https://www.youtube.com/shorts/${id}`,
        `https://youtu.be/${id}`,
        `https://www.youtube-nocookie.com/embed/${id}`,
    ]) {
        assert.equal(getYouTubeVideoId(url), id)
    }
    for (const url of [
        "https://youtube.com.example.org/watch?v=vHQyf04D36A",
        "https://www.youtube.com/channel/vHQyf04D36A",
        "https://www.youtube.com/watch?v=invalid",
        "not a URL",
    ]) {
        assert.equal(getYouTubeVideoId(url), null)
    }
})

test("reads nested YouTube feed thumbnail and description", async () => {
    const parser = new Parser({ customFields: { item: mediaRssFields } })
    const feed = await parser.parseString(`
        <feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
            <title>Videos</title>
            <entry>
                <title>Video</title>
                <link href="https://www.youtube.com/shorts/vHQyf04D36A"/>
                <media:group>
                    <media:thumbnail url="https://i3.ytimg.com/vi/vHQyf04D36A/hqdefault.jpg"/>
                    <media:description>Example &amp; text</media:description>
                </media:group>
            </entry>
        </feed>`)
    assert.equal(getMediaRssThumbnail(feed.items[0]), "https://i3.ytimg.com/vi/vHQyf04D36A/hqdefault.jpg")
    assert.equal(getMediaRssDescription(feed.items[0]), "Example & text")
    assert.equal(getMediaRssThumbnail({}), undefined)
    assert.equal(getMediaRssThumbnail({ mediaThumbnail: [{ $: { url: "https://example.com/image.jpg" } }] }), "https://example.com/image.jpg")
})
