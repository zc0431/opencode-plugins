# opencode-plugins

[English](README.md)

由 [@zc0431](https://github.com/zc0431) 维护的 OpenCode Desktop 插件集合。

### 截图预览

| 置顶列表 | 悬停预览 | 命令面板 |
|---|---|---|
| ![置顶列表](plugins/pinned-messages/docs/pinned-list.png) | ![悬停预览](plugins/pinned-messages/docs/hover-preview.png) | ![命令面板](plugins/pinned-messages/docs/command-palette.png) |

| 右侧面板 | 右键菜单 |
|---|---|
| ![右侧面板](plugins/pinned-messages/docs/panel.png) | ![右键菜单](plugins/pinned-messages/docs/context-menu.png) |

### 插件

| 插件 | 说明 | 用户文档 | Agent 文档 |
|---|---|---|---|
| [Pinned Messages](plugins/pinned-messages/README.md) | 置顶会话消息、浏览 Markdown 快照、悬停预览并跳回原消息。 | [README](plugins/pinned-messages/README.md) | [AGENTS.md](plugins/pinned-messages/AGENTS.md) |

### Windows 一行安装

CMD：

```bat
git clone --depth 1 https://github.com/zc0431/opencode-plugins.git "%USERPROFILE%\opencode-plugins" && (if not exist "%USERPROFILE%\.config\opencode\plugins" mkdir "%USERPROFILE%\.config\opencode\plugins") && xcopy /E /I /Y "%USERPROFILE%\opencode-plugins\plugins\pinned-messages" "%USERPROFILE%\.config\opencode\plugins\pinned-messages"
```

PowerShell 5.1 / pwsh 7：

```powershell
git clone --depth 1 https://github.com/zc0431/opencode-plugins.git "$env:USERPROFILE\opencode-plugins"; New-Item -ItemType Directory -Force "$env:USERPROFILE\.config\opencode\plugins\pinned-messages" | Out-Null; Copy-Item "$env:USERPROFILE\opencode-plugins\plugins\pinned-messages\*" "$env:USERPROFILE\.config\opencode\plugins\pinned-messages" -Recurse -Force
```

打开 **Settings → Extensions → Plugins**，启用 **Pinned Messages**，点击 **Reload**。

项目级安装、`opencode.jsonc` 配置、开发模式、截图、隐私说明和排错见插件 README。

### 开发

每个插件独立维护。修改代码前先阅读对应 `AGENTS.md`，并运行其中要求的本地检查。
