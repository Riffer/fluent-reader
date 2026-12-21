import { IPartialTheme, loadTheme } from "@fluentui/react"
import locales from "./i18n/_locales"
import { ThemeSettings } from "../schema-types"
import intl from "react-intl-universal"

let lightTheme: IPartialTheme = {
    defaultFontStyle: {
        fontFamily: '"Segoe UI", "Source Han Sans Regular", sans-serif',
    },
}
let darkTheme: IPartialTheme = {
    ...lightTheme,
    palette: {
        neutralLighterAlt: "#282828",
        neutralLighter: "#313131",
        neutralLight: "#3f3f3f",
        neutralQuaternaryAlt: "#484848",
        neutralQuaternary: "#4f4f4f",
        neutralTertiaryAlt: "#6d6d6d",
        neutralTertiary: "#c8c8c8",
        neutralSecondary: "#d0d0d0",
        neutralSecondaryAlt: "#d2d0ce",
        neutralPrimaryAlt: "#dadada",
        neutralPrimary: "#ffffff",
        neutralDark: "#f4f4f4",
        black: "#f8f8f8",
        white: "#1f1f1f",
        themePrimary: "#3a96dd",
        themeLighterAlt: "#020609",
        themeLighter: "#091823",
        themeLight: "#112d43",
        themeTertiary: "#235a85",
        themeSecondary: "#3385c3",
        themeDarkAlt: "#4ba0e1",
        themeDark: "#65aee6",
        themeDarker: "#8ac2ec",
        accent: "#3a96dd",
    },
}

export function setThemeDefaultFont(locale: string) {
    switch (locale) {
        case "zh-CN":
            lightTheme.defaultFontStyle.fontFamily =
                '"Segoe UI", "Source Han Sans SC Regular", "Microsoft YaHei", sans-serif'
            break
        case "zh-TW":
            lightTheme.defaultFontStyle.fontFamily =
                '"Segoe UI", "Source Han Sans TC Regular", "Microsoft JhengHei", sans-serif'
            break
        case "ja":
            lightTheme.defaultFontStyle.fontFamily =
                '"Segoe UI", "Source Han Sans JP Regular", "Yu Gothic UI", sans-serif'
            break
        case "ko":
            lightTheme.defaultFontStyle.fontFamily =
                '"Segoe UI", "Source Han Sans KR Regular", "Malgun Gothic", sans-serif'
            break
        default:
            lightTheme.defaultFontStyle.fontFamily =
                '"Segoe UI", "Source Han Sans Regular", sans-serif'
    }
    darkTheme.defaultFontStyle.fontFamily =
        lightTheme.defaultFontStyle.fontFamily
    applyThemeSettings()
}
export function setThemeSettings(theme: ThemeSettings) {
    window.settings.setThemeSettings(theme)
    applyThemeSettings()
}
export function getThemeSettings(): ThemeSettings {
    return window.settings.getThemeSettings()
}
export function applyThemeSettings() {
    loadTheme(window.settings.shouldUseDarkColors() ? darkTheme : lightTheme)
}
window.settings.addThemeUpdateListener(shouldDark => {
    loadTheme(shouldDark ? darkTheme : lightTheme)
})

export function getCurrentLocale() {
    let locale = window.settings.getCurrentLocale()
    if (locale in locales) return locale
    locale = locale.split("-")[0]
    return locale in locales ? locale : "en-US"
}

export async function exportAll() {
    const filters = [{ name: intl.get("app.frData"), extensions: ["frdata"] }]
    const write = await window.utils.showSaveDialog(
        filters,
        "*/Fluent_Reader_Backup.frdata"
    )
    if (write) {
        let output = window.settings.getAll()
        // Keep the existing backup field for compatibility.
        output["lovefield"] = {
            sources: await window.db.sources.getAll(),
            items: await window.db.items.getAll(),
        }
        write(JSON.stringify(output), intl.get("settings.writeError"))
    }
}

export async function importAll() {
    const filters = [{ name: intl.get("app.frData"), extensions: ["frdata"] }]
    let data = await window.utils.showOpenDialog(filters)
    if (!data) return true
    let confirmed = await window.utils.showMessageBox(
        intl.get("app.restore"),
        intl.get("app.confirmImport"),
        intl.get("confirm"),
        intl.get("cancel"),
        true,
        "warning"
    )
    if (!confirmed) return true
    let configs
    try {
        configs = JSON.parse(data)
        if (configs?.nedb) {
            window.utils.showErrorBox(intl.get("app.restore"), intl.get("app.legacyNeDBBackup"))
            return true
        }
        if (!configs?.lovefield || !Array.isArray(configs.lovefield.sources) || !Array.isArray(configs.lovefield.items)) {
            throw new Error(intl.get("app.invalidBackup"))
        }

        const sources = configs.lovefield.sources.map(s => ({
            ...s,
            lastFetched: new Date(s.lastFetched).toISOString(),
            openTarget: s.openTarget ?? 0,
            defaultZoom: s.defaultZoom ?? 1,
            fetchFrequency: s.fetchFrequency ?? 0,
            textDir: s.textDir ?? 0,
            hidden: s.hidden ? 1 : 0,
            mobileMode: s.mobileMode ? 1 : 0,
            persistCookies: s.persistCookies ? 1 : 0,
            sortAscending: s.sortAscending ? 1 : 0,
            rules: s.rules && typeof s.rules !== "string" ? JSON.stringify(s.rules) : s.rules ?? null,
        }))
        const items = configs.lovefield.items.map(i => ({
            ...i,
            date: new Date(i.date).toISOString(),
            fetchedDate: new Date(i.fetchedDate).toISOString(),
            hasRead: i.hasRead ? 1 : 0,
            starred: i.starred ? 1 : 0,
            hidden: i.hidden ? 1 : 0,
            notify: i.notify ? 1 : 0,
        }))

        await window.db.restore(sources, items)
        delete configs.lovefield
        delete configs.useNeDB
        delete configs.useLovefield
    } catch (error) {
        console.error("[backup] Restore failed:", error)
        window.utils.showErrorBox(intl.get("app.restore"), `${intl.get("app.restoreFailed")}\n${String(error)}`)
        return true
    }
    window.settings.setAll(configs)
    return false
}
