import intl from "react-intl-universal"
import type { MyParserItem } from "../utils"
import { getMediaRssDescription, getMediaRssThumbnail } from "../media-rss"
import { ItemRow } from "../../bridges/db"
import {
    domParser,
    htmlDecode,
    ActionStatus,
    AppThunk,
    platformCtrl,
} from "../utils"
import { RSSSource, updateSource, updateUnreadCounts } from "./source"
import { FeedActionTypes, INIT_FEED, LOAD_MORE, dismissItems } from "./feed"
import {
    pushNotification,
    setupAutoFetch,
    SettingsActionTypes,
    FREE_MEMORY,
} from "./app"
import {
    getServiceHooks,
    syncWithService,
    ServiceActionTypes,
    SYNC_LOCAL_ITEMS,
} from "./service"

export class RSSItem {
    _id: number
    source: number
    title: string
    link: string
    date: Date
    fetchedDate: Date
    thumb?: string
    content: string
    snippet: string
    creator?: string
    hasRead: boolean
    starred: boolean
    hidden: boolean
    notify: boolean
    serviceRef?: string

    constructor(item: MyParserItem, source: RSSSource) {
        for (let field of ["title", "link", "creator"]) {
            const content = item[field]
            if (content && typeof content !== "string") delete item[field]
        }
        this.source = source.sid
        this.title = item.title || intl.get("article.untitled")
        this.link = resolveFeedItemLink(item, source)
        this.fetchedDate = new Date()
        this.date = new Date(item.isoDate ?? item.pubDate ?? this.fetchedDate)
        this.creator = item.creator
        this.hasRead = false
        this.starred = false
        this.hidden = false
        this.notify = false
    }

    static parseContent(item: RSSItem, parsed: MyParserItem) {
        for (let field of ["thumb", "content", "fullContent"]) {
            const content = parsed[field]
            if (content && typeof content !== "string") delete parsed[field]
        }
        const description = getMediaRssDescription(parsed)
        const mediaThumbnail = getMediaRssThumbnail(parsed)
        if (parsed.fullContent) {
            item.content = parsed.fullContent
            item.snippet = htmlDecode(parsed.fullContent)
        } else {
            item.content = parsed.content || ""
            item.snippet = htmlDecode(parsed.contentSnippet || "")
        }
        if (!item.content && typeof description === "string") {
            const text = document.createElement("div")
            text.textContent = description
            item.content = text.innerHTML.replace(/\r?\n/g, "<br>")
            item.snippet = description
        }
        if (parsed.thumb) {
            item.thumb = parsed.thumb
        } else if (parsed.image?.$?.url) {
            item.thumb = parsed.image.$.url
        } else if (parsed.image && typeof parsed.image === "string") {
            item.thumb = parsed.image
        } else if (mediaThumbnail) {
            item.thumb = mediaThumbnail
        } else if (parsed.mediaContent) {
            let images = parsed.mediaContent.filter(
                c => c.$ && c.$.medium === "image" && c.$.url
            )
            if (images.length > 0) item.thumb = images[0].$.url
        }
        if (!item.thumb) {
            let dom = domParser.parseFromString(item.content, "text/html")
            let baseEl = dom.createElement("base")
            baseEl.setAttribute(
                "href",
                item.link.split("/").slice(0, 3).join("/")
            )
            dom.head.append(baseEl)
            let img = dom.querySelector("img")
            if (img && img.src) item.thumb = img.src
        }
        if (
            item.thumb &&
            !item.thumb.startsWith("https://") &&
            !item.thumb.startsWith("http://")
        ) {
            delete item.thumb
        }
    }
}

function resolveFeedItemLink(item: MyParserItem, source: RSSSource): string {
    if (!item.link) return ""

    let parsedItemUrl: URL
    let parsedSourceUrl: URL
    try {
        parsedItemUrl = new URL(item.link)
        parsedSourceUrl = new URL(source.url)
    } catch {
        return item.link
    }

    const isFollowItFeed = parsedSourceUrl.hostname === "follow.it"
    const isFollowItTrackingLink = parsedItemUrl.hostname === "api.follow.it"
    if (!isFollowItFeed || !isFollowItTrackingLink) return item.link

    for (let field of ["content", "fullContent"]) {
        const html = item[field]
        if (!html || typeof html !== "string") continue

        const dom = domParser.parseFromString(html, "text/html")
        const links = dom.querySelectorAll("a[href]")
        for (let anchor of links) {
            const href = anchor.getAttribute("href")
            if (!href) continue

            try {
                const candidate = new URL(href, source.url)
                if (
                    (candidate.protocol === "https:" ||
                        candidate.protocol === "http:") &&
                    candidate.hostname !== "follow.it" &&
                    candidate.hostname !== "api.follow.it"
                ) {
                    return candidate.toString()
                }
            } catch {
                continue
            }
        }
    }

    return item.link
}

export type ItemState = {
    [_id: number]: RSSItem
}

export const FETCH_ITEMS = "FETCH_ITEMS"
export const MARK_READ = "MARK_READ"
export const MARK_ALL_READ = "MARK_ALL_READ"
export const MARK_UNREAD = "MARK_UNREAD"
export const TOGGLE_STARRED = "TOGGLE_STARRED"
export const TOGGLE_HIDDEN = "TOGGLE_HIDDEN"

interface FetchItemsAction {
    type: typeof FETCH_ITEMS
    status: ActionStatus
    fetchCount?: number
    items?: RSSItem[]
    itemState?: ItemState
    errSource?: RSSSource
    err?
}

interface MarkReadAction {
    type: typeof MARK_READ
    item: RSSItem
}

interface MarkAllReadAction {
    type: typeof MARK_ALL_READ
    sids: number[]
    time?: number
    before?: boolean
}

interface MarkUnreadAction {
    type: typeof MARK_UNREAD
    item: RSSItem
}

interface ToggleStarredAction {
    type: typeof TOGGLE_STARRED
    item: RSSItem
}

interface ToggleHiddenAction {
    type: typeof TOGGLE_HIDDEN
    item: RSSItem
}

export type ItemActionTypes =
    | FetchItemsAction
    | MarkReadAction
    | MarkAllReadAction
    | MarkUnreadAction
    | ToggleStarredAction
    | ToggleHiddenAction

export function fetchItemsRequest(fetchCount = 0): ItemActionTypes {
    return {
        type: FETCH_ITEMS,
        status: ActionStatus.Request,
        fetchCount: fetchCount,
    }
}

export function fetchItemsSuccess(
    items: RSSItem[],
    itemState: ItemState
): ItemActionTypes {
    return {
        type: FETCH_ITEMS,
        status: ActionStatus.Success,
        items: items,
        itemState: itemState,
    }
}

export function fetchItemsFailure(source: RSSSource, err): ItemActionTypes {
    return {
        type: FETCH_ITEMS,
        status: ActionStatus.Failure,
        errSource: source,
        err: err,
    }
}

export function fetchItemsIntermediate(): ItemActionTypes {
    return {
        type: FETCH_ITEMS,
        status: ActionStatus.Intermediate,
    }
}

// Helper function to convert RSSItem to SQLite ItemRow
function itemToRow(item: RSSItem): Omit<ItemRow, "_id"> {
    return {
        source: item.source,
        title: item.title,
        link: item.link,
        date: item.date.toISOString(),
        fetchedDate: item.fetchedDate.toISOString(),
        thumb: item.thumb ?? null,
        content: item.content,
        snippet: item.snippet,
        creator: item.creator ?? null,
        hasRead: item.hasRead ? 1 : 0,
        starred: item.starred ? 1 : 0,
        hidden: item.hidden ? 1 : 0,
        notify: item.notify ? 1 : 0,
        serviceRef: item.serviceRef ?? null
    }
}

// Helper function to convert SQLite ItemRow to RSSItem
function rowToItem(row: ItemRow): RSSItem {
    return {
        _id: row._id,
        source: row.source,
        title: row.title,
        link: row.link,
        date: new Date(row.date),
        fetchedDate: new Date(row.fetchedDate),
        thumb: row.thumb ?? undefined,
        content: row.content,
        snippet: row.snippet,
        creator: row.creator ?? undefined,
        hasRead: row.hasRead === 1,
        starred: row.starred === 1,
        hidden: row.hidden === 1,
        notify: row.notify === 1,
        serviceRef: row.serviceRef ?? undefined
    } as RSSItem
}

export async function insertItems(items: RSSItem[]): Promise<RSSItem[]> {
    console.log(`[insertItems] Attempting to insert ${items.length} items`)
    if (items.length > 0) {
        console.log(`[insertItems] First item: "${items[0].title?.substring(0, 50)}..." (date=${items[0].date?.toISOString()})`)
    }
    if (items.length === 0) return []
    
    // Filter out items whose source no longer exists in the database
    // This prevents FOREIGN KEY constraint failures when a feed is deleted
    // while items are still being fetched for it
    const existingSids = await window.db.sources.getAllSids()
    const existingSidsSet = new Set(existingSids)
    const validItems = items.filter(item => {
        if (!existingSidsSet.has(item.source)) {
            console.warn(`[insertItems] Skipping item - source ${item.source} no longer exists: "${item.title?.substring(0, 50)}..."`)
            return false
        }
        return true
    })
    
    if (validItems.length === 0) {
        console.log(`[insertItems] No valid items to insert (all sources deleted)`)
        return []
    }
    
    if (validItems.length !== items.length) {
        console.log(`[insertItems] Filtered ${items.length - validItems.length} items with deleted sources`)
    }
    
    validItems.sort((a, b) => a.date.getTime() - b.date.getTime())
    
    // Use SQLite for insert via window.db bridge
    const rows = validItems.map(itemToRow)
    const insertedIds = await window.db.items.insertMany(rows)
    
    // Update items with their new IDs
    const inserted = validItems.map((item, index) => ({
        ...item,
        _id: insertedIds[index]
    }))
    
    console.log(`[insertItems] Successfully inserted ${inserted.length} items`)
    return inserted
}

export function fetchItems(
    background = false,
    sids: number[] = null,
    startupSync = false
): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        let promises = new Array<Promise<RSSItem[]>>()
        const initState = getState()
        if (!initState.app.fetchingItems && !initState.app.syncing) {
            if (
                sids === null ||
                sids.filter(
                    sid => initState.sources[sid].serviceRef !== undefined
                ).length > 0
            )
                await dispatch(syncWithService(background, startupSync))
            let timenow = new Date().getTime()
            const sourcesState = getState().sources
            
            let sources =
                sids === null
                    ? Object.values(sourcesState).filter(s => {
                          let last = s.lastFetched ? s.lastFetched.getTime() : 0
                          return (
                              !s.serviceRef &&
                              (last > timenow ||
                                  last + (s.fetchFrequency || 0) * 60000 <=
                                      timenow)
                          )
                      })
                    : sids
                          .map(sid => sourcesState[sid])
                          .filter(s => !s.serviceRef)
            
            for (let source of sources) {
                // Create main promise for fetchItems
                let fetchPromise = RSSSource.fetchItems(source)
                
                // On success: update lastFetched
                // On error: do nothing (handled later via Promise.allSettled)
                fetchPromise.then(
                    () => dispatch(updateSource({ ...source, lastFetched: new Date() })),
                    () => { /* Error handled via Promise.allSettled */ }
                )
                
                // Immer: Intermediate dispatch
                fetchPromise.finally(() => dispatch(fetchItemsIntermediate()))
                
                promises.push(fetchPromise)
            }
            dispatch(fetchItemsRequest(promises.length))
            const results = await Promise.allSettled(promises)
            let items = new Array<RSSItem>()
            let fetchedCount = 0
            let duplicateCount = 0
            results.map((r, i) => {
                if (r.status === "fulfilled") {
                    fetchedCount += r.value.length
                    items.push(...r.value)
                }
                else {
                    // Log with source info for better diagnosis
                    const source = sources[i]
                    const errorMsg = r.reason instanceof Error ? r.reason.message : String(r.reason)
                    console.error(`[fetchItems] Error fetching "${source.name}" (${source.url}): ${errorMsg}`)
                    dispatch(fetchItemsFailure(sources[i], r.reason))
                }
            })
            
            try {
                const inserted = await insertItems(items)
                dispatch(
                    fetchItemsSuccess(
                        inserted.reverse(),
                        getState().items
                    )
                )
                
                // Notify pool that article indices may have changed
                // Only if new items were actually inserted (which changes list order)
                if (inserted.length > 0) {
                    window.contentViewPool?.onFeedRefreshed()
                }
                
                if (background) {
                    for (let item of inserted) {
                        if (item.notify) {
                            dispatch(pushNotification(item))
                        }
                    }
                    if (inserted.length > 0) {
                        window.utils.requestAttention()
                    }
                } else {
                    dispatch(dismissItems())
                }
                dispatch(setupAutoFetch())
            } catch (err) {
                dispatch(fetchItemsSuccess([], getState().items))
                window.utils.showErrorBox(
                    "A database error has occurred.",
                    String(err)
                )
                console.log(err)
                throw err
            }
        }
    }
}

const markReadDone = (item: RSSItem): ItemActionTypes => ({
    type: MARK_READ,
    item: item,
})

const markUnreadDone = (item: RSSItem): ItemActionTypes => ({
    type: MARK_UNREAD,
    item: item,
})

export function markRead(item: RSSItem): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        item = getState().items[item._id]
        if (!item.hasRead) {
            // Use SQLite for update via window.db bridge
            await window.db.items.markRead(item._id, true)
            dispatch(markReadDone(item))
            if (item.serviceRef) {
                dispatch(dispatch(getServiceHooks()).markRead?.(item))
            }
            await dispatch(updateUnreadCounts())
        }
    }
}

export function markAllRead(
    sids: number[] = null,
    date: Date = null,
    before = true
): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        let state = getState()
        if (sids === null) {
            let feed = state.feeds[state.page.feedId]
            sids = feed.sids
        }
        const action = dispatch(getServiceHooks()).markAllRead?.(
            sids,
            date,
            before
        )
        if (action) await dispatch(action)
        
        // Use SQLite for mark all read via window.db bridge
        // Note: SQLite markAllRead currently only supports beforeDate, not afterDate
        // For now, we handle both cases
        if (date && !before) {
            // "Mark all after" - need to handle differently
            // Query items after date and mark each one
            const items = await window.db.items.query({
                sourceIds: sids,
                unreadOnly: true
            })
            for (const row of items) {
                if (new Date(row.date) >= date) {
                    await window.db.items.markRead(row._id, true)
                }
            }
        } else {
            // "Mark all" or "Mark all before"
            await window.db.items.markAllRead(sids, date?.toISOString())
        }
        
        if (date) {
            dispatch({
                type: MARK_ALL_READ,
                sids: sids,
                time: date.getTime(),
                before: before,
            })
        } else {
            dispatch({
                type: MARK_ALL_READ,
                sids: sids,
            })
        }
        await dispatch(updateUnreadCounts())
    }
}

export function markUnread(item: RSSItem): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        item = getState().items[item._id]
        if (item.hasRead) {
            // Use SQLite for update via window.db bridge
            await window.db.items.markRead(item._id, false)
            dispatch(markUnreadDone(item))
            if (item.serviceRef) {
                dispatch(dispatch(getServiceHooks()).markUnread?.(item))
            }
            await dispatch(updateUnreadCounts())
        }
    }
}

const toggleStarredDone = (item: RSSItem): ItemActionTypes => ({
    type: TOGGLE_STARRED,
    item: item,
})

export function toggleStarred(item: RSSItem): AppThunk {
    return dispatch => {
        // Use SQLite for update via window.db bridge
        window.db.items.toggleStarred(item._id)
        dispatch(toggleStarredDone(item))
        if (item.serviceRef) {
            const hooks = dispatch(getServiceHooks())
            if (item.starred) dispatch(hooks.unstar?.(item))
            else dispatch(hooks.star?.(item))
        }
    }
}

const toggleHiddenDone = (item: RSSItem): ItemActionTypes => ({
    type: TOGGLE_HIDDEN,
    item: item,
})

export function toggleHidden(item: RSSItem): AppThunk {
    return dispatch => {
        // Use SQLite for update via window.db bridge
        window.db.items.toggleHidden(item._id)
        dispatch(toggleHiddenDone(item))
        // Notify pool that article indices may have changed (item hidden/shown)
        window.contentViewPool?.onFeedRefreshed()
    }
}

export function itemShortcuts(item: RSSItem, e: KeyboardEvent): AppThunk {
    return dispatch => {
        if (e.metaKey) return
        switch (e.key) {
            case "m":
            case "M":
                if (item.hasRead) dispatch(markUnread(item))
                else dispatch(markRead(item))
                break
            case "b":
            case "B":
                if (!item.hasRead) dispatch(markRead(item))
                window.utils.openExternal(item.link, platformCtrl(e))
                break
            case "s":
            case "S":
                dispatch(toggleStarred(item))
                break
            case "h":
            case "H":
                if (!item.hasRead && !item.hidden) dispatch(markRead(item))
                dispatch(toggleHidden(item))
                break
        }
    }
}

export function applyItemReduction(item: RSSItem, type: string) {
    let nextItem = { ...item }
    switch (type) {
        case MARK_READ:
        case MARK_UNREAD: {
            nextItem.hasRead = type === MARK_READ
            break
        }
        case TOGGLE_STARRED: {
            nextItem.starred = !item.starred
            break
        }
        case TOGGLE_HIDDEN: {
            nextItem.hidden = !item.hidden
            break
        }
    }
    return nextItem
}

export function itemReducer(
    state: ItemState = {},
    action:
        | ItemActionTypes
        | FeedActionTypes
        | ServiceActionTypes
        | SettingsActionTypes
): ItemState {
    switch (action.type) {
        case FETCH_ITEMS:
            switch (action.status) {
                case ActionStatus.Success: {
                    let newMap = {}
                    for (let i of action.items) {
                        newMap[i._id] = i
                    }
                    return { ...newMap, ...state }
                }
                default:
                    return state
            }
        case MARK_UNREAD:
        case MARK_READ:
        case TOGGLE_STARRED:
        case TOGGLE_HIDDEN: {
            return {
                ...state,
                [action.item._id]: applyItemReduction(
                    state[action.item._id],
                    action.type
                ),
            }
        }
        case MARK_ALL_READ: {
            let nextState = { ...state }
            let sids = new Set(action.sids)
            for (let item of Object.values(state)) {
                if (sids.has(item.source) && !item.hasRead) {
                    if (
                        !action.time ||
                        (action.before
                            ? item.date.getTime() <= action.time
                            : item.date.getTime() >= action.time)
                    ) {
                        nextState[item._id] = {
                            ...item,
                            hasRead: true,
                        }
                    }
                }
            }
            return nextState
        }
        case LOAD_MORE:
        case INIT_FEED: {
            switch (action.status) {
                case ActionStatus.Success: {
                    let nextState = { ...state }
                    for (let i of action.items) {
                        nextState[i._id] = i
                    }
                    return nextState
                }
                default:
                    return state
            }
        }
        case SYNC_LOCAL_ITEMS: {
            let nextState = { ...state }
            for (let item of Object.values(state)) {
                if (item.hasOwnProperty("serviceRef")) {
                    const nextItem = { ...item }
                    nextItem.hasRead = !action.unreadIds.has(item.serviceRef)
                    nextItem.starred = action.starredIds.has(item.serviceRef)
                    nextState[item._id] = nextItem
                }
            }
            return nextState
        }
        case FREE_MEMORY: {
            const nextState: ItemState = {}
            for (let item of Object.values(state)) {
                if (action.iids.has(item._id)) nextState[item._id] = item
            }
            return nextState
        }
        default:
            return state
    }
}
