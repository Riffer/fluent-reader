const assert = require("node:assert/strict")
const fs = require("node:fs")
const Module = require("node:module")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")
const webpack = require("webpack")

for (const mode of ["development", "production"]) {
    test(`bundled article extraction works without optional canvas in ${mode}`, async () => {
        const output = fs.mkdtempSync(path.join(os.tmpdir(), "fluent-canvas-test-"))
        try {
            const main = require("../webpack.config.js")[0]
            const config = {
                ...main,
                mode,
                entry: require.resolve("@extractus/article-extractor"),
                output: { path: output, filename: "extractor.cjs", library: { type: "commonjs2" } }
            }
            const stats = await new Promise((resolve, reject) => {
                webpack(config, (error, result) => {
                    if (error) reject(error)
                    else if (result.hasErrors()) reject(new Error(result.toString({ all: false, errors: true })))
                    else resolve(result)
                })
            })
            const warnings = stats.toJson({ all: false, warnings: true }).warnings
            assert.equal(warnings.filter(warning => warning.message.includes("canvas")).length, 0)

            const filename = path.join(output, "extractor.cjs")
            const bundle = new Module(filename)
            const fallbackRequire = Module.createRequire(filename)
            let canvasRequested = false
            bundle.filename = filename
            bundle.require = name => {
                if (name === "canvas") {
                    canvasRequested = true
                    const error = new Error("Cannot find module 'canvas'")
                    error.code = "MODULE_NOT_FOUND"
                    throw error
                }
                return fallbackRequire(name)
            }
            bundle._compile(fs.readFileSync(filename, "utf8"), filename)
            const paragraph = "An example article provides useful information for readers. ".repeat(10)
            const html = `<html><head><title>Example article</title></head><body><article><h1>Example article</h1><p>${paragraph}</p><canvas></canvas></article></body></html>`
            const article = await bundle.exports.extractFromHtml(html, "https://example.test/article")
            assert.equal(canvasRequested, true)
            assert.match(article.content, /useful information for readers/)
        } finally {
            fs.rmSync(output, { recursive: true, force: true })
        }
    })
}
