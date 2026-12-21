const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const ts = require("typescript")
const SQLite = require("better-sqlite3")

function loadTypescript(file, imports, globals = {}) {
    const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8")
    const code = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText
    const module = { exports: {} }
    vm.runInNewContext(code, {
        exports: module.exports,
        require: name => {
            if (name in imports) return imports[name]
            return require(name)
        },
        console,
        ...globals,
    })
    return module.exports
}

function createDatabase() {
    function MemoryDatabase() {
        return new SQLite(":memory:")
    }
    const db = loadTypescript("src/main/db-sqlite.ts", {
        "better-sqlite3": MemoryDatabase,
        electron: { app: { getPath: () => "." }, ipcMain: {} },
    })
    db.initDatabase()
    return db
}

function createBackupContext(db, data) {
    const errors = []
    let restoredSettings = null
    const window = {
        settings: {
            addThemeUpdateListener() {},
            setAll: value => { restoredSettings = value },
        },
        utils: {
            showOpenDialog: async () => data,
            showMessageBox: async () => true,
            showErrorBox: (title, message) => errors.push({ title, message }),
        },
        db: { restore: async (sources, items) => db.restoreFeedData(sources, items) },
    }
    const settings = loadTypescript("src/scripts/settings.ts", {
        "@fluentui/react": { loadTheme() {} },
        "./i18n/_locales": {},
        "../schema-types": {},
        "react-intl-universal": { get: key => key },
    }, { window })
    return { settings, errors, getRestoredSettings: () => restoredSettings }
}

function source(sid, url) {
    return {
        sid, url, name: "Feed", iconurl: null, openTarget: 0, defaultZoom: 1,
        lastFetched: "2025-01-01T00:00:00.000Z", serviceRef: null, fetchFrequency: 0,
        rules: null, textDir: 0, hidden: 0, mobileMode: 0, persistCookies: 0,
    }
}

function item(id, sourceId) {
    return {
        _id: id, source: sourceId, title: "Ä", link: "https://example.test/article",
        date: "2025-01-01T00:00:00.000Z", fetchedDate: "2025-01-01T00:00:00.000Z",
        thumb: null, content: "Article", snippet: "", creator: null,
        hasRead: 0, starred: 1, hidden: 0, notify: 0, serviceRef: null,
    }
}

test("restores legacy-format backups into SQLite and normalizes boolean fields", async () => {
    const db = createDatabase()
    const oldSource = source(1, "https://old.test/feed")
    db.bulkInsertSources([oldSource])
    db.bulkInsertItems([item(1, 1)])
    db.upsertKnownPeer("peer", "Peer", "ROOM")
    db.addPendingShare("peer", "Peer", "https://example.test/queued", "Queued")
    const feed = { ...source(2, "https://new.test/feed"), hidden: false, mobileMode: true, rules: { test: true } }
    const context = createBackupContext(db, JSON.stringify({
        theme: 1, useLovefield: true, lovefield: { sources: [feed], items: [{ ...item(2, 2), starred: true }] },
    }))

    assert.equal(await context.settings.importAll(), false)
    assert.equal(db.getAllSources()[0].url, feed.url)
    assert.equal(db.getAllSources()[0].mobileMode, 1)
    assert.equal(db.getAllSources()[0].rules, '{"test":true}')
    assert.equal(db.getAllItems()[0].starred, 1)
    assert.equal(context.getRestoredSettings().theme, 1)
    assert.equal(context.getRestoredSettings().useLovefield, undefined)
    assert.equal(db.getAllKnownPeers().length, 1)
    assert.equal(db.getAllPendingShares().length, 1)
    assert.equal(db.getItemSize(), Buffer.byteLength("Ähttps://example.test/articleArticle"))
    db.closeDatabase()
})

test("rejects old NeDB and malformed backups without deleting SQLite data", async () => {
    const db = createDatabase()
    db.bulkInsertSources([source(1, "https://old.test/feed")])
    db.bulkInsertItems([item(1, 1)])
    for (const data of [JSON.stringify({ nedb: { sources: [] } }), "{", JSON.stringify({ lovefield: {} })]) {
        const context = createBackupContext(db, data)
        assert.equal(await context.settings.importAll(), true)
        assert.equal(context.errors.length, 1)
        assert.equal(context.getRestoredSettings(), null)
        assert.equal(db.getAllSources()[0].url, "https://old.test/feed")
        assert.equal(db.getAllItems()[0]._id, 1)
    }
    db.closeDatabase()
})

test("rolls back a failed restore and retains the original feeds and articles", async () => {
    const db = createDatabase()
    db.bulkInsertSources([source(1, "https://old.test/feed")])
    db.bulkInsertItems([item(1, 1)])
    const context = createBackupContext(db, JSON.stringify({
        lovefield: {
            sources: [source(2, "https://duplicate.test"), source(3, "https://duplicate.test")],
            items: [],
        },
    }))

    assert.equal(await context.settings.importAll(), true)
    assert.equal(context.errors.length, 1)
    assert.equal(db.getAllSources()[0].url, "https://old.test/feed")
    assert.equal(db.getAllItems()[0]._id, 1)
    db.closeDatabase()
})
