const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const yaml = require("js-yaml")
const { getMainFileMatchers, getNodeModuleFileMatcher } = require("app-builder-lib/out/fileMatcher")
const { expandMacro } = require("app-builder-lib/out/util/macroExpander")
const { doMergeConfigs } = require("app-builder-lib/out/util/config/config")

const root = path.join(__dirname, "..")
const config = yaml.load(fs.readFileSync(path.join(root, "electron-builder.yml"), "utf8"))

function moduleFilter(platform, arch) {
    const matcher = getNodeModuleFileMatcher(
        root,
        root,
        pattern => expandMacro(pattern, arch, {}),
        config[platform],
        { config, debugLogger: { isEnabled: false } }
    )
    return (relative, isDirectory = false) => matcher.createFilter()(path.join(root, relative), {
        moduleFullFilePath: relative.replace(/\\/g, "/"),
        isDirectory: () => isDirectory,
    })
}

for (const arch of ["x64", "arm64"]) {
    test(`Windows ${arch} keeps the correct SQLite bindings and excludes unrelated files`, () => {
        const includes = moduleFilter("win", arch)
        const base = "node_modules/better-sqlite3"
        assert.equal(includes(`${base}/prebuilds`, true), true)
        assert.equal(includes(`${base}/prebuilds/win32-${arch}.node`), true)
        assert.equal(includes(`${base}/prebuilds/win32-${arch === "x64" ? "arm64" : "x64"}.node`), false)
        assert.equal(includes(`${base}/prebuilds/linux-${arch}.node`), false)
        assert.equal(includes(`${base}/deps`, true), false)
        assert.equal(includes(`${base}/src`, true), false)
        assert.equal(includes(`${base}/build/Release/better_sqlite3.node`), true)
        assert.equal(includes(`${base}/lib/binding.js`), true)
    })
}

test("Windows file selection does not include unrelated project files", () => {
    const effectiveConfig = doMergeConfigs([structuredClone(config)])
    const info = {
        config: effectiveConfig,
        projectDir: root,
        buildResourcesDir: "build",
        isPrepackedAppAsar: false,
        debugLogger: { isEnabled: false },
    }
    const matchers = getMainFileMatchers(
        root, root, pattern => expandMacro(pattern, "x64", {}), effectiveConfig.win,
        { info }, path.join(path.dirname(root), "package-output"), false
    )
    const includes = (relative, isDirectory = false) => matchers.some(matcher => matcher.createFilter()(
        path.join(root, relative), { isDirectory: () => isDirectory }
    ))
    assert.equal(includes("bin", true), false)
    assert.equal(includes("src", true), false)
    assert.equal(includes("dist", true), true)
    assert.equal(includes("dist/electron.js"), true)
    assert.equal(includes("package.json"), true)
})

test("Windows SQLite exclusions do not apply to macOS or Linux", () => {
    for (const platform of ["mac", "linux"]) {
        const includes = moduleFilter(platform, "x64")
        assert.equal(includes("node_modules/better-sqlite3/deps", true), true)
        assert.equal(includes("node_modules/better-sqlite3/prebuilds/linux-x64.node"), true)
    }
})

test("Windows Electron languages cover the app's translated locales", () => {
    const source = fs.readFileSync(path.join(root, "src", "scripts", "i18n", "_locales.ts"), "utf8")
    const appLocales = [...source.matchAll(/^\s*"([^"]+)":/gm)].map(match => match[1])
    assert.ok(appLocales.length > 0, "No app locales found")
    const normalize = locale => locale.toLowerCase().replace(/_/g, "-")
    const languages = config.win.electronLanguages.map(normalize)
    const electronLocales = fs.readdirSync(path.join(root, "node_modules", "electron", "dist", "locales"))
        .filter(file => file.endsWith(".pak"))
        .map(file => normalize(path.basename(file, ".pak")))
    const matches = (wanted, actual) => wanted === actual || actual.startsWith(`${wanted}-`) || wanted.startsWith(`${actual}-`)
    for (const locale of appLocales.map(normalize)) {
        assert.ok(electronLocales.some(actual => matches(locale, actual) && languages.some(wanted => matches(wanted, actual))), locale)
    }
})
