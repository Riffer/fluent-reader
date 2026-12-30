const test = require("node:test")
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const Module = require("node:module")
const ts = require("typescript")
const React = require("react")
const ReactDOMServer = require("react-dom/server")

const filename = path.resolve(__dirname, "..", "src", "components", "cards", "highlights.tsx")
const source = fs.readFileSync(filename, "utf8")
const compiled = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
}).outputText
const highlightsModule = new Module(filename)
highlightsModule.filename = filename
highlightsModule.require = id => {
    if (id === "../../scripts/utils") return { validateRegex: (search, flags) => new RegExp(search, flags) }
    if (id === "../../scripts/models/feed") return { FilterType: { CaseInsensitive: 16 } }
    return require(id)
}
highlightsModule._compile(compiled, filename)
const Highlights = highlightsModule.exports.default

test("repeated title highlights render without React key warnings", () => {
    const errors = []
    const originalError = console.error
    console.error = (...args) => errors.push(args)
    let html
    try {
        html = ReactDOMServer.renderToStaticMarkup(React.createElement(Highlights, {
            text: "Test and test!", filter: { search: "test", type: 16 }, title: true
        }))
    } finally {
        console.error = originalError
    }
    assert.equal(html, '<span class="h">Test</span> and <span class="h">test</span>!')
    assert.deepEqual(errors, [])
})

test("snippet highlights and unfiltered excerpts retain their output", () => {
    const highlighted = ReactDOMServer.renderToStaticMarkup(React.createElement(Highlights, {
        text: "Before search after", filter: { search: "search", type: 0 }
    }))
    assert.equal(highlighted, 'Before <span class="h">search</span> after')
    const excerpt = ReactDOMServer.renderToStaticMarkup(React.createElement(Highlights, {
        text: "a".repeat(330), filter: { search: "", type: 0 }
    }))
    assert.equal(excerpt, "a".repeat(325))
})
