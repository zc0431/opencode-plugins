# Pinned Messages

[中文](README.zh-CN.md)

Pin important OpenCode Desktop messages, browse local Markdown snapshots, and jump back to the original message.

### Screenshots

| Pinned list | Hover preview | Command palette | Right panel | Context menu |
|---|---|---|---|---|
| ![Pinned list](docs/pinned-list.png) | ![Hover preview](docs/hover-preview.png) | ![Command palette](docs/command-palette.png) | ![Right panel](docs/panel.png) | ![Context menu](docs/context-menu.png) |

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
