const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const test = require("node:test")
const vm = require("node:vm")
const ts = require("typescript")

function createNavigation(ids = [1, 2, 3], options = {}) {
    let time = 10000
    const errors = []
    const items = Object.fromEntries([1, 2, 3, 4].map(id => [
        id, { _id: id, date: 100 - id, source: 1 },
    ]))
    const state = {
        page: { itemId: options.itemId ?? ids[0], feedId: "feed", itemFromFeed: true, filter: {} },
        app: { menuKey: "menu" },
        feeds: { feed: { iids: [...ids], loaded: true, loading: false, allLoaded: options.allLoaded ?? true } },
        items,
        sources: { 1: {} },
    }
    const actions = []
    const imports = {
        "./feed": {
            ALL: "all", SOURCE: "source",
            loadMore: feed => (dispatch, getState) => options.loadMore(feed, dispatch, getState),
        },
        "../utils": {},
        "./item": { markRead: item => ({ type: "MARK_READ", item }) },
        "./source": {},
        "./app": { hideMenu: () => ({ type: "HIDE_MENU" }) },
        "../../schema-types": {},
    }
    const source = fs.readFileSync(path.join(__dirname, "..", "src", "scripts", "models", "page.ts"), "utf8")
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
        console: { log() {}, error: (...args) => errors.push(args) },
        Date: { now: () => time },
    })
    const dispatch = action => {
        if (typeof action === "function") return action(dispatch, () => state)
        actions.push(action)
        if (action.type === "SHOW_ITEM") state.page.itemId = action.item._id
        if (action.type === "DISMISS_ITEM") state.page.itemId = null
        return action
    }
    return {
        state, actions, errors, dispatch,
        navigate: offset => dispatch(module.exports.showOffsetItem(offset)),
        advance: ms => { time += ms },
    }
}

test("navigation stops at both ends and can immediately reverse", () => {
    const nav = createNavigation()
    nav.navigate(-1)
    assert.equal(nav.state.page.itemId, 1)
    nav.navigate(1)
    assert.equal(nav.state.page.itemId, 2)
    nav.advance(201)
    nav.navigate(1)
    assert.equal(nav.state.page.itemId, 3)
    nav.advance(201)
    nav.navigate(1)
    assert.equal(nav.state.page.itemId, 3)
    nav.navigate(-1)
    assert.equal(nav.state.page.itemId, 2)
    assert.equal(nav.actions.some(action => action.type === "DISMISS_ITEM"), false)
})

test("a single article remains selected at either boundary", () => {
    const nav = createNavigation([1])
    nav.navigate(-1)
    nav.navigate(1)
    assert.equal(nav.state.page.itemId, 1)
    assert.equal(nav.actions.length, 0)
})

test("navigation continues immediately after fetching more articles", async () => {
    const nav = createNavigation([1], {
        allLoaded: false,
        loadMore: (feed, dispatch, getState) => {
            getState().feeds.feed = { ...feed, iids: [1, 2], allLoaded: true }
            return Promise.resolve()
        },
    })
    await nav.navigate(1)
    assert.equal(nav.state.page.itemId, 2)
    nav.navigate(-1)
    assert.equal(nav.state.page.itemId, 2)
    nav.advance(201)
    nav.navigate(-1)
    assert.equal(nav.state.page.itemId, 1)
})

test("an empty final page preserves the current article", async () => {
    let calls = 0
    const nav = createNavigation([1], {
        allLoaded: false,
        loadMore: (feed, dispatch, getState) => {
            calls++
            getState().feeds.feed = { ...feed, allLoaded: true }
            return Promise.resolve()
        },
    })
    await nav.navigate(1)
    assert.equal(calls, 1)
    assert.equal(nav.state.page.itemId, 1)
    assert.equal(nav.actions.length, 0)
})

test("a failed load does not repeatedly request the same page", async () => {
    let calls = 0
    const nav = createNavigation([1], {
        allLoaded: false,
        loadMore: () => { calls++; return Promise.resolve() },
    })
    await nav.navigate(1)
    assert.equal(calls, 1)
    assert.equal(nav.state.page.itemId, 1)
})

test("an already loading feed does not dismiss the current article", () => {
    const nav = createNavigation([1], { allLoaded: false })
    nav.state.feeds.feed.loading = true
    nav.navigate(1)
    assert.equal(nav.state.page.itemId, 1)
    assert.equal(nav.actions.length, 0)
})

test("navigation does not override a selection changed during pagination", async () => {
    let finish
    const nav = createNavigation([1], {
        allLoaded: false,
        loadMore: () => new Promise(resolve => { finish = resolve }),
    })
    const pending = nav.navigate(1)
    nav.state.feeds.feed.iids = [1, 2, 3]
    nav.state.page.itemId = 3
    finish()
    await pending
    assert.equal(nav.state.page.itemId, 3)
    assert.equal(nav.actions.length, 0)
})

test("navigation does not continue after a filter or list change during pagination", async () => {
    for (const change of [
        state => { state.page.filter = {} },
        state => { state.app.menuKey = "other-menu" },
    ]) {
        let finish
        const nav = createNavigation([1], {
            allLoaded: false,
            loadMore: () => new Promise(resolve => { finish = resolve }),
        })
        const pending = nav.navigate(1)
        nav.state.feeds.feed.iids = [1, 2]
        change(nav.state)
        finish()
        await pending
        assert.equal(nav.state.page.itemId, 1)
        assert.equal(nav.actions.length, 0)
    }
})

test("a rejected pagination request is reported without dismissing the article", async () => {
    const nav = createNavigation([1], {
        allLoaded: false,
        loadMore: () => Promise.reject(new Error("load failed")),
    })
    await nav.navigate(1)
    assert.equal(nav.state.page.itemId, 1)
    assert.equal(nav.errors.length, 1)
})

test("navigation retains the date fallback for an article removed by a filter", () => {
    const nav = createNavigation([1, 3], { itemId: 2 })
    nav.navigate(1)
    assert.equal(nav.state.page.itemId, 3)
})
