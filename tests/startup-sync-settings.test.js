const test = require("node:test")
const assert = require("node:assert/strict")
const Module = require("node:module")
const path = require("node:path")
const fs = require("node:fs")
const ts = require("typescript")

function loadTypeScript(relativePath, mocks) {
    const filename = path.resolve(__dirname, "..", relativePath)
    const source = fs.readFileSync(filename, "utf8")
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, esModuleInterop: true }
    }).outputText
    const module = new Module(filename)
    module.filename = filename
    module.require = id => Object.prototype.hasOwnProperty.call(mocks, id) ? mocks[id] : require(id)
    module._compile(compiled, filename)
    return module.exports
}

function deferred() {
    let resolve
    const promise = new Promise(res => { resolve = res })
    return { promise, resolve }
}

function createHarness(options = {}) {
    const actions = []
    let reloads = 0
    let resets = 0
    const utils = {
        ActionStatus: { Request: 0, Success: 1, Failure: 2, Intermediate: 3 },
        getWindowBreakpoint: () => true
    }
    const source = {
        INIT_SOURCES: "INIT_SOURCES", ADD_SOURCE: "ADD_SOURCE",
        UPDATE_SOURCE: "UPDATE_SOURCE", DELETE_SOURCE: "DELETE_SOURCE",
        insertSource: value => async () => ({ ...value, sid: 1 }),
        addSourceSuccess: (value, batch) => ({ type: "ADD_SOURCE", status: 1, source: value, batch }),
        updateFavicon: () => () => {}
    }
    const item = { FETCH_ITEMS: "FETCH_ITEMS" }
    const group = {
        UPDATE_SOURCE_GROUP: "UPDATE_SOURCE_GROUP",
        ADD_SOURCE_TO_GROUP: "ADD_SOURCE_TO_GROUP",
        REMOVE_SOURCE_FROM_GROUP: "REMOVE_SOURCE_FROM_GROUP",
        REORDER_SOURCE_GROUPS: "REORDER_SOURCE_GROUPS",
        DELETE_SOURCE_GROUP: "DELETE_SOURCE_GROUP",
        snapshotGroupChanges: () => new Map(),
        canApplyServerGroup: () => true
    }
    const feed = {
        INIT_FEEDS: "INIT_FEEDS",
        ALL: "ALL",
        initFeeds: () => async () => {
            reloads++
            if (options.reloadGate) await options.reloadGate.promise
        }
    }
    const page = {
        SELECT_PAGE: "SELECT_PAGE",
        PageType: { AllArticles: 0, Sources: 1 },
        selectAllArticles: () => dispatch => dispatch({ type: "SELECT_ALL" })
    }
    const sync = { SYNC_SERVICE: "SYNC_SERVICE" }
    global.window = {
        settings: {
            getDefaultMenu: () => true,
            setServiceConfigs() {},
            saveGroups() {}
        },
        db: { items: { query: async () => [] }, sources: { getByUrl: async () => null } },
        contentViewPool: { onListChanged: () => { resets++ } }
    }
    const app = loadTypeScript("src\\scripts\\models\\app.ts", {
        "react-intl-universal": { get: key => key },
        "./source": source, "./item": item, "./group": group,
        "./feed": feed, "./page": page, "./service": sync,
        "../utils": utils, "../settings": {}, "../i18n/_locales": {}
    })
    const state = {
        app: new app.AppState(),
        sources: {},
        groups: [],
        feeds: {},
        service: { type: 3, endpoint: "server", username: "user", importGroups: options.importGroups !== false }
    }
    const hooks = {
        updateSources: () => async () => [options.newSource ? [options.newSource] : [], new Map()],
        syncItems: () => async () => {
            if (options.syncGate) await options.syncGate.promise
            if (options.failSync) throw new Error("sync failed")
            return [new Set(), new Set()]
        },
        fetchItems: () => async () => [[], state.service]
    }
    const service = loadTypeScript("src\\scripts\\models\\service.ts", {
        "react-intl-universal": { get: key => key },
        "../../schema-types": { SyncService: { None: 0, Fever: 1, Feedbin: 2, GReader: 3, Inoreader: 4, Miniflux: 5, Nextcloud: 6 } },
        "../utils": utils,
        "./source": source, "./item": item, "./group": group, "./app": app,
        "./services/greader": { gReaderServiceHooks: hooks },
        "./services/fever": {}, "./services/feedbin": {},
        "./services/miniflux": {}, "./services/nextcloud": {}
    })
    const dispatch = action => {
        if (typeof action === "function") return action(dispatch, () => state)
        actions.push(action.type)
        if (action.type === "ADD_SOURCE") state.sources[action.source.sid] = action.source
        state.app = app.appReducer(state.app, action)
        return action
    }
    return { app, service, state, dispatch, actions, reloads: () => reloads, resets: () => resets }
}

test("startup-opened settings close after synchronization and refresh views", async () => {
    const h = createHarness()
    await h.dispatch(h.service.syncWithService(false, true))
    assert.equal(h.state.app.settings.display, false)
    assert.equal(h.reloads(), 1)
    assert.equal(h.resets(), 1)
    assert.ok(h.actions.includes("SELECT_ALL"))
})

test("startup synchronization closes settings after importing a new feed", async () => {
    const h = createHarness({
        importGroups: false,
        newSource: { url: "https://example.com/feed", serviceRef: "feed/1" }
    })
    await h.dispatch(h.service.syncWithService(false, true))
    assert.equal(h.state.sources[1].serviceRef, "feed/1")
    assert.equal(h.state.app.settings.display, false)
    assert.equal(h.reloads(), 1)
})

test("manual and later synchronizations do not auto-close settings", async () => {
    const manual = createHarness()
    await manual.dispatch(manual.service.syncWithService())
    assert.equal(manual.state.app.settings.display, true)
    assert.equal(manual.reloads(), 0)

    const opened = createHarness()
    opened.dispatch(opened.app.toggleSettings(true))
    await opened.dispatch(opened.service.syncWithService(false, true))
    assert.equal(opened.state.app.settings.display, true)
    assert.equal(opened.reloads(), 0)
})

test("manual reopening during startup sync prevents automatic closing", async () => {
    const gate = deferred()
    const h = createHarness({ syncGate: gate })
    const syncing = h.dispatch(h.service.syncWithService(false, true))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.state.app.settings.autoOpenedOnStartup, true)
    h.dispatch(h.app.toggleSettings(true))
    gate.resolve()
    await syncing
    assert.equal(h.state.app.settings.display, true)
    assert.equal(h.reloads(), 0)
})

test("manual reopening during the refresh is not closed afterwards", async () => {
    const gate = deferred()
    const h = createHarness({ reloadGate: gate })
    const syncing = h.dispatch(h.service.syncWithService(false, true))
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(h.reloads(), 1)
    h.dispatch(h.app.toggleSettings(true))
    gate.resolve()
    await syncing
    assert.equal(h.state.app.settings.display, true)
})

test("startup sync without settings changes does not refresh or open settings", async () => {
    const h = createHarness({ importGroups: false })
    await h.dispatch(h.service.syncWithService(false, true))
    assert.equal(h.state.app.settings.display, false)
    assert.equal(h.reloads(), 0)
    assert.equal(h.resets(), 0)
})

test("failed startup sync closes its own settings after partial changes", async () => {
    const h = createHarness({ failSync: true })
    const originalLog = console.log
    console.log = () => {}
    try {
        await h.dispatch(h.service.syncWithService(false, true))
    } finally {
        console.log = originalLog
    }
    assert.equal(h.state.app.settings.display, false)
    assert.equal(h.reloads(), 1)
    assert.ok(h.actions.includes("SYNC_SERVICE"))
    assert.equal(h.state.app.logMenu.notify, true)
})
