import intl from "react-intl-universal"
import { connect } from "react-redux"
import { createSelector } from "reselect"
import { RootState } from "../../scripts/reducer"
import SourcesTab from "../../components/settings/sources"
import {
    RSSSource,
    updateSource,
    deleteSource,
    SourceOpenTarget,
    deleteSources,
    toggleSourceHidden,
} from "../../scripts/models/source"
import { importOPML, exportOPML } from "../../scripts/models/group"
import { AppDispatch, validateFavicon } from "../../scripts/utils"
import { saveSettings, toggleSettings } from "../../scripts/models/app"
import { SyncService } from "../../schema-types"
import { addSourceWithPrompt } from "../../scripts/models/service"

const getSources = (state: RootState) => state.sources
const getServiceOn = (state: RootState) =>
    state.service.type !== SyncService.None
const getServerSubscriptionAvailable = (state: RootState) =>
    state.service.type === SyncService.GReader
const getSIDs = (state: RootState) => state.app.settings.sids

const mapStateToProps = createSelector(
    [getSources, getServiceOn, getServerSubscriptionAvailable, getSIDs],
    (sources, serviceOn, serverSubscriptionAvailable, sids) => ({
        sources: sources,
        serviceOn: serviceOn,
        serverSubscriptionAvailable,
        sids: sids,
    })
)

const mapDispatchToProps = (dispatch: AppDispatch) => {
    return {
        acknowledgeSIDs: () => dispatch(toggleSettings(true)),
        addSource: (url: string) => dispatch(addSourceWithPrompt(url)),
        updateSourceName: (source: RSSSource, name: string) => {
            dispatch(updateSource({ ...source, name: name } as RSSSource))
        },
        updateSourceIcon: async (source: RSSSource, iconUrl: string) => {
            dispatch(saveSettings())
            if (await validateFavicon(iconUrl)) {
                dispatch(updateSource({ ...source, iconurl: iconUrl }))
            } else {
                window.utils.showErrorBox(intl.get("sources.badIcon"), "")
            }
            dispatch(saveSettings())
        },
        updateSourceOpenTarget: (
            source: RSSSource,
            target: SourceOpenTarget
        ) => {
            dispatch(
                updateSource({ ...source, openTarget: target } as RSSSource)
            )
        },
        updateFetchFrequency: (source: RSSSource, frequency: number) => {
            dispatch(
                updateSource({
                    ...source,
                    fetchFrequency: frequency,
                } as RSSSource)
            )
        },
        updateSourceSortAscending: (source: RSSSource, sortAscending: boolean) => {
            dispatch(
                updateSource({
                    ...source,
                    sortAscending: sortAscending,
                } as RSSSource)
            )
        },
        updateSourceDefaultZoom: (source: RSSSource, defaultZoom: number) => {
            dispatch(
                updateSource({
                    ...source,
                    defaultZoom: defaultZoom,
                } as RSSSource)
            )
        },
        updateSourcePersistCookies: (source: RSSSource, persistCookies: boolean) => {
            dispatch(
                updateSource({
                    ...source,
                    persistCookies: persistCookies,
                } as RSSSource)
            )
        },
        updateSourceTranslateTo: (source: RSSSource, translateTo: string | undefined) => {
            dispatch(
                updateSource({
                    ...source,
                    translateTo: translateTo,
                } as RSSSource)
            )
        },
        deleteSource: (source: RSSSource) => dispatch(deleteSource(source)),
        deleteSources: (sources: RSSSource[]) =>
            dispatch(deleteSources(sources)),
        importOPML: () => dispatch(importOPML()),
        exportOPML: () => dispatch(exportOPML()),
        toggleSourceHidden: (source: RSSSource) =>
            dispatch(toggleSourceHidden(source)),
    }
}

const SourcesTabContainer = connect(
    mapStateToProps,
    mapDispatchToProps
)(SourcesTab)
export default SourcesTabContainer
