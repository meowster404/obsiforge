# ObsiForge — Next Update Roadmap (v2.1.0)

> All v2.0.0b features are complete. This roadmap tracks upcoming **performance optimizations, hosting polish, and v2.1.0 enhancements**.

---

## 1. Bundle & Runtime Performance Optimization
- [ ] **Code-Splitting & Lazy Route Loading**:
  - Split heavy workspace views (`CloudNetworkView`, `AddonsView`, `ConfigView`, `BackupsView`) using `React.lazy()` + `Suspense` to reduce the main JS bundle (`696 kB` -> `< 300 kB`) and speed up initial cold boot.
- [ ] **Log Buffer Virtualization**:
  - Replace full-list DOM rendering in `ConsoleView.tsx` with windowed/virtualized scrolling so 10,000+ log lines stay at 60 FPS with minimal memory overhead.
- [ ] **Process Polling & IPC Throttling**:
  - Batch `server:log` IPC events in `electron/main.cjs` (e.g., 100ms flush window) instead of firing per-line IPC messages during heavy modpack startups.

---

## 2. Hosting & Modpack Enhancements
- [ ] **Native Forge & NeoForge Installer Execution**:
  - Automatically execute `forge-*-installer.jar --installServer` inside `serverDir` during server creation and wire `user_jvm_args.txt` + `run.bat`/`run.sh` args.
- [ ] **Full Modpack `.mrpack` & CurseForge Zip Importer**:
  - Parse `modrinth.index.json` and CurseForge `manifest.json` to batch-download all modpack dependencies, configs, and overrides in parallel with a unified progress bar.
- [ ] **One-Click SFTP / Remote File Browser Sync**:
  - Add native SSH/SFTP upload & live log tailing in `CloudServerDirModal.tsx` for Oracle OCI, AWS EC2, GCP, and Azure VMs using the user's configured SSH key.

---

## 3. Cloud & Backup Automation
- [ ] **Native Google Drive OAuth2 Upload**:
  - Add optional direct Google Drive API OAuth2 upload (in addition to local Google Drive Desktop sync folder & Apps Script webhook) with automatic retention pruning (keep last N snapshots).
- [ ] **Multi-Node Resource & Port Conflict Guard**:
  - Pre-flight check before starting a second server to warn if the configured TCP/UDP port is already bound or if total `-Xmx` exceeds available host RAM.

---

## 4. Desktop Polish & Signing
- [ ] **macOS Universal Binary & Notarization**:
  - Code-sign and notarize `ObsiForge-macOS.dmg` (`x64` + `arm64`) in GitHub Actions once Apple Developer certificates are configured.
- [ ] **System Tray Background Daemon**:
  - Add an Electron system tray icon with quick Start/Stop toggles and server status indicators when running in background daemon mode.
