# Contributing to ObsiForge

Thank you for your interest in contributing to **ObsiForge**! Whether you're fixing a bug, improving UI/UX, or adding cloud/modding integrations, this guide will help you get started.

---

## 🛠️ Prerequisites

- **Node.js** 22.12+ (or 24.x / 26.x or later) & **npm**
- **Git**
- Optional for testing local Minecraft servers: **Java 21** (or use ObsiForge's built-in Portable Java Installer)

---

## 🔀 Fork & Branch Workflow

1. **Fork the repository** on GitHub (`meowster404/obsiforge`), then clone **your fork**:
   ```bash
   git clone https://github.com/<your-username>/obsiforge.git
   cd obsiforge
   git remote add upstream https://github.com/meowster404/obsiforge.git
   ```

2. **Keep your fork synced with `upstream/main`**:
   ```bash
   git fetch upstream
   git checkout main
   git rebase upstream/main
   ```

3. **Use standard branch prefixes**:
   - `feature/<short-name>` — new features or integrations
   - `fix/<short-name>` — bug fixes
   - `docs/<short-name>` — documentation updates
   - `ci/<short-name>` — GitHub Actions, build, or test tooling

---

## 🚀 Local Development Setup

1. **Install exact dependencies** (using `npm ci` for reproducible lockfile builds):
   ```bash
   npm ci
   ```

2. **Configure environment variables**:
   ```bash
   cp .env.example .env
   ```
   Set `VITE_API_URL` to your deployed ObsiForge API (see `backend/`) and add optional keys (such as `VITE_CURSEFORGE_API_KEY`). Never put the database URL in a `VITE_` variable; it belongs only on the API server.

3. **Run locally**:
   ```bash
   # Start Vite + Electron desktop app together:
   npm run dev

   # Or start the Vite web UI only (uses mockAPI in browser):
   npm run dev:vite
   ```

---

## ✅ Testing, Lint & Verification

Before opening a Pull Request, verify that tests, lint, TypeScript, and production build all pass:

```bash
npm test
npx oxlint src
npm run build
```

### Pull Request Rules
- Target the `main` branch.
- Ensure all required CI checks (`Build and Lint`, `CodeQL`) pass.
- Fill out `.github/PULL_REQUEST_TEMPLATE.md` completely.

### UI & Security Guidelines
- **Design consistency:** Use the CSS tokens in `src/index.css` (`--bg-main`, `--bg-pane`, `--accent`, `--amethyst`, `--border`) and attach before/after screenshots for UI changes.
- **No native dialogs:** Use `notifyError`/`notifySuccess` (`src/utils/toast.ts`) and `customConfirm`/`customPrompt` (`src/utils/dialog.ts`) instead of `alert()`/`confirm()`/`prompt()`.
- **Security:** Never commit `.env`, `.pem`, `.key`, or credentials. Keep Electron IPC filesystem paths guarded by `sanitizeId` and `resolveSafePath` in `electron/main.cjs`.
- Check [TODO.md](TODO.md) for planned v2.1.0 performance and hosting tasks.

---

## 📦 Packaging Installers

- **Windows (`.exe` NSIS):** `npm run dist:win`
- **macOS (`.dmg` & `.zip` for Intel `x64` & Apple Silicon `arm64`, run on macOS):** `npm run dist:mac`

---

## 📝 Commit Format

Use [Conventional Commits](https://www.conventionalcommits.org/):
- `feat: ...` for new features
- `fix: ...` for bug fixes
- `refactor: ...` for code cleanup without behavior changes
- `docs: ...` for documentation updates
- `ci: ...` for CI/CD and workflow changes
