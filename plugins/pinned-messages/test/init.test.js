const test = require("node:test")
const assert = require("node:assert/strict")
const { createHarness, ref } = require("./helpers.js")

async function withHarness(options, callback) {
  const harness = createHarness(options)
  try {
    return await callback(harness)
  } finally {
    harness.restore()
  }
}

function sessionKey(sessionId = "s1", server = "local") {
  return `${server}\u0000${sessionId}`
}

function successMessage(text) {
  return { ok: true, status: 200, json: { data: { type: "assistant", content: [{ type: "text", text }] } }, text: "" }
}

test("v3 inline snapshots migrate to v4 file references", async () => {
  await withHarness({
    store: {
      version: 3,
      sessions: {
        [sessionKey()]: {
          updatedAt: 1,
          items: [{ messageId: "m1", role: "assistant", snapshot: "old", snapshotComplete: false, pinnedAt: 1 }],
        },
      },
    },
    responses: new Map([["m1", successMessage("# 完整快照\n\n正文")]]),
  }, async (h) => {
    await h.flush()
    const pin = h.getStore().sessions[sessionKey()].items[0]
    assert.equal(h.getStore().version, 4)
    assert.equal(typeof pin.snapshotFile, "string")
    assert.equal(pin.snapshot, undefined)
    assert.equal(h.files.get(pin.snapshotFile), "# 完整快照\n\n正文")
  })
})

test("legacy bare session keys are rekeyed before migration", async () => {
  await withHarness({
    store: {
      version: 3,
      sessions: { s1: { updatedAt: 1, items: [{ messageId: "m1", role: "user", snapshot: "legacy", snapshotComplete: true, pinnedAt: 1 }] } },
    },
  }, async (h) => {
    await h.flush()
    const pin = h.getStore().sessions[sessionKey()].items[0]
    assert.equal(pin.messageId, "m1")
    assert.equal(h.files.get(pin.snapshotFile), "legacy")
    assert.equal(h.getStore().sessions.s1, undefined)
  })
})

test("future store versions are preserved without downgrade", async () => {
  const future = { version: 99, sessions: {}, futureField: "keep" }
  await withHarness({ store: future }, async (h) => {
    await h.flush()
    assert.deepEqual(h.getStore(), future)
    assert.equal(h.calls.writes.length, 0)
  })
})

test("legacy snapshots are not truncated before file migration", async () => {
  const snapshot = "x".repeat(100_001)
  await withHarness({
    store: {
      version: 3,
      sessions: { [sessionKey()]: { updatedAt: 1, items: [{ messageId: "m1", role: "user", snapshot, snapshotComplete: true, pinnedAt: 1 }] } },
    },
  }, async (h) => {
    await h.flush()
    const pin = h.getStore().sessions[sessionKey()].items[0]
    assert.equal(h.files.get(pin.snapshotFile), snapshot)
  })
})

test("v4 references survive startup and orphan snapshots are removed", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/keep.md")] } } },
    files: [["snapshots/keep.md", "keep"], ["snapshots/orphan.md", "orphan"]],
  }, async (h) => {
    await h.flush()
    assert.equal(h.getStore().sessions[sessionKey()].items[0].snapshotFile, "snapshots/keep.md")
    assert.equal(h.files.has("snapshots/orphan.md"), false)
  })
})

test("recent orphan snapshots survive the grace period", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/keep.md")] } } },
    files: [["snapshots/keep.md", "keep"], ["snapshots/recent.md", "recent"], ["snapshots/old.md", "old"]],
    directoryModified: (directory, path) => path.endsWith("recent.md") ? Date.now() : Date.now() - 600_000,
  }, async (h) => {
    await h.flush()
    assert.equal(h.files.has("snapshots/recent.md"), true)
    assert.equal(h.files.has("snapshots/old.md"), false)
  })
})

test("malformed and duplicate entries are removed and per-session count is capped", async () => {
  const items = [ref("m1", "snapshots/one.md"), ref("m1", "snapshots/duplicate.md"), null, { messageId: "bad" }]
  for (let index = 2; index <= 101; index++) items.push(ref(`m${index}`, `snapshots/${index}.md`, index))
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items } } },
  }, async (h) => {
    await h.flush()
    const normalized = h.getStore().sessions[sessionKey()].items
    assert.equal(normalized.length, 100)
    assert.equal(new Set(normalized.map((pin) => pin.messageId)).size, 100)
  })
})

test("pin captures the full API Markdown and stores only a file reference", async () => {
  await withHarness({}, async (h) => {
    await h.flush()
    await h.menuItem("pin").run("m1", { sessionId: "s1", messageId: "m1", role: "assistant", text: "fallback" })
    const pin = h.getStore().sessions[sessionKey()].items[0]
    assert.equal(pin.messageId, "m1")
    assert.equal(typeof pin.snapshotFile, "string")
    assert.equal(pin.snapshot, undefined)
    assert.equal(h.files.get(pin.snapshotFile), "# m1\n\nsnapshot")
  })
})

test("pin falls back to menu text when the message API fails", async () => {
  await withHarness({
    responses: new Map([["m1", { ok: false, status: 500, json: {}, text: "" }]]),
  }, async (h) => {
    await h.flush()
    await h.menuItem("pin").run("m1", { sessionId: "s1", messageId: "m1", role: "user", text: "# 菜单文本" })
    const pin = h.getStore().sessions[sessionKey()].items[0]
    assert.equal(h.files.get(pin.snapshotFile), "# 菜单文本")
  })
})

test("snapshot write failure does not create an index record", async () => {
  await withHarness({ writeFailure: true }, async (h) => {
    await h.flush()
    await h.menuItem("pin").run("m1", { sessionId: "s1", messageId: "m1", role: "user", text: "x" })
    assert.equal(h.getStore().sessions[sessionKey()], undefined)
    assert.equal(h.calls.toasts.some(([kind]) => kind === "error"), true)
  })
})

test("rejected snapshot writes are cleaned up and reported", async () => {
  await withHarness({ writeReject: true, writeRejectAfterCreate: true }, async (h) => {
    await h.flush()
    await h.menuItem("pin").run("m1", { sessionId: "s1", messageId: "m1", role: "user", text: "one" })
    assert.equal(h.getStore().sessions[sessionKey()], undefined)
    assert.equal([...h.files.keys()].some((path) => path.startsWith("snapshots/")), false)
    assert.equal(h.calls.toasts.some(([kind]) => kind === "error"), true)
  })
})

test("negative snapshot sizes are clamped during normalization", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [{ ...ref("m1", "snapshots/one.md"), snapshotSize: -100 }] } } },
    files: [["snapshots/one.md", "one"]],
  }, async (h) => {
    await h.flush()
    assert.equal(h.getStore().sessions[sessionKey()].items[0].snapshotSize, 0)
  })
})

test("concurrent pin operations preserve both messages", async () => {
  await withHarness({}, async (h) => {
    await h.flush()
    const pin = h.menuItem("pin")
    await Promise.all([
      pin.run("m1", { sessionId: "s1", messageId: "m1", role: "user", text: "one" }),
      pin.run("m2", { sessionId: "s1", messageId: "m2", role: "assistant", text: "two" }),
    ])
    assert.deepEqual(
      h.getStore().sessions[sessionKey()].items.map((item) => item.messageId).sort(),
      ["m1", "m2"],
    )
  })
})

test("queued pins keep the server captured at click time", async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await withHarness({
    server: "server-a",
    responses: new Map([["m1", gate]]),
  }, async (h) => {
    await h.flush()
    const pin = h.menuItem("pin")
    const first = pin.run("m1", { sessionId: "s1", messageId: "m1", role: "user", text: "one" })
    const second = pin.run("m2", { sessionId: "s1", messageId: "m2", role: "assistant", text: "two" })
    h.setServer("server-b")
    release(successMessage("one"))
    await Promise.all([first, second])
    assert.deepEqual(Object.keys(h.getStore().sessions), [sessionKey("s1", "server-a")])
    assert.equal(h.calls.requests.every((request) => request.options.server === "server-a"), true)
  })
})

test("concurrent activation of the same message leaves one reference and one snapshot", async () => {
  await withHarness({}, async (h) => {
    await h.flush()
    const pin = h.menuItem("pin")
    await Promise.all([
      pin.run("m1", { sessionId: "s1", messageId: "m1", role: "user", text: "one" }),
      pin.run("m1", { sessionId: "s1", messageId: "m1", role: "user", text: "one" }),
    ])
    assert.equal(h.getStore().sessions[sessionKey()].items.length, 1)
    assert.equal([...h.files.keys()].filter((path) => path.startsWith("snapshots/")).length, 1)
  })
})

test("unpin removes the index record and snapshot file", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "one"]],
  }, async (h) => {
    await h.flush()
    assert.equal(h.menuItem("pin").icon, "pin")
    assert.equal(h.menuItem("unpin").icon, "unpin")
    await h.menuItem("unpin").run("m1", { sessionId: "s1", messageId: "m1", role: "user", text: "" })
    assert.equal(h.getStore().sessions[sessionKey()], undefined)
    assert.equal(h.files.has("snapshots/one.md"), false)
  })
})

test("the 100-pin limit rejects the 101st message without writing a snapshot", async () => {
  const items = Array.from({ length: 100 }, (_, index) => ref(`m${index}`, `snapshots/${index}.md`, index + 1))
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items } } },
  }, async (h) => {
    await h.flush()
    const writesBefore = h.calls.writes.length
    await h.menuItem("pin").run("overflow", { sessionId: "s1", messageId: "overflow", role: "user", text: "x" })
    assert.equal(h.getStore().sessions[sessionKey()].items.length, 100)
    assert.equal(h.calls.writes.length, writesBefore)
  })
})

test("total snapshot budget evicts the oldest pin and deletes its file", async () => {
  const items = Array.from({ length: 21 }, (_, index) => ({
    ...ref(`m${index}`, `snapshots/${index}.md`, index + 1),
    snapshotSize: 100_000,
  }))
  const files = items.map((pin) => [pin.snapshotFile, "x"])
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items } } },
    files,
  }, async (h) => {
    await h.flush()
    await h.menuItem("pin").run("new", { sessionId: "s1", messageId: "new", role: "user", text: "small" })
    const current = h.getStore().sessions[sessionKey()].items
    assert.equal(current.some((pin) => pin.messageId === "m0"), false)
    assert.equal(current.some((pin) => pin.messageId === "new"), true)
    assert.equal(h.files.has("snapshots/0.md"), false)
  })
})

test("session retention evicts the oldest session and deletes its snapshot", async () => {
  const sessions = {}
  const files = []
  for (let index = 1; index <= 100; index++) {
    sessions[sessionKey(`s${index}`)] = { updatedAt: index, items: [ref("m", `snapshots/${index}.md`, index)] }
    files.push([`snapshots/${index}.md`, "x"])
  }
  await withHarness({ store: { version: 4, sessions }, files }, async (h) => {
    await h.flush()
    await h.menuItem("pin").run("m", { sessionId: "s101", messageId: "m", role: "user", text: "x" })
    assert.equal(h.getStore().sessions[sessionKey("s1")], undefined)
    assert.equal(h.getStore().sessions[sessionKey("s101")].items.length, 1)
    assert.equal(h.files.has("snapshots/1.md"), false)
  })
})

test("empty panel keeps the management button available", async () => {
  await withHarness({}, async (h) => {
    await h.flush()
    const panel = h.renderPanel()
    assert.equal(panel.children[0].children[1].props.key, "pinned-manage")
    assert.equal(panel.children.some((child) => child.type === "virtualList"), false)
  })
})

test("session header shows the pin count and keeps the popover open on trigger clicks", async () => {
  await withHarness({
    store: {
      version: 4,
      sessions: {
        [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md"), ref("m2", "snapshots/two.md")] },
        [sessionKey("s2")]: { updatedAt: 2, items: [ref("other", "snapshots/other.md")] },
      },
    },
    files: [["snapshots/one.md", "one"], ["snapshots/two.md", "two"]],
  }, async (h) => {
    await h.flush()
    assert.equal(h.renderHeader({ sessionId: undefined }), null)
    assert.equal(h.renderHeader({ active: false }), null)
    const button = h.renderHeader()
    assert.equal(h.calls.slotSpecs.find((spec) => spec.at === "session.header").order, 15)
    assert.equal(button.children[0].props.icon, "pin")
    assert.equal(button.children[0].props.label, "置顶消息（2）")
    assert.equal(button.children[1].props.text, "2")
    button.children[0].props.onPress()
    button.children[0].props.onPress()
    assert.deepEqual(h.calls.popoverCalls.map(([kind]) => kind), ["open", "open"])
    assert.deepEqual(h.calls.popoverCalls[0][1], {
      id: "pinned-list",
      anchorKey: "pinned-header-button",
      triggerKey: "pinned-header-button",
      side: "bottom",
      align: "end",
      data: { sessionId: "s1", server: "local" },
    })
    const listBox = h.renderPopover().children[0].children[1]
    const list = listBox.children[0]
    assert.equal(list.children.length, 3)
    assert.equal(listBox.props.fill, "bg-base")
    assert.equal(list.children[0].props.fill, "surface-1")
    assert.equal(list.children[1].type, "divider")
    assert.equal(list.children[2].props.fill, "surface-2")
  })
})

test("header badge handles zero, 99, and 100 pins", async () => {
  for (const count of [0, 99, 100]) {
    const items = Array.from({ length: count }, (_, index) => ref(`m${index}`, `snapshots/${index}.md`))
    await withHarness({
      store: { version: 4, sessions: count ? { [sessionKey()]: { updatedAt: 1, items } } : {} },
    }, async (h) => {
      await h.flush()
      const button = h.renderHeader()
      assert.equal(button.children[0].props.label, `置顶消息（${count}）`)
      assert.equal(button.children.length, count ? 2 : 1)
      if (count) assert.equal(button.children[1].props.text, count > 99 ? "99+" : String(count))
    })
  }
})

test("header popover is opaque and keeps message actions open", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "important snapshot"]],
    resourceStatus: "loading",
  }, async (h) => {
    await h.flush()
    h.renderPopover()
    await h.flush()
    const popover = h.renderPopover()
    assert.equal(popover.props.fill, "bg-strong")
    assert.equal(popover.props.border, "border-weak")
    assert.equal(popover.props.w, "full")
    assert.equal(popover.props.maxW, 360)
    assert.equal(popover.props.minW, 0)
    const loadingRow = popover.children[0].children[1].children[0].children[0]
    assert.equal(loadingRow.children[0].children[0].children[0].children[1].content, "正在检查原消息…")
    assert.equal(loadingRow.children[0].children[1].children[1].props.disabled, true)
    h.setResourceStatus("ready")
    const readyPopover = h.renderPopover()
    const row = readyPopover.children[0].children[1].children[0].children[0]
    assert.equal(row.children[0].children[0].children[0].children[1].content, "localized date")
    assert.equal(row.children[1].children[0].content, "important snapshot")
    assert.equal(row.children[0].props.justify, "between")
    assert.equal(row.children[0].props.align, "center")
    assert.equal(row.props.key, "pinned-row-m1")
    assert.equal(typeof row.props.onPress, "function")
    assert.equal(typeof row.props.onHover, "function")
    assert.equal(row.children[0].children[0].props.role, undefined)
    assert.equal(row.children[1].props.role, undefined)
    const actions = row.children[0].children[1].children
    assert.equal(actions[1].props.disabled, false)
    actions[1].props.onPress()
    assert.deepEqual(h.calls.reveals.filter(([kind]) => kind === "scroll"), [["scroll", "s1", "m1", { highlight: true }]])
    await actions[0].props.onPress()
    assert.equal(h.getStore().sessions[sessionKey()], undefined)
    assert.equal(h.files.has("snapshots/one.md"), false)
    assert.equal(h.calls.popoverCalls.some(([kind]) => kind === "close"), false)
  })
})

test("clicking a pinned preview opens full details and back returns to the list", async () => {
  const snapshot = "# 标题\n\n" + "完整内容\n".repeat(30)
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", snapshot]],
  }, async (h) => {
    await h.flush()
    h.renderPopover()
    await h.flush()
    const list = h.renderPopover()
    const row = list.children[0].children[1].children[0].children[0]
    row.props.onPress({ key: "pinned-jump-m1" })
    assert.equal(h.renderPopover().children[0].children[0].children[0].children[0].content, "置顶消息")
    row.props.onPress({ key: "pinned-row-m1" })
    const detail = h.renderPopover()
    assert.equal(detail.children[0].children[0].children[0].children[0].content, "消息详情")
    const content = detail.children[0].children[1]
    assert.equal(content.children[0].children[0].children[0].props.text, "返回")
    assert.equal(content.children[0].children[0].children[1].props.label, "全屏查看")
    assert.equal(content.children[1].type, "frame")
    assert.equal(content.children[1].props.h, 420)
    assert.equal(content.children[1].props.scrollY, true)
    assert.equal(content.children[1].children[0].type, "markdown")
    assert.equal(content.children[1].children[0].props.source, snapshot)
    content.children[0].children[0].children[0].props.onPress()
    const returned = h.renderPopover()
    assert.equal(returned.children[0].children[0].children[0].children[0].content, "置顶消息")
    returned.children[0].children[1].children[0].children[0].props.onPress({ key: "pinned-row-m1" })
    content.children[0].children[0].children[1].props.onPress()
    assert.deepEqual(h.calls.popoverCalls.at(-1), ["open", {
      id: "pinned-detail",
      anchorKey: "pinned-detail-fullscreen",
      triggerKey: "pinned-detail-fullscreen",
      side: "bottom",
      align: "end",
      data: { sessionId: "s1", server: "local", messageId: "m1" },
    }])
    const wide = h.renderDetailPopover()
    assert.equal(wide.props.maxW, 760)
    const wideContent = wide.children[0]
    assert.equal(wideContent.children[0].children[0].children[0].props.text, "关闭")
    assert.equal(wideContent.children[1].props.h, 560)
    assert.equal(wideContent.children[1].props.scrollY, true)
    assert.equal(wideContent.children[1].children[0].props.source, snapshot)
    assert.equal(h.calls.popoverCalls.some(([kind]) => kind === "close"), false)
  })
})

test("hover previews render full markdown in an adaptive popup", async () => {
  const snapshot = "# 预览\n\n![图片](https://example.com/diagram.png)\n\n```mermaid\nflowchart TD\nA --> B\n```"
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", snapshot]],
  }, async (h) => {
    await h.flush()
    h.renderPopover()
    await h.flush()
    const row = h.renderPopover().children[0].children[1].children[0].children[0]
    row.props.onHover({ entered: true, key: "pinned-row-m1", x: 120, y: 240 })
    await new Promise((resolve) => setTimeout(resolve, 220))
    const hover = h.renderHoverOverlay()
    assert.deepEqual(hover.props.pin, { left: 304, top: 216 })
    assert.equal(h.calls.popoverCalls.some(([kind, spec]) => kind === "open" && spec?.id === "pinned-hover"), false)
    assert.equal(hover.props.w, 520)
    assert.equal(hover.props.maxW, 720)
    assert.equal(hover.props.maxH, 572)
    assert.equal(hover.children[0].type, "markdown")
    assert.equal(hover.children[0].props.source, snapshot)
    assert.equal(hover.children[0].props.maxW, 520)
    assert.equal(hover.children[0].props.maxH, 572)
    row.props.onHover({ entered: false, key: "pinned-row-m1" })
    await new Promise((resolve) => setTimeout(resolve, 50))
    hover.props.onHover({ entered: true })
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(h.calls.popoverCalls.some(([kind]) => kind === "close"), false)
    hover.props.onHover({ entered: false })
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.equal(h.renderHoverOverlay(), null)
  })
})

test("popover checks the captured server and shows non-404 failures", async () => {
  await withHarness({
    server: "server-b",
    store: { version: 4, sessions: { [sessionKey("s1", "server-a")]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "one"]],
    resourceStatus: "error",
    resourceError: "500 server error",
  }, async (h) => {
    await h.flush()
    const popover = h.renderPopover({ sessionId: "s1", server: "server-a" })
    const row = popover.children[0].children[1].children[0].children[0]
    assert.equal(row.children[0].children[0].children[0].children[1].content, "原消息暂不可用")
    assert.deepEqual(h.calls.resourceCalls.at(-1)[2], { server: "server-a" })
  })
})

test("collapsed native Markdown expands and collapses on body click", async () => {
  const source = "# 标题\n\n" + Array.from({ length: 40 }, (_, index) => `第 ${index + 1} 段`).join("\n\n")
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", source]],
  }, async (h) => {
    await h.flush()
    h.renderRow()
    await h.flush()
    let row = h.renderRow()
    const collapsed = row.children.find((child) => child.type === "box" && child.props.maxH === 132)
    assert.equal(collapsed.children[0].type, "markdown")
    assert.equal(collapsed.children[0].props.source, source)
    collapsed.props.onPress()
    row = h.renderRow()
    const expanded = row.children.find((child) => child.type === "box" && child.props.maxH === 360)
    assert.equal(expanded.props.scrollY, true)
    expanded.props.onPress()
    row = h.renderRow()
    assert.ok(row.children.find((child) => child.type === "box" && child.props.maxH === 132))
  })
})

test("snapshot loading and missing states are distinct", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/missing.md")] } } },
  }, async (h) => {
    await h.flush()
    let row = h.renderRow()
    let markdown = row.children.find((child) => child.type === "box" && child.props.maxH === 132).children[0]
    assert.equal(markdown.props.source, "正在读取快照…")
    await h.flush()
    row = h.renderRow()
    markdown = row.children.find((child) => child.type === "box" && child.props.maxH === 132).children[0]
    assert.equal(markdown.props.source, "快照文件缺失")
  })
})

test("message reference states distinguish loading, ready, missing, and unavailable", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "snapshot"]],
  }, async (h) => {
    await h.flush()
    h.renderRow()
    await h.flush()
    h.setResourceStatus("loading")
    let row = h.renderRow()
    assert.equal(row.children.at(-1).children[1].props.disabled, true)
    h.setResourceStatus("ready")
    row = h.renderRow()
    assert.equal(row.children.at(-1).children[1].props.disabled, false)
    h.setResourceStatus("error")
    h.setResourceError("404 not found")
    row = h.renderRow()
    assert.equal(row.children[0].children[1].content, "原消息已删除")
    assert.equal(row.children.at(-1).children[1].props.disabled, true)
    h.setResourceError("500 server error")
    row = h.renderRow()
    assert.equal(row.children[0].children[1].content, "原消息暂不可用")
  })
})

test("stale references keep the snapshot visible and disable jump", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "# 快照"]],
    resourceStatus: "error",
    resourceError: "404 not found",
  }, async (h) => {
    await h.flush()
    h.renderRow()
    await h.flush()
    const row = h.renderRow()
    const markdown = row.children.find((child) => child.type === "box" && child.props.maxH === 132).children[0]
    assert.equal(markdown.props.source, "# 快照")
    assert.equal(row.children.at(-1).children[1].props.disabled, true)
  })
})

test("locale change refreshes static panel titles and keeps the popover contribution", async () => {
  await withHarness({}, async (h) => {
    await h.flush()
    const panelCount = h.calls.panelSpecs.length
    h.setLocale("en")
    assert.equal(h.menuItem("pin").title, "Pin message")
    assert.equal(h.calls.commandSpecs.at(-1).title, "Pinned: Open pinned messages")
    assert.equal(h.calls.panelSpecs.length, panelCount + 1)
    assert.equal(h.calls.panelSpecs.at(-1).title, "Pinned")
    assert.equal(h.calls.contributionCalls.some(([kind, type]) => kind === "withdraw" && type === "popover"), false)
  })
})

test("management menu opens snapshot and index database directories", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "one"]],
    pluginDataDir: "C:/Users/87716/AppData/Roaming/plugin-data/pinned-messages",
  }, async (h) => {
    await h.flush()
    h.setMenuChoice("storage")
    await h.manageButton().props.onPress()
    assert.equal(h.calls.reveals.at(-1)[1], "C:/Users/87716/AppData/Roaming/plugin-data/pinned-messages")
    h.setMenuChoice("index-db")
    await h.manageButton().props.onPress()
    assert.equal(h.calls.reveals.at(-1)[1], "C:/Users/87716/AppData/Roaming/rune-opencode.stable")
    assert.deepEqual(h.calls.menuSpecs.at(-1).items.map((item) => item.id), [
      "storage", "index-db", "export", "prune", "clear-current", "clear-all",
    ])
  })
})

test("export writes a self-contained backup with snapshot contents", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "# 快照"]],
  }, async (h) => {
    await h.flush()
    h.setMenuChoice("export")
    await h.manageButton().props.onPress()
    const path = h.calls.writes.find((write) => write.path.startsWith("backups/")).path
    const backup = JSON.parse(h.files.get(path))
    assert.equal(backup.snapshots["snapshots/one.md"], "# 快照")
  })
})

test("export is cancelled when a snapshot is missing", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/missing.md")] } } },
  }, async (h) => {
    await h.flush()
    h.setMenuChoice("export")
    await h.manageButton().props.onPress()
    assert.equal(h.calls.writes.some((write) => write.path.startsWith("backups/")), false)
    assert.equal(h.calls.toasts.some(([kind, message]) => kind === "error" && message === "部分快照无法读取，已取消导出"), true)
  })
})

test("export cannot recreate a backup after clear all", async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "one"]],
    readGates: new Map([["snapshots/one.md", gate]]),
  }, async (h) => {
    await h.flush()
    h.setMenuChoice("export")
    const exporting = h.manageButton().props.onPress()
    await new Promise((resolve) => setImmediate(resolve))
    h.setMenuChoice("clear-all")
    const clearing = h.manageButton().props.onPress()
    await new Promise((resolve) => setImmediate(resolve))
    release()
    await Promise.all([exporting, clearing])
    assert.deepEqual(h.getStore().sessions, {})
    assert.equal([...h.files.keys()].some((path) => path.startsWith("backups/")), false)
  })
})

test("clear current keeps the server captured before confirmation", async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await withHarness({
    server: "server-a",
    confirmGate: gate,
    store: {
      version: 4,
      sessions: {
        [sessionKey("s1", "server-a")]: { updatedAt: 1, items: [ref("m1", "snapshots/a.md")] },
        [sessionKey("s1", "server-b")]: { updatedAt: 2, items: [ref("m1", "snapshots/b.md")] },
      },
    },
    files: [["snapshots/a.md", "a"], ["snapshots/b.md", "b"]],
  }, async (h) => {
    await h.flush()
    h.setMenuChoice("clear-current")
    const clearing = h.manageButton().props.onPress()
    await new Promise((resolve) => setImmediate(resolve))
    h.setServer("server-b")
    release()
    await clearing
    assert.equal(h.getStore().sessions[sessionKey("s1", "server-a")], undefined)
    assert.equal(h.getStore().sessions[sessionKey("s1", "server-b")].items.length, 1)
  })
})

test("clear current is cancellable and deletes snapshot files when confirmed", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "one"]],
    confirmResult: false,
  }, async (h) => {
    await h.flush()
    h.setMenuChoice("clear-current")
    await h.manageButton().props.onPress()
    assert.equal(h.getStore().sessions[sessionKey()].items.length, 1)
    h.setConfirmResult(true)
    await h.manageButton().props.onPress()
    assert.equal(h.getStore().sessions[sessionKey()], undefined)
    assert.equal(h.files.has("snapshots/one.md"), false)
  })
})

test("clear all removes indexes, snapshots, orphans, and backups", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "one"], ["snapshots/orphan.md", "orphan"], ["backups/old.json", "{}"]],
  }, async (h) => {
    await h.flush()
    h.setMenuChoice("clear-all")
    await h.manageButton().props.onPress()
    assert.deepEqual(h.getStore().sessions, {})
    assert.equal([...h.files.keys()].some((path) => path.startsWith("snapshots/") || path.startsWith("backups/")), false)
  })
})

test("prune removes only 404 references and keeps network failures", async () => {
  await withHarness({
    store: {
      version: 4,
      sessions: {
        [sessionKey("s1")]: { updatedAt: 1, items: [ref("ok", "snapshots/ok.md")] },
        [sessionKey("s2")]: { updatedAt: 2, items: [ref("missing", "snapshots/missing.md")] },
        [sessionKey("s3")]: { updatedAt: 3, items: [ref("network", "snapshots/network.md")] },
      },
    },
    files: [["snapshots/ok.md", "ok"], ["snapshots/missing.md", "missing"], ["snapshots/network.md", "network"], ["snapshots/orphan.md", "orphan"]],
    responses: new Map([
      ["missing", { ok: false, status: 404, json: {}, text: "" }],
      ["network", { ok: false, status: 500, json: {}, text: "" }],
    ]),
  }, async (h) => {
    await h.flush()
    h.setMenuChoice("prune")
    await h.manageButton().props.onPress()
    await h.flush()
    assert.equal(h.getStore().sessions[sessionKey("s2")], undefined)
    assert.equal(h.getStore().sessions[sessionKey("s3")].items.length, 1)
    assert.equal(h.files.has("snapshots/missing.md"), false)
    assert.equal(h.files.has("snapshots/network.md"), true)
    assert.equal(h.files.has("snapshots/orphan.md"), false)
  })
})

test("snapshot deletion failure is reported instead of silent success", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "one"]],
    deleteFailure: true,
  }, async (h) => {
    await h.flush()
    await h.menuItem("unpin").run("m1", { sessionId: "s1", messageId: "m1", role: "user", text: "" })
    assert.equal(h.getStore().sessions[sessionKey()], undefined)
    assert.equal(h.calls.toasts.some(([kind, message]) => kind === "error" && message === "索引已更新，但快照文件清理失败"), true)
  })
})

test("accessible action names include message position, role, and preview", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "same preview"]],
  }, async (h) => {
    await h.flush()
    h.renderRow()
    await h.flush()
    const row = h.renderRow()
    const actions = row.children.at(-1).children
    assert.match(actions[0].props.label, /1/)
    assert.match(actions[0].props.label, /助手/)
    assert.match(actions[0].props.label, /same preview/)
  })
})

test("snapshot truncation is Unicode-safe", async () => {
  await withHarness({
    responses: new Map([["m1", successMessage("😀".repeat(100_001))]]),
  }, async (h) => {
    await h.flush()
    await h.menuItem("pin").run("m1", { sessionId: "s1", messageId: "m1", role: "user", text: "" })
    const pin = h.getStore().sessions[sessionKey()].items[0]
    const snapshot = h.files.get(pin.snapshotFile)
    assert.ok(snapshot.endsWith("\n\n[…]"))
    assert.equal(snapshot.includes("\uFFFD"), false)
  })
})

test("startup enforces the 100-session retention limit", async () => {
  const sessions = {}
  const files = []
  for (let index = 1; index <= 101; index++) {
    sessions[sessionKey(`s${index}`)] = { updatedAt: index, items: [ref("m", `snapshots/${index}.md`, index)] }
    files.push([`snapshots/${index}.md`, "x"])
  }
  await withHarness({ store: { version: 4, sessions }, files }, async (h) => {
    await h.flush()
    assert.equal(Object.keys(h.getStore().sessions).length, 100)
    assert.equal(h.getStore().sessions[sessionKey("s1")], undefined)
    assert.equal(h.files.has("snapshots/1.md"), false)
  })
})

test("pin keeps the original server when the active server changes during capture", async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await withHarness({
    responses: new Map([["m1", gate.then(() => successMessage("# server A"))]]),
  }, async (h) => {
    await h.flush()
    const pending = h.menuItem("pin").run("m1", { sessionId: "s1", messageId: "m1", role: "user", text: "" })
    await new Promise((resolve) => setImmediate(resolve))
    h.setServer("server-b")
    release()
    await pending
    assert.equal(h.getStore().sessions[sessionKey("s1", "local")].items.length, 1)
    assert.equal(h.getStore().sessions[sessionKey("s1", "server-b")], undefined)
    assert.equal(h.calls.requests.at(-1).options.server, "local")
  })
})

test("prune commits no index changes when a later request fails", async () => {
  const rejected = Promise.reject(new Error("network"))
  rejected.catch(() => {})
  await withHarness({
    store: {
      version: 4,
      sessions: {
        [sessionKey()]: { updatedAt: 1, items: [ref("missing", "snapshots/missing.md"), ref("boom", "snapshots/boom.md")] },
      },
    },
    files: [["snapshots/missing.md", "missing"], ["snapshots/boom.md", "boom"]],
    responses: new Map([
      ["missing", { ok: false, status: 404, json: {}, text: "" }],
      ["boom", rejected],
    ]),
  }, async (h) => {
    await h.flush()
    h.setMenuChoice("prune")
    await h.manageButton().props.onPress()
    await h.flush()
    assert.equal(h.getStore().sessions[sessionKey()].items.length, 2)
    assert.equal(h.files.has("snapshots/missing.md"), true)
    assert.equal(h.files.has("snapshots/boom.md"), true)
  })
})

test("clear all wins over an in-flight prune without resurrecting records", async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("slow", "snapshots/slow.md")] } } },
    files: [["snapshots/slow.md", "slow"]],
    responses: new Map([["slow", gate.then(() => successMessage("slow"))]]),
  }, async (h) => {
    await h.flush()
    h.setMenuChoice("prune")
    await h.manageButton().props.onPress()
    h.setMenuChoice("clear-all")
    const clearing = h.manageButton().props.onPress()
    release()
    await clearing
    await h.flush()
    assert.deepEqual(h.getStore().sessions, {})
    assert.equal(h.files.has("snapshots/slow.md"), false)
  })
})

test("export keeps only the ten newest backups", async () => {
  const files = Array.from({ length: 11 }, (_, index) => [`backups/pins-${index}.json`, "{}"])
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "one"], ...files],
  }, async (h) => {
    await h.flush()
    h.setMenuChoice("export")
    await h.manageButton().props.onPress()
    const backups = [...h.files.keys()].filter((path) => path.startsWith("backups/"))
    assert.equal(backups.length, 10)
  })
})

test("snapshot read failure is distinguished from a missing file", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    readFailure: true,
  }, async (h) => {
    await h.flush()
    h.renderRow()
    await h.flush()
    const row = h.renderRow()
    const markdown = row.children.find((child) => child.type === "box" && child.props.maxH === 132).children[0]
    assert.equal(markdown.props.source, "快照读取失败")
  })
})

test("failed migration keeps legacy data and reports the failure", async () => {
  await withHarness({
    store: {
      version: 3,
      sessions: { [sessionKey()]: { updatedAt: 1, items: [{ messageId: "m1", role: "user", snapshot: "legacy", snapshotComplete: true, pinnedAt: 1 }] } },
    },
    writeFailure: true,
  }, async (h) => {
    await h.flush()
    const pin = h.getStore().sessions[sessionKey()].items[0]
    assert.equal(pin.snapshot, "legacy")
    assert.equal(h.calls.toasts.some(([kind, message]) => kind === "error" && message === "旧快照迁移失败，已保留原数据"), true)
  })
})

test("jump sends one host request with highlight and no fake loading state", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "one"]],
    scrollResults: [true, true],
  }, async (h) => {
    await h.flush()
    h.renderRow()
    await h.flush()
    const row = h.renderRow()
    const actions = row.children.at(-1).children
    assert.equal(actions.length, 2)
    assert.equal(actions[0].props.text, "取消")
    assert.equal(actions[0].props.icon, "unpin")
    assert.equal(actions[1].props.text, "跳转")
    assert.equal(actions[1].props.icon, "outline-arrow-up-right")
    assert.equal(actions[1].props.help, "消息太远时，需要多点击几下")
    assert.equal(actions[1].props.loading, undefined)
    actions[1].props.onPress()
    actions[1].props.onPress()
    const scrollCalls = h.calls.reveals.filter(([kind]) => kind === "scroll")
    assert.equal(scrollCalls.length, 2)
    assert.deepEqual(scrollCalls[0], ["scroll", "s1", "m1", { highlight: true }])
    assert.deepEqual(scrollCalls[1], ["scroll", "s1", "m1", { highlight: true }])
    assert.equal(h.calls.anchorReads, 0)
  })
})

test("jump reports unavailable when the host rejects the request", async () => {
  await withHarness({
    store: { version: 4, sessions: { [sessionKey()]: { updatedAt: 1, items: [ref("m1", "snapshots/one.md")] } } },
    files: [["snapshots/one.md", "one"]],
    scrollResult: false,
  }, async (h) => {
    await h.flush()
    h.renderRow()
    await h.flush()
    const row = h.renderRow()
    row.children.at(-1).children[1].props.onPress()
    assert.equal(h.calls.reveals.filter(([kind]) => kind === "scroll").length, 1)
    assert.equal(h.calls.toasts.some(([kind]) => kind === "info"), true)
  })
})
