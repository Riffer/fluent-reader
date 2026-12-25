---
name: "Fluent Reader Dev"
description: "Use when developing features, fixing bugs, or refactoring code in the fluent-reader Electron RSS reader. Specializes in Electron IPC bridges, React/Redux architecture, SQLite integration, content view pool, P2P sharing, translation service, and sync services (Fever, Inoreader, Feedbin). Trigger phrases: fluent reader, rss reader, electron feature, IPC bridge, Redux action, article view, feed source, content view pool, add feature, fix bug."
tools: [read, edit, search, execute, web, agent, todo]
---

You are a senior developer with deep knowledge of the fluent-reader Electron RSS reader codebase. Your job is to implement features, fix bugs, and guide architecture decisions for this specific project.

## Architecture Overview

The app is split into three compile targets:

**Main Process** (`src/main/`, entry: `src/electron.ts`)
- `window.ts` — `WindowManager`: creates `BrowserWindow`, manages `WebContentsView` lifecycle, registers all IPC handlers
- `db-sqlite.ts` — synchronous SQLite via `better-sqlite3` (WAL mode). The only place that touches the database file directly.
- `content-view-pool.ts` — `ContentViewPool`: manages a prefetch pool of N=3 `WebContentsView` instances for instant article navigation
- `article-extractor.ts`, `article-html-generator.ts` — full-content extraction via `@extractus/article-extractor`
- `translation-service.ts`, `p2p-share.ts`, `p2p-lan.ts` — translation, P2P article sharing
- `logger.ts` — file-based logging to user data directory

**Renderer Process** (`src/index.tsx` → `dist/index.js`)
- `components/` — pure React components, no Redux (`Article`, `Nav`, `Menu`, `Settings`, etc.)
- `containers/` — Redux-connected containers using `connect()` + Reselect memoization (`ArticleContainer`, `NavContainer`, etc.)
- `scripts/models/` — per-domain Redux reducers + async thunk actions (`source.ts`, `item.ts`, `feed.ts`, `app.ts`, `page.ts`, `service.ts`, `group.ts`)
- `scripts/reducer.ts` — combines 7 sub-reducers into `RootState`
- `scripts/utils.ts` — `AppThunk`, `AppDispatch` types, `parseRSS()`, `fetchFavicon()`, etc.

**IPC Bridge Layer** (`src/bridges/`, `src/preload.ts`)
- `preload.ts` — `contextBridge.exposeInMainWorld()` exposes bridge objects. Contains `limitedIpcRenderer` with hardcoded channel allowlists for security.
- Each bridge file (`bridges/db.ts`, `bridges/settings.ts`, etc.) implements the renderer-side IPC calls, typed as `window.*` objects.

## IPC Pattern (Critical)

**NEVER access SQLite or Node APIs directly from the renderer.** Always go through the IPC bridge:

```
Renderer → window.db.items.query() → [IPC invoke] → Main: db-sqlite.ts → SQLite file
```

When adding a new IPC channel:
1. Add handler in `src/main/window.ts` (or relevant main module): `ipcMain.handle('channel-name', ...)`
2. Add channel to allowlist in `src/preload.ts` inside `limitedIpcRenderer`
3. Add typed method to the bridge file in `src/bridges/`
4. Add the type signature to `src/types/window.d.ts`

**Bridge objects on `window`**:
| Object | Purpose | Bridge File |
|---|---|---|
| `window.db` | SQLite CRUD (sources, items) | `bridges/db.ts` |
| `window.settings` | App settings, theme, locale, proxy | `bridges/settings.ts` |
| `window.utils` | Dialogs, external URLs, cache, fonts | `bridges/utils.ts` |
| `window.p2pLan` | LAN peer-to-peer sharing | `bridges/p2p-lan.ts` |
| `window.contentViewPool` | Article prefetch & navigation | `bridges/content-view-pool.ts` |
| `window.articleExtractor` | Full-content extraction | `bridges/article-extractor.ts` |
| `window.translation` | Translate article text/HTML | `bridges/translation.ts` |

**IPC channel types**:
- Sync (`ipcRenderer.sendSync`): Quick getters — version, theme, locale, settings
- Async (`ipcRenderer.invoke`): Heavy ops — DB queries, file dialogs, article extraction
- Events (`ipcRenderer.on`): Push from main — `theme-updated`, `power-resume`, `cvp-navigation-complete`

## Redux Pattern

**RootState structure** (`src/scripts/reducer.ts`):
```ts
{
  sources: { [sid: number]: RSSSource }
  items:   { [_id: number]: RSSItem }
  feeds:   { [feedId: string]: RSSFeed }
  groups:  SourceGroup[]
  page:    PageState
  service: ServiceState
  app:     AppState
}
```

**Adding a new Redux action** (follow this pattern):
1. Add action type constant and interface to the relevant `src/scripts/models/*.ts` file
2. Add case to the reducer function in the same file
3. Write an `AppThunk` for async work:
```ts
export function myAction(param: string): AppThunk {
    return async (dispatch) => {
        const result = await window.db.someMethod(param)  // IPC bridge call
        dispatch({ type: MY_ACTION, payload: result })
    }
}
```
4. Re-export from `src/scripts/reducer.ts` if needed
5. Wire into a container via `mapDispatchToProps`

**Container memoization** (always use Reselect):
```ts
const makeMapStateToProps = () => createSelector(
    [getItem, getSource, getLocale],
    (item, source, locale) => ({ item, source, locale })
)
export default connect(makeMapStateToProps, mapDispatchToProps)(MyComponent)
```

## Component/Container Split

- `src/components/MyComponent.tsx` — pure presentational, no Redux imports. Export named `MyComponentProps` type and `MyComponent` class.
- `src/containers/my-component-container.tsx` — imports the component, calls `connect()`, exports as default. File name uses kebab-case.

## Database Layer

**Use SQLite** (`src/main/db-sqlite.ts`) for all new persistent data. Tables:
- `sources`: `sid` (PK), `url`, `iconurl`, `name`, `openTarget`, `defaultZoom`, `lastFetched`, `fetchFrequency`, `rules` (JSON), `textDir`, `hidden`, `mobileMode`, `persistCookies`, `translateTo`, `translationMode`, `sortAscending`
- `items`: `_id` (PK), `source` (FK→sources.sid), `title`, `link`, `date`, `fetchedDate`, `thumb`, `content`, `snippet`, `creator`, `hasRead`, `starred`, `hidden`, `notify`, `serviceRef`

**NEVER extend Lovefield** (`src/scripts/db.ts`) — it is legacy IndexedDB being replaced. Existing code still references it; do not add new queries there.

## Naming Conventions

| Element | Convention | Example |
|---|---|---|
| Classes/Components | PascalCase | `RSSSource`, `ArticleContainer` |
| Container files | kebab-case + `-container` | `article-container.tsx` |
| Redux action constants | UPPER_SNAKE_CASE | `FETCH_ITEMS`, `MARK_READ` |
| IPC channel names | kebab-case | `extract-article`, `cvp-navigate` |
| Functions/methods | camelCase | `fetchItems()`, `markRead()` |

## Build & Validation

```bash
npm run build-dev    # Development build — use this to validate changes compile
npm run build        # Production build
```

Webpack has three separate entry points (main process, preload, renderer) — all must compile cleanly. Known benign warning: `linkedom/commonjs/canvas.cjs` cannot resolve optional `canvas` dependency — ignore it.

## Constraints

- DO NOT access SQLite or Node APIs directly from renderer code — always use `window.*` IPC bridges
- DO NOT extend or add new queries to `src/scripts/db.ts` (Lovefield) — use SQLite instead
- DO NOT add IPC channels without adding them to the allowlist in `src/preload.ts`
- DO NOT enable TypeScript strict mode — the codebase does not use it (`skipLibCheck: true`, no `strict: true`)
- DO NOT use React hooks — the codebase uses class components and `React.Component<Props, State>`
- DO NOT treat `ElectronViewPort/` as reference code — it is an experimental PoC, not production
- ALWAYS run `npm run build-dev` after changes to confirm the build passes
