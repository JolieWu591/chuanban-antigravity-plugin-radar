---
name: chuanban-antigravity-plugin-radar
description: Install, update, check status, or cleanly uninstall the chuanban-antigravity-plugin-radar user-layer plugin and its local loopback helper for chuanban-antigravity-theme-patch on Windows.
---

# Agent Deployment Contract: `chuanban-antigravity-plugin-radar`

## Scope & Prerequisites
- Target OS: **Windows** (v1.0 native support; macOS/Linux keep-alive & Recycle Bin cleanup are pending).
- Prerequisite: `chuanban-antigravity-theme-patch >= 6.0.0` installed at `~/.gemini/antigravity/theme-patch` (or custom `--target-dir`), with `user/config.json` having `enabled !== false`, `modules.customCss !== false`, and `modules.customJs !== false`.
- Runtime: Node.js `>= 22.0.0`, Git on `PATH`.

## Safety Boundaries
- NEVER modify `chuanban-antigravity-theme-patch/core/*` or `~/.gemini/config/config.json`.
- NEVER remove other `user/custom.{js,css}` plugin marker blocks (e.g., `__AG_PLUGIN_QUOTA_BAR_START__`, `__AG_PLUGIN_SIDEBAR_ENHANCE_START__`).
- NEVER run `rm`, `del`, or permanent deletion commands; `install.mjs uninstall` uses Windows Recycle Bin automatically.
- NEVER commit or expose `user/ecosystem-hub-config.json` (contains a locally generated loopback token).

## Install or Update
1. Clone `https://github.com/JolieWu591/chuanban-antigravity-plugin-radar.git` (or pull latest).
2. Run:
   ```powershell
   node install.mjs install --json
   ```
3. Verify the JSON output reports:
   - `"ok": true`
   - `"runtimeInstalled": true`
   - `"patchDisabled": false`, `"customCssDisabled": false`, `"customJsDisabled": false`
   - `"keepAliveTask.registered": true` (on Windows)
4. Verify status & loopback health:
   ```powershell
   node install.mjs status --json
   ```

## Clean Uninstall
```powershell
node install.mjs uninstall --json
```
This removes only `__AG_PLUGIN_ECOSYSTEM_HUB_START__`..`__AG_PLUGIN_ECOSYSTEM_HUB_END__`, removes the `ChuanbanPluginHubDaemon` scheduled task, and moves `plugin-hub-runtime/`, `sidecar.json` directory, and `.vbs` helper to the Windows Recycle Bin.
