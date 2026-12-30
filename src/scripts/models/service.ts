import intl from "react-intl-universal"
import { SourceRow } from "../../bridges/db"
import { SyncService, ServiceConfigs } from "../../schema-types"
import { AppThunk, ActionStatus } from "../utils"
import { RSSItem, insertItems, fetchItemsSuccess } from "./item"
import { exitSettings, saveSettings, pushNotification } from "./app"
import {
    deleteSource,
    updateUnreadCounts,
    RSSSource,
    insertSource,
    addSourceSuccess,
    addSourceRequest,
    addSourceFailure,
    addSource,
    SourceOpenTarget,
    updateSource,
    updateFavicon,
} from "./source"
import {
    createSourceGroup,
    addSourceToGroup,
    removeSourceFromGroup,
    snapshotGroupChanges,
    canApplyServerGroup,
} from "./group"

import { feverServiceHooks } from "./services/fever"
import { feedbinServiceHooks } from "./services/feedbin"
import { gReaderServiceHooks, GReaderConfigs } from "./services/greader"
import { minifluxServiceHooks } from "./services/miniflux"
import { nextcloudServiceHooks } from "./services/nextcloud"

export interface ServiceHooks {
    authenticate?: (configs: ServiceConfigs) => Promise<boolean>
    reauthenticate?: (configs: ServiceConfigs) => Promise<ServiceConfigs>
    updateSources?: () => AppThunk<Promise<[RSSSource[], Map<string, string | null>]>>
    fetchItems?: () => AppThunk<Promise<[RSSItem[], ServiceConfigs]>>
    syncItems?: () => AppThunk<Promise<[Set<string>, Set<string>]>>
    markRead?: (item: RSSItem) => AppThunk
    markUnread?: (item: RSSItem) => AppThunk
    markAllRead?: (
        sids?: number[],
        date?: Date,
        before?: boolean
    ) => AppThunk<Promise<void>>
    star?: (item: RSSItem) => AppThunk
    unstar?: (item: RSSItem) => AppThunk
    subscribeSource?: (url: string) => AppThunk<Promise<RSSSource>>
    setSourceGroup?: (serviceRef: string, group: string | null, previous: string | null) => AppThunk<Promise<void>>
}

export function getServiceHooksFromType(type: SyncService): ServiceHooks {
    switch (type) {
        case SyncService.Fever:
            return feverServiceHooks
        case SyncService.Feedbin:
            return feedbinServiceHooks
        case SyncService.GReader:
        case SyncService.Inoreader:
            return gReaderServiceHooks
        case SyncService.Miniflux:
            return minifluxServiceHooks
        case SyncService.Nextcloud:
            return nextcloudServiceHooks
        default:
            return {}
    }
}

export function getServiceHooks(): AppThunk<ServiceHooks> {
    return (_, getState) => {
        return getServiceHooksFromType(getState().service.type)
    }
}

export function syncWithService(background = false, startupSync = false): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        const hooks = dispatch(getServiceHooks())
        if (hooks.updateSources && hooks.fetchItems && hooks.syncItems) {
            try {
                dispatch({
                    type: SYNC_SERVICE,
                    status: ActionStatus.Request,
                })
                if (hooks.reauthenticate) await dispatch(reauthenticate(hooks))
                await dispatch(updateSources(hooks.updateSources, startupSync))
                await dispatch(syncItems(hooks.syncItems))
                await dispatch(fetchItems(hooks.fetchItems, background))
                dispatch({
                    type: SYNC_SERVICE,
                    status: ActionStatus.Success,
                })
            } catch (err) {
                console.log(err)
                dispatch({
                    type: SYNC_SERVICE,
                    status: ActionStatus.Failure,
                    err: err,
                })
            } finally {
                if (getState().app.settings.saving) dispatch(saveSettings())
                if (startupSync && getState().app.settings.autoOpenedOnStartup) {
                    await dispatch(exitSettings(true))
                }
            }
        }
    }
}

function reauthenticate(hooks: ServiceHooks): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        let configs = getState().service
        if (!(await hooks.authenticate(configs))) {
            configs = await hooks.reauthenticate(configs)
            dispatch(saveServiceConfigs(configs))
        }
    }
}

export function confirmServerSubscription(importing = false): AppThunk<Promise<boolean>> {
    return async (_, getState) => {
        if (getState().service.type !== SyncService.GReader) return false
        return window.utils.showMessageBox(
            intl.get("sources.serverSubscribeTitle"),
            intl.get(importing ? "sources.serverImportPrompt" : "sources.serverSubscribePrompt"),
            intl.get("sources.serverSubscribeYes"),
            intl.get("sources.serverSubscribeNo"),
            true,
            "question"
        )
    }
}

export function addServiceSource(
    url: string,
    name: string = null,
    batch = false,
    openTarget: SourceOpenTarget = null,
    defaultZoom = 0,
    mobileMode = false,
    persistCookies = false
): AppThunk<Promise<number>> {
    return async (dispatch, getState) => {
        dispatch(addSourceRequest(batch))
        let serverSubscriptionCreated = false
        try {
            if (!getState().app.sourceInit) throw new Error("Sources not initialized.")
            if (await window.db.sources.getByUrl(url)) throw new Error(intl.get("sources.exist"))
            const hooks = dispatch(getServiceHooks())
            if (!hooks.subscribeSource || getState().service.type !== SyncService.GReader) {
                throw new Error(intl.get("service.failure"))
            }
            if (hooks.reauthenticate) await dispatch(reauthenticate(hooks))
            const source = await dispatch(hooks.subscribeSource(url))
            serverSubscriptionCreated = true
            if (source.url !== url && await window.db.sources.getByUrl(source.url)) {
                throw new Error(intl.get("sources.exist"))
            }
            source.name = name || source.name || intl.get("sources.untitled")
            source.openTarget = openTarget ?? SourceOpenTarget.Local
            source.defaultZoom = defaultZoom
            source.mobileMode = mobileMode
            source.persistCookies = persistCookies
            const inserted = await dispatch(insertSource(source))
            inserted.unreadCount = 0
            dispatch(addSourceSuccess(inserted, batch))
            window.settings.saveGroups(getState().groups)
            dispatch(updateFavicon([inserted.sid])).catch(error => {
                console.error("[service] Could not update source icon:", error)
            })
            return inserted.sid
        } catch (error) {
            const reported = serverSubscriptionCreated
                ? new Error(`${intl.get("sources.serverSavedLocallyFailed")}\n${String(error)}`)
                : error
            dispatch(addSourceFailure(reported, batch))
            if (!batch) {
                window.utils.showErrorBox(intl.get("sources.errorAdd"), String(reported), intl.get("context.copy"))
            }
            throw reported
        }
    }
}

export function addSourceWithPrompt(url: string, name: string = null): AppThunk<Promise<number>> {
    return async dispatch => {
        let upload: boolean
        try {
            upload = await dispatch(confirmServerSubscription())
        } catch (error) {
            window.utils.showErrorBox(intl.get("sources.errorAdd"), String(error), intl.get("context.copy"))
            throw error
        }
        if (!upload) return dispatch(addSource(url, name))
        const sid = await dispatch(addServiceSource(url, name))
        await dispatch(syncWithService())
        return sid
    }
}

export function updateServiceSourceGroup(
    source: RSSSource,
    group: string | null,
    previous: string | null,
    expectedService: ServiceConfigs
): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        const current = getState().service as GReaderConfigs
        const expected = expectedService as GReaderConfigs
        if (current.type !== SyncService.GReader || current.endpoint !== expected.endpoint || current.username !== expected.username) {
            throw new Error(intl.get("sources.serverServiceChanged"))
        }
        if (!source.serviceRef || source.serviceRef === "p2p-shared") throw new Error(intl.get("service.failure"))
        const hooks = dispatch(getServiceHooks())
        if (!hooks.setSourceGroup) throw new Error(intl.get("service.failure"))
        if (hooks.reauthenticate) await dispatch(reauthenticate(hooks))
        await dispatch(hooks.setSourceGroup(source.serviceRef, group, previous))
    }
}

let latestGReaderSourcesRequest = 0

function updateSources(
    hook: ServiceHooks["updateSources"],
    startupSync: boolean
): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        const initialState = getState()
        const initialService = { ...initialState.service } as GReaderConfigs
        const requestId = initialService.type === SyncService.GReader
            ? ++latestGReaderSourcesRequest
            : null
        const initialSources = new Map<string, number>()
        for (const source of Object.values(initialState.sources)) {
            if (source.serviceRef) initialSources.set(source.serviceRef, source.sid)
        }
        const groupChanges = snapshotGroupChanges()
        const [sources, groupsMap] = await dispatch(hook())
        if (initialService.type === SyncService.GReader) {
            const currentService = getState().service as GReaderConfigs
            if (currentService.type !== initialService.type ||
                currentService.endpoint !== initialService.endpoint ||
                currentService.username !== initialService.username) {
                throw new Error(intl.get("sources.serverServiceChanged"))
            }
            if (requestId !== latestGReaderSourcesRequest) return
        }
        const existing = new Map<string, RSSSource>()
        for (let source of Object.values(getState().sources)) {
            if (source.serviceRef) {
                existing.set(source.serviceRef, source)
            }
        }
        const forceSettings = () => {
            if (!getState().app.settings.saving) dispatch(saveSettings(startupSync))
        }
        const sourcesByUrl = new Map<string, RSSSource>()
        for (const source of sources) {
            const previous = sourcesByUrl.get(source.url)
            if (!previous) {
                sourcesByUrl.set(source.url, source)
            } else if (previous.serviceRef !== source.serviceRef) {
                console.warn(
                    `[service] Multiple subscriptions have the same URL; only one can be synchronized: ${source.url}`
                )
                if (existing.has(source.serviceRef)) {
                    sourcesByUrl.set(source.url, source)
                }
            }
        }
        const sourcesResults: RSSSource[] = []
        for (const s of sourcesByUrl.values()) {
            if (existing.has(s.serviceRef)) {
                const doc = existing.get(s.serviceRef)
                existing.delete(s.serviceRef)
                sourcesResults.push(doc)
            } else {
                // Use SQLite to check if source exists by URL
                const existingRow = await window.db.sources.getByUrl(s.url)
                if (!existingRow) {
                    // Create a new source
                    forceSettings()
                    const inserted = await dispatch(insertSource(s))
                    inserted.unreadCount = 0
                    dispatch(addSourceSuccess(inserted, true))
                    window.settings.saveGroups(getState().groups)
                    dispatch(updateFavicon([inserted.sid]))
                    sourcesResults.push(inserted)
                } else if (!existingRow.serviceRef) {
                    console.warn(
                        `[service] Keeping local feed instead of synchronizing the server subscription: ${s.url}`
                    )
                } else if (existingRow.serviceRef !== s.serviceRef) {
                    // Mark an existing source as remote and remove all items
                    // Convert row to RSSSource
                    const doc: RSSSource = {
                        sid: existingRow.sid,
                        url: existingRow.url,
                        iconurl: existingRow.iconurl ?? undefined,
                        name: existingRow.name,
                        openTarget: existingRow.openTarget,
                        defaultZoom: existingRow.defaultZoom,
                        lastFetched: new Date(existingRow.lastFetched),
                        serviceRef: s.serviceRef,
                        fetchFrequency: existingRow.fetchFrequency,
                        rules: existingRow.rules ? JSON.parse(existingRow.rules) : undefined,
                        textDir: existingRow.textDir,
                        hidden: existingRow.hidden === 1,
                        mobileMode: existingRow.mobileMode === 1,
                        persistCookies: existingRow.persistCookies === 1,
                        unreadCount: 0
                    } as RSSSource
                    forceSettings()
                    await dispatch(updateSource(doc))
                    // Delete items using SQLite
                    await window.db.items.deleteBySource(doc.sid)
                    existing.delete(existingRow.serviceRef)
                    sourcesResults.push(doc)
                } else {
                    // Convert existing row to RSSSource
                    sourcesResults.push({
                        sid: existingRow.sid,
                        url: existingRow.url,
                        iconurl: existingRow.iconurl ?? undefined,
                        name: existingRow.name,
                        openTarget: existingRow.openTarget,
                        defaultZoom: existingRow.defaultZoom,
                        lastFetched: new Date(existingRow.lastFetched),
                        serviceRef: existingRow.serviceRef ?? undefined,
                        fetchFrequency: existingRow.fetchFrequency,
                        rules: existingRow.rules ? JSON.parse(existingRow.rules) : undefined,
                        textDir: existingRow.textDir,
                        hidden: existingRow.hidden === 1,
                        mobileMode: existingRow.mobileMode === 1,
                        persistCookies: existingRow.persistCookies === 1,
                        unreadCount: 0
                    } as RSSSource)
                }
            }
        }
        for (let [_, source] of existing) {
            // Delete sources removed from the service side
            if (initialSources.get(source.serviceRef) !== source.sid ||
                !canApplyServerGroup(source.sid, groupChanges) ||
                getState().sources[source.sid]?.serviceRef !== source.serviceRef) continue
            forceSettings()
            await dispatch(deleteSource(source, true))
        }
        if (groupsMap) {
            for (let source of sourcesResults) {
                if (!groupsMap.has(source.serviceRef) || !canApplyServerGroup(source.sid, groupChanges)) continue
                const current = getState().sources[source.sid]
                if (!current || current.serviceRef !== source.serviceRef) continue
                const groups = getState().groups
                const index = groups.findIndex(g => g.isMultiple && g.sids.includes(source.sid))
                const oldGroup = index >= 0 ? groups[index].name : null
                const newGroup = groupsMap.get(source.serviceRef)
                if (oldGroup === newGroup) continue
                forceSettings()
                if (newGroup) {
                    const gid = dispatch(createSourceGroup(newGroup))
                    dispatch(addSourceToGroup(gid, source.sid, false))
                } else if (index >= 0) {
                    dispatch(removeSourceFromGroup(index, [source.sid], false))
                }
            }
            const configs = getState().service
            if (configs.importGroups) {
                forceSettings()
                delete configs.importGroups
                dispatch(saveServiceConfigs(configs))
            }
        }
    }
}

// UNTESTED: SQLite migration - requires cloud service API access to verify
// Converted from Lovefield to SQLite on 2024-12-15
// This function syncs local read/starred state with external services
function syncItems(hook: ServiceHooks["syncItems"]): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        const state = getState()
        const [unreadRefs, starredRefs] = await dispatch(hook())
        const unreadCopy = new Set(unreadRefs)
        const starredCopy = new Set(starredRefs)
        
        // Query items with serviceRef that are unread or starred using SQLite
        const items = await window.db.items.query({
            hasServiceRef: true
        })
        
        // Filter to only unread or starred items
        const relevantItems = items.filter(item => !item.hasRead || item.starred)
        
        const updates: Promise<void>[] = []
        
        for (let item of relevantItems) {
            const serviceRef = item.serviceRef
            if (!serviceRef) continue
            
            // If local item is unread but service says it's read, mark as read
            if (!item.hasRead && !unreadRefs.delete(serviceRef)) {
                updates.push(window.db.items.markReadByServiceRef(serviceRef))
            }
            // If local item is starred but service says it's not, unstar it
            if (item.starred && !starredRefs.delete(serviceRef)) {
                updates.push(window.db.items.setStarredByServiceRef(serviceRef, false))
            }
        }
        
        // Mark items as unread that the service says are unread
        for (let unread of unreadRefs) {
            updates.push(window.db.items.markUnreadByServiceRef(unread))
        }
        
        // Mark items as starred that the service says are starred
        for (let starred of starredRefs) {
            updates.push(window.db.items.setStarredByServiceRef(starred, true))
        }
        
        if (updates.length > 0) {
            await Promise.all(updates)
            await dispatch(updateUnreadCounts())
            dispatch(syncLocalItems(unreadCopy, starredCopy))
        }
    }
}

function fetchItems(
    hook: ServiceHooks["fetchItems"],
    background: boolean
): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        const [items, configs] = await dispatch(hook())
        if (items.length > 0) {
            const inserted = await insertItems(items)
            dispatch(fetchItemsSuccess(inserted.reverse(), getState().items))
            if (background) {
                for (let item of inserted) {
                    if (item.notify) dispatch(pushNotification(item))
                }
                if (inserted.length > 0) window.utils.requestAttention()
            }
            dispatch(saveServiceConfigs(configs))
        }
    }
}

export function importGroups(): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        const configs = getState().service
        if (configs.type !== SyncService.None) {
            dispatch(saveSettings())
            configs.importGroups = true
            dispatch(saveServiceConfigs(configs))
            await dispatch(syncWithService())
        }
    }
}

export function removeService(): AppThunk<Promise<void>> {
    return async (dispatch, getState) => {
        dispatch(saveSettings())
        const state = getState()
        const promises = Object.values(state.sources)
            .filter(s => s.serviceRef)
            .map(async s => {
                await dispatch(deleteSource(s, true))
            })
        await Promise.all(promises)
        dispatch(saveServiceConfigs({ type: SyncService.None }))
        dispatch(saveSettings())
    }
}

export const SAVE_SERVICE_CONFIGS = "SAVE_SERVICE_CONFIGS"
export const SYNC_SERVICE = "SYNC_SERVICE"
export const SYNC_LOCAL_ITEMS = "SYNC_LOCAL_ITEMS"

interface SaveServiceConfigsAction {
    type: typeof SAVE_SERVICE_CONFIGS
    configs: ServiceConfigs
}

interface SyncWithServiceAction {
    type: typeof SYNC_SERVICE
    status: ActionStatus
    err?
}

interface SyncLocalItemsAction {
    type: typeof SYNC_LOCAL_ITEMS
    unreadIds: Set<string>
    starredIds: Set<string>
}

export type ServiceActionTypes =
    | SaveServiceConfigsAction
    | SyncWithServiceAction
    | SyncLocalItemsAction

export function saveServiceConfigs(configs: ServiceConfigs): AppThunk {
    return dispatch => {
        window.settings.setServiceConfigs(configs)
        dispatch({
            type: SAVE_SERVICE_CONFIGS,
            configs: configs,
        })
    }
}

function syncLocalItems(
    unread: Set<string>,
    starred: Set<string>
): ServiceActionTypes {
    return {
        type: SYNC_LOCAL_ITEMS,
        unreadIds: unread,
        starredIds: starred,
    }
}

export function serviceReducer(
    state = window.settings.getServiceConfigs(),
    action: ServiceActionTypes
): ServiceConfigs {
    switch (action.type) {
        case SAVE_SERVICE_CONFIGS:
            return action.configs
        default:
            return state
    }
}
