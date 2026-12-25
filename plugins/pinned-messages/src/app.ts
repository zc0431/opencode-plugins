import { PinnedMessagesRuntime } from "./runtime"
import { registerHeader } from "./ui/header"
import { openManageMenu, registerCommand, registerMenus } from "./ui/menus"
import { registerPanel } from "./ui/panel"

export function setup(ctx: WindowContext): void {
  const runtime = new PinnedMessagesRuntime(ctx)
  let menus = registerMenus(runtime)
  let panel = registerPanel(runtime, (sessionId, server) => openManageMenu(runtime, sessionId, server))
  const header = registerHeader(runtime)
  let command = registerCommand(runtime)

  runtime.services.I18n.Changed.Connect(() => {
    runtime.localeChanged.Fire()
    for (const contribution of menus) contribution.Withdraw()
    menus = registerMenus(runtime)
    panel.Withdraw()
    panel = registerPanel(runtime, (sessionId, server) => openManageMenu(runtime, sessionId, server))
    command.Withdraw()
    command = registerCommand(runtime)
    header.header.Refresh()
    header.popover.Refresh()
    header.detailPopover.Refresh()
    header.hoverOverlay.Refresh()
  })
}
