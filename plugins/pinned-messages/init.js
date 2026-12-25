"use strict";

// src/model.ts
var MAX_PINS_PER_SESSION = 100;
var MAX_STORED_SESSIONS = 100;
var PREVIEW_LENGTH = 320;
var MAX_SNAPSHOT_LENGTH = 1e5;
var MAX_TOTAL_SNAPSHOT_CHARS = 2e6;
var MAX_BACKUP_BYTES = 48 * 1024 * 1024;
var MAX_BACKUPS = 10;
var ORPHAN_GRACE_MS = 5 * 60 * 1e3;
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isFutureStore(value) {
  return isRecord(value) && typeof value.version === "number" && value.version > 4;
}
function isReference(pin) {
  return "snapshotFile" in pin;
}
function sessionKey(sessionId, server) {
  return `${server}\0${sessionId}`;
}
function pinKey(sessionId, messageId, server) {
  return `${sessionKey(sessionId, server)}\0${messageId}`;
}
function snapshotText(text) {
  const value = String(text || "");
  const characters = Array.from(value);
  if (characters.length <= MAX_SNAPSHOT_LENGTH) return value;
  return characters.slice(0, MAX_SNAPSHOT_LENGTH).join("") + "\n\n[\u2026]";
}
function normalizePin(value) {
  if (!isRecord(value)) return null;
  if (typeof value.messageId !== "string" || value.messageId.length === 0 || value.role !== "user" && value.role !== "assistant" || typeof value.pinnedAt !== "number" || !Number.isFinite(value.pinnedAt)) return null;
  if (typeof value.snapshotFile === "string" && value.snapshotFile.startsWith("snapshots/")) {
    return {
      messageId: value.messageId,
      role: value.role,
      snapshotFile: value.snapshotFile,
      snapshotSize: typeof value.snapshotSize === "number" && Number.isFinite(value.snapshotSize) ? Math.max(0, value.snapshotSize) : 0,
      pinnedAt: value.pinnedAt
    };
  }
  const snapshot = typeof value.snapshot === "string" ? value.snapshot : typeof value.preview === "string" ? value.preview : "";
  return {
    messageId: value.messageId,
    role: value.role,
    snapshot,
    snapshotComplete: value.snapshotComplete === true,
    pinnedAt: value.pinnedAt
  };
}
function normalizeStore(value) {
  const sessions = {};
  if (!isRecord(value) || !isRecord(value.sessions)) return { version: 4, sessions };
  for (const [key, rawBucket] of Object.entries(value.sessions)) {
    const rawItems = Array.isArray(rawBucket) ? rawBucket : isRecord(rawBucket) ? rawBucket.items : void 0;
    if (!Array.isArray(rawItems)) continue;
    const seen = /* @__PURE__ */ new Set();
    const items = rawItems.map(normalizePin).filter((item) => item !== null).filter((item) => {
      if (seen.has(item.messageId)) return false;
      seen.add(item.messageId);
      return true;
    }).slice(0, MAX_PINS_PER_SESSION);
    if (!items.length) continue;
    const updatedAt = isRecord(rawBucket) && typeof rawBucket.updatedAt === "number" && Number.isFinite(rawBucket.updatedAt) ? rawBucket.updatedAt : 0;
    const normalizedKey = key.includes("\0") ? key : `local\0${key}`;
    const existing = sessions[normalizedKey];
    if (existing) {
      const existingIds = new Set(existing.items.map((item) => item.messageId));
      existing.items.push(...items.filter((item) => !existingIds.has(item.messageId)));
      existing.items.sort((left, right) => left.pinnedAt - right.pinnedAt);
      existing.updatedAt = Math.max(existing.updatedAt, updatedAt);
    } else {
      sessions[normalizedKey] = { items, updatedAt };
    }
  }
  return { version: 4, sessions };
}
function utf8ByteLength(value) {
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 128) bytes++;
    else if (code < 2048) bytes += 2;
    else if (code >= 55296 && code <= 56319 && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1);
      if (next >= 56320 && next <= 57343) {
        bytes += 4;
        index++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}
function preview(text) {
  const normalized = String(text || "").replace(/\s+/g, " ").trim();
  const characters = Array.from(normalized);
  if (!characters.length) return "";
  return characters.length > PREVIEW_LENGTH ? characters.slice(0, PREVIEW_LENGTH).join("") + "\u2026" : normalized;
}
function messageText(value) {
  if (!isRecord(value) || !isRecord(value.data)) return null;
  const data = value.data;
  if (data.type === "user" && typeof data.text === "string") return data.text;
  if (data.type !== "assistant" || !Array.isArray(data.content)) return null;
  const parts = data.content.filter(isRecord).filter((part) => part.type === "text" && typeof part.text === "string");
  if (!parts.length) return null;
  return parts.map((part) => String(part.text)).join("\n\n");
}
function pinSize(pin) {
  return isReference(pin) ? pin.snapshotSize : pin.snapshot.length;
}
function enforceBudget(value) {
  const removedFiles = [];
  let total = Object.values(value.sessions).flatMap((bucket) => bucket.items).reduce((sum, pin) => sum + pinSize(pin), 0);
  if (total <= MAX_TOTAL_SNAPSHOT_CHARS) return removedFiles;
  const entries = Object.entries(value.sessions).flatMap(
    ([key, bucket]) => bucket.items.map((pin) => ({ key, pin }))
  ).sort((left, right) => left.pin.pinnedAt - right.pin.pinnedAt);
  for (const entry of entries) {
    if (total <= MAX_TOTAL_SNAPSHOT_CHARS) break;
    const bucket = value.sessions[entry.key];
    if (!bucket) continue;
    const index = bucket.items.findIndex((pin) => pin.messageId === entry.pin.messageId);
    if (index < 0) continue;
    const [removed] = bucket.items.splice(index, 1);
    total -= pinSize(removed);
    if (isReference(removed)) removedFiles.push(removed.snapshotFile);
    if (!bucket.items.length) delete value.sessions[entry.key];
  }
  return removedFiles;
}
function enforceStoreLimits(value) {
  const removedFiles = [];
  const keys = Object.keys(value.sessions);
  if (keys.length > MAX_STORED_SESSIONS) {
    keys.sort((left, right) => value.sessions[left].updatedAt - value.sessions[right].updatedAt);
    for (const oldKey of keys.slice(0, keys.length - MAX_STORED_SESSIONS)) {
      for (const pin of value.sessions[oldKey].items) {
        if (isReference(pin)) removedFiles.push(pin.snapshotFile);
      }
      delete value.sessions[oldKey];
    }
  }
  removedFiles.push(...enforceBudget(value));
  return removedFiles;
}

// src/runtime.ts
var PinnedMessagesRuntime = class {
  constructor(ctx) {
    this.ctx = ctx;
    this.services = this.ctx.services;
    this.localeChanged = this.ctx.CreateSignal();
    this.expansionChanged = this.ctx.CreateSignal();
    this.snapshotChanged = this.ctx.CreateSignal();
    this.detailChanged = this.ctx.CreateSignal();
    this.hoverChanged = this.ctx.CreateSignal();
    this.expanded = /* @__PURE__ */ new Set();
    this.openDetails = /* @__PURE__ */ new Map();
    this.snapshotCache = /* @__PURE__ */ new Map();
    this.snapshotFailures = /* @__PURE__ */ new Set();
    this.snapshotLoads = /* @__PURE__ */ new Map();
    this.uncommittedSnapshots = /* @__PURE__ */ new Set();
    this.mutationQueue = Promise.resolve();
    this.migrationPromise = null;
    this.store = ctx.services.Store.Value("pins", { version: 4, sessions: {} });
    this.initializeStore();
    this.store.Changed.Connect(() => {
      this.pruneExpanded();
      this.pruneDetails();
      for (const file of this.snapshotCache.keys()) {
        if (!this.isSnapshotReferenced(file)) {
          this.snapshotCache.delete(file);
          this.snapshotFailures.delete(file);
        }
      }
      this.snapshotChanged.Fire();
      this.refreshHandler?.();
    });
    this.migrationPromise = this.migrateStore();
  }
  t(key, values) {
    return this.services.I18n.T(key, values);
  }
  currentServer() {
    return this.services.Servers.Current() || "local";
  }
  currentStoreVersion() {
    return this.store.Version();
  }
  initializeStore() {
    const raw = this.store.Get();
    const future = isFutureStore(raw);
    const initial = future ? raw : normalizeStore(raw);
    const removed = future ? [] : enforceStoreLimits(initial);
    if (!future && (JSON.stringify(initial) !== JSON.stringify(raw) || removed.length)) this.store.Set(initial);
    if (removed.length) task.spawn(async () => {
      for (const file of removed) {
        this.snapshotCache.delete(file);
        this.snapshotFailures.delete(file);
        await this.services.App.DeleteDataFileAsync(file);
      }
    });
  }
  serialize(operation) {
    const run = this.mutationQueue.then(operation, operation);
    this.mutationQueue = run.then(() => void 0, () => void 0);
    return run;
  }
  currentStore() {
    const value = this.store.Get();
    return isFutureStore(value) ? value : normalizeStore(value);
  }
  isSnapshotReferenced(file) {
    return Object.values(this.currentStore().sessions).some(
      (bucket) => bucket.items.some((pin) => isReference(pin) && pin.snapshotFile === file)
    );
  }
  list(sessionId, server = this.currentServer()) {
    return this.currentStore().sessions[sessionKey(sessionId, server)]?.items ?? [];
  }
  isPinned(sessionId, messageId) {
    return this.list(sessionId).some((item) => item.messageId === messageId);
  }
  pruneExpanded() {
    const valid = /* @__PURE__ */ new Set();
    for (const [key, bucket] of Object.entries(this.currentStore().sessions)) {
      for (const pin of bucket.items) valid.add(`${key}\0${pin.messageId}`);
    }
    for (const key of this.expanded) if (!valid.has(key)) this.expanded.delete(key);
  }
  toggleExpanded(sessionId, messageId) {
    const key = pinKey(sessionId, messageId, this.currentServer());
    if (this.expanded.has(key)) this.expanded.delete(key);
    else this.expanded.add(key);
    this.expansionChanged.Fire();
  }
  showPinDetail(sessionId, messageId, server = this.currentServer()) {
    this.openDetails.set(sessionKey(sessionId, server), messageId);
    this.detailChanged.Fire();
    this.refreshHandler?.();
  }
  hidePinDetail(sessionId, server = this.currentServer()) {
    this.openDetails.delete(sessionKey(sessionId, server));
    this.detailChanged.Fire();
    this.refreshHandler?.();
  }
  pruneDetails() {
    for (const [key, messageId] of this.openDetails) {
      const separator = key.indexOf("\0");
      if (separator < 0) {
        this.openDetails.delete(key);
        continue;
      }
      const server = key.slice(0, separator);
      const sessionId = key.slice(separator + 1);
      if (!this.list(sessionId, server).some((item) => item.messageId === messageId)) this.openDetails.delete(key);
    }
  }
  save(sessionId, items, server) {
    const value = this.currentStore();
    const key = sessionKey(sessionId, server);
    if (items.length) value.sessions[key] = { items, updatedAt: Date.now() };
    else delete value.sessions[key];
    const removedFiles = enforceStoreLimits(value);
    this.store.Set(value);
    this.pruneExpanded();
    if (removedFiles.length) task.spawn(async () => {
      let failed = 0;
      for (const file of removedFiles) {
        this.snapshotCache.delete(file);
        this.snapshotFailures.delete(file);
        if (!await this.services.App.DeleteDataFileAsync(file)) failed++;
      }
      if (failed) this.services.Toast.Error(this.t("toast.snapshotDeleteFailed"));
    });
  }
  async deleteSnapshot(file) {
    if (!file) return true;
    this.snapshotCache.delete(file);
    this.snapshotFailures.delete(file);
    try {
      return await this.services.App.DeleteDataFileAsync(file);
    } catch {
      return false;
    }
  }
  async deleteDirectoryFiles(directory) {
    const entries = await this.services.App.ListDataDirAsync(directory);
    if (!entries) return 0;
    let failed = 0;
    for (const entry of entries) {
      if (entry.isDir) continue;
      if (!await this.deleteSnapshot(`${directory}/${entry.name}`)) failed++;
    }
    return failed;
  }
  loadSnapshot(file) {
    if (this.snapshotCache.has(file)) return Promise.resolve();
    const pending = this.snapshotLoads.get(file);
    if (pending) return pending;
    const load = (async () => {
      try {
        const text = await this.services.App.ReadDataFileAsync(file);
        this.snapshotFailures.delete(file);
        if (this.isSnapshotReferenced(file)) this.snapshotCache.set(file, text);
        else this.snapshotCache.delete(file);
      } catch {
        this.snapshotFailures.add(file);
        if (this.isSnapshotReferenced(file)) this.snapshotCache.set(file, null);
        else this.snapshotCache.delete(file);
      } finally {
        this.snapshotLoads.delete(file);
        this.snapshotChanged.Fire();
        this.refreshHandler?.();
      }
    })();
    this.snapshotLoads.set(file, load);
    return load;
  }
  snapshotSource(pin) {
    if (!isReference(pin)) return pin.snapshot || this.t("message.noText");
    if (!this.snapshotCache.has(pin.snapshotFile)) return this.t("snapshot.loading");
    const text = this.snapshotCache.get(pin.snapshotFile);
    if (text === null) return this.t(this.snapshotFailures.has(pin.snapshotFile) ? "snapshot.readFailed" : "snapshot.missing");
    return text || this.t("message.noText");
  }
  async captureSnapshot(sessionId, messageId, fallback, server) {
    try {
      const response = await this.services.Server.RequestAsync(
        "GET",
        `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(messageId)}`,
        void 0,
        { server }
      );
      if (response.ok) {
        const text = messageText(response.json);
        if (text !== null) return text;
      }
    } catch {
    }
    return String(fallback || "");
  }
  async writeSnapshot(text) {
    const snapshot = snapshotText(text);
    const file = `snapshots/${this.services.System.RandomId()}.md`;
    this.uncommittedSnapshots.add(file);
    let result = null;
    try {
      result = await this.services.App.WriteDataFileAsync(file, snapshot);
    } catch {
      result = null;
    }
    if (!result?.ok) {
      this.uncommittedSnapshots.delete(file);
      await this.deleteSnapshot(file);
      this.services.Toast.Error(this.t("toast.snapshotWriteFailed"));
      return null;
    }
    this.snapshotCache.set(file, snapshot);
    this.snapshotChanged.Fire();
    return {
      messageId: "",
      role: "assistant",
      snapshotFile: file,
      snapshotSize: snapshot.length,
      pinnedAt: Date.now()
    };
  }
  async migrateStore() {
    try {
      if (isFutureStore(this.store.Get())) return;
      const value = this.currentStore();
      let changed = false;
      let failedWrites = 0;
      const migratedFiles = [];
      for (const [key, bucket] of Object.entries(value.sessions)) {
        for (let index = 0; index < bucket.items.length; index++) {
          const pin = bucket.items[index];
          if (isReference(pin)) continue;
          const separator = key.indexOf("\0");
          const server = separator >= 0 ? key.slice(0, separator) : "local";
          const sessionId = separator >= 0 ? key.slice(separator + 1) : "";
          let text = pin.snapshot;
          if (!pin.snapshotComplete) {
            try {
              const response = await this.services.Server.RequestAsync(
                "GET",
                `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(pin.messageId)}`,
                void 0,
                { server }
              );
              if (response.ok) text = messageText(response.json) ?? text;
            } catch {
            }
          }
          const file = `snapshots/${this.services.System.RandomId()}.md`;
          this.uncommittedSnapshots.add(file);
          let result = null;
          try {
            result = await this.services.App.WriteDataFileAsync(file, text);
          } catch {
            result = null;
          }
          if (!result?.ok) {
            this.uncommittedSnapshots.delete(file);
            await this.deleteSnapshot(file);
            failedWrites++;
            continue;
          }
          migratedFiles.push(file);
          this.snapshotCache.set(file, text);
          bucket.items[index] = {
            messageId: pin.messageId,
            role: pin.role,
            snapshotFile: file,
            snapshotSize: text.length,
            pinnedAt: pin.pinnedAt
          };
          changed = true;
        }
      }
      if (changed) {
        const removedFiles = enforceStoreLimits(value);
        this.store.Set(value);
        for (const file of migratedFiles) this.uncommittedSnapshots.delete(file);
        for (const file of removedFiles) {
          this.snapshotCache.delete(file);
          this.snapshotFailures.delete(file);
          await this.services.App.DeleteDataFileAsync(file);
        }
        this.snapshotChanged.Fire();
      }
      await this.cleanupOrphanSnapshots();
      if (failedWrites) this.services.Toast.Error(this.t("toast.migrationFailed"));
    } catch {
      for (const file of this.uncommittedSnapshots) await this.services.App.DeleteDataFileAsync(file);
      this.uncommittedSnapshots.clear();
      this.services.Toast.Error(this.t("toast.migrationFailed"));
    }
  }
  async cleanupOrphanSnapshots() {
    try {
      const entries = await this.services.App.ListDataDirAsync("snapshots");
      if (!entries) return;
      const referenced = /* @__PURE__ */ new Set();
      for (const bucket of Object.values(this.currentStore().sessions)) {
        for (const pin of bucket.items) if (isReference(pin)) referenced.add(pin.snapshotFile);
      }
      for (const entry of entries) {
        if (entry.isDir) continue;
        const file = `snapshots/${entry.name}`;
        if (referenced.has(file) || this.uncommittedSnapshots.has(file)) continue;
        if (entry.modified && Date.now() - entry.modified < ORPHAN_GRACE_MS) continue;
        await this.services.App.DeleteDataFileAsync(file);
      }
    } catch {
    }
  }
  async mutatePin(sessionId, messageId, role, text, intent, server) {
    if (!sessionId || !messageId) return;
    if (this.migrationPromise) await this.migrationPromise;
    const items = [...this.list(sessionId, server)];
    const index = items.findIndex((item) => item.messageId === messageId);
    if (index >= 0) {
      if (intent === "pin") return;
      const [removed] = items.splice(index, 1);
      this.expanded.delete(pinKey(sessionId, messageId, server));
      this.openDetails.delete(sessionKey(sessionId, server));
      this.save(sessionId, items, server);
      const deleted = !isReference(removed) || await this.deleteSnapshot(removed.snapshotFile);
      if (!deleted) this.services.Toast.Error(this.t("toast.snapshotDeleteFailed"));
      this.services.Toast.Success(this.t("toast.unpinned.title"));
      return;
    }
    if (intent === "unpin") return;
    if (items.length >= MAX_PINS_PER_SESSION) {
      this.services.Toast.Info(this.t("toast.limit.title"), this.t("toast.limit.description", { count: MAX_PINS_PER_SESSION }));
      return;
    }
    const snapshot = await this.captureSnapshot(sessionId, messageId, text, server);
    const written = await this.writeSnapshot(snapshot);
    if (!written) return;
    const latest = [...this.list(sessionId, server)];
    if (latest.some((item) => item.messageId === messageId)) {
      if (!await this.deleteSnapshot(written.snapshotFile)) this.services.Toast.Error(this.t("toast.snapshotDeleteFailed"));
      this.uncommittedSnapshots.delete(written.snapshotFile);
      return;
    }
    if (latest.length >= MAX_PINS_PER_SESSION) {
      if (!await this.deleteSnapshot(written.snapshotFile)) this.services.Toast.Error(this.t("toast.snapshotDeleteFailed"));
      this.uncommittedSnapshots.delete(written.snapshotFile);
      this.services.Toast.Info(this.t("toast.limit.title"), this.t("toast.limit.description", { count: MAX_PINS_PER_SESSION }));
      return;
    }
    latest.unshift({
      messageId,
      role: role === "user" ? "user" : "assistant",
      snapshotFile: written.snapshotFile,
      snapshotSize: written.snapshotSize,
      pinnedAt: Date.now()
    });
    this.save(sessionId, latest, server);
    this.uncommittedSnapshots.delete(written.snapshotFile);
    this.services.Toast.Success(this.t("toast.pinned.title"), this.t("toast.pinned.description"));
  }
  pin(sessionId, messageId, role, text, server = this.currentServer()) {
    return this.serialize(() => this.mutatePin(sessionId, messageId, role, text, "pin", server));
  }
  unpin(sessionId, messageId, role, text, server = this.currentServer()) {
    return this.serialize(() => this.mutatePin(sessionId, messageId, role, text, "unpin", server));
  }
  jump(sessionId, messageId) {
    try {
      if (!this.services.Timeline.ScrollToMessage(sessionId, messageId, { highlight: true })) {
        this.services.Toast.Info(this.t("toast.unavailable.title"), this.t("toast.unavailable.description"));
      }
    } catch {
      this.services.Toast.Info(this.t("toast.unavailable.title"), this.t("toast.unavailable.description"));
    }
  }
  timeLabel(timestamp) {
    return this.services.I18n.Date(timestamp, "monthDayTime");
  }
  storageRoot() {
    const directory = this.services.App.PluginDataDir();
    const root = directory.replace(/[\\/]plugin-data[\\/][^\\/]+[\\/]?$/i, "");
    if (/[\\/]rune-opencode\.[^\\/]+[\\/]?$/i.test(root)) return root;
    const channel = this.services.App.Channel;
    const folder = channel === "prod" ? "stable" : channel;
    const separator = root.includes("\\") ? "\\" : "/";
    return `${root}${separator}rune-opencode.${folder}`;
  }
  async trimBackups(incomingBytes) {
    const entries = await this.services.App.ListDataDirAsync("backups");
    if (!entries) return true;
    const files = entries.filter((entry) => !entry.isDir).sort(
      (left, right) => (left.modified || 0) - (right.modified || 0) || left.name.localeCompare(right.name)
    );
    let total = files.reduce((sum, entry) => sum + (entry.size || 0), incomingBytes);
    let count = files.length;
    for (const entry of files) {
      if (total <= MAX_BACKUP_BYTES && count < MAX_BACKUPS) break;
      if (!await this.services.App.DeleteDataFileAsync(`backups/${entry.name}`)) return false;
      total -= entry.size || 0;
      count--;
    }
    return total <= MAX_BACKUP_BYTES && count < MAX_BACKUPS;
  }
  async exportBackup() {
    if (this.migrationPromise) await this.migrationPromise;
    await this.serialize(async () => {
      const value = this.currentStore();
      const snapshots = {};
      let missing = false;
      for (const [key, bucket] of Object.entries(value.sessions)) {
        for (const pin of bucket.items) {
          if (isReference(pin)) {
            try {
              const text = await this.services.App.ReadDataFileAsync(pin.snapshotFile);
              if (text === null) missing = true;
              else snapshots[pin.snapshotFile] = text;
            } catch {
              missing = true;
            }
          } else {
            snapshots[`legacy/${encodeURIComponent(key)}/${encodeURIComponent(pin.messageId)}.md`] = pin.snapshot;
          }
        }
      }
      if (missing) {
        this.services.Toast.Error(this.t("manage.export.incomplete"));
        return;
      }
      const payload = {
        exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
        storage: "OpenCode Desktop plugin Store + snapshot files",
        data: value,
        snapshots
      };
      const serialized = JSON.stringify(payload, null, 2);
      const bytes = utf8ByteLength(serialized);
      if (bytes > MAX_BACKUP_BYTES || !await this.trimBackups(bytes)) {
        this.services.Toast.Error(this.t("manage.export.failed"));
        return;
      }
      const file = `backups/pins-${Date.now()}-${this.services.System.RandomId()}.json`;
      let result = null;
      try {
        result = await this.services.App.WriteDataFileAsync(file, serialized);
      } catch {
        result = null;
      }
      if (!result?.ok) {
        this.services.Toast.Error(this.t("manage.export.failed"));
        return;
      }
      this.services.System.Reveal(this.services.App.PluginDataDir());
      this.services.Toast.Success(this.t("manage.export.done"));
    });
  }
  async clearCurrent(sessionId, server = this.currentServer()) {
    if (this.migrationPromise) await this.migrationPromise;
    const confirmed = await this.services.Dialog.ConfirmAsync({
      title: this.t("manage.clearCurrent.title"),
      body: this.t("manage.clearCurrent.body", { count: this.list(sessionId, server).length }),
      confirmLabel: this.t("manage.clearCurrent.confirm"),
      cancelLabel: this.t("manage.cancel"),
      destructive: true
    });
    if (!confirmed) return;
    await this.serialize(async () => {
      const items = this.list(sessionId, server);
      this.save(sessionId, [], server);
      let failed = 0;
      for (const pin of items) if (isReference(pin) && !await this.deleteSnapshot(pin.snapshotFile)) failed++;
      if (failed) this.services.Toast.Info(this.t("manage.deletePartial", { count: failed }));
      this.services.Toast.Success(this.t("manage.clearCurrent.done"));
    });
  }
  async clearAll() {
    if (this.migrationPromise) await this.migrationPromise;
    const confirmed = await this.services.Dialog.ConfirmAsync({
      title: this.t("manage.clearAll.title"),
      body: this.t("manage.clearAll.body"),
      confirmLabel: this.t("manage.clearAll.confirm"),
      cancelLabel: this.t("manage.cancel"),
      destructive: true
    });
    if (!confirmed) return;
    await this.serialize(async () => {
      const value = this.currentStore();
      this.expanded.clear();
      this.openDetails.clear();
      this.store.Set({ version: 4, sessions: {} });
      let failed = 0;
      for (const bucket of Object.values(value.sessions)) {
        for (const pin of bucket.items) if (isReference(pin) && !await this.deleteSnapshot(pin.snapshotFile)) failed++;
      }
      failed += await this.deleteDirectoryFiles("snapshots");
      failed += await this.deleteDirectoryFiles("backups");
      this.snapshotCache.clear();
      this.snapshotFailures.clear();
      this.snapshotChanged.Fire();
      if (failed) this.services.Toast.Info(this.t("manage.deletePartial", { count: failed }));
      this.services.Toast.Success(this.t("manage.clearAll.done"));
    });
  }
  async pruneInvalid() {
    if (this.migrationPromise) await this.migrationPromise;
    const confirmed = await this.services.Dialog.ConfirmAsync({
      title: this.t("manage.prune.title"),
      body: this.t("manage.prune.body"),
      confirmLabel: this.t("manage.prune.confirm"),
      cancelLabel: this.t("manage.cancel"),
      destructive: true
    });
    if (!confirmed) return;
    const handle = this.services.Toast.Show({ title: this.t("manage.prune.running"), variant: "loading", persistent: true });
    task.spawn(() => this.serialize(async () => {
      let removed = 0;
      let failedFiles = 0;
      try {
        const value = this.currentStore();
        const filesToDelete = [];
        for (const [key, bucket] of Object.entries(value.sessions)) {
          const separator = key.indexOf("\0");
          if (separator < 0) continue;
          const server = key.slice(0, separator);
          const sessionId = key.slice(separator + 1);
          const kept = [];
          for (const pin of bucket.items) {
            const response = await this.services.Server.RequestAsync(
              "GET",
              `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(pin.messageId)}`,
              void 0,
              { server }
            );
            if (response.status === 404) {
              removed++;
              if (isReference(pin)) filesToDelete.push(pin.snapshotFile);
            } else {
              kept.push(pin);
            }
          }
          if (kept.length) bucket.items = kept;
          else delete value.sessions[key];
        }
        this.store.Set(value);
        for (const file of filesToDelete) if (!await this.deleteSnapshot(file)) failedFiles++;
        await this.cleanupOrphanSnapshots();
        handle.Update({
          title: this.t("manage.prune.done"),
          description: failedFiles ? this.t("manage.prune.partial", { removed, failed: failedFiles }) : this.t("manage.prune.count", { count: removed }),
          variant: failedFiles ? "default" : "success"
        });
      } catch {
        handle.Update({ title: this.t("manage.prune.failed"), variant: "error" });
      }
    }));
  }
};

// src/ui/detail-view.ts
var ui = require("@opencode/ui");
function renderDetail(runtime, data, item, resource, index, fullscreen) {
  const server = data.server || runtime.currentServer();
  const source = runtime.snapshotSource(item);
  const roleLabel = runtime.t(item.role === "user" ? "role.user" : "role.assistant");
  const actionContext = { preview: Array.from(preview(source)).slice(0, 80).join(""), position: index + 1, role: roleLabel };
  return ui.col({ w: "full", minW: 0, gap: 8 }, [
    ui.row({ w: "full", minW: 0, justify: "between", align: "center", gap: 8 }, [
      ui.row({ minW: 0, gap: 6, align: "center", shrink: true }, [
        fullscreen ? ui.button({
          key: "pinned-detail-close",
          text: runtime.t("action.close"),
          icon: "close",
          size: "small",
          variant: "ghost",
          onPress: () => runtime.services.Popover.Close()
        }) : ui.button({
          key: "pinned-detail-back",
          text: runtime.t("action.back"),
          icon: "arrow-left",
          size: "small",
          variant: "ghost",
          onPress: () => runtime.hidePinDetail(data.sessionId, server)
        }),
        ...!fullscreen ? [ui.iconButton({
          key: "pinned-detail-fullscreen",
          icon: "outline-square-arrow",
          label: runtime.t("action.fullscreen"),
          help: runtime.t("action.fullscreen"),
          size: "small",
          onPress: () => {
            runtime.openDetails.delete(sessionKey(data.sessionId, server));
            runtime.detailChanged.Fire();
            runtime.services.Popover.Open({
              id: "pinned-detail",
              anchorKey: "pinned-detail-fullscreen",
              triggerKey: "pinned-detail-fullscreen",
              side: "bottom",
              align: "end",
              data: { sessionId: data.sessionId, server, messageId: item.messageId }
            });
          }
        })] : []
      ]),
      ui.text(
        resource.status === "error" ? /404|not found/i.test(resource.error || "") ? runtime.t("panel.stale") : runtime.t("panel.unavailable") : resource.status === "ready" ? runtime.timeLabel(item.pinnedAt) : runtime.t("panel.referenceLoading"),
        { size: 10, color: resource.status === "error" ? "status-danger" : "text-weak", truncate: true, shrink: true, minW: 0 }
      )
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
      radius: 8
    }, [ui.markdown({ source, selectable: true })]),
    ui.row({ w: "full", minW: 0, gap: 6, justify: "end", wrap: true }, [
      ui.button({
        text: runtime.t("action.unpin"),
        icon: "unpin",
        label: runtime.t("action.unpinFor", actionContext),
        size: "small",
        variant: "ghost",
        onPress: () => runtime.unpin(data.sessionId, item.messageId, item.role, source, server)
      }),
      ui.button({
        text: runtime.t("action.jump"),
        icon: "outline-arrow-up-right",
        help: runtime.t("action.jumpHelp"),
        label: runtime.t("action.jumpFor", actionContext),
        size: "small",
        disabled: resource.status !== "ready",
        onPress: () => runtime.jump(data.sessionId, item.messageId)
      })
    ])
  ]);
}

// src/ui/pinned-list.ts
var ui2 = require("@opencode/ui");
function renderPinnedList(runtime, data, items, resources, onHover) {
  const server = data.server || runtime.currentServer();
  return ui2.box({ w: "full", minW: 0, maxH: 360, scrollY: true, clip: true, fill: "bg-base", radius: 8 }, [
    ui2.col({ w: "full", minW: 0 }, items.flatMap((item, index) => {
      const resource = resources[index];
      const stale = resource.status === "error" && /404|not found/i.test(resource.error || "");
      const unavailable = resource.status === "error" && !stale;
      const available = resource.status === "ready";
      const source = runtime.snapshotSource(item);
      const collapsedPreview = preview(source) || runtime.t("message.noText");
      const accessiblePreview = Array.from(collapsedPreview).slice(0, 80).join("");
      const roleLabel = runtime.t(item.role === "user" ? "role.user" : "role.assistant");
      const actionContext = { preview: accessiblePreview, position: index + 1, role: roleLabel };
      const rowKey = `pinned-row-${item.messageId}`;
      const unpinKey = `pinned-unpin-${item.messageId}`;
      const jumpKey = `pinned-jump-${item.messageId}`;
      const fromButton = (event) => event?.key === unpinKey || event?.key === jumpKey;
      return [
        ...index ? [ui2.divider()] : [],
        ui2.col({
          key: rowKey,
          w: "full",
          minW: 0,
          px: 10,
          py: 8,
          gap: 6,
          fill: index % 2 === 0 ? "surface-1" : "surface-2",
          cursor: "pointer",
          onPress: (event) => {
            if (fromButton(event)) return;
            runtime.showPinDetail(data.sessionId, item.messageId, server);
          },
          onHover: (event) => {
            if (fromButton(event)) return;
            onHover({ sessionId: data.sessionId, server, messageId: item.messageId }, event);
          }
        }, [
          ui2.row({ w: "full", minW: 0, justify: "between", align: "center", gap: 8 }, [
            ui2.box({ grow: 1, minW: 0, shrink: true }, [
              ui2.row({ w: "full", minW: 0, align: "center", gap: 6 }, [
                ui2.text(roleLabel, { size: 11, weight: "semibold", shrink: true }),
                ui2.text(
                  stale ? runtime.t("panel.stale") : unavailable ? runtime.t("panel.unavailable") : available ? runtime.timeLabel(item.pinnedAt) : runtime.t("panel.referenceLoading"),
                  { size: 10, color: stale || unavailable ? "status-danger" : "text-weak", truncate: true, shrink: true, minW: 0 }
                )
              ])
            ]),
            ui2.row({ minW: 0, gap: 6, justify: "end", align: "center", wrap: true, shrink: true }, [
              ui2.button({
                key: unpinKey,
                text: runtime.t("action.unpin"),
                icon: "unpin",
                label: runtime.t("action.unpinFor", actionContext),
                size: "small",
                variant: "ghost",
                onPress: () => runtime.unpin(data.sessionId, item.messageId, item.role, source, server)
              }),
              ui2.button({
                key: jumpKey,
                text: runtime.t("action.jump"),
                icon: "outline-arrow-up-right",
                help: runtime.t("action.jumpHelp"),
                label: runtime.t("action.jumpFor", actionContext),
                size: "small",
                disabled: !available,
                onPress: () => runtime.jump(data.sessionId, item.messageId)
              })
            ])
          ]),
          ui2.box({ w: "full", minW: 0 }, [
            ui2.text(collapsedPreview, {
              w: "full",
              minW: 0,
              shrink: true,
              size: 12,
              color: "text-base",
              truncate: true,
              maxH: 36
            })
          ])
        ])
      ];
    }))
  ]);
}

// src/ui/header.ts
var ui3 = require("@opencode/ui");
function registerHeader(runtime) {
  const { services } = runtime;
  let hoverTask;
  let hoverPreview = null;
  function refresh() {
    for (const contribution of [header, popover, detailPopover, hoverOverlay]) contribution.Refresh();
  }
  function scheduleHoverClose() {
    if (hoverTask) task.cancel(hoverTask);
    hoverTask = task.delay(0.25, () => {
      hoverTask = void 0;
      hoverPreview = null;
      runtime.hoverChanged.Fire();
      hoverOverlay.Refresh();
    });
  }
  function openHoverPreview(data, event) {
    if (hoverTask) task.cancel(hoverTask);
    hoverTask = void 0;
    if (!event.entered) {
      scheduleHoverClose();
      return;
    }
    hoverTask = task.delay(0.18, () => {
      hoverTask = void 0;
      hoverPreview = { data, x: event.x || 0, y: event.y || 0 };
      runtime.hoverChanged.Fire();
      hoverOverlay.Refresh();
    });
  }
  const popover = runtime.ctx.AddPopover({
    id: "pinned-list",
    title: runtime.t("panel.title"),
    width: 360,
    render: (view, props) => {
      const data = props.data;
      if (!data?.sessionId) return ui3.text(runtime.t("panel.empty.description"));
      const server = data.server || runtime.currentServer();
      const items = runtime.list(data.sessionId, server);
      const selectedMessageId = runtime.openDetails.get(sessionKey(data.sessionId, server));
      const selectedIndex = items.findIndex((item) => item.messageId === selectedMessageId);
      const selectedItem = selectedIndex >= 0 ? items[selectedIndex] : void 0;
      const resources = items.map((item) => services.Server.Resource(
        `/api/session/${encodeURIComponent(data.sessionId)}/message/${encodeURIComponent(item.messageId)}`,
        `${item.messageId}:${runtime.currentStoreVersion()}`,
        { server }
      ));
      const selectedResource = selectedIndex >= 0 ? resources[selectedIndex] : void 0;
      for (const item of items) {
        if (isReference(item)) runtime.loadSnapshot(item.snapshotFile);
      }
      const version = `${runtime.currentStoreVersion()}:${runtime.localeChanged.Version()}:${runtime.snapshotChanged.Version()}:${runtime.detailChanged.Version()}:${data.sessionId}:${server}:${resources.map((resource) => resource.generation).join(",")}`;
      return view.Memo("pinned-popover", version, () => ui3.frame({
        w: "full",
        maxW: 360,
        minW: 0,
        shrink: true,
        pad: 8,
        fill: "bg-strong",
        border: "border-weak",
        radius: 10
      }, [
        ui3.col({ w: "full", minW: 0, gap: 10 }, [
          ui3.row({ w: "full", minW: 0, justify: "between", gap: 8 }, [
            ui3.col({ gap: 2, grow: 1, minW: 0 }, [
              ui3.text(selectedItem ? runtime.t("panel.detail") : runtime.t("panel.heading"), { size: 14, weight: "semibold" }),
              ui3.text(runtime.t("panel.count", { count: items.length }), { size: 11, color: "text-weak" })
            ]),
            ui3.button({
              key: "pinned-popover-manage",
              text: runtime.t("manage.title"),
              size: "small",
              variant: "ghost",
              onPress: () => services.Layout.OpenPanel("messages")
            })
          ]),
          selectedItem && selectedResource ? renderDetail(runtime, data, selectedItem, selectedResource, selectedIndex, false) : items.length ? renderPinnedList(runtime, data, items, resources, openHoverPreview) : ui3.col({ w: "full", pad: 18, gap: 6, center: true }, [
            ui3.text(runtime.t("panel.empty.title"), { size: 14, weight: "semibold", textAlign: "center" }),
            ui3.text(runtime.t("panel.empty.description"), { size: 12, color: "text-weak", textAlign: "center" })
          ])
        ])
      ]));
    }
  });
  const detailPopover = runtime.ctx.AddPopover({
    id: "pinned-detail",
    title: runtime.t("panel.detail"),
    width: 760,
    render: (view, props) => {
      const data = props.data;
      if (!data?.sessionId || !data.messageId) return null;
      const server = data.server || runtime.currentServer();
      const items = runtime.list(data.sessionId, server);
      const index = items.findIndex((item2) => item2.messageId === data.messageId);
      const item = items[index];
      if (!item) return ui3.text(runtime.t("panel.empty.description"));
      const resource = services.Server.Resource(
        `/api/session/${encodeURIComponent(data.sessionId)}/message/${encodeURIComponent(item.messageId)}`,
        `${item.messageId}:${runtime.currentStoreVersion()}`,
        { server }
      );
      if (isReference(item)) runtime.loadSnapshot(item.snapshotFile);
      const version = `${runtime.currentStoreVersion()}:${runtime.localeChanged.Version()}:${runtime.snapshotChanged.Version()}:${data.sessionId}:${server}:${item.messageId}:${resource.generation}`;
      return view.Memo("pinned-detail-popover", version, () => ui3.frame({
        w: "full",
        maxW: 760,
        minW: 0,
        shrink: true,
        pad: 10,
        fill: "bg-strong",
        border: "border-weak",
        radius: 10
      }, [renderDetail(runtime, data, item, resource, index, true)]));
    }
  });
  const hoverOverlay = runtime.ctx.AddSlot({
    id: "pinned-hover-overlay",
    at: "window.overlay",
    order: 100,
    render: (view, props) => {
      const hover = hoverPreview;
      if (!hover) return null;
      const data = hover.data;
      const server = data.server || runtime.currentServer();
      const items = runtime.list(data.sessionId, server);
      const item = items.find((candidate) => candidate.messageId === data.messageId);
      if (!item) return null;
      if (isReference(item)) runtime.loadSnapshot(item.snapshotFile);
      const version = `${runtime.currentStoreVersion()}:${runtime.localeChanged.Version()}:${runtime.snapshotChanged.Version()}:${runtime.hoverChanged.Version()}:${data.sessionId}:${server}:${item.messageId}`;
      const windowWidth = props.width || 1200;
      const windowHeight = props.height || 800;
      const docked = windowWidth >= 900;
      const previewWidth = docked ? Math.min(520, Math.max(280, windowWidth - 432)) : Math.min(520, Math.max(280, windowWidth - 24));
      const left = docked ? Math.max(12, windowWidth - 376 - previewWidth) : Math.max(12, Math.min(hover.x + 24, windowWidth - previewWidth - 12));
      const top = Math.max(76, Math.min(hover.y - 24, windowHeight - 240));
      const previewHeight = Math.min(640, Math.max(240, windowHeight - top - 12));
      return view.Memo("pinned-hover-overlay", version, () => ui3.frame({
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
          if (hoverTask) task.cancel(hoverTask);
          hoverTask = void 0;
          if (!event.entered) scheduleHoverClose();
        }
      }, [
        ui3.markdown({ source: runtime.snapshotSource(item), selectable: true, maxW: previewWidth, maxH: previewHeight })
      ]));
    }
  });
  const header = runtime.ctx.AddSlot({
    id: "pinned-header",
    at: "session.header",
    order: 15,
    render: (_view, props) => {
      if (!props.sessionId || !props.active) return null;
      const server = props.server || runtime.currentServer();
      const count = runtime.list(props.sessionId, server).length;
      const label = runtime.t("header.open", { count });
      return ui3.frame({ w: 28, h: 28, center: true }, [
        ui3.iconButton({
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
            data: { sessionId: props.sessionId, server }
          })
        }),
        ...count ? [ui3.badge({
          text: count > 99 ? "99+" : String(count),
          variant: "accent",
          highContrast: true,
          pin: { top: -2, right: -2 },
          label
        })] : []
      ]);
    }
  });
  runtime.refreshHandler = refresh;
  return { header, popover, detailPopover, hoverOverlay };
}

// src/ui/menus.ts
async function openManageMenu(runtime, sessionId, server = runtime.currentServer()) {
  const choice = await runtime.services.Menu.OpenAsync({
    anchorKey: "pinned-manage",
    label: runtime.t("manage.title"),
    items: [
      { id: "storage", title: runtime.t("manage.storage") },
      { id: "index-db", title: runtime.t("manage.indexDb") },
      { id: "export", title: runtime.t("manage.export") },
      { id: "prune", title: runtime.t("manage.prune.action"), danger: true },
      { id: "clear-current", title: runtime.t("manage.clearCurrent.action"), danger: true },
      { id: "clear-all", title: runtime.t("manage.clearAll.action"), danger: true }
    ]
  });
  if (choice === "storage") runtime.services.System.Reveal(runtime.services.App.PluginDataDir());
  else if (choice === "index-db") runtime.services.System.Reveal(runtime.storageRoot());
  else if (choice === "export") await runtime.exportBackup();
  else if (choice === "prune") await runtime.pruneInvalid();
  else if (choice === "clear-current") await runtime.clearCurrent(sessionId, server);
  else if (choice === "clear-all") await runtime.clearAll();
}
function registerMenus(runtime) {
  const contributions = [];
  for (const action of [
    { id: "pin", title: runtime.t("menu.pin"), icon: "pin", order: 10, pinned: false },
    { id: "unpin", title: runtime.t("menu.unpin"), icon: "unpin", order: 11, pinned: true }
  ]) {
    contributions.push(runtime.ctx.AddMenuItem({
      menu: "session.message",
      id: action.id,
      title: action.title,
      icon: action.icon,
      order: action.order,
      when: (_messageId, context) => {
        if (!context?.sessionId || !context.messageId) return false;
        return runtime.isPinned(context.sessionId, context.messageId) === action.pinned;
      },
      run: (messageId, context) => {
        if (!context?.sessionId) return;
        const targetId = context.messageId || messageId;
        if (!targetId) return;
        const server = runtime.currentServer();
        return action.id === "pin" ? runtime.pin(context.sessionId, targetId, context.role, context.text, server) : runtime.unpin(context.sessionId, targetId, context.role, context.text, server);
      }
    }));
  }
  return contributions;
}
function registerCommand(runtime) {
  return runtime.ctx.AddCommand({
    id: "open",
    title: runtime.t("command.title"),
    description: runtime.t("command.description"),
    group: runtime.t("command.group"),
    order: 100,
    requiresSession: true,
    slash: { name: "pinned" },
    run: () => {
      const session = runtime.services.Sessions.Routed();
      if (!session) return false;
      runtime.services.Layout.OpenPanel("messages");
      return true;
    }
  });
}

// src/ui/panel.ts
var ui4 = require("@opencode/ui");
function registerPanel(runtime, openManageMenu2) {
  const { services } = runtime;
  return runtime.ctx.AddPanel({
    id: "messages",
    title: runtime.t("panel.title"),
    order: 100,
    description: runtime.t("panel.description"),
    width: 380,
    wide: true,
    mobile: { title: runtime.t("panel.title"), order: 100, kind: "drawer" },
    tabTitle: (sessionId) => {
      const count = runtime.list(sessionId).length;
      return count ? runtime.t("panel.tabTitle", { count }) : runtime.t("panel.title");
    },
    render: (view, props) => {
      const server = runtime.currentServer();
      const items = runtime.list(props.sessionId, server);
      const resources = items.map((item) => services.Server.Resource(
        `/api/session/${encodeURIComponent(props.sessionId)}/message/${encodeURIComponent(item.messageId)}`,
        `${item.messageId}:${runtime.currentStoreVersion()}`,
        { server }
      ));
      for (const item of items) {
        if (isReference(item)) runtime.loadSnapshot(item.snapshotFile);
      }
      const version = `${runtime.currentStoreVersion()}:${runtime.localeChanged.Version()}:${runtime.expansionChanged.Version()}:${runtime.snapshotChanged.Version()}:${props.sessionId}:${props.width}:${resources.map((resource) => resource.generation).join(",")}`;
      return view.Memo("pinned-panel", version, () => {
        const header = ui4.row({ w: "full", px: 14, py: 12, gap: 8, justify: "between" }, [
          ui4.col({ gap: 4, grow: 1 }, [
            ui4.text(runtime.t("panel.heading"), { size: 15, weight: "semibold" }),
            ui4.text(runtime.t("panel.count", { count: items.length }), { size: 12, color: "text-weak" })
          ]),
          ui4.button({
            key: "pinned-manage",
            text: runtime.t("manage.title"),
            size: "small",
            variant: "ghost",
            onPress: () => openManageMenu2(props.sessionId, server)
          })
        ]);
        if (!items.length) {
          return ui4.col({ w: "full", h: "full", gap: 10 }, [
            header,
            ui4.divider(),
            ui4.col({ w: "full", grow: 1, pad: 20, gap: 10, center: true }, [
              ui4.text(runtime.t("panel.empty.title"), { size: 15, weight: "semibold", textAlign: "center" }),
              ui4.text(runtime.t("panel.empty.description"), {
                size: 12,
                color: "text-weak",
                textAlign: "center"
              })
            ])
          ]);
        }
        return ui4.col({ w: "full", h: "full", gap: 10 }, [
          header,
          ui4.divider(),
          ui4.virtualList({
            w: "full",
            grow: 1,
            minH: 0,
            count: items.length,
            estimatedRowHeight: 190,
            version,
            rowKey: (index) => items[index].messageId,
            gap: 10,
            renderRow: (index) => {
              const item = items[index];
              const resource = resources[index];
              const stale = resource.status === "error" && /404|not found/i.test(resource.error || "");
              const unavailable = resource.status === "error" && !stale;
              const available = resource.status === "ready";
              const source = runtime.snapshotSource(item);
              const collapsedPreview = preview(source) || runtime.t("message.noText");
              const accessiblePreview = Array.from(collapsedPreview).slice(0, 80).join("");
              const roleLabel = runtime.t(item.role === "user" ? "role.user" : "role.assistant");
              const actionContext = { preview: accessiblePreview, position: index + 1, role: roleLabel };
              const isExpanded = runtime.expanded.has(pinKey(props.sessionId, item.messageId, server));
              return ui4.frame({
                direction: "col",
                w: "full",
                mx: 12,
                px: 12,
                py: 10,
                gap: 8,
                fill: "surface-1",
                border: "border-weak",
                radius: 8
              }, [
                ui4.row({
                  w: "full",
                  justify: "between",
                  gap: 8,
                  role: "button",
                  label: isExpanded ? runtime.t("action.collapseFor", actionContext) : runtime.t("action.expandFor", actionContext),
                  focusable: true,
                  cursor: "pointer",
                  onPress: () => runtime.toggleExpanded(props.sessionId, item.messageId)
                }, [
                  ui4.text(roleLabel, { size: 12, weight: "semibold", color: "text-base" }),
                  ui4.text(
                    stale ? runtime.t("panel.stale") : unavailable ? runtime.t("panel.unavailable") : available ? runtime.timeLabel(item.pinnedAt) : runtime.t("panel.referenceLoading"),
                    { size: 11, color: stale ? "status-danger" : "text-weak", truncate: true }
                  )
                ]),
                isExpanded ? ui4.box({
                  maxH: 360,
                  scrollY: true,
                  clip: true,
                  cursor: "pointer",
                  onPress: () => runtime.toggleExpanded(props.sessionId, item.messageId)
                }, [ui4.markdown({ source, selectable: true })]) : ui4.box({
                  maxH: 132,
                  scrollY: false,
                  clip: true,
                  cursor: "pointer",
                  onPress: () => runtime.toggleExpanded(props.sessionId, item.messageId)
                }, [ui4.markdown({ source, selectable: true })]),
                ui4.row({ w: "full", gap: 8, justify: "end", wrap: true }, [
                  ui4.button({
                    text: runtime.t("action.unpin"),
                    icon: "unpin",
                    label: runtime.t("action.unpinFor", actionContext),
                    size: "small",
                    variant: "ghost",
                    onPress: () => runtime.unpin(props.sessionId, item.messageId, item.role, source, server)
                  }),
                  ui4.button({
                    text: runtime.t("action.jump"),
                    icon: "outline-arrow-up-right",
                    help: runtime.t("action.jumpHelp"),
                    label: runtime.t("action.jumpFor", actionContext),
                    size: "small",
                    disabled: !available,
                    onPress: () => runtime.jump(props.sessionId, item.messageId)
                  })
                ])
              ]);
            }
          })
        ]);
      });
    }
  });
}

// src/app.ts
function setup(ctx) {
  const runtime = new PinnedMessagesRuntime(ctx);
  let menus = registerMenus(runtime);
  let panel = registerPanel(runtime, (sessionId, server) => openManageMenu(runtime, sessionId, server));
  const header = registerHeader(runtime);
  let command = registerCommand(runtime);
  runtime.services.I18n.Changed.Connect(() => {
    runtime.localeChanged.Fire();
    for (const contribution of menus) contribution.Withdraw();
    menus = registerMenus(runtime);
    panel.Withdraw();
    panel = registerPanel(runtime, (sessionId, server) => openManageMenu(runtime, sessionId, server));
    command.Withdraw();
    command = registerCommand(runtime);
    header.header.Refresh();
    header.popover.Refresh();
    header.detailPopover.Refresh();
    header.hoverOverlay.Refresh();
  });
}

// src/init.ts
var plugin = require("@opencode/plugin");
module.exports = plugin.defineWindow(setup);
