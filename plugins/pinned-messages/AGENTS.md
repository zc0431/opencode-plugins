# AGENTS.md — Pinned Messages

## Purpose

OpenCode Desktop plugin that pins user or assistant messages, stores Markdown snapshots, and jumps back to the original message.

The runtime entry point is `init.js`. Edit `src/init.ts`, then run `npm run build`; never hand-edit `init.js`.

## Repository layout

- `plugin.toml` — plugin manifest and Store declaration.
- `src/init.ts` — thin bootstrap entry.
- `src/app.ts` — composition root and contribution lifecycle.
- `src/model.ts` — domain types, normalization, limits, and budgets.
- `src/runtime.ts` — storage, snapshot, migration, export, cleanup, and navigation services.
- `src/ui/header.ts` — header button, list popover, fullscreen detail dialog, and hover overlay.
- `src/ui/panel.ts` — right-side management panel.
- `src/ui/menus.ts` — message menu, management menu, and command.
- `src/ui/pinned-list.ts` — two-row pinned message list.
- `src/ui/detail-view.ts` — small and fullscreen detail renderer.
- `init.js` — esbuild-bundled Desktop runtime artifact; commit it with source changes.
- `locales/zh.json`, `locales/en.json` — message catalogs.
- `icons/pin.svg`, `icons/unpin.svg` — plugin-owned icons.
- `test/init.test.js` — behavior and host-contract tests.
- `test/helpers.js` — host/UI mock harness.
- `TEST_CASES.md` — scenario coverage.

## Commands

```bash
npm install
npm run typecheck
npm run build
npm test
npm run check
```

`npm run check` is the required local gate: typecheck, esbuild bundle, then all tests. The bundle keeps `@opencode/plugin` and `@opencode/ui` external and emits a single `init.js`.

## Host constraints

- Target manifest contract: OpenCode Desktop `1.22`.
- Type declarations currently come from `@opencode/plugin` `2.6.7`.
- Plugins cannot read the main timeline viewport or detect real scroll completion.
- `Timeline.ScrollToMessage` returning `true` means only that the request was accepted.
- `Timeline.ActiveMessage` is a cached anchor, not a visibility probe.
- `Server.Resource` defaults to the active server. Pass `{ server }` whenever the session belongs to a captured server.
- `Popover.Open` closes other popovers owned by the same plugin. Do not nest popovers.
- Use `Dialog.Open` for fullscreen message details; it owns modal background and dismissal.
- `window.overlay` is a full-window, non-hit-tested layer. Child nodes may take input.
- There is no `stopPropagation` API. Exclude buttons from parent handlers by checking `UiEvent.key`.

## Behavioral invariants

Do not change these without an explicit product decision:

1. One jump click sends exactly one `Timeline.ScrollToMessage` request.
2. Never retry jumps automatically.
3. Never show fake `jumping`, `stop`, or scroll-completion state.
4. Keep the right-side management panel available.
5. The header popover stays open after actions. Only outside click or Esc closes it.
6. Hover preview uses `window.overlay`; fullscreen details use a native `Dialog`.
7. The whole message row owns hover/click handlers. Button keys are excluded.
8. Capture server context synchronously before queuing async mutations.
9. Serialize export with destructive mutations.
10. Preserve future Store versions and full legacy snapshots during migration.
11. Snapshot writes must clean up rejected or partial files.
12. Only HTTP 404 is evidence for pruning a pin.

## Storage model

Desktop Store key: `pins`.

```text
{
  version: 4,
  sessions: {
    "server\u0000sessionId": {
      updatedAt: number,
      items: Array<{
        messageId: string,
        role: "user" | "assistant",
        snapshotFile: "snapshots/<id>.md",
        snapshotSize: number,
        pinnedAt: number
      }>
    }
  }
}
```

Limits:

- 100 pins per session.
- 100 stored sessions.
- 2,000,000 snapshot characters total.
- 10 backup files and a 48 MiB backup byte budget.

Legacy inline snapshots migrate to files. Bare legacy session keys normalize to `local\u0000<sessionId>`.

## Testing rules

- Mock only host boundaries.
- Assert behavior and host calls, not source text.
- Include resource generation in memo versions.
- Test server changes while work is queued.
- Test export/clear races.
- Test rejected host writes.
- Keep UI tests at component level; do not add E2E for styling.

## Release checklist

1. Update `plugin.toml` and `package.json` versions together.
2. Run `npm run check`.
3. Confirm `build/init.js` and `init.js` are identical.
4. Update `README.md` and `TEST_CASES.md`.
5. Commit source, generated `init.js`, locale/icon changes, tests, and docs together.
