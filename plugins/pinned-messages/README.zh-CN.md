# 置顶消息

[English](README.md)

将 OpenCode Desktop 中的重要消息置顶，浏览本地 Markdown 快照，并快速跳回原消息。

### 截图

| 置顶列表 | 悬停预览 | 命令面板 | 右侧面板 | 右键菜单 |
|---|---|---|---|---|
| ![置顶列表](docs/pinned-list.png) | ![悬停预览](docs/hover-preview.png) | ![命令面板](docs/command-palette.png) | ![右侧面板](docs/panel.png) | ![右键菜单](docs/context-menu.png) |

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
