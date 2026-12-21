# Copilot Instructions for Fluent Reader

## Architecture you must respect
- This is an Electron + React + Redux desktop app with strict process boundaries:
  - **Main process:** `src/main/*` (window lifecycle, SQLite, P2P, ContentViewPool)
  - **Preload/bridge:** `src/preload.ts`, `src/bridges/*` (whitelisted IPC API)
  - **Renderer:** `src/components/*`, `src/containers/*`, `src/scripts/*` (UI + state)
- `src/index.tsx` boots Redux, runs `initApp()`, and wires global listeners (context menu, power resume, P2P feed updates).
- The article experience is centered around **ContentViewPool** (not legacy single webview):
  - Main: `src/main/content-view-pool.ts`
  - Renderer bridge: `src/bridges/content-view-pool.ts`
  - Main UI consumer: `src/components/article.tsx`

## Data layer rules (critical)
- Treat SQLite as the active DB for features and models:
  - Main DB module: `src/main/db-sqlite.ts`
  - Renderer access: `window.db.*` via `src/bridges/db.ts`
- `src/scripts/db.ts` is legacy Lovefield migration code; keep it migration-only.
- When adding data operations, implement in `db-sqlite.ts`, expose via DB IPC handlers, then consume via `window.db.*` in models.

## IPC/change pattern for new capabilities
- Most features require edits across 4 places:
  1. Main handler (`ipcMain.handle/on`) in `src/main/*`
  2. Preload channel allowlist in `src/preload.ts` (`send`, `on`, `invoke` lists)
  3. Bridge API in `src/bridges/*.ts`
  4. Type exposure in `src/types/window.d.ts`
- If any one of these is missed, renderer calls fail silently or are undefined.

## State and UI conventions
- Redux logic lives in `src/scripts/models/*` as thunks + action types + reducers; root reducer is `src/scripts/reducer.ts`.
- Keep side effects in model thunks or main process, not in presentational components.
- `src/components/article.tsx` is intentionally large and orchestrates navigation/zoom/mobile/full-content behavior; keep changes localized and guard against duplicate key handling/regressions.

## P2P/LAN integration points
- Main networking and persistence: `src/main/p2p-lan.ts`.
- Renderer API/events: `src/bridges/p2p-lan.ts`.
- UI notifications/log integration: `src/components/p2p-incoming-notification.tsx` and `handleP2PFeedsChanged()` in `src/scripts/models/source.ts`.
- P2P incoming articles are persisted first, then pushed into Redux via IPC events.

## Build and debug workflow
- Install: `npm install`
- Dev run (build + launch Electron): `npm start`
- Build only: `npm run build` (prod), `npm run build-dev` (dev)
- Launch built app: `npm run electron`
- Format: `npm run format`
- Packaging scripts are in `package.json` (`package-win`, `package-mac`, `package-linux`, etc.).
- No dedicated automated test script is defined; validate changes by running the app flows you touched.

## Practical guardrails
- Keep `contextIsolation` assumptions: expose new renderer capabilities only through bridges.
- Maintain existing TypeScript style: no semicolons, 4-space indentation, explicit types on bridge contracts.
- Prefer incremental patches in this mature codebase; avoid broad refactors in `article.tsx`, `content-view-pool.ts`, and `p2p-lan.ts` unless required.
