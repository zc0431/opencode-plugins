# Pinned Messages / 置顶消息

[English](#english) · [中文](#中文)

Pin important OpenCode Desktop messages, browse local Markdown snapshots, and jump back to the original message.

将 OpenCode Desktop 中的重要消息置顶，浏览本地 Markdown 快照，并快速跳回原消息。

---

## English

### Screenshots

| Pinned list | Hover preview | Message details | Right panel |
|---|---|---|---|
| ![Pinned list](docs/pinned-list.png) | ![Hover preview](docs/hover-preview.png) | ![Message details](docs/detail-view.png) | ![Right panel](docs/panel.png) |

### Features

- Pin user and assistant messages from the message context menu.
- Header button with a live pin-count badge.
- Two-row list with role, time, preview, jump, and unpin actions.
- Hover preview with native Markdown, images, and Mermaid diagrams.
- Full message details with a fullscreen view.
- Right-side management panel and `/pinned` command.
- Local Markdown snapshots, backup export, cleanup, and retention limits.
- Simplified Chinese and English UI.

### Complete feature matrix

| Feature | Behavior |
|---|---|
| Message pinning | Pin user or assistant messages from the native message context menu. |
| Header entry | Pin button beside the session summary with a current-session count badge. |
| Badge boundary | Shows the exact count up to 99, then `99+`. |
| Pinned list | Two-row layout: role/time and actions on top, preview below. |
| List styling | Alternating row backgrounds and native dividers. |
| Hover preview | Full Markdown preview beside the pinned popover, with native images and Mermaid. |
| Adaptive preview | Width up to 520pt and height up to 640pt, with internal scrolling. |
| Message details | Click anywhere on a row except its buttons to open full details. |
| Fullscreen details | Native fullscreen dialog with close button and Esc/outside dismissal. |
| Jump | One host request per click, with host-owned paging, scrolling, and highlight. |
| No fake progress | No automatic retry, loading spinner, stop button, or guessed completion state. |
| Unpin | Remove the index record and its snapshot file. |
| Right panel | Full management panel with collapsible Markdown and `/pinned` shortcut. |
| Command palette | `Pinned Messages: Open pinned panel` command. |
| Snapshot storage | Desktop Store keeps references; plugin folder keeps Markdown files. |
| Snapshot states | Loading, ready, missing, read failure, deleted original, and unavailable original. |
| Legacy migration | v3 inline snapshots migrate to files; bare session keys normalize to `local`. |
| Future-safe storage | Unknown future Store versions are preserved instead of downgraded. |
| Data retention | 100 pins/session, 100 sessions, 2M snapshot characters, 10 backups, 48 MiB backup budget. |
| Backup export | Self-contained JSON with index and all snapshots; serialized with destructive actions. |
| Cleanup | Prune only HTTP 404 originals; recent orphan files survive the grace period. |
| Management actions | Open snapshot folder, open index DB folder, export, prune, clear current, clear all. |
| Locale | Simplified Chinese and English catalogs. |
| Accessibility | Descriptive labels include message position, role, and preview. |
| Isolation | Pins are scoped by server and session. |
| Desktop only | Uses native Desktop GUI plugin APIs; no CLI/TUI implementation. |

### Install

#### Option 1 — Global plugin directory (recommended)

Copy the `pinned-messages` folder into:

```text
Windows: %USERPROFILE%\.config\opencode\plugins\pinned-messages
macOS/Linux: ~/.config/opencode/plugins/pinned-messages
```

OpenCode discovers it automatically. No build step is required because `init.js` is committed.

#### Option 2 — Project-only install

Copy the same folder into:

```text
<project>/.opencode/plugins/pinned-messages
```

The plugin is available only in that project.

#### Option 3 — Configure a plugin directory

Add the directory to global or project `opencode.jsonc`:

```jsonc
{
  "plugins": [
    "/absolute/path/to/plugins/pinned-messages"
  ]
}
```

Relative paths resolve from the config file:

```jsonc
{
  "plugins": ["./plugins/pinned-messages"]
}
```

The path must point to a directory, not directly to `init.js`.

#### Option 4 — One-line Windows install

**CMD**

```bat
git clone --depth 1 https://github.com/zc0431/opencode-plugins.git "%USERPROFILE%\opencode-plugins" && (if not exist "%USERPROFILE%\.config\opencode\plugins" mkdir "%USERPROFILE%\.config\opencode\plugins") && xcopy /E /I /Y "%USERPROFILE%\opencode-plugins\plugins\pinned-messages" "%USERPROFILE%\.config\opencode\plugins\pinned-messages"
```

**PowerShell 5.1 / pwsh 7**

```powershell
git clone --depth 1 https://github.com/zc0431/opencode-plugins.git "$env:USERPROFILE\opencode-plugins"; New-Item -ItemType Directory -Force "$env:USERPROFILE\.config\opencode\plugins\pinned-messages" | Out-Null; Copy-Item "$env:USERPROFILE\opencode-plugins\plugins\pinned-messages\*" "$env:USERPROFILE\.config\opencode\plugins\pinned-messages" -Recurse -Force
```

After installation, open **Settings → Extensions → Plugins**, enable **Pinned Messages**, and click **Reload**.

#### Option 5 — Development mode

Run a plugin folder for one launch without installing it globally:

```bash
opencode-desktop --plugin-dir /path/to/plugins/pinned-messages
```

Enable hot reload while developing:

```bash
opencode-desktop --plugin-dir /path/to/plugins/pinned-messages --plugin-hot
```

### Quick start

1. Right-click a message and choose **Pin message**.
2. Click the pin icon beside the session summary button.
3. Hover a row for a Markdown preview.
4. Click a row for full details.
5. Use **Jump** to return to the original message.
6. Use **Unpin** to remove the saved message.

If the message is far away, click **Jump** again. Each click sends one host request; the plugin does not retry automatically.

### Data and privacy

- Pins are stored locally in OpenCode Desktop Store.
- Markdown snapshots are stored in the plugin data directory.
- Export files contain message text and are not encrypted.
- Clearing data is irreversible.
- The plugin does not modify session content or request server-write permissions.

### Limits

| Item | Limit |
|---|---:|
| Pins per session | 100 |
| Stored sessions | 100 |
| Total snapshot characters | 2,000,000 |
| Backup files | 10 |
| Backup byte budget | 48 MiB |

### Troubleshooting

| Symptom | What to do |
|---|---|
| Plugin does not appear | Confirm the folder contains `plugin.toml` and `init.js`, then click **Reload**. |
| Pin icon is missing | Make sure the active session is open and the plugin is enabled. |
| Jump does not move | Click **Jump** again; long sessions may need multiple host requests. |
| Original message was deleted | The snapshot remains available, but **Jump** is disabled. |
| Status stays on “checking” | Click **Reload**; resource state should refresh when the request completes. |
| Language is wrong | Change OpenCode UI language, then click **Reload**. |

### Development

```bash
npm install
npm run check
```

`npm run check` runs type checking, esbuild bundling, and all tests. The build emits a single Desktop-loaded `init.js`.

See [AGENTS.md](AGENTS.md) for architecture and contributor rules, and [TEST_CASES.md](TEST_CASES.md) for scenario coverage.

### Compatibility

- OpenCode Desktop only.
- Target GUI contract: `1.22`.
- Type declarations: `@opencode/plugin` `2.6.7`.
- GUI plugin APIs are experimental and may change between Desktop releases.

---

## 中文

### 截图

| 置顶列表 | 悬停预览 | 消息详情 | 右侧面板 |
|---|---|---|---|
| ![置顶列表](docs/pinned-list.png) | ![悬停预览](docs/hover-preview.png) | ![消息详情](docs/detail-view.png) | ![右侧面板](docs/panel.png) |

以上截图来自新建测试会话，内容为虚构示例。

### 功能

- 在消息右键菜单中置顶用户消息或助手消息。
- 标题栏置顶按钮实时显示数量角标。
- 两行列表展示角色、时间、摘要、跳转和取消置顶。
- 悬停预览原生 Markdown、图片和 Mermaid 图。
- 完整消息详情与全屏查看。
- 保留右侧管理面板和 `/pinned` 命令。
- 本地 Markdown 快照、备份导出、清理和容量限制。
- 简体中文和英文界面。

### 完整功能清单

| 功能 | 行为 |
|---|---|
| 消息置顶 | 在原生消息右键菜单中置顶用户消息或助手消息。 |
| 标题栏入口 | 会话摘要旁显示置顶按钮和当前会话数量角标。 |
| 角标边界 | 99 条以内显示准确数量，超过显示 `99+`。 |
| 置顶列表 | 两行布局：第一行角色/时间与操作栏，第二行摘要。 |
| 列表样式 | 相邻条目交替底色，并使用原生分隔线。 |
| 悬停预览 | 在置顶弹窗旁显示完整 Markdown，支持原生图片和 Mermaid。 |
| 自适应预览 | 宽度最多 520pt、高度最多 640pt，超出后内部滚动。 |
| 消息详情 | 点击消息行除按钮外的任意区域进入完整详情。 |
| 全屏详情 | 原生全屏对话框，支持关闭按钮、Esc 和点击外部关闭。 |
| 跳转 | 每次点击只发送一次宿主请求，由宿主负责翻页、滚动和高亮。 |
| 无假进度 | 不自动重试，不显示加载动画、停止按钮或猜测的完成状态。 |
| 取消置顶 | 删除索引记录和对应快照文件。 |
| 右侧面板 | 完整管理面板，支持 Markdown 展开/收起和 `/pinned` 快捷命令。 |
| 命令面板 | 提供“置顶消息：打开置顶面板”命令。 |
| 快照存储 | Desktop Store 保存引用，插件目录保存 Markdown 文件。 |
| 快照状态 | 加载中、可用、文件缺失、读取失败、原消息已删除、暂不可用。 |
| 旧版迁移 | v3 内联快照迁移为文件，裸 session key 归一为 `local`。 |
| 未来版本保护 | 未知未来 Store 版本不会被自动降级覆盖。 |
| 容量限制 | 每会话 100 条、100 个会话、200 万快照字符、10 份备份、48 MiB 备份预算。 |
| 备份导出 | 自包含 JSON，包含索引和全部快照，并与破坏性操作串行执行。 |
| 清理 | 只按 HTTP 404 清理失效原消息；新孤儿文件保留宽限期。 |
| 管理操作 | 打开快照目录、打开索引数据库目录、导出、清理、清空当前会话、清空全部。 |
| 语言 | 简体中文和英文文案。 |
| 无障碍 | 标签包含消息位置、角色和摘要。 |
| 隔离 | 置顶按服务器和会话隔离。 |
| 平台 | 仅 Desktop，使用原生 GUI 插件 API，不包含 CLI/TUI 实现。 |

### 安装

#### 方式一：全局插件目录（推荐）

将 `pinned-messages` 文件夹复制到：

```text
Windows: %USERPROFILE%\.config\opencode\plugins\pinned-messages
macOS/Linux: ~/.config/opencode/plugins/pinned-messages
```

OpenCode 会自动发现。仓库已包含 `init.js`，普通用户不需要构建。

#### 方式二：仅项目内安装

复制到：

```text
<project>/.opencode/plugins/pinned-messages
```

只在该项目中生效。

#### 方式三：配置插件目录

在全局或项目 `opencode.jsonc` 中添加：

```jsonc
{
  "plugins": [
    "/absolute/path/to/plugins/pinned-messages"
  ]
}
```

也可以使用相对路径：

```jsonc
{
  "plugins": ["./plugins/pinned-messages"]
}
```

路径必须是文件夹，不能直接指向 `init.js`。

#### 方式四：Windows 一行安装

**CMD**

```bat
git clone --depth 1 https://github.com/zc0431/opencode-plugins.git "%USERPROFILE%\opencode-plugins" && (if not exist "%USERPROFILE%\.config\opencode\plugins" mkdir "%USERPROFILE%\.config\opencode\plugins") && xcopy /E /I /Y "%USERPROFILE%\opencode-plugins\plugins\pinned-messages" "%USERPROFILE%\.config\opencode\plugins\pinned-messages"
```

**PowerShell 5.1 / pwsh 7**

```powershell
git clone --depth 1 https://github.com/zc0431/opencode-plugins.git "$env:USERPROFILE\opencode-plugins"; New-Item -ItemType Directory -Force "$env:USERPROFILE\.config\opencode\plugins\pinned-messages" | Out-Null; Copy-Item "$env:USERPROFILE\opencode-plugins\plugins\pinned-messages\*" "$env:USERPROFILE\.config\opencode\plugins\pinned-messages" -Recurse -Force
```

安装后打开 **Settings → Extensions → Plugins**，启用 **Pinned Messages**，点击 **Reload**。

#### 方式五：开发模式

临时运行插件目录，不修改全局安装：

```bash
opencode-desktop --plugin-dir /path/to/plugins/pinned-messages
```

开发时启用热重载：

```bash
opencode-desktop --plugin-dir /path/to/plugins/pinned-messages --plugin-hot
```

### 快速开始

1. 右键消息，选择 **置顶消息**。
2. 点击会话摘要按钮旁的置顶图标。
3. 悬停消息行查看 Markdown 预览。
4. 点击消息行查看完整详情。
5. 点击 **跳转** 回到原消息。
6. 点击 **取消** 移除置顶。

消息较远时连续点击 **跳转** 即可。每次点击只发送一次宿主请求，插件不会自动重试。

### 数据与隐私

- 置顶索引保存在 OpenCode Desktop 本地 Store。
- Markdown 快照保存在插件数据目录。
- 导出文件包含消息正文，且未加密。
- 清空数据不可恢复。
- 插件不修改会话内容，也不请求服务器写入权限。

### 容量限制

| 项目 | 限制 |
|---|---:|
| 每会话置顶数 | 100 |
| 保留会话数 | 100 |
| 快照总字符数 | 2,000,000 |
| 备份文件数 | 10 |
| 备份字节预算 | 48 MiB |

### 常见问题

| 现象 | 处理 |
|---|---|
| 插件不显示 | 确认目录中有 `plugin.toml` 和 `init.js`，然后点击 **Reload**。 |
| 没有置顶图标 | 确认当前有活动会话，且插件已启用。 |
| 跳转没反应 | 长会话可能需要多次点击 **跳转**。 |
| 原消息已删除 | 快照仍可查看，但 **跳转** 会禁用。 |
| 一直显示正在检查 | 点击 **Reload**，资源请求完成后应刷新状态。 |
| 界面语言不对 | 切换 OpenCode 界面语言后点击 **Reload**。 |

### 开发

```bash
npm install
npm run check
```

`npm run check` 依次执行类型检查、esbuild 打包和全部测试，最终生成单文件 `init.js`。

架构与协作规则见 [AGENTS.md](AGENTS.md)，场景覆盖见 [TEST_CASES.md](TEST_CASES.md)。

### 兼容性

- 仅支持 OpenCode Desktop。
- 目标 GUI 契约：`1.22`。
- 类型声明：`@opencode/plugin` `2.6.7`。
- GUI 插件 API 仍处于实验阶段，可能随 Desktop 版本变化。
