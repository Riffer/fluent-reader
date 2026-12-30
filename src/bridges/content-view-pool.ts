/**
 * Content View Pool Bridge - IPC communication for cached article views
 * 
 * This bridge provides a React-friendly API for the ContentViewPool,
 * which manages multiple WebContentsViews for article prefetching.
 */
import { ipcRenderer } from "electron"

export interface ContentViewBounds {
    x: number
    y: number
    width: number
    height: number
}

/**
 * Navigation settings for bundled navigation call
 */
export interface NavigationSettings {
    zoomFactor: number       // Zoom factor (0.7 = 70%, 1.0 = 100%, etc.)
    visualZoom: boolean      // Whether Visual Zoom (Device Emulation) is enabled
    mobileMode: boolean      // Whether Mobile Mode is enabled
    showZoomOverlay: boolean // Whether to show zoom overlay
    cookieUrl?: string       // Original article URL when cookie persistence is enabled
    fullContentInfo?: FullContentNavigationInfo
}

export interface FullContentNavigationInfo {
    articleId: string
    itemLink: string
    itemContent: string
    itemTitle: string
    itemDate: number
    textDir: number
    fontSize: number
    fontFamily: string
    locale: string
    translateTo?: string
}

/**
 * Source open target modes (must match SourceOpenTarget enum)
 */
export enum PrefetchOpenTarget {
    Local = 0,       // RSS/Local content
    Webpage = 1,     // Load webpage directly
    External = 2,    // Open in external browser
    FullContent = 3  // Extract and show full content
}

/**
 * Text direction for article rendering
 */
export enum PrefetchTextDirection {
    LTR = 0,
    RTL = 1,
    Vertical = 2
}

/**
 * Extended prefetch info for all content modes
 */
export interface PrefetchArticleInfo {
    articleId: string
    itemLink: string           // URL of the article (for fetching)
    itemContent: string        // RSS content (for Local mode)
    itemTitle: string          // Article title
    itemDate: number           // Article date (timestamp)
    openTarget: PrefetchOpenTarget
    textDir: PrefetchTextDirection
    fontSize: number
    fontFamily: string
    locale: string
    translateTo?: string       // Target language for translation (e.g., 'de')
}

/**
 * Reading direction for prefetch prioritization
 */
export type ReadingDirection = 'forward' | 'backward' | 'unknown'

/**
 * Pool status information
 */
export interface PoolStatus {
    poolSize: number
    configSize: number
    activeViewId: string | null
    readingDirection: ReadingDirection
    currentIndex: number
    listLength: number
    views: Array<{
        id: string
        articleId: string | null
        status: string
        isActive: boolean
        webContentsId: number | null
    }>
}

/**
 * ContentViewPool Bridge
 * 
 * Usage:
 * - navigateToArticle: Navigate to an article (instant if cached)
 * - requestPrefetch: Manually request prefetch for an article
 * - setReadingDirection: Inform pool about reading direction
 */
export const contentViewPoolBridge = {
    /**
     * Navigate to an article
     * Returns immediately if article is cached (instant swap)
     * 
     * @param articleId - Unique article identifier
     * @param url - URL to load
     * @param feedId - Feed ID (for context)
     * @param settings - Navigation settings (zoom, etc.)
     * @param articleIndex - Current article index in list
     * @param listLength - Total articles in list
     * @param sourceId - Source/Group ID (to detect feed group changes)
     * @param menuKey - Menu key identifying the current article list
     */
    navigateToArticle: (
        articleId: string,
        url: string,
        feedId: string | null,
        settings: NavigationSettings,
        articleIndex: number,
        listLength: number,
        sourceId: number | null = null,
        menuKey: string | null = null
    ): Promise<boolean> => {
        // console.log(`[ContentViewPool Bridge] navigateToArticle: ${articleId}, index=${articleIndex}, menuKey=${menuKey}`)
        return ipcRenderer.invoke(
            "cvp-navigate",
            articleId,
            url,
            feedId,
            settings,
            articleIndex,
            listLength,
            sourceId,
            menuKey
        )
    },
    
    /**
     * Navigate with settings (direct URL navigation without prefetch/cache)
     * Used for HTML content (RSS articles) where caching doesn't apply
     */
    navigateWithSettings: (url: string, settings: NavigationSettings): Promise<boolean> => {
        return ipcRenderer.invoke("cvp-navigate-with-settings", url, settings)
    },
    
    /**
     * Request prefetch for an article
     * Used by renderer to provide prefetch info when requested
     */
    requestPrefetch: (
        articleId: string,
        url: string,
        feedId: string | null,
        settings: NavigationSettings
    ): void => {
        ipcRenderer.send("cvp-prefetch", articleId, url, feedId, settings)
    },
    
    /**
     * Provide prefetch info for a specific article index
     * Called in response to 'cvp-request-prefetch-info' event
     * 
     * For Webpage mode: url is the webpage URL
     * For RSS/Local mode: url is the data URL with rendered content
     * For FullContent mode: articleInfo contains data for extraction
     * 
     * @param menuKey - Menu key to validate against current list
     */
    providePrefetchInfo: (
        articleIndex: number,
        articleId: string | null,
        url: string | null,
        feedId: string | null,
        settings: NavigationSettings | null,
        articleInfo?: PrefetchArticleInfo | null,
        menuKey?: string | null
    ): void => {
        ipcRenderer.send("cvp-prefetch-info", articleIndex, articleId, url, feedId, settings, articleInfo, menuKey)
    },
    
    /**
     * Provide updated position info after list change
     * Called in response to 'cvp-request-position-update' event
     * Allows the pool to recalculate prefetch targets with correct indices
     * 
     * @param articleId - The article that was requested
     * @param newIndex - New position of the article in the current list
     * @param newListLength - Current length of the article list
     * @param menuKey - Current menu key for validation
     */
    providePositionUpdate: (
        articleId: string,
        newIndex: number,
        newListLength: number,
        menuKey: string | null
    ): void => {
        ipcRenderer.send("cvp-position-update", articleId, newIndex, newListLength, menuKey)
    },
    
    /**
     * Provide neighbor articleIds for prefetch (ArticleID-based tracking)
     * Called in response to 'cvp-request-neighbors' event
     * 
     * The pool tracks prefetch by ArticleID, not by index. This eliminates
     * desynchronization issues when the article list changes.
     * 
     * @param currentArticleId - The article we're providing neighbors for
     * @param forwardIds - ArticleIds AFTER current in list order (closest first)
     * @param backwardIds - ArticleIds BEFORE current in list order (closest first)
     * @param menuKey - Current menu key for validation
     */
    provideNeighbors: (
        currentArticleId: string,
        forwardIds: string[],
        backwardIds: string[],
        menuKey: string | null
    ): void => {
        ipcRenderer.send("cvp-neighbors-response", currentArticleId, forwardIds, backwardIds, menuKey)
    },
    
    /**
     * Provide prefetch info by ArticleID (ArticleID-based flow)
     * Called in response to 'cvp-request-prefetch-by-id' event
     * 
     * Similar to providePrefetchInfo but identified by ArticleID instead of index.
     * 
     * @param articleId - The article being prefetched
     * @param url - URL or data URL to load
     * @param feedId - Feed ID for the article
     * @param settings - Navigation settings
     * @param articleInfo - Article info for FullContent extraction
     * @param menuKey - Menu key for validation
     */
    providePrefetchInfoById: (
        articleId: string,
        url: string | null,
        feedId: string | null,
        settings: NavigationSettings | null,
        articleInfo?: PrefetchArticleInfo | null,
        menuKey?: string | null
    ): void => {
        ipcRenderer.send("cvp-prefetch-info-by-id", articleId, url, feedId, settings, articleInfo, menuKey)
    },
    
    /**
     * Set bounds for the active content view
     */
    setBounds: (bounds: ContentViewBounds): void => {
        ipcRenderer.send("cvp-set-bounds", bounds)
    },
    
    /**
     * Show or hide the content view pool
     */
    setVisible: (visible: boolean): void => {
        ipcRenderer.send("cvp-set-visibility", visible)
    },
    
    /**
     * Set reading direction for prefetch prioritization
     * The pool uses this to prioritize prefetching in the expected direction
     */
    setReadingDirection: (direction: ReadingDirection): void => {
        ipcRenderer.send("cvp-set-reading-direction", direction)
    },
    
    /**
     * Get current pool status (for debugging)
     */
    getPoolStatus: (): Promise<PoolStatus> => {
        return ipcRenderer.invoke("cvp-get-status")
    },
    
    // ========== Zoom & Settings ==========
    
    /**
     * Set zoom factor (for +/- shortcuts)
     */
    setZoomFactor: (factor: number): void => {
        ipcRenderer.sendSync("cvp-set-zoom-factor", factor)
    },
    
    /**
     * Set CSS zoom level
     */
    setCssZoom: (level: number): void => {
        ipcRenderer.send("cvp-set-css-zoom", level)
    },
    
    /**
     * Relative zoom: change zoom level by step.
     * Uses Pool's internal zoom level as base, avoiding sync issues with article.tsx.
     * @param step Zoom step (positive = zoom in, negative = zoom out). 1.0 = 10%, 0.1 = 1%
     */
    zoomStep: (step: number): void => {
        ipcRenderer.send("cvp-zoom-step", step)
    },
    
    /**
     * Reset zoom to 100% (level 0)
     */
    zoomReset: (): void => {
        ipcRenderer.send("cvp-zoom-reset")
    },
    
    /**
     * Get CSS zoom level (async)
     */
    getCssZoomLevel: (): Promise<number> => {
        return ipcRenderer.invoke("cvp-get-css-zoom-level-async")
    },
    
    /**
     * Set visual zoom mode
     */
    setVisualZoom: (enabled: boolean): void => {
        ipcRenderer.send("cvp-set-visual-zoom", enabled)
    },
    
    // ========== View Operations ==========
    
    /**
     * Execute JavaScript in active view
     */
    executeJavaScript: (code: string): Promise<any> => {
        return ipcRenderer.invoke("cvp-execute-js", code)
    },
    
    /**
     * Send message to active view
     */
    send: (channel: string, ...args: any[]): void => {
        ipcRenderer.send("cvp-send", channel, ...args)
    },
    
    /**
     * Get active webContents ID
     */
    getId: (): Promise<number | null> => {
        return ipcRenderer.invoke("cvp-get-id")
    },
    
    /**
     * Open DevTools for active view
     */
    openDevTools: (): Promise<void> => {
        return ipcRenderer.invoke("cvp-open-devtools")
    },
    
    /**
     * Check if DevTools is opened
     */
    isDevToolsOpened: (): Promise<boolean> => {
        return ipcRenderer.invoke("cvp-is-devtools-opened")
    },
    
    /**
     * Close DevTools
     */
    closeDevTools: (): Promise<void> => {
        return ipcRenderer.invoke("cvp-close-devtools")
    },
    
    /**
     * Reload active view
     */
    reload: (): Promise<void> => {
        return ipcRenderer.invoke("cvp-reload")
    },
    
    /**
     * Get current URL of active view
     */
    getUrl: (): Promise<string> => {
        return ipcRenderer.invoke("cvp-get-url")
    },
    
    /**
     * Clear active view (load about:blank)
     */
    clear: (): void => {
        ipcRenderer.send("cvp-clear")
    },
    
    /**
     * Notify pool that the article list has changed (user switched feed/source).
     * This invalidates all prefetched articleIndex values so stale content
     * from the old list won't appear in render position.
     * Blocking is handled differently now - only block if there are actually views.
     */
    onListChanged: (): void => {
        // The nukePool in main will handle view destruction.
        // We don't need to block prefetch requests here anymore because:
        // 1. nukePool destroys all views and clears state
        // 2. The first navigation after nuke creates fresh views
        // 3. Prefetch requests after nuke will find an empty pool and create new views
        // console.log('[ContentViewPool] List changed - triggering pool nuke')
        ipcRenderer.send("cvp-on-list-changed")
    },
    
    /**
     * Notify pool that feeds have been refreshed (new items may have been added).
     * This invalidates articleIndex values but keeps cached views.
     * The article list order may have changed, so index-based lookups are invalid.
     */
    onFeedRefreshed: (): void => {
        // console.log('[ContentViewPool] Feed refreshed - invalidating article indices')
        ipcRenderer.send("cvp-on-feed-refreshed")
    },
    
    /**
     * Check if prefetch is currently blocked (list change in progress)
     * @deprecated - no longer used, kept for backwards compatibility
     */
    isPrefetchBlocked: (): boolean => {
        return false  // No longer blocking - nuke handles cleanup
    },
    
    /**
     * Unblock prefetch (called when React has updated with new list)
     * @deprecated - no longer used, kept for backwards compatibility
     */
    unblockPrefetch: (): void => {
        // No longer used - nuke handles cleanup
    },
    
    // ========== Additional methods for feature parity ==========
    
    /**
     * Go back in history
     */
    goBack: (): Promise<boolean> => {
        return ipcRenderer.invoke("cvp-go-back")
    },
    
    /**
     * Go forward in history
     */
    goForward: (): Promise<boolean> => {
        return ipcRenderer.invoke("cvp-go-forward")
    },
    
    /**
     * Can go back in history?
     */
    canGoBack: (): Promise<boolean> => {
        return ipcRenderer.invoke("cvp-can-go-back")
    },
    
    /**
     * Can go forward in history?
     */
    canGoForward: (): Promise<boolean> => {
        return ipcRenderer.invoke("cvp-can-go-forward")
    },
    
    /**
     * Get zoom factor
     */
    getZoomFactor: (): Promise<number> => {
        return ipcRenderer.invoke("cvp-get-zoom-factor")
    },
    
    /**
     * Get emulated viewport info (synchronous)
     */
    getEmulatedViewportInfo: (): { zoomPercent: number, viewportWidth: number, viewportHeight: number, mobileMode: boolean } => {
        return ipcRenderer.sendSync("cvp-get-emulated-viewport-info")
    },
    
    /**
     * Focus active view
     */
    focus: (): void => {
        ipcRenderer.send("cvp-focus")
    },
    
    /**
     * Set mobile mode
     */
    setMobileMode: (enabled: boolean): void => {
        ipcRenderer.send("cvp-set-mobile-mode", enabled)
    },
    
    /**
     * Get mobile mode (synchronous)
     */
    getMobileMode: (): boolean => {
        return ipcRenderer.sendSync("cvp-get-mobile-mode")
    },
    
    /**
     * Invalidate prefetched views for a specific feed when settings change.
     * This recycles all non-active views for the given feedId and triggers re-prefetch.
     * Use this when feed-specific settings change (mobileMode, openTarget, etc.)
     * 
     * @param feedId - The feed ID whose views should be invalidated, or null for all feeds
     * @param settingName - Optional name of the setting that changed (for logging)
     */
    invalidatePrefetchForFeed: (feedId: string | null, settingName?: string): void => {
        ipcRenderer.send("cvp-invalidate-prefetch-for-feed", feedId, settingName)
    },
    
    /**
     * Load HTML directly
     */
    loadHtml: (html: string, baseURL?: string): Promise<boolean> => {
        return ipcRenderer.invoke("cvp-load-html", html, baseURL)
    },
    
    /**
     * Navigate via JavaScript (SPA-style)
     */
    navigateViaJs: (url: string): Promise<boolean> => {
        return ipcRenderer.invoke("cvp-navigate-via-js", url)
    },
    
    /**
     * Set user agent
     */
    setUserAgent: (userAgent: string): void => {
        ipcRenderer.send("cvp-set-user-agent", userAgent)
    },
    
    /**
     * Stop loading
     */
    stop: (): Promise<boolean> => {
        return ipcRenderer.invoke("cvp-stop")
    },
    
    /**
     * Capture screen
     */
    captureScreen: (): Promise<string | null> => {
        return ipcRenderer.invoke("cvp-capture-screen")
    },
    
    /**
     * Capture screen of a prefetched view by article ID (for preview tooltip)
     * Returns { loading: boolean, screenshot: string | null } or null if view not found
     */
    capturePrefetched: (articleId: string): Promise<{ loading: boolean, screenshot: string | null } | null> => {
        return ipcRenderer.invoke("cvp-capture-prefetched", articleId)
    },
    
    /**
     * Recreate active view (for visual zoom toggle)
     */
    recreate: (): Promise<boolean> => {
        return ipcRenderer.invoke("cvp-recreate")
    },
    
    /**
     * Nuke active view (for mode switch: RSS <-> Browser)
     * Destroys and recreates the WebContentsView without loading content.
     * Caller should navigate to new content after nuke completes.
     */
    nuke: (): Promise<boolean> => {
        return ipcRenderer.invoke("cvp-nuke")
    },
    
    // ========== Event Listeners ==========
    
    /**
     * Listen for navigation complete events
     * Called when an article has been loaded and is now visible
     */
    onNavigationComplete: (callback: (articleId: string) => void): (() => void) => {
        const handler = (_event: any, articleId: string) => callback(articleId)
        ipcRenderer.on("cvp-navigation-complete", handler)
        return () => ipcRenderer.removeListener("cvp-navigation-complete", handler)
    },
    
    /**
     * Listen for prefetch info requests
     * Called when the pool needs info about an article to prefetch
     */
    onPrefetchInfoRequest: (callback: (articleIndex: number) => void): (() => void) => {
        const handler = (_event: any, articleIndex: number) => callback(articleIndex)
        ipcRenderer.on("cvp-request-prefetch-info", handler)
        return () => ipcRenderer.removeListener("cvp-request-prefetch-info", handler)
    },
    
    /**
     * Listen for error events
     */
    onError: (callback: (articleId: string, error: string) => void): (() => void) => {
        const handler = (_event: any, articleId: string, error: string) => callback(articleId, error)
        ipcRenderer.on("cvp-error", handler)
        return () => ipcRenderer.removeListener("cvp-error", handler)
    },
    
    /**
     * Listen for bounds request from main process
     * Called when the pool needs real bounds from the renderer
     */
    onBoundsRequest: (callback: () => void): (() => void) => {
        const handler = () => callback()
        ipcRenderer.on("cvp-request-bounds", handler)
        return () => ipcRenderer.removeListener("cvp-request-bounds", handler)
    },
    
    /**
     * Get cookies for a specific host from the active view's session
     * This uses the actual WebContentsView session, not session.fromPartition
     * @param host - The host to get cookies for (e.g., "www.threads.net")
     * @returns Array of Electron.Cookie objects
     */
    getCookiesForHost: (host: string): Promise<Electron.Cookie[]> => {
        return ipcRenderer.invoke("cvp-get-cookies-for-host", host)
    },
    
    /**
     * Get ALL cookies from the active view's session (for debugging)
     * @returns Array of all cookies in the session
     */
    getAllCookies: (): Promise<Electron.Cookie[]> => {
        return ipcRenderer.invoke("cvp-get-all-cookies")
    },
    
    /**
     * Debug log - sends message to main process for console output
     * @param message Debug message to log
     */
    debugLog: (message: string): void => {
        ipcRenderer.send("cvp-debug-log", message)
    },
    
    /**
     * Remove all pool event listeners
     */
    removeAllListeners: (): void => {
        ipcRenderer.removeAllListeners("cvp-navigation-complete")
        ipcRenderer.removeAllListeners("cvp-request-prefetch-info")
        ipcRenderer.removeAllListeners("cvp-error")
        ipcRenderer.removeAllListeners("cvp-request-bounds")
    }
}

// ========== Typed Events for React ==========

/**
 * Helper to create a typed event listener hook pattern
 * Usage in React:
 * 
 * useEffect(() => {
 *     return contentViewPoolBridge.onNavigationComplete((articleId) => {
 *         // Handle navigation complete
 *     })
 * }, [])
 */
