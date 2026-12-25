import type { PinnedMessagesRuntime } from "../runtime"

export async function openManageMenu(runtime: PinnedMessagesRuntime, sessionId: string, server = runtime.currentServer()): Promise<void> {
  const choice = await runtime.services.Menu.OpenAsync({
    anchorKey: "pinned-manage",
    label: runtime.t("manage.title"),
    items: [
      { id: "storage", title: runtime.t("manage.storage") },
      { id: "index-db", title: runtime.t("manage.indexDb") },
      { id: "export", title: runtime.t("manage.export") },
      { id: "prune", title: runtime.t("manage.prune.action"), danger: true },
      { id: "clear-current", title: runtime.t("manage.clearCurrent.action"), danger: true },
      { id: "clear-all", title: runtime.t("manage.clearAll.action"), danger: true },
    ],
  })
  if (choice === "storage") runtime.services.System.Reveal(runtime.services.App.PluginDataDir())
  else if (choice === "index-db") runtime.services.System.Reveal(runtime.storageRoot())
  else if (choice === "export") await runtime.exportBackup()
  else if (choice === "prune") await runtime.pruneInvalid()
  else if (choice === "clear-current") await runtime.clearCurrent(sessionId, server)
  else if (choice === "clear-all") await runtime.clearAll()
}

export function registerMenus(runtime: PinnedMessagesRuntime): Contribution[] {
  const contributions: Contribution[] = []
  for (const action of [
    { id: "pin", title: runtime.t("menu.pin"), icon: "pin", order: 10, pinned: false },
    { id: "unpin", title: runtime.t("menu.unpin"), icon: "unpin", order: 11, pinned: true },
  ]) {
    contributions.push(runtime.ctx.AddMenuItem({
      menu: "session.message",
      id: action.id,
      title: action.title,
      icon: action.icon,
      order: action.order,
      when: (_messageId, context) => {
        if (!context?.sessionId || !context.messageId) return false
        return runtime.isPinned(context.sessionId, context.messageId) === action.pinned
      },
      run: (messageId, context) => {
        if (!context?.sessionId) return
        const targetId = context.messageId || messageId
        if (!targetId) return
        const server = runtime.currentServer()
        return action.id === "pin"
          ? runtime.pin(context.sessionId, targetId, context.role, context.text, server)
          : runtime.unpin(context.sessionId, targetId, context.role, context.text, server)
      },
    }))
  }
  return contributions
}

export function registerCommand(runtime: PinnedMessagesRuntime): Contribution {
  return runtime.ctx.AddCommand({
    id: "open",
    title: runtime.t("command.title"),
    description: runtime.t("command.description"),
    group: runtime.t("command.group"),
    order: 100,
    requiresSession: true,
    slash: { name: "pinned" },
    run: () => {
      const session = runtime.services.Sessions.Routed()
      if (!session) return false
      runtime.services.Layout.OpenPanel("messages")
      return true
    },
  })
}
