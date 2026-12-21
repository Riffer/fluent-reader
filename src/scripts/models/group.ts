import intl from "react-intl-universal"
import {
    SourceActionTypes,
    ADD_SOURCE,
    DELETE_SOURCE,
    addSource,
    RSSSource,
    SourceState,
    SourceOpenTarget
} from "./source"
import { SourceGroup, SyncService } from "../../schema-types"
import { ActionStatus, AppThunk, domParser } from "../utils"
import { saveSettings } from "./app"
import { addServiceSource, confirmServerSubscription, syncWithService, updateServiceSourceGroup } from "./service"
import {
    fetchItemsIntermediate,
    fetchItemsRequest,
    fetchItemsSuccess,
} from "./item"

export const CREATE_SOURCE_GROUP = "CREATE_SOURCE_GROUP"
export const ADD_SOURCE_TO_GROUP = "ADD_SOURCE_TO_GROUP"
export const REMOVE_SOURCE_FROM_GROUP = "REMOVE_SOURCE_FROM_GROUP"
export const UPDATE_SOURCE_GROUP = "UPDATE_SOURCE_GROUP"
export const REORDER_SOURCE_GROUPS = "REORDER_SOURCE_GROUPS"
export const DELETE_SOURCE_GROUP = "DELETE_SOURCE_GROUP"
export const TOGGLE_GROUP_EXPANSION = "TOGGLE_GROUP_EXPANSION"
export const SET_GROUPS = "SET_GROUPS" // For P2P sync - replaces groups without saving

interface CreateSourceGroupAction {
    type: typeof CREATE_SOURCE_GROUP
    group: SourceGroup
}

interface AddSourceToGroupAction {
    type: typeof ADD_SOURCE_TO_GROUP
    groupIndex: number
    sid: number
}

interface RemoveSourceFromGroupAction {
    type: typeof REMOVE_SOURCE_FROM_GROUP
    groupIndex: number
    sids: number[]
}

interface UpdateSourceGroupAction {
    type: typeof UPDATE_SOURCE_GROUP
    groupIndex: number
    group: SourceGroup
}

interface ReorderSourceGroupsAction {
    type: typeof REORDER_SOURCE_GROUPS
    groups: SourceGroup[]
}

interface DeleteSourceGroupAction {
    type: typeof DELETE_SOURCE_GROUP
    groupIndex: number
}

interface ToggleGroupExpansionAction {
    type: typeof TOGGLE_GROUP_EXPANSION
    groupIndex: number
}

interface SetGroupsAction {
    type: typeof SET_GROUPS
    groups: SourceGroup[]
}

export type SourceGroupActionTypes =
    | CreateSourceGroupAction
    | AddSourceToGroupAction
    | RemoveSourceFromGroupAction
    | UpdateSourceGroupAction
    | ReorderSourceGroupsAction
    | DeleteSourceGroupAction
    | ToggleGroupExpansionAction
    | SetGroupsAction

export function createSourceGroupDone(
    group: SourceGroup
): SourceGroupActionTypes {
    return {
        type: CREATE_SOURCE_GROUP,
        group: group,
    }
}

export function createSourceGroup(name: string): AppThunk<number> {
    return (dispatch, getState) => {
        let groups = getState().groups
        for (let i = 0; i < groups.length; i += 1) {
            const g = groups[i]
            if (g.isMultiple && g.name === name) {
                return i
            }
        }
        let group = new SourceGroup([], name)
        dispatch(createSourceGroupDone(group))
        groups = getState().groups
        window.settings.saveGroups(groups)
        return groups.length - 1
    }
}

function addSourceToGroupDone(
    groupIndex: number,
    sid: number
): SourceGroupActionTypes {
    return {
        type: ADD_SOURCE_TO_GROUP,
        groupIndex: groupIndex,
        sid: sid,
    }
}

let groupSyncQueue: Promise<void> = Promise.resolve()
const groupChangeVersions = new Map<number, number>()
const pendingGroupChanges = new Map<number, number>()

export function snapshotGroupChanges(): Map<number, { version: number, pending: boolean }> {
    const snapshot = new Map<number, { version: number, pending: boolean }>()
    for (const [sid, version] of groupChangeVersions) {
        snapshot.set(sid, { version, pending: (pendingGroupChanges.get(sid) || 0) > 0 })
    }
    return snapshot
}

export function canApplyServerGroup(
    sid: number,
    snapshot: Map<number, { version: number, pending: boolean }>
): boolean {
    const initial = snapshot.get(sid)
    return !initial?.pending &&
        !(pendingGroupChanges.get(sid) || 0) &&
        (initial?.version || 0) === (groupChangeVersions.get(sid) || 0)
}

function syncChangedGroups(previous: SourceGroup[]): AppThunk {
    return (dispatch, getState) => {
        const state = getState()
        if (state.service.type !== SyncService.GReader) return
        const expectedService = { ...state.service }
        const groupName = (groups: SourceGroup[], sid: number) =>
            groups.find(group => group.isMultiple && group.sids.includes(sid))?.name || null
        for (const source of Object.values(state.sources)) {
            if (!source.serviceRef || source.serviceRef === "p2p-shared") continue
            const oldGroup = groupName(previous, source.sid)
            const newGroup = groupName(state.groups, source.sid)
            if (oldGroup === newGroup) continue
            groupChangeVersions.set(source.sid, (groupChangeVersions.get(source.sid) || 0) + 1)
            pendingGroupChanges.set(source.sid, (pendingGroupChanges.get(source.sid) || 0) + 1)
            groupSyncQueue = groupSyncQueue
                .then(() => dispatch(updateServiceSourceGroup(source, newGroup, oldGroup, expectedService)))
                .catch(error => {
                    console.error("[service] Could not update server group:", error)
                    window.utils.showErrorBox(
                        intl.get("sources.serverGroupError"),
                        `${source.name}: ${String(error)}`,
                        intl.get("context.copy")
                    )
                })
                .finally(() => {
                    const remaining = (pendingGroupChanges.get(source.sid) || 1) - 1
                    if (remaining > 0) pendingGroupChanges.set(source.sid, remaining)
                    else pendingGroupChanges.delete(source.sid)
                })
        }
    }
}

export function addSourceToGroup(groupIndex: number, sid: number, syncServer = true): AppThunk {
    return (dispatch, getState) => {
        const previous = getState().groups
        dispatch(addSourceToGroupDone(groupIndex, sid))
        window.settings.saveGroups(getState().groups)
        if (syncServer) dispatch(syncChangedGroups(previous))
    }
}

function removeSourceFromGroupDone(
    groupIndex: number,
    sids: number[]
): SourceGroupActionTypes {
    return {
        type: REMOVE_SOURCE_FROM_GROUP,
        groupIndex: groupIndex,
        sids: sids,
    }
}

export function removeSourceFromGroup(
    groupIndex: number,
    sids: number[],
    syncServer = true
): AppThunk {
    return (dispatch, getState) => {
        const previous = getState().groups
        dispatch(removeSourceFromGroupDone(groupIndex, sids))
        window.settings.saveGroups(getState().groups)
        if (syncServer) dispatch(syncChangedGroups(previous))
    }
}

function deleteSourceGroupDone(groupIndex: number): SourceGroupActionTypes {
    return {
        type: DELETE_SOURCE_GROUP,
        groupIndex: groupIndex,
    }
}

export function deleteSourceGroup(groupIndex: number): AppThunk {
    return (dispatch, getState) => {
        const previous = getState().groups
        dispatch(deleteSourceGroupDone(groupIndex))
        window.settings.saveGroups(getState().groups)
        dispatch(syncChangedGroups(previous))
    }
}

function updateSourceGroupDone(group: SourceGroup): SourceGroupActionTypes {
    return {
        type: UPDATE_SOURCE_GROUP,
        groupIndex: group.index,
        group: group,
    }
}

export function updateSourceGroup(group: SourceGroup): AppThunk {
    return (dispatch, getState) => {
        const previous = getState().groups
        dispatch(updateSourceGroupDone(group))
        window.settings.saveGroups(getState().groups)
        dispatch(syncChangedGroups(previous))
    }
}

function reorderSourceGroupsDone(
    groups: SourceGroup[]
): SourceGroupActionTypes {
    return {
        type: REORDER_SOURCE_GROUPS,
        groups: groups,
    }
}

export function reorderSourceGroups(groups: SourceGroup[]): AppThunk {
    return (dispatch, getState) => {
        dispatch(reorderSourceGroupsDone(groups))
        window.settings.saveGroups(getState().groups)
    }
}

/**
 * Set groups from P2P sync - replaces Redux state without saving to settings
 * (Groups are already saved by Main Process)
 */
export function setGroupsFromP2P(groups: SourceGroup[]): SourceGroupActionTypes {
    return {
        type: SET_GROUPS,
        groups: groups,
    }
}

export function toggleGroupExpansion(groupIndex: number): AppThunk {
    return (dispatch, getState) => {
        dispatch({
            type: TOGGLE_GROUP_EXPANSION,
            groupIndex: groupIndex,
        })
        window.settings.saveGroups(getState().groups)
    }
}

export function fixBrokenGroups(sources: SourceState): AppThunk {
    return (dispatch, getState) => {
        const { groups } = getState()
        const sids = new Set(Object.values(sources).map(s => s.sid))
        let isBroken = false
        const newGroups: SourceGroup[] = groups
            .map(group => {
                const newGroup: SourceGroup = {
                    ...group,
                    sids: group.sids.filter(sid => sids.delete(sid)),
                }
                if (newGroup.sids.length !== group.sids.length) {
                    isBroken = true
                }
                return newGroup
            })
            .filter(group => group.isMultiple || group.sids.length > 0)
        if (isBroken || sids.size > 0) {
            for (let sid of sids) {
                newGroups.push(new SourceGroup([sid]))
            }
            dispatch(reorderSourceGroups(newGroups))
        }
    }
}

function outlineToSource(
    outline: Element,
    upload: boolean
): [ReturnType<typeof addSource>, string] {
    let url = outline.getAttribute("xmlUrl")
    let openTargetString = outline.getAttribute("openTarget")
    let openTarget = SourceOpenTarget.Local
    if (openTargetString in SourceOpenTarget)
        openTarget = SourceOpenTarget[openTargetString];
    let defaultZoomString = outline.getAttribute("defaultZoom")
    let defaultZoom = 0 
    if (!isNaN(Number(defaultZoomString)))
        defaultZoom = Number(defaultZoomString)
    let mobileModeString = outline.getAttribute("mobileMode")
    let mobileMode = mobileModeString === "true"
    let persistCookiesString = outline.getAttribute("persistCookies")
    let persistCookies = persistCookiesString === "true"
    
    let name = outline.getAttribute("text") || outline.getAttribute("title")
    if (url) {
        const create = upload ? addServiceSource : addSource
        return [create(url.trim(), name, true, openTarget, defaultZoom, mobileMode, persistCookies), url]
    } else {
        return null
    }
}

export function importOPML(): AppThunk {
    return async dispatch => {
        const filters = [
            { name: intl.get("sources.opmlFile"), extensions: ["xml", "opml"] },
        ]
        let saving = false
        let fetching = false
        return window.utils.showOpenDialog(filters).then(async data => {
            if (data) {
                dispatch(saveSettings())
                saving = true
                let doc = domParser
                    .parseFromString(data, "text/xml")
                    .getElementsByTagName("body")
                if (doc.length == 0) {
                    dispatch(saveSettings())
                    saving = false
                    return
                }
                let parseError = doc[0].getElementsByTagName("parsererror")
                if (parseError.length > 0) {
                    dispatch(saveSettings())
                    saving = false
                    window.utils.showErrorBox(
                        intl.get("sources.errorParse"),
                        intl.get("sources.errorParseHint")
                    )
                    return
                }
                const upload = await dispatch(confirmServerSubscription(true))
                let sources: [ReturnType<typeof addSource>, number, string][] =
                    []
                let errors: [string, any][] = []
                for (let el of doc[0].children) {
                    if (el.getAttribute("type") === "rss") {
                        let source = outlineToSource(el, upload)
                        if (source) sources.push([source[0], -1, source[1]])
                    } else if (
                        el.hasAttribute("text") ||
                        el.hasAttribute("title")
                    ) {
                        let groupName =
                            el.getAttribute("text") || el.getAttribute("title")
                        let gid = dispatch(createSourceGroup(groupName))
                        for (let child of el.children) {
                            let source = outlineToSource(child, upload)
                            if (source)
                                sources.push([source[0], gid, source[1]])
                        }
                    }
                }
                dispatch(fetchItemsRequest(sources.length))
                fetching = true
                const importSource = ([s, gid, url]: typeof sources[number]) => {
                    return dispatch(s)
                        .then(sid => {
                            if (sid !== null && gid > -1)
                                dispatch(addSourceToGroup(gid, sid))
                        })
                        .catch(err => {
                            errors.push([url, err])
                        })
                        .finally(() => {
                            dispatch(fetchItemsIntermediate())
                        })
                }
                if (upload) {
                    for (const source of sources) await importSource(source)
                } else {
                    await Promise.allSettled(sources.map(importSource))
                }
                await groupSyncQueue
                dispatch(fetchItemsSuccess([], {}))
                fetching = false
                dispatch(saveSettings())
                saving = false
                if (upload && sources.length > errors.length) await dispatch(syncWithService())
                if (errors.length > 0) {
                    window.utils.showErrorBox(
                        intl.get("sources.errorImport", {
                            count: errors.length,
                        }),
                        errors
                            .map(e => {
                                return e[0] + "\n" + String(e[1])
                            })
                            .join("\n"),
                        intl.get("context.copy")
                    )
                }
            }
        }).catch(error => {
            if (fetching) dispatch(fetchItemsSuccess([], {}))
            if (saving) dispatch(saveSettings())
            console.error("[sources] OPML import failed:", error)
            window.utils.showErrorBox(intl.get("sources.errorImport", { count: 1 }), String(error), intl.get("context.copy"))
        })
    }
}

function sourceToOutline(source: RSSSource, xml: Document) {
    let outline = xml.createElement("outline")
    outline.setAttribute("text", source.name)
    outline.setAttribute("title", source.name)
    outline.setAttribute("type", "rss")
    outline.setAttribute("xmlUrl", source.url)
    outline.setAttribute("openTarget", SourceOpenTarget[source.openTarget])
    outline.setAttribute("defaultZoom", source.defaultZoom.toString())
    outline.setAttribute("mobileMode", source.mobileMode ? "true" : "false")
    outline.setAttribute("persistCookies", source.persistCookies ? "true" : "false")
    return outline
}

export function exportOPML(): AppThunk {
    return (_, getState) => {
        const filters = [
            { name: intl.get("sources.opmlFile"), extensions: ["opml"] },
        ]
        window.utils
            .showSaveDialog(filters, "*/Fluent_Reader_Export.opml")
            .then(write => {
                if (write) {
                    let state = getState()
                    let xml = domParser.parseFromString(
                        '<?xml version="1.0" encoding="UTF-8"?><opml version="1.0"><head><title>Fluent Reader Export</title></head><body></body></opml>',
                        "text/xml"
                    )
                    let body = xml.getElementsByTagName("body")[0]
                    for (let group of state.groups) {
                        if (group.isMultiple) {
                            let outline = xml.createElement("outline")
                            outline.setAttribute("text", group.name)
                            outline.setAttribute("title", group.name)
                            for (let sid of group.sids) {
                                outline.appendChild(
                                    sourceToOutline(state.sources[sid], xml)
                                )
                            }
                            body.appendChild(outline)
                        } else {
                            body.appendChild(
                                sourceToOutline(
                                    state.sources[group.sids[0]],
                                    xml
                                )
                            )
                        }
                    }
                    let serializer = new XMLSerializer()
                    write(
                        serializer.serializeToString(xml),
                        intl.get("settings.writeError")
                    )
                }
            })
    }
}

export type GroupState = SourceGroup[]

export function groupReducer(
    state = window.settings.loadGroups(),
    action: SourceActionTypes | SourceGroupActionTypes
): GroupState {
    switch (action.type) {
        case ADD_SOURCE:
            switch (action.status) {
                case ActionStatus.Success:
                    return [...state, new SourceGroup([action.source.sid])]
                default:
                    return state
            }
        case DELETE_SOURCE:
            return [
                ...state
                    .map(group => ({
                        ...group,
                        sids: group.sids.filter(
                            sid => sid != action.source.sid
                        ),
                    }))
                    .filter(g => g.isMultiple || g.sids.length == 1),
            ]
        case CREATE_SOURCE_GROUP:
            return [...state, action.group]
        case ADD_SOURCE_TO_GROUP:
            return state
                .map((g, i) => ({
                    ...g,
                    sids:
                        i == action.groupIndex
                            ? [
                                  ...g.sids.filter(sid => sid !== action.sid),
                                  action.sid,
                              ]
                            : g.sids.filter(sid => sid !== action.sid),
                }))
                .filter(g => g.isMultiple || g.sids.length > 0)
        case REMOVE_SOURCE_FROM_GROUP:
            return [
                ...state.slice(0, action.groupIndex),
                {
                    ...state[action.groupIndex],
                    sids: state[action.groupIndex].sids.filter(
                        sid => !action.sids.includes(sid)
                    ),
                },
                ...action.sids.map(sid => new SourceGroup([sid])),
                ...state.slice(action.groupIndex + 1),
            ]
        case UPDATE_SOURCE_GROUP:
            return [
                ...state.slice(0, action.groupIndex),
                action.group,
                ...state.slice(action.groupIndex + 1),
            ]
        case REORDER_SOURCE_GROUPS:
            return action.groups
        case DELETE_SOURCE_GROUP:
            return [
                ...state.slice(0, action.groupIndex),
                ...state[action.groupIndex].sids.map(
                    sid => new SourceGroup([sid])
                ),
                ...state.slice(action.groupIndex + 1),
            ]
        case TOGGLE_GROUP_EXPANSION:
            return state.map((g, i) =>
                i == action.groupIndex
                    ? {
                          ...g,
                          expanded: !g.expanded,
                      }
                    : g
            )
        case SET_GROUPS:
            // Replace groups from P2P sync (already saved by Main Process)
            return action.groups
        default:
            return state
    }
}
