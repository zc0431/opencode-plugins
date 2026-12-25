# AGENTS.md

This repository contains independent OpenCode Desktop plugins under `plugins/`.

Before changing a plugin:

1. Read `plugins/<plugin>/AGENTS.md`.
2. Read `plugins/<plugin>/README.md`.
3. Run the plugin's documented local gate.
4. Keep generated runtime artifacts committed when the plugin requires them.

Do not move shared code into the repository root unless multiple plugins need the same dependency and the change is reviewed as a shared contract.
