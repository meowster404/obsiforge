# Contributing to ObsiForge

Thank you for your interest in contributing to **ObsiForge**! Whether you're fixing a bug, improving UI/UX, or adding cloud/modding integrations, this guide will help you get started.

---

## 🛠️ Prerequisites

- **Node.js** 20+ (22 LTS recommended) & **npm**
- **Git**
- Optional for testing local Minecraft servers: **Java 21** (or use ObsiForge's built-in Portable Java Installer)

---

## 🚀 Local Development Setup

1. **Fork & Clone**
   ```bash
   git clone https://github.com/meowster404/obsiforge.git
   cd obsiforge
   ```

2. **Install Dependencies**
   ```bash
   npm install
   ```

3. **Configure Environment**
   ```bash
   cp .env.example .env
   ```
   Fill in your Neon PostgreSQL connection string (`VITE_NEON_DATABASE_URL`) and optional keys (such as `VITE_CURSEFORGE_API_KEY`). **Never commit `.env` or real credentials.**

4. **Run in Development**
   ```bash
   # Start Vite + Electron desktop app together:
   npm run dev

   # Or start the Vite web UI only (uses mockAPI in browser):
   npm run dev:vite
   ```

---

## ✅ Code Quality & Verification

Before opening a Pull Request, ensure TypeScript, Vite, and `oxlint` pass with zero errors and zero warnings:

```bash
npm run build
npx oxlint src
```

### Guidelines
- Follow the existing CSS token system in `src/index.css` (`--bg-main`, `--bg-pane`, `--accent`, `--amethyst`, `--border`) — avoid hardcoded hex colors or native `alert()`/`confirm()`/`prompt()` dialogs (use `notifyError`/`notifySuccess` in `src/utils/toast.ts` and `customConfirm`/`customPrompt` in `src/utils/dialog.ts`).
- Keep Electron IPC handlers in `electron/main.cjs` sanitized with `sanitizeId` and `resolveSafePath`.
- Check [TODO.md](TODO.md) for planned v2.1.0 performance and hosting tasks.

---

## 📦 Packaging Installers

- **Windows (`.exe` NSIS):**
  ```bash
  npm run dist:win
  ```
- **macOS (`.dmg` & `.zip` for Intel `x64` & Apple Silicon `arm64`, run on macOS):**
  ```bash
  npm run dist:mac
  ```

---

## 📝 Pull Request & Commit Format

Use [Conventional Commits](https://www.conventionalcommits.org/):
- `feat: ...` for new features
- `fix: ...` for bug fixes
- `refactor: ...` for code cleanup without behavior changes
- `docs: ...` for documentation updates

Include a brief summary of what changed, how you tested it, and screenshots for UI updates.
