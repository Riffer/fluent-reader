const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const { DOMParser } = require("linkedom")
const ts = require("typescript")

function createGroups(initialSources, initialGroups, options = {}) {
    class SourceGroup {
        constructor(sids, name = null) {
            this.sids = sids
            this.isMultiple = sids.length !== 1
            this.name = name
        }
    }
    const state = {
        service: { type: 3 },
        sources: Object.fromEntries(initialSources.map(source => [source.sid, source])),
        groups: initialGroups,
        app: { settings: { saving: false } },
    }
    const calls = { changes: [], errors: [], prompts: 0, remote: [], local: [], sync: 0 }
    const makeSource = (url, name, remote) => async dispatch => {
        const sid = Object.keys(state.sources).length + 1
        const source = { sid, url, name, serviceRef: remote ? `feed/${sid}` : null }
        state.sources[sid] = source
        calls[remote ? "remote" : "local"].push(url)
        dispatch({ type: "ADD_SOURCE", status: 1, source })
        return sid
    }
    const window = {
        settings: { loadGroups: () => [], saveGroups() {} },
        utils: {
            showOpenDialog: async () => options.opml,
            showErrorBox: (...args) => calls.errors.push(args),
        },
    }
    const imports = {
        "react-intl-universal": { default: { get: key => key } },
        "../../schema-types": { SourceGroup, SyncService: { GReader: 3 } },
        "../utils": { ActionStatus: { Request: 0, Success: 1, Failure: 2, Intermediate: 3 }, domParser: new DOMParser() },
        "./source": {
            ADD_SOURCE: "ADD_SOURCE",
            DELETE_SOURCE: "DELETE_SOURCE",
            SourceOpenTarget: { Local: 0 },
            addSource: (url, name) => makeSource(url, name, false),
        },
        "./service": {
            confirmServerSubscription: () => async () => {
                calls.prompts++
                if (options.promptFails) throw new Error("prompt failed")
                return options.upload !== false
            },
            addServiceSource: (url, name) => makeSource(url, name, true),
            syncWithService: () => async () => { calls.sync++ },
            updateServiceSourceGroup: (source, group, previous) => async () => {
                calls.changes.push([source.sid, group, previous])
                if (options.waitForGroup) await options.waitForGroup
                if (options.failGroups) throw new Error("group error")
            },
        },
        "./app": { saveSettings: () => ({ type: "SAVE_SETTINGS" }) },
        "./item": {
            fetchItemsRequest: () => ({ type: "FETCH_REQUEST" }),
            fetchItemsIntermediate: () => ({ type: "FETCH_INTERMEDIATE" }),
            fetchItemsSuccess: () => ({ type: "FETCH_SUCCESS" }),
        },
    }
    const source = fs.readFileSync(path.join(__dirname, "..", "src", "scripts", "models", "group.ts"), "utf8")
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
    }).outputText
    const exports = {}
    vm.runInNewContext(compiled, {
        exports,
        require: name => {
            if (!(name in imports)) throw new Error(`Unexpected import: ${name}`)
            return imports[name]
        },
        window,
        console: { error() {} },
    })
    const dispatch = action => {
        if (typeof action === "function") return action(dispatch, () => state)
        if (action.type === "SAVE_SETTINGS") state.app.settings.saving = !state.app.settings.saving
        state.groups = exports.groupReducer(state.groups, action)
        return action
    }
    return { groups: exports, state, calls, dispatch }
}

const settle = () => new Promise(resolve => setImmediate(resolve))

test("sends subsequent group moves, renames, and removals in order", async () => {
    const source = { sid: 1, name: "Remote", serviceRef: "feed/1" }
    const app = createGroups([source], [
        { isMultiple: false, sids: [1] },
        { isMultiple: true, name: "News", sids: [] },
        { isMultiple: true, name: "Tech", sids: [] },
    ])
    app.dispatch(app.groups.addSourceToGroup(1, 1))
    let index = app.state.groups.findIndex(group => group.name === "Tech")
    app.dispatch(app.groups.addSourceToGroup(index, 1))
    index = app.state.groups.findIndex(group => group.name === "Tech")
    app.dispatch(app.groups.updateSourceGroup({ ...app.state.groups[index], index, name: "Technology" }))
    index = app.state.groups.findIndex(group => group.name === "Technology")
    app.dispatch(app.groups.removeSourceFromGroup(index, [1]))
    await settle()
    assert.deepEqual(app.calls.changes, [
        [1, "News", null],
        [1, "Tech", "News"],
        [1, "Technology", "Tech"],
        [1, null, "Technology"],
    ])
})

test("keeps local feeds local and does not echo groups imported from the server", async () => {
    const app = createGroups([
        { sid: 1, name: "Local", serviceRef: null },
        { sid: 2, name: "Remote", serviceRef: "feed/2" },
    ], [
        { isMultiple: false, sids: [1] },
        { isMultiple: false, sids: [2] },
        { isMultiple: true, name: "News", sids: [] },
    ])
    app.dispatch(app.groups.addSourceToGroup(2, 1))
    const index = app.state.groups.findIndex(group => group.name === "News")
    app.dispatch(app.groups.addSourceToGroup(index, 2, false))
    await settle()
    assert.deepEqual(app.calls.changes, [])
})

test("reports a server group failure while retaining the local assignment", async () => {
    const app = createGroups([{ sid: 1, name: "Remote", serviceRef: "feed/1" }], [
        { isMultiple: false, sids: [1] },
        { isMultiple: true, name: "News", sids: [] },
    ], { failGroups: true })
    app.dispatch(app.groups.addSourceToGroup(1, 1))
    await settle()
    assert.equal(app.state.groups[0].sids[0], 1)
    assert.equal(app.calls.errors.length, 1)
    assert.equal(app.groups.canApplyServerGroup(1, app.groups.snapshotGroupChanges()), true)
})

test("protects a local edit from server snapshots started before or during its upload", async () => {
    let finish
    const waitForGroup = new Promise(resolve => { finish = resolve })
    const app = createGroups([{ sid: 1, name: "Remote", serviceRef: "feed/1" }], [
        { isMultiple: false, sids: [1] },
        { isMultiple: true, name: "News", sids: [] },
    ], { waitForGroup })
    const before = app.groups.snapshotGroupChanges()
    app.dispatch(app.groups.addSourceToGroup(1, 1))
    const during = app.groups.snapshotGroupChanges()
    assert.equal(app.groups.canApplyServerGroup(1, before), false)
    assert.equal(app.groups.canApplyServerGroup(1, during), false)
    finish()
    await settle()
    assert.equal(app.groups.canApplyServerGroup(1, before), false)
    assert.equal(app.groups.canApplyServerGroup(1, during), false)
    assert.equal(app.groups.canApplyServerGroup(1, app.groups.snapshotGroupChanges()), true)
})

test("moves server feeds to the default category when a group is deleted", async () => {
    const app = createGroups([{ sid: 1, name: "Remote", serviceRef: "feed/1" }], [
        { isMultiple: true, name: "News", sids: [1] },
    ])
    app.dispatch(app.groups.deleteSourceGroup(0))
    await settle()
    assert.deepEqual(app.calls.changes, [[1, null, "News"]])
})

test("asks once and imports OPML feeds and their groups to the server", async () => {
    const opml = '<opml><body><outline text="News"><outline type="rss" text="Feed" xmlUrl="https://example.test/feed"/></outline></body></opml>'
    const app = createGroups([], [], { opml })
    await app.dispatch(app.groups.importOPML())
    assert.equal(app.calls.prompts, 1)
    assert.deepEqual(app.calls.remote, ["https://example.test/feed"])
    assert.deepEqual(app.calls.changes, [[1, "News", null]])
    assert.equal(app.calls.sync, 1)
    assert.deepEqual(app.calls.errors, [])
})

test("imports OPML locally when server upload is declined", async () => {
    const opml = '<opml><body><outline type="rss" text="Feed" xmlUrl="https://example.test/feed"/></body></opml>'
    const app = createGroups([], [], { opml, upload: false })
    await app.dispatch(app.groups.importOPML())
    assert.equal(app.calls.prompts, 1)
    assert.deepEqual(app.calls.local, ["https://example.test/feed"])
    assert.deepEqual(app.calls.remote, [])
    assert.equal(app.calls.sync, 0)
})

test("preserves separate OPML groups when multiple feeds are sent to the server", async () => {
    const opml = '<opml><body>' +
        '<outline text="News"><outline type="rss" text="First" xmlUrl="https://example.test/one"/></outline>' +
        '<outline text="Tech"><outline type="rss" text="Second" xmlUrl="https://example.test/two"/></outline>' +
        '</body></opml>'
    const app = createGroups([], [], { opml })
    await app.dispatch(app.groups.importOPML())
    assert.deepEqual(app.calls.changes, [[1, "News", null], [2, "Tech", null]])
    assert.deepEqual(app.calls.errors, [])
})

test("releases the settings lock if the OPML upload prompt fails", async () => {
    const opml = '<opml><body><outline type="rss" xmlUrl="https://example.test/feed"/></body></opml>'
    const app = createGroups([], [], { opml, promptFails: true })
    await app.dispatch(app.groups.importOPML())
    assert.equal(app.state.app.settings.saving, false)
    assert.equal(app.calls.errors.length, 1)
})

test("refreshes the selected group after a server move without discarding an edited name", () => {
    class Component {
        constructor(props) { this.props = props }
        setState(update) { this.state = { ...this.state, ...update } }
    }
    class Selection {
        constructor() {}
    }
    const source = fs.readFileSync(path.join(__dirname, "..", "src", "components", "settings", "groups.tsx"), "utf8")
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019, jsx: ts.JsxEmit.React },
    }).outputText
    const imports = {
        react: { Component },
        "react-intl-universal": { default: { get: key => key } },
        "@fluentui/react": { Selection },
        "../utils/danger-button": { default: () => null },
    }
    const exports = {}
    vm.runInNewContext(compiled, {
        exports,
        require: name => {
            if (!(name in imports)) throw new Error(`Unexpected import: ${name}`)
            return imports[name]
        },
    })
    const oldGroup = { index: 0, isMultiple: true, name: "News", sids: [1, 2] }
    const props = { groups: [oldGroup] }
    const component = new exports.default(props)
    component.state.selectedGroup = oldGroup
    component.state.selectedSources = [{ sid: 1 }, { sid: 2 }]
    component.state.editGroupName = "Unsaved name"
    const updatedGroup = { index: 0, isMultiple: true, name: "News", sids: [2] }
    component.props = { groups: [updatedGroup] }
    component.componentDidUpdate(props)
    assert.equal(component.state.selectedGroup, updatedGroup)
    assert.deepEqual(Array.from(component.state.selectedSources, source => source.sid), [2])
    assert.equal(component.state.editGroupName, "Unsaved name")
})
