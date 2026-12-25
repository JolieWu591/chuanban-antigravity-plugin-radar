# Chuanban Antigravity Plugin Radar

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![chuanban theme patch](https://img.shields.io/badge/chuanban--theme--patch-%3E%3D%206.0.0-4a7a8c.svg)](https://github.com/Anarcadia/chuanban-antigravity-theme-patch)
[![Platform](https://img.shields.io/badge/Platform-Windows%20v1.0-3F6E7A.svg)](#适用范围与平台路线)
[![Zero ASAR](https://img.shields.io/badge/Zero--ASAR-user%2F%20layer%20only-5a8f69.svg)](#技术实现与安全边界)

面向 [chuanban-antigravity-theme-patch](https://github.com/Anarcadia/chuanban-antigravity-theme-patch) 的 **社区插件生态雷达与一键更新面板**（`user/` 扩展槽 + 本地回环守护助手）。

在「系统设置 → 常规设置 → 外观」版本更新行下方新增 **「社区插件生态」** 行与可折叠详情抽屉，随主补丁 **「检查更新」** 按钮自动联动，让你在一个界面内掌握所有船板衍生社区插件的更新与动态——不修改 `core/` 内核、不修改 `app.asar`、与 `ghang` / `wysxxx` 等已有 `user/` 插件标记块完全共存。

---

## 核心功能

### 1. 已装社区插件统一查更新 & 选择性原地更新
- **`user/` 层插槽插件**：自动检测 `ghang/ghang-antigravity-local-ui`、`wysxxx/antigravity-sidebar-enhance` 的本地 Git 仓库与远端 HEAD 差异，展示待更新 Commit 摘要，支持**单选或批量一键 `git pull --ff-only` + `install.mjs` 原地热更新**（约 2.5s 自动热生效）。
  - 若某个可选插件尚未安装，自动跳过不报伪错误；若已挂载到 `custom.js` 但未在默认目录找到 Git 克隆，则显示「已挂载 · 无本地仓」并提供一键复制给 Agent 的更新指令（也可在 `ecosystem-hub-config.json` 中通过 `repoDirs` 自定义仓库路径）。
- **原生 `plugins/` 社区插件**：自动扫描 `~/.gemini/config/plugins/` 下已安装的社区原生插件（含已在插件管理中禁用、例如由其他面板托管的 `shixiaogaoya/chuanban-antigravity-diag`，禁用项会标注「已禁用」并照常检测更新），对比 GitHub Release 最新版本并提供发行说明外链与一键复制更新提示词；若启用中的插件已在宿主外观设置页挂载自己的独立更新行（如 `chuanban-diag`），本面板会自动去重避免重复展示，同时仍将其排除在「社区新插件发现」之外。

### 2. 社区新插件自动发现雷达
- 解析 `Anarcadia/chuanban-antigravity-theme-patch` 上游 `README.md` 的「社区衍生与进阶扩展」目录，自动对比本机已装与已知列表；主仓新收录第三方社区插件时自动高亮徽章提示，支持一键复制安装提示词或点击「忽略」。

### 3. 插件 2（`guiyulou-antigravity-sidebar`）Windows 原生适配监测
- 自动追踪上游 `sidecar.json`、`README.md` 与船板主仓描述中的 Windows 适配信号，从「暂未原生支持」变为「检测到适配变化 / 已支持」时第一时间提醒。

### 4. 外观与双语深度对齐
- 完整复用船板主题补丁设置页样式变量，自适应莫兰迪、`Absolutely！`、原版浅色、暖纸深色与深海冷碳 5 套主题，并随 `[ EN | 中文 ]` 即时切换界面语言；容器标注 `data-ag-plugin-ui="1"` 与 `data-ag-no-i18n="1"`，零误翻风险。

---

## 适用范围与平台路线

- **前置要求**：
  - 已安装并启用 [chuanban-antigravity-theme-patch](https://github.com/Anarcadia/chuanban-antigravity-theme-patch)（`>= 6.0.0`），且 `user/config.json` 未关闭总开关或 `customCss` / `customJs` 模块。
  - **Node.js `>= 22.0.0`** 与 **Git**。
- **平台支持**：
  - **Windows（v1.0 原生支持）**：内置稳定运行时目录部署（`user/plugin-hub-runtime/`）、`sidecar.json` 注册与 Windows 计划任务保活（`ChuanbanPluginHubDaemon`）。
  - **macOS / Linux（待适配）**：前端标记块与本地 HTTP 服务已跨平台，计划任务保活与回收站卸载脚本当前仅面向 Windows，将在后续版本补充 launchd / systemd 适配。

---

## 快速安装与卸载

### 方式一：直接交给 AI Agent 安装（推荐）

复制下面这段话发给 Antigravity / Claude Code / Codex：

> 请帮我把 `https://github.com/JolieWu591/chuanban-antigravity-plugin-radar` 安装到当前机器的 `chuanban-antigravity-theme-patch` 用户层：先阅读仓库里的 `SKILL.md`，确认本机已安装船板主题补丁且 `user/config.json` 中 `enabled`、`modules.customCss`、`modules.customJs` 均未关闭，再克隆仓库执行 `node install.mjs install --json` 并核对安装与服务状态；不要修改船板 `core/` 内核，也不要影响已有其他 `user/` 插件。

### 方式二：命令行手动安装

```powershell
git clone https://github.com/JolieWu591/chuanban-antigravity-plugin-radar.git
cd chuanban-antigravity-plugin-radar

# 安装或原地更新（自动部署独立运行时到 user/plugin-hub-runtime/，2.5s 内热重载生效）
node install.mjs install --json

# 查看挂载、运行时、Sidecar 与保活任务状态
node install.mjs status --json

# 运行单元测试（零外部依赖）
npm test
```

> **稳定运行设计**：安装器会将 `server.mjs` 和 `core.mjs` 自动部署到 `~/.gemini/antigravity/theme-patch/user/plugin-hub-runtime/`，即便后续删掉临时克隆目录也不会影响后台助手运行。
>
> **自定义目录 / 自定义仓库路径**：
> - 支持 `--target-dir <path>` 指定 `theme-patch/user` 目录。
> - 如果你的 `ghang` / `wysxxx` 仓库克隆在其他位置，可在 `user/ecosystem-hub-config.json` 中追加：
>   ```json
>   {
>     "repoDirs": {
>       "ghang": "D:\\Repos\\ghang-antigravity-local-ui",
>       "wysxxx": "D:\\Repos\\antigravity-sidebar-enhance"
>     }
>   }
>   ```

### 一键干净卸载

```powershell
node install.mjs uninstall --json
```

卸载仅剥离 `custom.js` / `custom.css` 中的 `__AG_PLUGIN_ECOSYSTEM_HUB_START__` ～ `__AG_PLUGIN_ECOSYSTEM_HUB_END__` 标记块，取消 Windows 计划任务，并将 `plugin-hub-runtime/`、Sidecar 配置和 `.vbs` 脚本安全移入 **Windows 回收站**，完整保留其他插件与你的自定义配置。

---

## 技术实现与安全边界

- **零 `core/` 侵入**：仅通过独立注释标记块维护 `user/custom.{js,css}`，船板主题升级时自动保留；若需排障，可执行 `node ~/.gemini/antigravity/theme-patch/install.mjs verify --safe-mode` 一键隔离。
- **纯本机回环 + Token 鉴权**：`server.mjs` 仅监听 `127.0.0.1`（默认端口 `47891`），强制校验安装时在本地随机生成的 256-bit `X-Plugin-Hub-Token` 与回环 `Origin`（含 PNA 头部）。
- **白名单原地更新**：`/api/update` 仅接受预定义的受管插件 ID 白名单，只执行 `git pull --ff-only` 与对应插件的 `install.mjs install --json`。
- **零遥测与零凭据访问**：不读取任何账号 OAuth 凭据或系统钥匙串，不修改客户端 `.asar` 或签名，不主动操作对话流。

---

## 开源许可

本项目基于 [MIT License](./LICENSE) 开源。运行底座与生态规范致谢：
- [Anarcadia/chuanban-antigravity-theme-patch](https://github.com/Anarcadia/chuanban-antigravity-theme-patch)
- [ghang/ghang-antigravity-local-ui](https://github.com/ghang/ghang-antigravity-local-ui)
- [wysxxx/antigravity-sidebar-enhance](https://github.com/wysxxx/antigravity-sidebar-enhance)
