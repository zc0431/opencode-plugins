import ui = require("@opencode/ui")
import { preview, sessionKey, type Pin, type PinnedPopoverData } from "../model"
import type { PinnedMessagesRuntime } from "../runtime"

export function renderDetail(
  runtime: PinnedMessagesRuntime,
  data: PinnedPopoverData,
  item: Pin,
  resource: { status: string; error?: string },
  index: number,
  fullscreen: boolean,
) {
  const server = data.server || runtime.currentServer()
  const source = runtime.snapshotSource(item)
  const roleLabel = runtime.t(item.role === "user" ? "role.user" : "role.assistant")
  const actionContext = { preview: Array.from(preview(source)).slice(0, 80).join(""), position: index + 1, role: roleLabel }
  return ui.col({ w: "full", minW: 0, gap: 8 }, [
    ui.row({ w: "full", minW: 0, justify: "between", align: "center", gap: 8 }, [
      ui.row({ minW: 0, gap: 6, align: "center", shrink: true }, [
        fullscreen
          ? ui.button({
              key: "pinned-detail-close",
              text: runtime.t("action.close"),
              icon: "close",
              size: "small",
              variant: "ghost",
              onPress: () => runtime.services.Popover.Close(),
            })
          : ui.button({
              key: "pinned-detail-back",
              text: runtime.t("action.back"),
              icon: "arrow-left",
              size: "small",
              variant: "ghost",
              onPress: () => runtime.hidePinDetail(data.sessionId, server),
            }),
        ...(!fullscreen
          ? [ui.iconButton({
              key: "pinned-detail-fullscreen",
              icon: "outline-square-arrow",
              label: runtime.t("action.fullscreen"),
              help: runtime.t("action.fullscreen"),
              size: "small",
              onPress: () => {
                runtime.openDetails.delete(sessionKey(data.sessionId, server))
                runtime.detailChanged.Fire()
                runtime.services.Popover.Open({
                  id: "pinned-detail",
                  anchorKey: "pinned-detail-fullscreen",
                  triggerKey: "pinned-detail-fullscreen",
                  side: "bottom",
                  align: "end",
                  data: { sessionId: data.sessionId, server, messageId: item.messageId },
                })
              },
            })]
          : []),
      ]),
      ui.text(
        resource.status === "error"
          ? /404|not found/i.test(resource.error || "") ? runtime.t("panel.stale") : runtime.t("panel.unavailable")
          : resource.status === "ready" ? runtime.timeLabel(item.pinnedAt) : runtime.t("panel.referenceLoading"),
        { size: 10, color: resource.status === "error" ? "status-danger" : "text-weak", truncate: true, shrink: true, minW: 0 },
      ),
    ]),
    ui.frame({
      direction: "col",
      w: "full",
      h: fullscreen ? 560 : 420,
      minW: 0,
      minH: 0,
      px: 10,
      py: 10,
      scrollY: true,
      clip: true,
      fill: "bg-base",
      radius: 8,
    }, [ui.markdown({ source, selectable: true })]),
    ui.row({ w: "full", minW: 0, gap: 6, justify: "end", wrap: true }, [
      ui.button({
        text: runtime.t("action.unpin"),
        icon: "unpin",
        label: runtime.t("action.unpinFor", actionContext),
        size: "small",
        variant: "ghost",
        onPress: () => runtime.unpin(data.sessionId, item.messageId, item.role, source, server),
      }),
      ui.button({
        text: runtime.t("action.jump"),
        icon: "outline-arrow-up-right",
        help: runtime.t("action.jumpHelp"),
        label: runtime.t("action.jumpFor", actionContext),
        size: "small",
        disabled: resource.status !== "ready",
        onPress: () => runtime.jump(data.sessionId, item.messageId),
      }),
    ]),
  ])
}
