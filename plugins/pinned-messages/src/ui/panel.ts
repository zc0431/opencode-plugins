import ui = require("@opencode/ui")
import { isReference, pinKey, preview } from "../model"
import type { PinnedMessagesRuntime } from "../runtime"

export function registerPanel(runtime: PinnedMessagesRuntime, openManageMenu: (sessionId: string, server?: string) => Promise<void>): Contribution {
  const { services } = runtime
  return runtime.ctx.AddPanel({
    id: "messages",
    title: runtime.t("panel.title"),
    order: 100,
    description: runtime.t("panel.description"),
    width: 380,
    wide: true,
    mobile: { title: runtime.t("panel.title"), order: 100, kind: "drawer" },
    tabTitle: (sessionId) => {
      const count = runtime.list(sessionId).length
      return count ? runtime.t("panel.tabTitle", { count }) : runtime.t("panel.title")
    },
    render: (view, props) => {
      const server = runtime.currentServer()
      const items = runtime.list(props.sessionId, server)
      const resources = items.map((item) => services.Server.Resource(
        `/api/session/${encodeURIComponent(props.sessionId)}/message/${encodeURIComponent(item.messageId)}`,
        `${item.messageId}:${runtime.currentStoreVersion()}`,
        { server },
      ))
      for (const item of items) {
        if (isReference(item)) runtime.loadSnapshot(item.snapshotFile)
      }
      const version = `${runtime.currentStoreVersion()}:${runtime.localeChanged.Version()}:${runtime.expansionChanged.Version()}:${runtime.snapshotChanged.Version()}:${props.sessionId}:${props.width}:${resources.map((resource) => resource.generation).join(",")}`

      return view.Memo("pinned-panel", version, () => {
        const header = ui.row({ w: "full", px: 14, py: 12, gap: 8, justify: "between" }, [
          ui.col({ gap: 4, grow: 1 }, [
            ui.text(runtime.t("panel.heading"), { size: 15, weight: "semibold" }),
            ui.text(runtime.t("panel.count", { count: items.length }), { size: 12, color: "text-weak" }),
          ]),
          ui.button({
            key: "pinned-manage",
            text: runtime.t("manage.title"),
            size: "small",
            variant: "ghost",
            onPress: () => openManageMenu(props.sessionId, server),
          }),
        ])

        if (!items.length) {
          return ui.col({ w: "full", h: "full", gap: 10 }, [
            header,
            ui.divider(),
            ui.col({ w: "full", grow: 1, pad: 20, gap: 10, center: true }, [
              ui.text(runtime.t("panel.empty.title"), { size: 15, weight: "semibold", textAlign: "center" }),
              ui.text(runtime.t("panel.empty.description"), {
                size: 12,
                color: "text-weak",
                textAlign: "center",
              }),
            ]),
          ])
        }

        return ui.col({ w: "full", h: "full", gap: 10 }, [
          header,
          ui.divider(),
          ui.virtualList({
            w: "full",
            grow: 1,
            minH: 0,
            count: items.length,
            estimatedRowHeight: 190,
            version,
            rowKey: (index) => items[index].messageId,
            gap: 10,
            renderRow: (index) => {
              const item = items[index]
              const resource = resources[index]
              const stale = resource.status === "error" && /404|not found/i.test(resource.error || "")
              const unavailable = resource.status === "error" && !stale
              const available = resource.status === "ready"
              const source = runtime.snapshotSource(item)
              const collapsedPreview = preview(source) || runtime.t("message.noText")
              const accessiblePreview = Array.from(collapsedPreview).slice(0, 80).join("")
              const roleLabel = runtime.t(item.role === "user" ? "role.user" : "role.assistant")
              const actionContext = { preview: accessiblePreview, position: index + 1, role: roleLabel }
              const isExpanded = runtime.expanded.has(pinKey(props.sessionId, item.messageId, server))
              return ui.frame({
                direction: "col",
                w: "full",
                mx: 12,
                px: 12,
                py: 10,
                gap: 8,
                fill: "surface-1",
                border: "border-weak",
                radius: 8,
              }, [
                ui.row({
                  w: "full",
                  justify: "between",
                  gap: 8,
                  role: "button",
                  label: isExpanded
                    ? runtime.t("action.collapseFor", actionContext)
                    : runtime.t("action.expandFor", actionContext),
                  focusable: true,
                  cursor: "pointer",
                  onPress: () => runtime.toggleExpanded(props.sessionId, item.messageId),
                }, [
                  ui.text(roleLabel, { size: 12, weight: "semibold", color: "text-base" }),
                  ui.text(
                    stale
                      ? runtime.t("panel.stale")
                      : unavailable
                        ? runtime.t("panel.unavailable")
                        : available
                          ? runtime.timeLabel(item.pinnedAt)
                          : runtime.t("panel.referenceLoading"),
                    { size: 11, color: stale ? "status-danger" : "text-weak", truncate: true },
                  ),
                ]),
                isExpanded
                  ? ui.box({
                      maxH: 360,
                      scrollY: true,
                      clip: true,
                      cursor: "pointer",
                      onPress: () => runtime.toggleExpanded(props.sessionId, item.messageId),
                    }, [ui.markdown({ source, selectable: true })])
                  : ui.box({
                      maxH: 132,
                      scrollY: false,
                      clip: true,
                      cursor: "pointer",
                      onPress: () => runtime.toggleExpanded(props.sessionId, item.messageId),
                    }, [ui.markdown({ source, selectable: true })]),
                ui.row({ w: "full", gap: 8, justify: "end", wrap: true }, [
                  ui.button({
                    text: runtime.t("action.unpin"),
                    icon: "unpin",
                    label: runtime.t("action.unpinFor", actionContext),
                    size: "small",
                    variant: "ghost",
                    onPress: () => runtime.unpin(props.sessionId, item.messageId, item.role, source, server),
                  }),
                  ui.button({
                    text: runtime.t("action.jump"),
                    icon: "outline-arrow-up-right",
                    help: runtime.t("action.jumpHelp"),
                    label: runtime.t("action.jumpFor", actionContext),
                    size: "small",
                    disabled: !available,
                    onPress: () => runtime.jump(props.sessionId, item.messageId),
                  }),
                ]),
              ])
            },
          }),
        ])
      })
    },
  })
}
