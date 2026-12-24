const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const ts = require("typescript")

function createSync(initialSources, remoteSources, groupsMap, options = {}) {
    const state = {
        sources: Object.fromEntries(initialSources.map(source => [source.sid, source])),
        service: { type: options.serviceType || 1 },
        app: { sourceInit: true, settings: { saving: true } },
        groups: options.groups || [],
        items: {},
    }
    const rows = new Map(initialSources.map(source => [source.url, { ...source }]))
    const calls = { inserts: 0, deletes: 0, updates: 0, groups: 0, failures: 0 }
    const activity = { subscriptions: [], localAdds: [], prompts: 0, errors: [], groupWrites: [], versions: new Map(), pending: new Set(), insertCalls: [], actions: [], notifications: [], attention: 0 }
    let nextId = 100
    const hooks = {
        updateSources: () => async () => {
            if (options.sourceResponses) {
                const response = options.sourceResponses.shift()
                if (response.wait) await response.wait
                return [response.sources, response.groups]
            }
            if (options.waitForSources) await options.waitForSources
            return [remoteSources, groupsMap]
        },
        syncItems: () => async () => [new Set(), new Set()],
        fetchItems: () => async () => [options.fetchedItems || [], state.service, options.onInserted],
        subscribeSource: url => async () => {
            activity.subscriptions.push(url)
            return { url, name: "Server feed", serviceRef: "feed/42" }
        },
    }
    const sourceModule = {
        insertSource: source => async () => {
            calls.inserts++
            if (options.failInsert) throw new Error("database error")
            if (rows.has(source.url)) throw new Error("UNIQUE constraint failed: sources.url")
            source.sid = nextId++
            rows.set(source.url, { ...source })
            return source
        },
        addSourceSuccess: source => ({ type: "ADD", source }),
        addSourceRequest: () => ({ type: "ADD_REQUEST" }),
        addSourceFailure: err => ({ type: "ADD_FAILURE", err }),
        addSource: url => async () => { activity.localAdds.push(url); return 5 },
        SourceOpenTarget: { Local: 0 },
        updateFavicon: () => async () => {},
        updateSource: source => async () => {
            calls.updates++
            rows.set(source.url, { ...source })
            state.sources[source.sid] = source
        },
        deleteSource: source => async () => {
            calls.deletes++
            rows.delete(source.url)
            delete state.sources[source.sid]
        },
    }
    const window = {
        db: {
            sources: { getByUrl: async url => rows.get(url) },
            items: {
                query: async () => [],
                deleteBySource: async () => { calls.deletes++ },
            },
        },
        settings: { saveGroups() {}, setServiceConfigs() {} },
        utils: {
            showMessageBox: async () => { activity.prompts++; return options.upload !== false },
            showErrorBox: (...args) => activity.errors.push(args),
            requestAttention: () => { activity.attention++ },
        },
    }
    const imports = {
        "react-intl-universal": { default: { get: key => key } },
        "../../schema-types": { SyncService: { GReader: 1, Inoreader: 2 } },
        "../utils": { ActionStatus: { Request: 0, Success: 1, Failure: 2 } },
        "./item": {
            insertItems: async (items, deduplicate, onInserted) => {
                activity.insertCalls.push({ deduplicate, onInserted })
                const inserted = options.insertedItems || items
                for (const item of inserted) onInserted?.(item)
                return inserted
            },
            fetchItemsSuccess: items => ({ type: "FETCH_SUCCESS", items }),
        },
        "./app": {
            saveSettings: () => () => {},
            pushNotification: item => () => { activity.notifications.push(item) },
        },
        "./source": sourceModule,
        "./group": {
            createSourceGroup: name => () => {
                let index = state.groups.findIndex(group => group.isMultiple && group.name === name)
                if (index < 0) {
                    calls.groups++
                    index = state.groups.length
                    state.groups.push({ isMultiple: true, name, sids: [] })
                }
                return index
            },
            addSourceToGroup: (index, sid, syncServer = true) => () => {
                if (syncServer) activity.groupWrites.push(sid)
                state.groups = state.groups.map((group, i) => ({
                    ...group,
                    sids: i === index ? [...group.sids.filter(id => id !== sid), sid] : group.sids.filter(id => id !== sid),
                })).filter(group => group.isMultiple || group.sids.length > 0)
            },
            removeSourceFromGroup: (index, sids, syncServer = true) => () => {
                if (syncServer) activity.groupWrites.push(...sids)
                state.groups[index].sids = state.groups[index].sids.filter(sid => !sids.includes(sid))
                state.groups.push(...sids.map(sid => ({ isMultiple: false, sids: [sid] })))
            },
            snapshotGroupChanges: () => new Map(
                Array.from(activity.versions, ([sid, version]) => [sid, { version, pending: activity.pending.has(sid) }])
            ),
            canApplyServerGroup: (sid, snapshot) => {
                const initial = snapshot.get(sid)
                return !initial?.pending && !activity.pending.has(sid) &&
                    (initial?.version || 0) === (activity.versions.get(sid) || 0)
            },
        },
        "./services/fever": {},
        "./services/feedbin": {},
        "./services/greader": { gReaderServiceHooks: hooks },
        "./services/miniflux": {},
        "./services/nextcloud": {},
    }
    const source = fs.readFileSync(path.join(__dirname, "..", "src", "scripts", "models", "service.ts"), "utf8")
    const compiled = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019 },
    }).outputText
    const module = { exports: {} }
    vm.runInNewContext(compiled, {
        exports: module.exports,
        require: name => {
            if (!(name in imports)) throw new Error(`Unexpected import: ${name}`)
            return imports[name]
        },
        window,
        console: { log() {}, warn() {} },
    })
    const dispatch = action => {
        if (typeof action === "function") return action(dispatch, () => state)
        activity.actions.push(action)
        if (action.type === "ADD") {
            state.sources[action.source.sid] = action.source
            state.groups.push({ isMultiple: false, sids: [action.source.sid] })
        }
        if (action.type === "SYNC_SERVICE" && action.status === 2) calls.failures++
        return action
    }
    return { run: (background = false) => dispatch(module.exports.syncWithService(background)), dispatch, service: module.exports, state, rows, calls, activity }
}

test("keeps local feeds and articles when the server has the same URL", async () => {
    const local = { sid: 1, url: "https://example.test/feed", name: "Local", serviceRef: null }
    const remote = { url: local.url, serviceRef: "feed/1" }
    const sync = createSync([local], [remote], new Map([["feed/1", "Remote group"]]))
    await sync.run()
    assert.equal(sync.rows.get(local.url).name, "Local")
    assert.equal(sync.rows.get(local.url).serviceRef, null)
    assert.equal(sync.state.sources[1], local)
    assert.deepEqual(sync.calls, { inserts: 0, deletes: 0, updates: 0, groups: 0, failures: 0 })
})

test("inserts a duplicated server URL only once", async () => {
    const remote = [
        { url: "https://example.test/feed", serviceRef: "feed/1" },
        { url: "https://example.test/feed", serviceRef: "feed/2" },
    ]
    const sync = createSync([], remote)
    await sync.run()
    assert.equal(sync.calls.inserts, 1)
    assert.equal(sync.calls.failures, 0)
    assert.equal(sync.rows.get(remote[0].url).serviceRef, "feed/1")
})

test("uses GReader deduplication and only publishes newly inserted items", async () => {
    const existing = { sid: 1, url: "https://example.test/feed", serviceRef: "feed/1" }
    const duplicate = { serviceRef: "42", notify: true }
    const inserted = { serviceRef: "43", notify: true }
    const callbacks = []
    const sync = createSync([existing], [existing], null, {
        fetchedItems: [duplicate, inserted],
        insertedItems: [inserted],
        onInserted: item => callbacks.push(item),
    })

    await sync.run(true)
    assert.equal(sync.calls.failures, 0)
    assert.equal(sync.activity.insertCalls[0].deduplicate, true)
    assert.deepEqual(sync.activity.actions.find(action => action.type === "FETCH_SUCCESS").items, [inserted])
    assert.deepEqual(sync.activity.notifications, [inserted])
    assert.deepEqual(callbacks, [inserted])
    assert.equal(sync.activity.attention, 1)
})

test("does not notify for an all-duplicate GReader batch", async () => {
    const existing = { sid: 1, url: "https://example.test/feed", serviceRef: "feed/1" }
    const callbacks = []
    const sync = createSync([existing], [existing], null, {
        fetchedItems: [{ serviceRef: "42", notify: true }],
        insertedItems: [],
        onInserted: item => callbacks.push(item),
    })

    await sync.run(true)
    assert.equal(sync.calls.failures, 0)
    assert.equal(sync.activity.insertCalls[0].deduplicate, true)
    assert.equal(sync.activity.actions.find(action => action.type === "FETCH_SUCCESS").items.length, 0)
    assert.equal(sync.activity.notifications.length, 0)
    assert.equal(callbacks.length, 0)
    assert.equal(sync.activity.attention, 0)
})

test("does not enable GReader deduplication for Inoreader", async () => {
    const existing = { sid: 1, url: "https://example.test/feed", serviceRef: "feed/1" }
    const sync = createSync([existing], [existing], null, {
        serviceType: 2,
        fetchedItems: [{ serviceRef: "42" }],
    })

    await sync.run()
    assert.equal(sync.calls.failures, 0)
    assert.equal(sync.activity.insertCalls[0].deduplicate, false)
})

test("retains the existing server reference when duplicate URLs are returned", async () => {
    const existing = { sid: 1, url: "https://example.test/feed", serviceRef: "feed/2" }
    const remote = [
        { url: existing.url, serviceRef: "feed/1" },
        { url: existing.url, serviceRef: "feed/2" },
    ]
    const sync = createSync([existing], remote)
    await sync.run()
    assert.equal(sync.rows.get(existing.url).serviceRef, "feed/2")
    assert.equal(sync.calls.inserts, 0)
    assert.equal(sync.calls.deletes, 0)
    assert.equal(sync.calls.failures, 0)
})

test("asks only when a GReader service is configured", async () => {
    const sync = createSync([], [])
    assert.equal(await sync.dispatch(sync.service.confirmServerSubscription()), true)
    assert.equal(sync.activity.prompts, 1)
    sync.state.service.type = 0
    assert.equal(await sync.dispatch(sync.service.confirmServerSubscription()), false)
    assert.equal(sync.activity.prompts, 1)
})

test("creates a server-managed source without fetching or replacing local content", async () => {
    const sync = createSync([], [])
    const sid = await sync.dispatch(sync.service.addServiceSource("https://example.test/feed"))
    assert.equal(sync.rows.get("https://example.test/feed").serviceRef, "feed/42")
    assert.equal(sync.state.sources[sid].name, "Server feed")
    assert.deepEqual(sync.activity.subscriptions, ["https://example.test/feed"])
})

test("does not send an existing local feed to the server", async () => {
    const local = { sid: 1, url: "https://example.test/feed", name: "Local", serviceRef: null }
    const sync = createSync([local], [])
    await assert.rejects(sync.dispatch(sync.service.addServiceSource(local.url)), /sources.exist/)
    assert.equal(sync.rows.get(local.url).name, "Local")
    assert.equal(sync.rows.get(local.url).serviceRef, null)
    assert.deepEqual(sync.activity.subscriptions, [])
    assert.equal(sync.activity.errors.length, 1)
})

test("keeps a new source local when server upload is declined", async () => {
    const sync = createSync([], [], undefined, { upload: false })
    const sid = await sync.dispatch(sync.service.addSourceWithPrompt("https://example.test/feed"))
    assert.equal(sid, 5)
    assert.deepEqual(sync.activity.localAdds, ["https://example.test/feed"])
    assert.deepEqual(sync.activity.subscriptions, [])
})

test("adds and synchronizes a new source when server upload is accepted", async () => {
    const url = "https://example.test/feed"
    const sync = createSync([], [{ url, serviceRef: "feed/42" }])
    const sid = await sync.dispatch(sync.service.addSourceWithPrompt(url))
    assert.equal(sync.rows.get(url).serviceRef, "feed/42")
    assert.equal(sync.state.sources[sid].serviceRef, "feed/42")
    assert.deepEqual(sync.activity.subscriptions, [url])
    assert.deepEqual(sync.activity.localAdds, [])
    assert.equal(sync.calls.failures, 0)
})

test("reports when a server subscription cannot be saved locally", async () => {
    const sync = createSync([], [], undefined, { failInsert: true })
    await assert.rejects(sync.dispatch(sync.service.addServiceSource("https://example.test/feed")), /sources.serverSavedLocallyFailed/)
    assert.deepEqual(sync.activity.subscriptions, ["https://example.test/feed"])
    assert.equal(sync.activity.errors.length, 1)
})

test("does not send a queued group change to a different server account", async () => {
    const sync = createSync([], [])
    const expected = { type: 1, endpoint: "https://first.example.test", username: "first" }
    sync.state.service = { type: 1, endpoint: "https://second.example.test", username: "second" }
    await assert.rejects(
        sync.dispatch(sync.service.updateServiceSourceGroup({ serviceRef: "feed/1" }, "News", null, expected)),
        /sources.serverServiceChanged/
    )
})

function groupFor(state, sid) {
    const group = state.groups.find(group => group.isMultiple && group.sids.includes(sid))
    return group ? group.name : null
}

test("applies server group moves without changing local feeds or echoing them to the server", async () => {
    const remote = { sid: 1, url: "https://example.test/remote", name: "Remote", serviceRef: "feed/1" }
    const local = { sid: 2, url: "https://example.test/local", name: "Local", serviceRef: null }
    const groups = [{ isMultiple: true, name: "Old", sids: [1, 2] }]
    const sync = createSync([remote, local], [remote], new Map([["feed/1", "New"]]), { groups })
    await sync.run()
    assert.equal(groupFor(sync.state, 1), "New")
    assert.equal(groupFor(sync.state, 2), "Old")
    assert.deepEqual(sync.activity.groupWrites, [])
})

test("removes a local group assignment when the server reports no category", async () => {
    const remote = { sid: 1, url: "https://example.test/feed", serviceRef: "feed/1" }
    const groups = [{ isMultiple: true, name: "Old", sids: [1] }]
    const sync = createSync([remote], [remote], new Map([["feed/1", null]]), { groups })
    await sync.run()
    assert.equal(groupFor(sync.state, 1), null)
    assert.deepEqual(sync.activity.groupWrites, [])
})

test("does not change groups when the server omitted category information", async () => {
    const remote = { sid: 1, url: "https://example.test/feed", serviceRef: "feed/1" }
    const groups = [{ isMultiple: true, name: "Old", sids: [1] }]
    const sync = createSync([remote], [remote], new Map(), { groups })
    await sync.run()
    assert.equal(groupFor(sync.state, 1), "Old")
    assert.equal(sync.calls.groups, 0)
})

test("does not overwrite a local group change made during the server request", async () => {
    const remote = { sid: 1, url: "https://example.test/feed", serviceRef: "feed/1" }
    const groups = [{ isMultiple: true, name: "Old", sids: [1] }]
    let finish
    const waitForSources = new Promise(resolve => { finish = resolve })
    const sync = createSync([remote], [remote], new Map([["feed/1", "Server"]]), { groups, waitForSources })
    const running = sync.run()
    await Promise.resolve()
    sync.state.groups = [{ isMultiple: true, name: "Local edit", sids: [1] }]
    sync.activity.versions.set(1, 1)
    finish()
    await running
    assert.equal(groupFor(sync.state, 1), "Local edit")
    assert.equal(sync.calls.groups, 0)
})

test("does not apply a server snapshot taken while a local group write was pending", async () => {
    const remote = { sid: 1, url: "https://example.test/feed", serviceRef: "feed/1" }
    const groups = [{ isMultiple: true, name: "Local edit", sids: [1] }]
    let finish
    const waitForSources = new Promise(resolve => { finish = resolve })
    const sync = createSync([remote], [remote], new Map([["feed/1", "Old server"]]), { groups, waitForSources })
    sync.activity.versions.set(1, 1)
    sync.activity.pending.add(1)
    const running = sync.run()
    await Promise.resolve()
    sync.activity.pending.delete(1)
    finish()
    await running
    assert.equal(groupFor(sync.state, 1), "Local edit")
})

test("does not remove a server feed added locally after the sync started", async () => {
    let finish
    const waitForSources = new Promise(resolve => { finish = resolve })
    const sync = createSync([], [], new Map(), { waitForSources })
    const running = sync.run()
    await Promise.resolve()
    const added = { sid: 1, url: "https://example.test/new", serviceRef: "feed/new" }
    sync.state.sources[1] = added
    sync.rows.set(added.url, added)
    finish()
    await running
    assert.equal(sync.state.sources[1], added)
    assert.equal(sync.calls.deletes, 0)
})

test("ignores an older server group response that arrives after a newer sync", async () => {
    const remote = { sid: 1, url: "https://example.test/feed", serviceRef: "feed/1" }
    let finish
    const wait = new Promise(resolve => { finish = resolve })
    const sync = createSync([remote], [remote], undefined, {
        groups: [{ isMultiple: true, name: "Original", sids: [1] }],
        sourceResponses: [
            { sources: [remote], groups: new Map([["feed/1", "Old"]]), wait },
            { sources: [remote], groups: new Map([["feed/1", "New"]]) },
        ],
    })
    const older = sync.run()
    await Promise.resolve()
    await sync.run()
    finish()
    await older
    assert.equal(groupFor(sync.state, 1), "New")
    assert.deepEqual(sync.activity.groupWrites, [])
})
