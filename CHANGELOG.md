# Changelog

All notable changes to ObsiForge are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and uses Semantic Versioning (with `b` suffix for beta releases).

## [Unreleased]

### Added
- Architecture, Development, Testing, Troubleshooting, and Security documentation under `docs/`.
- Expanded Vitest test suite covering ANSI/Minecraft log parsing, custom dialog state, theme preferences, and static Electron security configuration/preload bridge checks.
- Release changelog and documentation links in `README.md`.

## [2.0.0b] - 2026-12-17

### Added
- **Multi-Cloud & Hybrid Hosting**: Support for Oracle Cloud (OCI), AWS EC2, Google Cloud (GCP), Microsoft Azure, Tailscale Mesh VPN, and Aternos Wake-on-Join TCP proxy.
- **Bedrock & Crossplay**: Bedrock Dedicated Server lifecycle support and GeyserMC + Floodgate one-click crossplay installation.
- **Dual Mod Browser & Compatibility Checks**: Modrinth + CurseForge browsing with strict loader/version compatibility validation and starter mod pre-selection (e.g., Fabric API).
- **Backups & Google Drive**: Automated backup scheduler and Google Drive world backup integration (`backup:to-google-drive`), plus local World Save Importer/Exporter.
- **Redesigned Control Plane UI**: 58px icon-rail navigation, Obsidian Violet default theme with 4 theme presets, custom non-blocking toast notifications, and custom modal dialogs.
- **Cross-Platform Packaging & Auto-Updater**: macOS (`x64` Intel & `arm64` Apple Silicon `.dmg`/`.zip`), Windows (`x64` & `arm64` custom NSIS installer), and silent `/S` in-app update installer.
- **Open-Source Infrastructure**: MIT `LICENSE`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`, issue/PR templates, `CODEOWNERS`, CodeQL, and PR validation CI.

### Changed
- Scoped `ConsoleView` inside `ConfigView` and scoped `CloudNetworkView` to the active server's `hostService`.
- Gated `.github/workflows/build-and-release.yml` release publishing strictly to `v*` tags and manual `workflow_dispatch`.
