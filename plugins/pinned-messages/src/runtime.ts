import {
  MAX_BACKUPS,
  MAX_BACKUP_BYTES,
  MAX_PINS_PER_SESSION,
  ORPHAN_GRACE_MS,
  enforceStoreLimits,
  isFutureStore,
  isReference,
  messageText,
  normalizeStore,
  pinKey,
  sessionKey,
  snapshotText,
  utf8ByteLength,
  type Pin,
  type PinReference,
  type PinStore,
} from "./model"

export class PinnedMessagesRuntime {
  readonly services = this.ctx.services
  readonly localeChanged = this.ctx.CreateSignal()
  readonly expansionChanged = this.ctx.CreateSignal()
  readonly snapshotChanged = this.ctx.CreateSignal()
  readonly detailChanged = this.ctx.CreateSignal()
  readonly hoverChanged = this.ctx.CreateSignal()
  readonly expanded = new Set<string>()
  readonly openDetails = new Map<string, string>()

  refreshHandler?: () => void

  private readonly store: StoreValue<PinStore>
  private readonly snapshotCache = new Map<string, string | null>()
  private readonly snapshotFailures = new Set<string>()
  private readonly snapshotLoads = new Map<string, Promise<void>>()
  private readonly uncommittedSnapshots = new Set<string>()
  private mutationQueue: Promise<void> = Promise.resolve()
  private migrationPromise: Promise<void> | null = null

  constructor(readonly ctx: WindowContext) {
    this.store = ctx.services.Store.Value<PinStore>("pins", { version: 4, sessions: {} })
    this.initializeStore()
    this.store.Changed.Connect(() => {
      this.pruneExpanded()
      this.pruneDetails()
      for (const file of this.snapshotCache.keys()) {
        if (!this.isSnapshotReferenced(file)) {
          this.snapshotCache.delete(file)
          this.snapshotFailures.delete(file)
        }
      }
      this.snapshotChanged.Fire()
      this.refreshHandler?.()
    })
    this.migrationPromise = this.migrateStore()
  }

  t(key: string, values?: Record<string, unknown>): string {
    return this.services.I18n.T(key, values)
  }

  currentServer(): string {
    return this.services.Servers.Current() || "local"
  }

  currentStoreVersion(): number {
    return this.store.Version()
  }

  private initializeStore(): void {
    const raw = this.store.Get()
    const future = isFutureStore(raw)
    const initial = future ? raw : normalizeStore(raw)
    const removed = future ? [] : enforceStoreLimits(initial)
    if (!future && (JSON.stringify(initial) !== JSON.stringify(raw) || removed.length)) this.store.Set(initial)
    if (removed.length) task.spawn(async () => {
      for (const file of removed) {
        this.snapshotCache.delete(file)
        this.snapshotFailures.delete(file)
        await this.services.App.DeleteDataFileAsync(file)
      }
    })
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.mutationQueue.then(operation, operation)
    this.mutationQueue = run.then(() => undefined, () => undefined)
    return run
  }

  private currentStore(): PinStore {
    const value = this.store.Get()
    return isFutureStore(value) ? value : normalizeStore(value)
  }

  private isSnapshotReferenced(file: string): boolean {
    return Object.values(this.currentStore().sessions).some((bucket) =>
      bucket.items.some((pin) => isReference(pin) && pin.snapshotFile === file)
    )
  }

  list(sessionId: string, server = this.currentServer()): Pin[] {
    return this.currentStore().sessions[sessionKey(sessionId, server)]?.items ?? []
  }

  isPinned(sessionId: string, messageId: string): boolean {
    return this.list(sessionId).some((item) => item.messageId === messageId)
  }

  pruneExpanded(): void {
    const valid = new Set<string>()
    for (const [key, bucket] of Object.entries(this.currentStore().sessions)) {
      for (const pin of bucket.items) valid.add(`${key}\u0000${pin.messageId}`)
    }
    for (const key of this.expanded) if (!valid.has(key)) this.expanded.delete(key)
  }

  toggleExpanded(sessionId: string, messageId: string): void {
    const key = pinKey(sessionId, messageId, this.currentServer())
    if (this.expanded.has(key)) this.expanded.delete(key)
    else this.expanded.add(key)
    this.expansionChanged.Fire()
  }

  showPinDetail(sessionId: string, messageId: string, server = this.currentServer()): void {
    this.openDetails.set(sessionKey(sessionId, server), messageId)
    this.detailChanged.Fire()
    this.refreshHandler?.()
  }

  hidePinDetail(sessionId: string, server = this.currentServer()): void {
    this.openDetails.delete(sessionKey(sessionId, server))
    this.detailChanged.Fire()
    this.refreshHandler?.()
  }

  pruneDetails(): void {
    for (const [key, messageId] of this.openDetails) {
      const separator = key.indexOf("\u0000")
      if (separator < 0) {
        this.openDetails.delete(key)
        continue
      }
      const server = key.slice(0, separator)
      const sessionId = key.slice(separator + 1)
      if (!this.list(sessionId, server).some((item) => item.messageId === messageId)) this.openDetails.delete(key)
    }
  }

  private save(sessionId: string, items: Pin[], server: string): void {
    const value = this.currentStore()
    const key = sessionKey(sessionId, server)
    if (items.length) value.sessions[key] = { items, updatedAt: Date.now() }
    else delete value.sessions[key]

    const removedFiles = enforceStoreLimits(value)
    this.store.Set(value)
    this.pruneExpanded()
    if (removedFiles.length) task.spawn(async () => {
      let failed = 0
      for (const file of removedFiles) {
        this.snapshotCache.delete(file)
        this.snapshotFailures.delete(file)
        if (!await this.services.App.DeleteDataFileAsync(file)) failed++
      }
      if (failed) this.services.Toast.Error(this.t("toast.snapshotDeleteFailed"))
    })
  }

  private async deleteSnapshot(file: string | undefined): Promise<boolean> {
    if (!file) return true
    this.snapshotCache.delete(file)
    this.snapshotFailures.delete(file)
    try {
      return await this.services.App.DeleteDataFileAsync(file)
    } catch {
      return false
    }
  }

  private async deleteDirectoryFiles(directory: string): Promise<number> {
    const entries = await this.services.App.ListDataDirAsync(directory)
    if (!entries) return 0
    let failed = 0
    for (const entry of entries) {
      if (entry.isDir) continue
      if (!await this.deleteSnapshot(`${directory}/${entry.name}`)) failed++
    }
    return failed
  }

  loadSnapshot(file: string): Promise<void> {
    if (this.snapshotCache.has(file)) return Promise.resolve()
    const pending = this.snapshotLoads.get(file)
    if (pending) return pending
    const load = (async () => {
      try {
        const text = await this.services.App.ReadDataFileAsync(file)
        this.snapshotFailures.delete(file)
        if (this.isSnapshotReferenced(file)) this.snapshotCache.set(file, text)
        else this.snapshotCache.delete(file)
      } catch {
        this.snapshotFailures.add(file)
        if (this.isSnapshotReferenced(file)) this.snapshotCache.set(file, null)
        else this.snapshotCache.delete(file)
      } finally {
        this.snapshotLoads.delete(file)
        this.snapshotChanged.Fire()
        this.refreshHandler?.()
      }
    })()
    this.snapshotLoads.set(file, load)
    return load
  }

  snapshotSource(pin: Pin): string {
    if (!isReference(pin)) return pin.snapshot || this.t("message.noText")
    if (!this.snapshotCache.has(pin.snapshotFile)) return this.t("snapshot.loading")
    const text = this.snapshotCache.get(pin.snapshotFile)
    if (text === null) return this.t(this.snapshotFailures.has(pin.snapshotFile) ? "snapshot.readFailed" : "snapshot.missing")
    return text || this.t("message.noText")
  }

  private async captureSnapshot(sessionId: string, messageId: string, fallback: string | undefined, server: string): Promise<string> {
    try {
      const response = await this.services.Server.RequestAsync(
        "GET",
        `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(messageId)}`,
        undefined,
        { server },
      )
      if (response.ok) {
        const text = messageText(response.json)
        if (text !== null) return text
      }
    } catch {
      // Keep the menu-provided text when the message API is unavailable.
    }
    return String(fallback || "")
  }

  private async writeSnapshot(text: string): Promise<PinReference | null> {
    const snapshot = snapshotText(text)
    const file = `snapshots/${this.services.System.RandomId()}.md`
    this.uncommittedSnapshots.add(file)
    let result: Awaited<ReturnType<typeof this.services.App.WriteDataFileAsync>> | null = null
    try {
      result = await this.services.App.WriteDataFileAsync(file, snapshot)
    } catch {
      result = null
    }
    if (!result?.ok) {
      this.uncommittedSnapshots.delete(file)
      await this.deleteSnapshot(file)
      this.services.Toast.Error(this.t("toast.snapshotWriteFailed"))
      return null
    }
    this.snapshotCache.set(file, snapshot)
    this.snapshotChanged.Fire()
    return {
      messageId: "",
      role: "assistant",
      snapshotFile: file,
      snapshotSize: snapshot.length,
      pinnedAt: Date.now(),
    }
  }

  private async migrateStore(): Promise<void> {
    try {
      if (isFutureStore(this.store.Get())) return
      const value = this.currentStore()
      let changed = false
      let failedWrites = 0
      const migratedFiles: string[] = []
      for (const [key, bucket] of Object.entries(value.sessions)) {
        for (let index = 0; index < bucket.items.length; index++) {
          const pin = bucket.items[index]
          if (isReference(pin)) continue
          const separator = key.indexOf("\u0000")
          const server = separator >= 0 ? key.slice(0, separator) : "local"
          const sessionId = separator >= 0 ? key.slice(separator + 1) : ""
          let text = pin.snapshot
          if (!pin.snapshotComplete) {
            try {
              const response = await this.services.Server.RequestAsync(
                "GET",
                `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(pin.messageId)}`,
                undefined,
                { server },
              )
              if (response.ok) text = messageText(response.json) ?? text
            } catch {
              // Migrate the saved snapshot when the source cannot be read.
            }
          }
          const file = `snapshots/${this.services.System.RandomId()}.md`
          this.uncommittedSnapshots.add(file)
          let result: Awaited<ReturnType<typeof this.services.App.WriteDataFileAsync>> | null = null
          try {
            result = await this.services.App.WriteDataFileAsync(file, text)
          } catch {
            result = null
          }
          if (!result?.ok) {
            this.uncommittedSnapshots.delete(file)
            await this.deleteSnapshot(file)
            failedWrites++
            continue
          }
          migratedFiles.push(file)
          this.snapshotCache.set(file, text)
          bucket.items[index] = {
            messageId: pin.messageId,
            role: pin.role,
            snapshotFile: file,
            snapshotSize: text.length,
            pinnedAt: pin.pinnedAt,
          }
          changed = true
        }
      }
      if (changed) {
        const removedFiles = enforceStoreLimits(value)
        this.store.Set(value)
        for (const file of migratedFiles) this.uncommittedSnapshots.delete(file)
        for (const file of removedFiles) {
          this.snapshotCache.delete(file)
          this.snapshotFailures.delete(file)
          await this.services.App.DeleteDataFileAsync(file)
        }
        this.snapshotChanged.Fire()
      }
      await this.cleanupOrphanSnapshots()
      if (failedWrites) this.services.Toast.Error(this.t("toast.migrationFailed"))
    } catch {
      for (const file of this.uncommittedSnapshots) await this.services.App.DeleteDataFileAsync(file)
      this.uncommittedSnapshots.clear()
      this.services.Toast.Error(this.t("toast.migrationFailed"))
    }
  }

  private async cleanupOrphanSnapshots(): Promise<void> {
    try {
      const entries = await this.services.App.ListDataDirAsync("snapshots")
      if (!entries) return
      const referenced = new Set<string>()
      for (const bucket of Object.values(this.currentStore().sessions)) {
        for (const pin of bucket.items) if (isReference(pin)) referenced.add(pin.snapshotFile)
      }
      for (const entry of entries) {
        if (entry.isDir) continue
        const file = `snapshots/${entry.name}`
        if (referenced.has(file) || this.uncommittedSnapshots.has(file)) continue
        if (entry.modified && Date.now() - entry.modified < ORPHAN_GRACE_MS) continue
        await this.services.App.DeleteDataFileAsync(file)
      }
    } catch {
      // Orphan cleanup is best-effort and must not block startup.
    }
  }

  private async mutatePin(sessionId: string | undefined, messageId: string | undefined, role: string | undefined, text: string | undefined, intent: "pin" | "unpin", server: string): Promise<void> {
    if (!sessionId || !messageId) return
    if (this.migrationPromise) await this.migrationPromise
    const items = [...this.list(sessionId, server)]
    const index = items.findIndex((item) => item.messageId === messageId)
    if (index >= 0) {
      if (intent === "pin") return
      const [removed] = items.splice(index, 1)
      this.expanded.delete(pinKey(sessionId, messageId, server))
      this.openDetails.delete(sessionKey(sessionId, server))
      this.save(sessionId, items, server)
      const deleted = !isReference(removed) || await this.deleteSnapshot(removed.snapshotFile)
      if (!deleted) this.services.Toast.Error(this.t("toast.snapshotDeleteFailed"))
      this.services.Toast.Success(this.t("toast.unpinned.title"))
      return
    }
    if (intent === "unpin") return
    if (items.length >= MAX_PINS_PER_SESSION) {
      this.services.Toast.Info(this.t("toast.limit.title"), this.t("toast.limit.description", { count: MAX_PINS_PER_SESSION }))
      return
    }

    const snapshot = await this.captureSnapshot(sessionId, messageId, text, server)
    const written = await this.writeSnapshot(snapshot)
    if (!written) return

    const latest = [...this.list(sessionId, server)]
    if (latest.some((item) => item.messageId === messageId)) {
      if (!await this.deleteSnapshot(written.snapshotFile)) this.services.Toast.Error(this.t("toast.snapshotDeleteFailed"))
      this.uncommittedSnapshots.delete(written.snapshotFile)
      return
    }
    if (latest.length >= MAX_PINS_PER_SESSION) {
      if (!await this.deleteSnapshot(written.snapshotFile)) this.services.Toast.Error(this.t("toast.snapshotDeleteFailed"))
      this.uncommittedSnapshots.delete(written.snapshotFile)
      this.services.Toast.Info(this.t("toast.limit.title"), this.t("toast.limit.description", { count: MAX_PINS_PER_SESSION }))
      return
    }
    latest.unshift({
      messageId,
      role: role === "user" ? "user" : "assistant",
      snapshotFile: written.snapshotFile,
      snapshotSize: written.snapshotSize,
      pinnedAt: Date.now(),
    })
    this.save(sessionId, latest, server)
    this.uncommittedSnapshots.delete(written.snapshotFile)
    this.services.Toast.Success(this.t("toast.pinned.title"), this.t("toast.pinned.description"))
  }

  pin(sessionId: string | undefined, messageId: string | undefined, role: string | undefined, text: string | undefined, server = this.currentServer()): Promise<void> {
    return this.serialize(() => this.mutatePin(sessionId, messageId, role, text, "pin", server))
  }

  unpin(sessionId: string | undefined, messageId: string | undefined, role: string | undefined, text: string | undefined, server = this.currentServer()): Promise<void> {
    return this.serialize(() => this.mutatePin(sessionId, messageId, role, text, "unpin", server))
  }

  jump(sessionId: string, messageId: string): void {
    try {
      if (!this.services.Timeline.ScrollToMessage(sessionId, messageId, { highlight: true })) {
        this.services.Toast.Info(this.t("toast.unavailable.title"), this.t("toast.unavailable.description"))
      }
    } catch {
      this.services.Toast.Info(this.t("toast.unavailable.title"), this.t("toast.unavailable.description"))
    }
  }

  timeLabel(timestamp: number): string {
    return this.services.I18n.Date(timestamp, "monthDayTime")
  }

  storageRoot(): string {
    const directory = this.services.App.PluginDataDir()
    const root = directory.replace(/[\\/]plugin-data[\\/][^\\/]+[\\/]?$/i, "")
    if (/[\\/]rune-opencode\.[^\\/]+[\\/]?$/i.test(root)) return root
    const channel = this.services.App.Channel
    const folder = channel === "prod" ? "stable" : channel
    const separator = root.includes("\\") ? "\\" : "/"
    return `${root}${separator}rune-opencode.${folder}`
  }

  private async trimBackups(incomingBytes: number): Promise<boolean> {
    const entries = await this.services.App.ListDataDirAsync("backups")
    if (!entries) return true
    const files = entries.filter((entry) => !entry.isDir).sort((left, right) =>
      (left.modified || 0) - (right.modified || 0) || left.name.localeCompare(right.name)
    )
    let total = files.reduce((sum, entry) => sum + (entry.size || 0), incomingBytes)
    let count = files.length
    for (const entry of files) {
      if (total <= MAX_BACKUP_BYTES && count < MAX_BACKUPS) break
      if (!await this.services.App.DeleteDataFileAsync(`backups/${entry.name}`)) return false
      total -= entry.size || 0
      count--
    }
    return total <= MAX_BACKUP_BYTES && count < MAX_BACKUPS
  }

  async exportBackup(): Promise<void> {
    if (this.migrationPromise) await this.migrationPromise
    await this.serialize(async () => {
      const value = this.currentStore()
      const snapshots: Record<string, string> = {}
      let missing = false
      for (const [key, bucket] of Object.entries(value.sessions)) {
        for (const pin of bucket.items) {
          if (isReference(pin)) {
            try {
              const text = await this.services.App.ReadDataFileAsync(pin.snapshotFile)
              if (text === null) missing = true
              else snapshots[pin.snapshotFile] = text
            } catch {
              missing = true
            }
          } else {
            snapshots[`legacy/${encodeURIComponent(key)}/${encodeURIComponent(pin.messageId)}.md`] = pin.snapshot
          }
        }
      }
      if (missing) {
        this.services.Toast.Error(this.t("manage.export.incomplete"))
        return
      }
      const payload = {
        exportedAt: new Date().toISOString(),
        storage: "OpenCode Desktop plugin Store + snapshot files",
        data: value,
        snapshots,
      }
      const serialized = JSON.stringify(payload, null, 2)
      const bytes = utf8ByteLength(serialized)
      if (bytes > MAX_BACKUP_BYTES || !await this.trimBackups(bytes)) {
        this.services.Toast.Error(this.t("manage.export.failed"))
        return
      }
      const file = `backups/pins-${Date.now()}-${this.services.System.RandomId()}.json`
      let result: Awaited<ReturnType<typeof this.services.App.WriteDataFileAsync>> | null = null
      try {
        result = await this.services.App.WriteDataFileAsync(file, serialized)
      } catch {
        result = null
      }
      if (!result?.ok) {
        this.services.Toast.Error(this.t("manage.export.failed"))
        return
      }
      this.services.System.Reveal(this.services.App.PluginDataDir())
      this.services.Toast.Success(this.t("manage.export.done"))
    })
  }

  async clearCurrent(sessionId: string, server = this.currentServer()): Promise<void> {
    if (this.migrationPromise) await this.migrationPromise
    const confirmed = await this.services.Dialog.ConfirmAsync({
      title: this.t("manage.clearCurrent.title"),
      body: this.t("manage.clearCurrent.body", { count: this.list(sessionId, server).length }),
      confirmLabel: this.t("manage.clearCurrent.confirm"),
      cancelLabel: this.t("manage.cancel"),
      destructive: true,
    })
    if (!confirmed) return
    await this.serialize(async () => {
      const items = this.list(sessionId, server)
      this.save(sessionId, [], server)
      let failed = 0
      for (const pin of items) if (isReference(pin) && !await this.deleteSnapshot(pin.snapshotFile)) failed++
      if (failed) this.services.Toast.Info(this.t("manage.deletePartial", { count: failed }))
      this.services.Toast.Success(this.t("manage.clearCurrent.done"))
    })
  }

  async clearAll(): Promise<void> {
    if (this.migrationPromise) await this.migrationPromise
    const confirmed = await this.services.Dialog.ConfirmAsync({
      title: this.t("manage.clearAll.title"),
      body: this.t("manage.clearAll.body"),
      confirmLabel: this.t("manage.clearAll.confirm"),
      cancelLabel: this.t("manage.cancel"),
      destructive: true,
    })
    if (!confirmed) return
    await this.serialize(async () => {
      const value = this.currentStore()
      this.expanded.clear()
      this.openDetails.clear()
      this.store.Set({ version: 4, sessions: {} })
      let failed = 0
      for (const bucket of Object.values(value.sessions)) {
        for (const pin of bucket.items) if (isReference(pin) && !await this.deleteSnapshot(pin.snapshotFile)) failed++
      }
      failed += await this.deleteDirectoryFiles("snapshots")
      failed += await this.deleteDirectoryFiles("backups")
      this.snapshotCache.clear()
      this.snapshotFailures.clear()
      this.snapshotChanged.Fire()
      if (failed) this.services.Toast.Info(this.t("manage.deletePartial", { count: failed }))
      this.services.Toast.Success(this.t("manage.clearAll.done"))
    })
  }

  async pruneInvalid(): Promise<void> {
    if (this.migrationPromise) await this.migrationPromise
    const confirmed = await this.services.Dialog.ConfirmAsync({
      title: this.t("manage.prune.title"),
      body: this.t("manage.prune.body"),
      confirmLabel: this.t("manage.prune.confirm"),
      cancelLabel: this.t("manage.cancel"),
      destructive: true,
    })
    if (!confirmed) return
    const handle = this.services.Toast.Show({ title: this.t("manage.prune.running"), variant: "loading", persistent: true })
    task.spawn(() => this.serialize(async () => {
      let removed = 0
      let failedFiles = 0
      try {
        const value = this.currentStore()
        const filesToDelete: string[] = []
        for (const [key, bucket] of Object.entries(value.sessions)) {
          const separator = key.indexOf("\u0000")
          if (separator < 0) continue
          const server = key.slice(0, separator)
          const sessionId = key.slice(separator + 1)
          const kept: Pin[] = []
          for (const pin of bucket.items) {
            const response = await this.services.Server.RequestAsync(
              "GET",
              `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(pin.messageId)}`,
              undefined,
              { server },
            )
            if (response.status === 404) {
              removed++
              if (isReference(pin)) filesToDelete.push(pin.snapshotFile)
            } else {
              kept.push(pin)
            }
          }
          if (kept.length) bucket.items = kept
          else delete value.sessions[key]
        }
        this.store.Set(value)
        for (const file of filesToDelete) if (!await this.deleteSnapshot(file)) failedFiles++
        await this.cleanupOrphanSnapshots()
        handle.Update({
          title: this.t("manage.prune.done"),
          description: failedFiles
            ? this.t("manage.prune.partial", { removed, failed: failedFiles })
            : this.t("manage.prune.count", { count: removed }),
          variant: failedFiles ? "default" : "success",
        })
      } catch {
        handle.Update({ title: this.t("manage.prune.failed"), variant: "error" })
      }
    }))
  }
}
