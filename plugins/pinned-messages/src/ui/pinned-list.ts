import ui = require("@opencode/ui")
import { preview, type Pin, type PinnedPopoverData } from "../model"
import type { PinnedMessagesRuntime } from "../runtime"

export function renderPinnedList(
  runtime: PinnedMessagesRuntime,
  data: PinnedPopoverData,
  items: Pin[],
  resources: Array<{ status: string; error?: string; generation: number }>,
  onHover: (data: PinnedPopoverData & { messageId: string }, event: UiEvent) => void,
) {
  const server = data.server || runtime.currentServer()
  return ui.box({ w: "full", minW: 0, maxH: 360, scrollY: true, clip: true, fill: "bg-base", radius: 8 }, [
    ui.col({ w: "full", minW: 0 }, items.flatMap((item, index) => {
      const resource = resources[index]
      const stale = resource.status === "error" && /404|not found/i.test(resource.error || "")
      const unavailable = resource.status === "error" && !stale
      const available = resource.status === "ready"
      const source = runtime.snapshotSource(item)
      const collapsedPreview = preview(source) || runtime.t("message.noText")
      const accessiblePreview = Array.from(collapsedPreview).slice(0, 80).join("")
      const roleLabel = runtime.t(item.role === "user" ? "role.user" : "role.assistant")
      const actionContext = { preview: accessiblePreview, position: index + 1, role: roleLabel }
      const rowKey = `pinned-row-${item.messageId}`
      const unpinKey = `pinned-unpin-${item.messageId}`
      const jumpKey = `pinned-jump-${item.messageId}`
      const fromButton = (event?: UiEvent) => event?.key === unpinKey || event?.key === jumpKey
      return [
        ...(index ? [ui.divider()] : []),
        ui.col({
          key: rowKey,
          w: "full",
          minW: 0,
          px: 10,
          py: 8,
          gap: 6,
          fill: index % 2 === 0 ? "surface-1" : "surface-2",
          cursor: "pointer",
          onPress: (event) => {
            if (fromButton(event)) return
            runtime.showPinDetail(data.sessionId, item.messageId, server)
          },
          onHover: (event) => {
            if (fromButton(event)) return
            onHover({ sessionId: data.sessionId, server, messageId: item.messageId }, event)
          },
        }, [
          ui.row({ w: "full", minW: 0, justify: "between", align: "center", gap: 8 }, [
            ui.box({ grow: 1, minW: 0, shrink: true }, [
              ui.row({ w: "full", minW: 0, align: "center", gap: 6 }, [
                ui.text(roleLabel, { size: 11, weight: "semibold", shrink: true }),
                ui.text(
                  stale
                    ? runtime.t("panel.stale")
                    : unavailable
                      ? runtime.t("panel.unavailable")
                      : available
                        ? runtime.timeLabel(item.pinnedAt)
                        : runtime.t("panel.referenceLoading"),
                  { size: 10, color: stale || unavailable ? "status-danger" : "text-weak", truncate: true, shrink: true, minW: 0 },
                ),
              ]),
            ]),
            ui.row({ minW: 0, gap: 6, justify: "end", align: "center", wrap: true, shrink: true }, [
              ui.button({
                key: unpinKey,
                text: runtime.t("action.unpin"),
                icon: "unpin",
                label: runtime.t("action.unpinFor", actionContext),
                size: "small",
                variant: "ghost",
                onPress: () => runtime.unpin(data.sessionId, item.messageId, item.role, source, server),
              }),
              ui.button({
                key: jumpKey,
                text: runtime.t("action.jump"),
                icon: "outline-arrow-up-right",
                help: runtime.t("action.jumpHelp"),
                label: runtime.t("action.jumpFor", actionContext),
                size: "small",
                disabled: !available,
                onPress: () => runtime.jump(data.sessionId, item.messageId),
              }),
            ]),
          ]),
          ui.box({ w: "full", minW: 0 }, [
            ui.text(collapsedPreview, {
              w: "full",
              minW: 0,
              shrink: true,
              size: 12,
              color: "text-base",
              truncate: true,
              maxH: 36,
            }),
          ]),
        ]),
      ]
    })),
  ])
}
