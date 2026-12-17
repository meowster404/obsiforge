# Testing Guide

ObsiForge uses **Vitest** for automated unit tests, **Oxlint** for static linting, and **TypeScript + Vite** (`npm run build`) for type and bundle verification.

## Running Checks Locally

Run the following commands before submitting a pull request:

```bash
npm test
npx oxlint src
npm run build
```

## Automated CI Checks

GitHub Actions (`.github/workflows/pr-validation.yml`) runs the following checks on every Pull Request and push to `main`:

- Unit tests (`npm test`).
- Oxlint checks on the source directory (`npx oxlint src`).
- TypeScript compilation and production build (`npm run build`).

## Test Structure

Tests live under `src/utils/__tests__/` and `electron/__tests__/`:

- `src/utils/__tests__/obsiforge.test.ts` — Core utilities (`cleanMinecraftAddress`, `generateObsiForgeAddress`, `GitHubUpdaterService.isNewerVersion`, `pushToast`/`dismissToast`).
- `src/utils/__tests__/securityAndUtils.test.ts` — ANSI/Minecraft log sanitization (`cleanMinecraftText`, `getLogLevel`, `getLineColor`), custom dialog controller (`customConfirm`, `customPrompt`, `resolveActiveDialog`), and theme preference loading (`THEME_PRESETS`, `loadAppPreferences`).
- `electron/__tests__/security.test.mjs` — Static source checks for BrowserWindow isolation settings (`nodeIntegration: false`, `contextIsolation: true`) and contextBridge exposure.

## Writing New Tests

1. Place unit test files alongside `src/utils/__tests__/*.test.ts`.
2. Keep tests deterministic and offline-safe:
   - Do not make live network calls to GitHub, Modrinth, CurseForge, or cloud provider APIs.
   - Mock `localStorage` or `window` globals cleanly when running in Vitest's Node environment.
3. For Electron IPC changes (`electron/main.cjs` and `electron/preload.cjs`):
   - Verify that `nodeIntegration` remains `false` and `contextIsolation` remains `true`.
   - Ensure any new `ipcMain.handle` channel is explicitly wrapped in `electron/preload.cjs` and typed in `src/types/electron.d.ts`.

## Packaging Verification

Before tagging a release (`v*`), verify desktop packaging locally if you have the target OS:

- Windows: `npm run dist:win` (outputs to `release/`)
- macOS: `npm run dist:mac` (outputs Intel `x64` and Apple Silicon `arm64` `.dmg`/`.zip` to `release/`)
