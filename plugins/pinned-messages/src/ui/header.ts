import ui = require("@opencode/ui")
import { isReference, sessionKey, type Pin, type PinnedDetailData, type PinnedPopoverData } from "../model"
import type { PinnedMessagesRuntime } from "../runtime"
import { renderDetail } from "./detail-view"
import { renderPinnedList } from "./pinned-list"

export interface HeaderContributions {
  header: Contribution
  popover: Contribution
  detailPopover: Contribution
  hoverOverlay: Contribution
}

export function registerHeader(runtime: PinnedMessagesRuntime): HeaderContributions {
  const { services } = runtime
  let hoverTask: TaskHandle | undefined
  let hoverPreview: { data: PinnedDetailData; x: number; y: number } | null = null

  function refresh(): void {
    for (const contribution of [header, popover, detailPopover, hoverOverlay]) contribution.Refresh()
  }

  function scheduleHoverClose(): void {
    if (hoverTask) task.cancel(hoverTask)
    hoverTask = task.delay(0.25, () => {
      hoverTask = undefined
      hoverPreview = null
      runtime.hoverChanged.Fire()
      hoverOverlay.Refresh()
    })
  }

  function openHoverPreview(data: PinnedDetailData, event: UiEvent): void {
    if (hoverTask) task.cancel(hoverTask)
    hoverTask = undefined
    if (!event.entered) {
      scheduleHoverClose()
      return
    }
    hoverTask = task.delay(0.18, () => {
      hoverTask = undefined
      hoverPreview = { data, x: event.x || 0, y: event.y || 0 }
      runtime.hoverChanged.Fire()
      hoverOverlay.Refresh()
    })
  }

  const popover = runtime.ctx.AddPopover<PinnedPopoverData>({
    id: "pinned-list",
    title: runtime.t("panel.title"),
    width: 360,
    render: (view, props) => {
      const data = props.data
      if (!data?.sessionId) return ui.text(runtime.t("panel.empty.description"))
      const server = data.server || runtime.currentServer()
      const items = runtime.list(data.sessionId, server)
      const selectedMessageId = runtime.openDetails.get(sessionKey(data.sessionId, server))
      const selectedIndex = items.findIndex((item) => item.messageId === selectedMessageId)
      const selectedItem = selectedIndex >= 0 ? items[selectedIndex] : undefined
      const resources = items.map((item) => services.Server.Resource(
        `/api/session/${encodeURIComponent(data.sessionId)}/message/${encodeURIComponent(item.messageId)}`,
        `${item.messageId}:${runtime.currentStoreVersion()}`,
        { server },
      ))
      const selectedResource = selectedIndex >= 0 ? resources[selectedIndex] : undefined
      for (const item of items) {
        if (isReference(item)) runtime.loadSnapshot(item.snapshotFile)
      }
      const version = `${runtime.currentStoreVersion()}:${runtime.localeChanged.Version()}:${runtime.snapshotChanged.Version()}:${runtime.detailChanged.Version()}:${data.sessionId}:${server}:${resources.map((resource) => resource.generation).join(",")}`

      return view.Memo("pinned-popover", version, () => ui.frame({
        w: "full",
        maxW: 360,
        minW: 0,
        shrink: true,
        pad: 8,
        fill: "bg-strong",
        border: "border-weak",
        radius: 10,
      }, [
        ui.col({ w: "full", minW: 0, gap: 10 }, [
          ui.row({ w: "full", minW: 0, justify: "between", gap: 8 }, [
            ui.col({ gap: 2, grow: 1, minW: 0 }, [
              ui.text(selectedItem ? runtime.t("panel.detail") : runtime.t("panel.heading"), { size: 14, weight: "semibold" }),
              ui.text(runtime.t("panel.count", { count: items.length }), { size: 11, color: "text-weak" }),
            ]),
            ui.button({
              key: "pinned-popover-manage",
              text: runtime.t("manage.title"),
              size: "small",
              variant: "ghost",
              onPress: () => services.Layout.OpenPanel("messages"),
            }),
          ]),
          selectedItem && selectedResource
            ? renderDetail(runtime, data, selectedItem, selectedResource, selectedIndex, false)
            : items.length
              ? renderPinnedList(runtime, data, items, resources, openHoverPreview)
              : ui.col({ w: "full", pad: 18, gap: 6, center: true }, [
                  ui.text(runtime.t("panel.empty.title"), { size: 14, weight: "semibold", textAlign: "center" }),
                  ui.text(runtime.t("panel.empty.description"), { size: 12, color: "text-weak", textAlign: "center" }),
                ]),
        ]),
      ]))
    },
  })

  const detailPopover = runtime.ctx.AddPopover<PinnedDetailData>({
    id: "pinned-detail",
    title: runtime.t("panel.detail"),
    width: 760,
    render: (view, props) => {
      const data = props.data
      if (!data?.sessionId || !data.messageId) return null
      const server = data.server || runtime.currentServer()
      const items = runtime.list(data.sessionId, server)
      const index = items.findIndex((item) => item.messageId === data.messageId)
      const item = items[index]
      if (!item) return ui.text(runtime.t("panel.empty.description"))
      const resource = services.Server.Resource(
        `/api/session/${encodeURIComponent(data.sessionId)}/message/${encodeURIComponent(item.messageId)}`,
        `${item.messageId}:${runtime.currentStoreVersion()}`,
        { server },
      )
      if (isReference(item)) runtime.loadSnapshot(item.snapshotFile)
      const version = `${runtime.currentStoreVersion()}:${runtime.localeChanged.Version()}:${runtime.snapshotChanged.Version()}:${data.sessionId}:${server}:${item.messageId}:${resource.generation}`
      return view.Memo("pinned-detail-popover", version, () => ui.frame({
        w: "full",
        maxW: 760,
        minW: 0,
        shrink: true,
        pad: 10,
        fill: "bg-strong",
        border: "border-weak",
        radius: 10,
      }, [renderDetail(runtime, data, item, resource, index, true)]))
    },
  })

  const hoverOverlay = runtime.ctx.AddSlot({
    id: "pinned-hover-overlay",
    at: "window.overlay",
    order: 100,
    render: (view, props) => {
      const hover = hoverPreview
      if (!hover) return null
      const data = hover.data
      const server = data.server || runtime.currentServer()
      const items = runtime.list(data.sessionId, server)
      const item = items.find((candidate) => candidate.messageId === data.messageId)
      if (!item) return null
      if (isReference(item)) runtime.loadSnapshot(item.snapshotFile)
      const version = `${runtime.currentStoreVersion()}:${runtime.localeChanged.Version()}:${runtime.snapshotChanged.Version()}:${runtime.hoverChanged.Version()}:${data.sessionId}:${server}:${item.messageId}`
      const windowWidth = props.width || 1200
      const windowHeight = props.height || 800
      const docked = windowWidth >= 900
      const previewWidth = docked ? Math.min(520, Math.max(280, windowWidth - 432)) : Math.min(520, Math.max(280, windowWidth - 24))
      const left = docked ? Math.max(12, windowWidth - 376 - previewWidth) : Math.max(12, Math.min(hover.x + 24, windowWidth - previewWidth - 12))
      const top = Math.max(76, Math.min(hover.y - 24, windowHeight - 240))
      const previewHeight = Math.min(640, Math.max(240, windowHeight - top - 12))
      return view.Memo("pinned-hover-overlay", version, () => ui.frame({
        pin: { left, top },
        w: previewWidth,
        maxW: 720,
        maxH: previewHeight,
        minW: 0,
        minH: 0,
        shrink: true,
        raise: true,
        pad: 10,
        scrollY: true,
        clip: true,
        fill: "bg-strong",
        border: "border-weak",
        radius: 10,
        onHover: (event) => {
          if (hoverTask) task.cancel(hoverTask)
          hoverTask = undefined
          if (!event.entered) scheduleHoverClose()
        },
      }, [
        ui.markdown({ source: runtime.snapshotSource(item), selectable: true, maxW: previewWidth, maxH: previewHeight }),
      ]))
    },
  })

  const header = runtime.ctx.AddSlot({
    id: "pinned-header",
    at: "session.header",
    order: 15,
    render: (_view, props) => {
      if (!props.sessionId || !props.active) return null
      const server = props.server || runtime.currentServer()
      const count = runtime.list(props.sessionId, server).length
      const label = runtime.t("header.open", { count })
      return ui.frame({ w: 28, h: 28, center: true }, [
        ui.iconButton({
          key: "pinned-header-button",
          icon: "pin",
          label,
          help: label,
          helpSide: "bottom",
          size: "small",
          onPress: () => services.Popover.Open({
            id: "pinned-list",
            anchorKey: "pinned-header-button",
            triggerKey: "pinned-header-button",
            side: "bottom",
            align: "end",
            data: { sessionId: props.sessionId, server },
          }),
        }),
        ...(count
          ? [ui.badge({
              text: count > 99 ? "99+" : String(count),
              variant: "accent",
              highContrast: true,
              pin: { top: -2, right: -2 },
              label,
            })]
          : []),
      ])
    },
  })

  runtime.refreshHandler = refresh
  return { header, popover, detailPopover, hoverOverlay }
}
