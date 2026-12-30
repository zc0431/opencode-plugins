# opencode-plugins

[中文](README.zh-CN.md)

OpenCode Desktop plugins maintained by [@zc0431](https://github.com/zc0431).

### Screenshots

| Pinned list | Hover preview | Command palette |
|---|---|---|
| ![Pinned list](plugins/pinned-messages/docs/pinned-list.png) | ![Hover preview](plugins/pinned-messages/docs/hover-preview.png) | ![Command palette](plugins/pinned-messages/docs/command-palette.png) |

| Right panel | Context menu |
|---|---|
| ![Right panel](plugins/pinned-messages/docs/panel.png) | ![Context menu](plugins/pinned-messages/docs/context-menu.png) |

### Plugins

| Plugin | Description | User docs | Agent docs |
|---|---|---|---|
| [Pinned Messages](plugins/pinned-messages/README.md) | Pin session messages, browse Markdown snapshots, preview on hover, and jump back to the original message. | [README](plugins/pinned-messages/README.md) | [AGENTS.md](plugins/pinned-messages/AGENTS.md) |

### Quick install (Windows)

Run one line in CMD:

```bat
git clone --depth 1 https://github.com/zc0431/opencode-plugins.git "%USERPROFILE%\opencode-plugins" && (if not exist "%USERPROFILE%\.config\opencode\plugins" mkdir "%USERPROFILE%\.config\opencode\plugins") && xcopy /E /I /Y "%USERPROFILE%\opencode-plugins\plugins\pinned-messages" "%USERPROFILE%\.config\opencode\plugins\pinned-messages"
```

Or PowerShell 5.1 / pwsh 7:

```powershell
git clone --depth 1 https://github.com/zc0431/opencode-plugins.git "$env:USERPROFILE\opencode-plugins"; New-Item -ItemType Directory -Force "$env:USERPROFILE\.config\opencode\plugins\pinned-messages" | Out-Null; Copy-Item "$env:USERPROFILE\opencode-plugins\plugins\pinned-messages\*" "$env:USERPROFILE\.config\opencode\plugins\pinned-messages" -Recurse -Force
```

Open **Settings → Extensions → Plugins**, enable **Pinned Messages**, and click **Reload**.

See the plugin README for project-level install, `opencode.jsonc`, development mode, screenshots, privacy notes, and troubleshooting.

### Development

Each plugin is self-contained. Read its `AGENTS.md` before changing code and run its documented local gate.
