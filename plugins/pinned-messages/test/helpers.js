const fs = require("node:fs")
const path = require("node:path")
const Module = require("node:module")

const PLUGIN_PATH = require.resolve("../init.js")

function createHarness(options = {}) {
  const originalLoad = Module._load
  const previousTask = global.task
  const files = new Map(options.files || [])
  const pending = []
  const calls = {
    requests: [],
    resourceCalls: [],
    contributionCalls: [],
    writes: [],
    deletes: [],
    reads: [],
    lists: [],
    reveals: [],
    anchorReads: 0,
    toasts: [],
    menuSpecs: [],
    menuItemSpecs: [],
    panelSpecs: [],
    commandSpecs: [],
    slotSpecs: [],
    popoverSpecs: [],
    popoverCalls: [],
    dialogSpecs: [],
    dialogCalls: [],
  }
  let stored = options.store || { version: 4, sessions: {} }
  let storeVersion = 1
  const storeListeners = []
  let locale = options.locale || "zh"
  let menuChoice = options.menuChoice ?? null
  let confirmResult = options.confirmResult ?? true
  let currentServer = options.server || "local"
  let nextId = 0
  let resourceStatus = options.resourceStatus || "ready"
  let resourceError = options.resourceError || ""
  let resourceGeneration = 1
  const popoverMemo = new Map()
  const detailPopoverMemo = new Map()
  const hoverPopoverMemo = new Map()
  const scrollResults = options.scrollResults ? [...options.scrollResults] : null
  const activeMessages = options.activeMessages ? [...options.activeMessages] : null
  const localeListeners = []

  const catalogs = {
    zh: JSON.parse(fs.readFileSync(path.join(__dirname, "../locales/zh.json"), "utf8")),
    en: JSON.parse(fs.readFileSync(path.join(__dirname, "../locales/en.json"), "utf8")),
  }

  const ui = new Proxy({}, {
    get: (_target, type) => (first, second) => {
      const textLike = type === "text" || type === "icon"
      return {
        type: String(type),
        content: textLike ? first : undefined,
        props: (textLike ? second : first) || {},
        children: textLike ? undefined : second,
      }
    },
  })

  global.task = {
    spawn: (callback) => {
      const promise = Promise.resolve(callback())
      pending.push(promise)
      return {}
    },
    defer: (callback) => { callback(); return {} },
    wait: (seconds = 0) => new Promise((resolve) => setTimeout(resolve, seconds * 1000 * (options.waitScale ?? 1))),
    delay: (seconds = 0, callback) => {
      const timer = setTimeout(callback, seconds * 1000 * (options.waitScale ?? 1))
      return { cancel: () => clearTimeout(timer) }
    },
    cancel: (handle) => handle?.cancel?.(),
  }

  Module._load = function (request, parent, isMain) {
    if (request === "@opencode/plugin") return { defineWindow: (setup) => setup }
    if (request === "@opencode/ui") return ui
    return originalLoad.call(this, request, parent, isMain)
  }

  const responses = options.responses || new Map()
  function contribution(kind, spec, specs) {
    specs.push(spec)
    return {
      Withdraw: () => calls.contributionCalls.push(["withdraw", kind, spec.id]),
      Refresh: () => calls.contributionCalls.push(["refresh", kind, spec.id]),
    }
  }
  const ctx = {
    CreateSignal: () => {
      let version = 0
      return { Fire: () => { version++ }, Version: () => version }
    },
    services: {
      I18n: {
        T: (key, args = {}) => {
          const catalog = catalogs[locale] || catalogs.en
          const template = catalog[key] || key
          return template.replace(/\{\{(\w+)\}\}/g, (_match, name) => String(args[name] ?? ""))
        },
        Date: () => "localized date",
        Changed: { Connect: (listener) => localeListeners.push(listener) },
      },
      Store: {
        Value: () => ({
          Get: () => stored,
          Set: (value) => {
            stored = value
            storeVersion++
            for (const listener of storeListeners) listener()
          },
          Version: () => storeVersion,
          Changed: { Connect: (listener) => storeListeners.push(listener) },
        }),
      },
      Server: {
        Resource: (...args) => {
          calls.resourceCalls.push(args)
          return {
            status: typeof resourceStatus === "function" ? resourceStatus() : resourceStatus,
            error: resourceError,
            json: {},
            generation: resourceGeneration,
          }
        },
        RequestAsync: async (method, path, _body, requestOptions) => {
          calls.requests.push({ method, path, options: requestOptions })
          if (options.messageList && path.includes("/message?")) return options.messageList(path)
          const id = decodeURIComponent(path.split("/").at(-1))
          if (responses.has(id)) return responses.get(id)
          return {
            ok: true,
            status: 200,
            json: { data: { type: "assistant", content: [{ type: "text", text: `# ${id}\n\nsnapshot` }] } },
            text: "",
          }
        },
      },
      Servers: { Current: () => currentServer },
      Sessions: { Routed: () => ({ id: options.sessionId || "s1" }) },
      Timeline: {
        ActiveMessage: () => {
          calls.anchorReads++
          return activeMessages?.length ? activeMessages.shift() : options.activeMessage ?? null
        },
        Turns: () => {
          calls.anchorReads++
          return options.turns || []
        },
        ScrollToMessage: (...args) => {
          calls.reveals.push(["scroll", ...args])
          if (scrollResults?.length) return scrollResults.shift()
          return options.scrollResult ?? true
        },
      },
      Layout: { OpenPanel: (...args) => calls.reveals.push(["panel", ...args]) },
      Toast: {
        Success: (...args) => calls.toasts.push(["success", ...args]),
        Info: (...args) => calls.toasts.push(["info", ...args]),
        Error: (...args) => calls.toasts.push(["error", ...args]),
        Show: (spec) => {
          calls.toasts.push(["show", spec])
          return { Dismiss: () => {}, Update: (update) => calls.toasts.push(["update", update]) }
        },
      },
      App: {
        PluginDataDir: () => options.pluginDataDir || "C:/data/plugin-data/pinned-messages",
        Channel: options.channel || "prod",
        WriteDataFileAsync: async (path, content) => {
          calls.writes.push({ path, content })
          if (options.writeFailure) return { ok: false, error: "write failed" }
          if (options.writeReject) {
            if (options.writeRejectAfterCreate) files.set(path, content)
            throw new Error("write rejected")
          }
          files.set(path, content)
          return { ok: true }
        },
        ReadDataFileAsync: async (path) => {
          calls.reads.push(path)
          if (options.readFailure) throw new Error("read failed")
          const gate = options.readGates?.get(path)
          if (gate) await gate
          return files.has(path) ? files.get(path) : null
        },
        DeleteDataFileAsync: async (path) => {
          calls.deletes.push(path)
          if (options.deleteFailure) return false
          return files.delete(path)
        },
        ListDataDirAsync: async (directory) => {
          calls.lists.push(directory)
          if (directory !== "snapshots" && directory !== "backups") return null
          return [...files.keys()]
            .filter((path) => path.startsWith(`${directory}/`))
            .map((path) => ({ name: path.slice(directory.length + 1), path, isDir: false, size: Buffer.byteLength(files.get(path) || "", "utf8"), modified: options.directoryModified?.(directory, path) ?? Date.now() - 600_000 }))
        },
      },
      System: {
        RandomId: () => `id-${++nextId}`,
        Reveal: (path) => calls.reveals.push(["reveal", path]),
      },
      Dialog: {
        ConfirmAsync: async () => {
          if (options.confirmGate) await options.confirmGate
          return confirmResult
        },
        Open: (id, data) => calls.dialogCalls.push(["open", id, data]),
        Close: () => calls.dialogCalls.push(["close"]),
      },
      Menu: {
        OpenAsync: async (spec) => {
          calls.menuSpecs.push(spec)
          return menuChoice
        },
      },
      Popover: {
        Open: (spec) => calls.popoverCalls.push(["open", spec]),
        Toggle: (spec) => calls.popoverCalls.push(["toggle", spec]),
        Close: () => calls.popoverCalls.push(["close"]),
        IsOpen: () => false,
      },
    },
    AddMenuItem: (spec) => contribution("menu-item", spec, calls.menuItemSpecs),
    AddPanel: (spec) => contribution("panel", spec, calls.panelSpecs),
    AddCommand: (spec) => contribution("command", spec, calls.commandSpecs),
    AddSlot: (spec) => contribution("slot", spec, calls.slotSpecs),
    AddPopover: (spec) => contribution("popover", spec, calls.popoverSpecs),
    AddDialog: (spec) => contribution("dialog", spec, calls.dialogSpecs),
  }

  delete require.cache[PLUGIN_PATH]
  require(PLUGIN_PATH)(ctx)

  async function flush() {
    for (let index = 0; index < 6; index++) {
      await Promise.all(pending.splice(0))
      await new Promise((resolve) => setImmediate(resolve))
    }
  }

  function renderPanel(sessionId = options.sessionId || "s1") {
    const view = { Memo: (_key, _version, build) => build() }
    return calls.panelSpecs.at(-1).render(view, { sessionId, width: 380, height: 600 })
  }

  function renderRow(index = 0, sessionId = options.sessionId || "s1") {
    return renderPanel(sessionId).children.find((child) => child.type === "virtualList").props.renderRow(index)
  }

  function manageButton() {
    return renderPanel().children[0].children[1]
  }

  function renderHeader(props = {}) {
    return calls.slotSpecs.filter((spec) => spec.at === "session.header").at(-1).render({}, { sessionId: "s1", server: "local", active: true, ...props })
  }

  function renderPopover(data = { sessionId: "s1", server: "local" }) {
    const view = memoView(popoverMemo)
    return calls.popoverSpecs.filter((spec) => spec.id === "pinned-list").at(-1).render(view, { data })
  }

  function renderDetailPopover(data = { sessionId: "s1", server: "local", messageId: "m1" }) {
    const view = memoView(detailPopoverMemo)
    return calls.popoverSpecs.filter((spec) => spec.id === "pinned-detail").at(-1).render(view, { data })
  }

  function renderHoverOverlay(props = {}) {
    const view = memoView(hoverPopoverMemo)
    return calls.slotSpecs.filter((spec) => spec.id === "pinned-hover-overlay").at(-1).render(view, { width: 1200, height: 800, ...props })
  }

  function renderDetailDialog(data = { sessionId: "s1", server: "local", messageId: "m1" }) {
    const view = memoView(detailPopoverMemo)
    return calls.dialogSpecs.filter((spec) => spec.id === "pinned-detail").at(-1).render(view, { data })
  }

  function memoView(cache) {
    return {
      Memo: (key, version, build) => {
        const cached = cache.get(key)
        if (cached?.version === version) return cached.node
        const node = build()
        cache.set(key, { version, node })
        return node
      },
    }
  }

  return {
    calls,
    files,
    ctx,
    flush,
    renderPanel,
    renderRow,
    manageButton,
    renderHeader,
    renderPopover,
    renderDetailPopover,
    renderHoverOverlay,
    renderDetailDialog,
    menuItem: (id) => calls.menuItemSpecs.filter((spec) => spec.id === id).at(-1),
    getStore: () => stored,
    setStore: (value) => { stored = value },
    setLocale: (value) => {
      locale = value
      for (const listener of localeListeners) listener()
    },
    setMenuChoice: (value) => { menuChoice = value },
    setConfirmResult: (value) => { confirmResult = value },
    setServer: (value) => { currentServer = value },
    setResourceStatus: (value) => { resourceStatus = value; resourceGeneration++ },
    setResourceError: (value) => { resourceError = value },
    restore: () => {
      Module._load = originalLoad
      global.task = previousTask
      delete require.cache[PLUGIN_PATH]
    },
  }
}

function ref(messageId, file, pinnedAt = 1, role = "assistant") {
  return { messageId, role, snapshotFile: file, snapshotSize: 1, pinnedAt }
}

module.exports = { createHarness, ref }
