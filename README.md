# opencode-plugins

OpenCode Desktop plugins maintained by [@zc1789284658](https://github.com/zc1789284658).

## Plugins

| Plugin | Description | Local docs | Agent docs |
|---|---|---|---|
| [Pinned Messages](plugins/pinned-messages/README.md) | Pin session messages, browse snapshots, and jump back to the original message. | [README](plugins/pinned-messages/README.md) | [AGENTS.md](plugins/pinned-messages/AGENTS.md) |

## Install a plugin locally

Clone this repository, then point OpenCode Desktop at the plugin directory with `--plugin-dir`:

```bash
opencode --plugin-dir "$PWD/plugins/pinned-messages"
```

Open **Settings → Extensions → Plugins**, enable the plugin, and click **Reload** after source changes.

## Development

Each plugin is self-contained. See its `AGENTS.md` for architecture, host constraints, invariants, and the required test gate.
