"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");
const MAX_PINS_PER_SESSION = 100;
const MAX_STORED_SESSIONS = 100;
const PREVIEW_LENGTH = 320;
const MAX_SNAPSHOT_LENGTH = 100_000;
const MAX_TOTAL_SNAPSHOT_CHARS = 2_000_000;
const MAX_BACKUP_BYTES = 48 * 1024 * 1024;
const MAX_BACKUPS = 10;
const ORPHAN_GRACE_MS = 5 * 60 * 1000;
function isRecord(value) {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isReference(pin) {
    return "snapshotFile" in pin;
}
function snapshotText(text) {
    const value = String(text || "");
    const characters = Array.from(value);
    if (characters.length <= MAX_SNAPSHOT_LENGTH)
        return value;
    return characters.slice(0, MAX_SNAPSHOT_LENGTH).join("") + "\n\n[…]";
}
function normalizePin(value) {
    if (!isRecord(value))
        return null;
    if (typeof value.messageId !== "string" ||
        value.messageId.length === 0 ||
        (value.role !== "user" && value.role !== "assistant") ||
        typeof value.pinnedAt !== "number" ||
        !Number.isFinite(value.pinnedAt))
        return null;
    if (typeof value.snapshotFile === "string" && value.snapshotFile.startsWith("snapshots/")) {
        return {
            messageId: value.messageId,
            role: value.role,
            snapshotFile: value.snapshotFile,
            snapshotSize: typeof value.snapshotSize === "number" && Number.isFinite(value.snapshotSize)
                ? Math.max(0, value.snapshotSize)
                : 0,
            pinnedAt: value.pinnedAt,
        };
    }
    const snapshot = typeof value.snapshot === "string" ? value.snapshot : typeof value.preview === "string" ? value.preview : "";
    return {
        messageId: value.messageId,
        role: value.role,
        snapshot,
        snapshotComplete: value.snapshotComplete === true,
        pinnedAt: value.pinnedAt,
    };
}
function normalizeStore(value) {
    const sessions = {};
    if (!isRecord(value) || !isRecord(value.sessions))
        return { version: 4, sessions };
    for (const [key, rawBucket] of Object.entries(value.sessions)) {
        const rawItems = Array.isArray(rawBucket) ? rawBucket : isRecord(rawBucket) ? rawBucket.items : undefined;
        if (!Array.isArray(rawItems))
            continue;
        const seen = new Set();
        const items = rawItems.map(normalizePin).filter((item) => item !== null).filter((item) => {
            if (seen.has(item.messageId))
                return false;
            seen.add(item.messageId);
            return true;
        }).slice(0, MAX_PINS_PER_SESSION);
        if (!items.length)
            continue;
        const updatedAt = isRecord(rawBucket) && typeof rawBucket.updatedAt === "number" && Number.isFinite(rawBucket.updatedAt)
            ? rawBucket.updatedAt
            : 0;
        const normalizedKey = key.includes("\u0000") ? key : `local\u0000${key}`;
        const existing = sessions[normalizedKey];
        if (existing) {
            const seen = new Set(existing.items.map((item) => item.messageId));
            existing.items.push(...items.filter((item) => !seen.has(item.messageId)));
            existing.items.sort((left, right) => left.pinnedAt - right.pinnedAt);
            existing.updatedAt = Math.max(existing.updatedAt, updatedAt);
        }
        else {
            sessions[normalizedKey] = { items, updatedAt };
        }
    }
    return { version: 4, sessions };
}
function utf8ByteLength(value) {
    let bytes = 0;
    for (let index = 0; index < value.length; index++) {
        const code = value.charCodeAt(index);
        if (code < 0x80)
            bytes++;
        else if (code < 0x800)
            bytes += 2;
        else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
            const next = value.charCodeAt(index + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                index++;
            }
            else
                bytes += 3;
        }
        else
            bytes += 3;
    }
    return bytes;
}
function preview(text) {
    const normalized = String(text || "").replace(/\s+/g, " ").trim();
    const characters = Array.from(normalized);
    if (!characters.length)
        return "";
    return characters.length > PREVIEW_LENGTH
        ? characters.slice(0, PREVIEW_LENGTH).join("") + "…"
        : normalized;
}
function messageText(value) {
    if (!isRecord(value) || !isRecord(value.data))
        return null;
    const data = value.data;
    if (data.type === "user" && typeof data.text === "string")
        return data.text;
    if (data.type !== "assistant" || !Array.isArray(data.content))
        return null;
    const parts = data.content.filter(isRecord).filter((part) => part.type === "text" && typeof part.text === "string");
    if (!parts.length)
        return null;
    return parts.map((part) => String(part.text)).join("\n\n");
}
module.exports = plugin.defineWindow((ctx) => {
    const { Store, Server, Servers, Sessions, Timeline, Layout, Toast, I18n, App, System, Dialog, Menu, Popover } = ctx.services;
    const t = (key, values) => I18n.T(key, values);
    const localeChanged = ctx.CreateSignal();
    const expansionChanged = ctx.CreateSignal();
    const snapshotChanged = ctx.CreateSignal();
    const detailChanged = ctx.CreateSignal();
    const hoverChanged = ctx.CreateSignal();
    const expanded = new Set();
    const openDetails = new Map();
    const snapshotCache = new Map();
    const snapshotFailures = new Set();
    const snapshotLoads = new Map();
    const uncommittedSnapshots = new Set();
    let mutationQueue = Promise.resolve();
    const pins = Store.Value("pins", { version: 4, sessions: {} });
    function serialize(operation) {
        const run = mutationQueue.then(operation, operation);
        mutationQueue = run.then(() => undefined, () => undefined);
        return run;
    }
    function isFutureStore(value) {
        return isRecord(value) && typeof value.version === "number" && value.version > 4;
    }
    const rawInitial = pins.Get();
    const futureStore = isFutureStore(rawInitial);
    const initial = futureStore ? rawInitial : normalizeStore(rawInitial);
    const startupRemovedFiles = futureStore ? [] : enforceStoreLimits(initial);
    if (!futureStore && (JSON.stringify(initial) !== JSON.stringify(rawInitial) || startupRemovedFiles.length))
        pins.Set(initial);
    if (startupRemovedFiles.length)
        task.spawn(async () => {
            for (const file of startupRemovedFiles) {
                snapshotCache.delete(file);
                await App.DeleteDataFileAsync(file);
            }
        });
    function sessionKey(sessionId, server = Servers.Current() || "local") {
        return `${server}\u0000${sessionId}`;
    }
    function pinKey(sessionId, messageId, server = Servers.Current() || "local") {
        return `${sessionKey(sessionId, server)}\u0000${messageId}`;
    }
    function currentStore() {
        const value = pins.Get();
        return isFutureStore(value) ? value : normalizeStore(value);
    }
    function isSnapshotReferenced(file) {
        return Object.values(currentStore().sessions).some((bucket) => bucket.items.some((pin) => isReference(pin) && pin.snapshotFile === file));
    }
    function list(sessionId, server = Servers.Current() || "local") {
        return currentStore().sessions[sessionKey(sessionId, server)]?.items ?? [];
    }
    function isPinned(sessionId, messageId) {
        return list(sessionId).some((item) => item.messageId === messageId);
    }
    function pruneExpanded() {
        const valid = new Set();
        for (const [key, bucket] of Object.entries(currentStore().sessions)) {
            for (const pin of bucket.items)
                valid.add(`${key}\u0000${pin.messageId}`);
        }
        for (const key of expanded)
            if (!valid.has(key))
                expanded.delete(key);
    }
    function toggleExpanded(sessionId, messageId) {
        const key = pinKey(sessionId, messageId);
        if (expanded.has(key))
            expanded.delete(key);
        else
            expanded.add(key);
        expansionChanged.Fire();
    }
    function showPinDetail(sessionId, messageId, server) {
        openDetails.set(sessionKey(sessionId, server || Servers.Current() || "local"), messageId);
        detailChanged.Fire();
        popoverContribution?.Refresh();
    }
    function hidePinDetail(sessionId, server) {
        openDetails.delete(sessionKey(sessionId, server || Servers.Current() || "local"));
        detailChanged.Fire();
        popoverContribution?.Refresh();
    }
    function pruneDetails() {
        for (const [key, messageId] of openDetails) {
            const separator = key.indexOf("\u0000");
            if (separator < 0) {
                openDetails.delete(key);
                continue;
            }
            const server = key.slice(0, separator);
            const sessionId = key.slice(separator + 1);
            if (!list(sessionId, server).some((item) => item.messageId === messageId))
                openDetails.delete(key);
        }
    }
    function pinSize(pin) {
        return isReference(pin) ? pin.snapshotSize : pin.snapshot.length;
    }
    function enforceBudget(value) {
        const removedFiles = [];
        let total = Object.values(value.sessions).flatMap((bucket) => bucket.items).reduce((sum, pin) => sum + pinSize(pin), 0);
        if (total <= MAX_TOTAL_SNAPSHOT_CHARS)
            return removedFiles;
        const entries = Object.entries(value.sessions).flatMap(([key, bucket]) => bucket.items.map((pin) => ({ key, pin }))).sort((left, right) => left.pin.pinnedAt - right.pin.pinnedAt);
        for (const entry of entries) {
            if (total <= MAX_TOTAL_SNAPSHOT_CHARS)
                break;
            const bucket = value.sessions[entry.key];
            if (!bucket)
                continue;
            const index = bucket.items.findIndex((pin) => pin.messageId === entry.pin.messageId);
            if (index < 0)
                continue;
            const [removed] = bucket.items.splice(index, 1);
            total -= pinSize(removed);
            if (isReference(removed))
                removedFiles.push(removed.snapshotFile);
            if (!bucket.items.length)
                delete value.sessions[entry.key];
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
                    if (isReference(pin))
                        removedFiles.push(pin.snapshotFile);
                }
                delete value.sessions[oldKey];
            }
        }
        removedFiles.push(...enforceBudget(value));
        return removedFiles;
    }
    function save(sessionId, items, server = Servers.Current() || "local") {
        const value = currentStore();
        const key = sessionKey(sessionId, server);
        if (items.length)
            value.sessions[key] = { items, updatedAt: Date.now() };
        else
            delete value.sessions[key];
        const removedFiles = enforceStoreLimits(value);
        pins.Set(value);
        pruneExpanded();
        if (removedFiles.length)
            task.spawn(async () => {
                let failed = 0;
                for (const file of removedFiles) {
                    snapshotCache.delete(file);
                    snapshotFailures.delete(file);
                    if (!await App.DeleteDataFileAsync(file))
                        failed++;
                }
                if (failed)
                    Toast.Error(t("toast.snapshotDeleteFailed"));
            });
    }
    async function deleteSnapshot(file) {
        if (!file)
            return true;
        snapshotCache.delete(file);
        snapshotFailures.delete(file);
        try {
            return await App.DeleteDataFileAsync(file);
        }
        catch {
            return false;
        }
    }
    async function deleteDirectoryFiles(directory) {
        const entries = await App.ListDataDirAsync(directory);
        if (!entries)
            return 0;
        let failed = 0;
        for (const entry of entries) {
            if (entry.isDir)
                continue;
            if (!await deleteSnapshot(`${directory}/${entry.name}`))
                failed++;
        }
        return failed;
    }
    function loadSnapshot(file) {
        if (snapshotCache.has(file))
            return Promise.resolve();
        const pending = snapshotLoads.get(file);
        if (pending)
            return pending;
        const load = (async () => {
            try {
                const text = await App.ReadDataFileAsync(file);
                snapshotFailures.delete(file);
                if (isSnapshotReferenced(file))
                    snapshotCache.set(file, text);
                else
                    snapshotCache.delete(file);
            }
            catch {
                snapshotFailures.add(file);
                if (isSnapshotReferenced(file))
                    snapshotCache.set(file, null);
                else
                    snapshotCache.delete(file);
            }
            finally {
                snapshotLoads.delete(file);
                snapshotChanged.Fire();
                popoverContribution?.Refresh();
                detailPopoverContribution?.Refresh();
                hoverOverlayContribution?.Refresh();
            }
        })();
        snapshotLoads.set(file, load);
        return load;
    }
    function snapshotSource(pin) {
        if (!isReference(pin))
            return pin.snapshot || t("message.noText");
        if (!snapshotCache.has(pin.snapshotFile))
            return t("snapshot.loading");
        const text = snapshotCache.get(pin.snapshotFile);
        if (text === null)
            return t(snapshotFailures.has(pin.snapshotFile) ? "snapshot.readFailed" : "snapshot.missing");
        return text || t("message.noText");
    }
    async function captureSnapshot(sessionId, messageId, fallback, server) {
        try {
            const response = await Server.RequestAsync("GET", `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(messageId)}`, undefined, { server });
            if (response.ok) {
                const text = messageText(response.json);
                if (text !== null)
                    return text;
            }
        }
        catch {
            // Keep the menu-provided text when the message API is unavailable.
        }
        return String(fallback || "");
    }
    async function writeSnapshot(text) {
        const snapshot = snapshotText(text);
        const file = `snapshots/${System.RandomId()}.md`;
        uncommittedSnapshots.add(file);
        let result = null;
        try {
            result = await App.WriteDataFileAsync(file, snapshot);
        }
        catch {
            result = null;
        }
        if (!result?.ok) {
            uncommittedSnapshots.delete(file);
            await deleteSnapshot(file);
            Toast.Error(t("toast.snapshotWriteFailed"));
            return null;
        }
        snapshotCache.set(file, snapshot);
        snapshotChanged.Fire();
        return {
            messageId: "",
            role: "assistant",
            snapshotFile: file,
            snapshotSize: snapshot.length,
            pinnedAt: Date.now(),
        };
    }
    let migrationPromise = null;
    async function migrateStore() {
        try {
            if (isFutureStore(pins.Get()))
                return;
            const value = currentStore();
            let changed = false;
            let failedWrites = 0;
            const migratedFiles = [];
            for (const [key, bucket] of Object.entries(value.sessions)) {
                const separator = key.indexOf("\u0000");
                const server = separator >= 0 ? key.slice(0, separator) : "local";
                const sessionId = separator >= 0 ? key.slice(separator + 1) : "";
                for (let index = 0; index < bucket.items.length; index++) {
                    const pin = bucket.items[index];
                    if (isReference(pin))
                        continue;
                    let text = pin.snapshot;
                    if (!pin.snapshotComplete) {
                        try {
                            const response = await Server.RequestAsync("GET", `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(pin.messageId)}`, undefined, { server });
                            if (response.ok)
                                text = messageText(response.json) ?? text;
                        }
                        catch {
                            // Migrate the saved snapshot when the source cannot be read.
                        }
                    }
                    const file = `snapshots/${System.RandomId()}.md`;
                    const snapshot = text;
                    uncommittedSnapshots.add(file);
                    let result = null;
                    try {
                        result = await App.WriteDataFileAsync(file, snapshot);
                    }
                    catch {
                        result = null;
                    }
                    if (!result?.ok) {
                        uncommittedSnapshots.delete(file);
                        await deleteSnapshot(file);
                        failedWrites++;
                        continue;
                    }
                    migratedFiles.push(file);
                    snapshotCache.set(file, snapshot);
                    bucket.items[index] = {
                        messageId: pin.messageId,
                        role: pin.role,
                        snapshotFile: file,
                        snapshotSize: snapshot.length,
                        pinnedAt: pin.pinnedAt,
                    };
                    changed = true;
                }
            }
            if (changed) {
                const removedFiles = enforceStoreLimits(value);
                pins.Set(value);
                for (const file of migratedFiles)
                    uncommittedSnapshots.delete(file);
                for (const file of removedFiles) {
                    snapshotCache.delete(file);
                    await App.DeleteDataFileAsync(file);
                }
                snapshotChanged.Fire();
            }
            await cleanupOrphanSnapshots();
            if (failedWrites)
                Toast.Error(t("toast.migrationFailed"));
        }
        catch {
            for (const file of uncommittedSnapshots)
                await App.DeleteDataFileAsync(file);
            uncommittedSnapshots.clear();
            Toast.Error(t("toast.migrationFailed"));
        }
    }
    async function cleanupOrphanSnapshots() {
        try {
            const entries = await App.ListDataDirAsync("snapshots");
            if (!entries)
                return;
            const referenced = new Set();
            for (const bucket of Object.values(currentStore().sessions)) {
                for (const pin of bucket.items)
                    if (isReference(pin))
                        referenced.add(pin.snapshotFile);
            }
            for (const entry of entries) {
                if (entry.isDir)
                    continue;
                const file = `snapshots/${entry.name}`;
                if (referenced.has(file) || uncommittedSnapshots.has(file))
                    continue;
                if (entry.modified && Date.now() - entry.modified < ORPHAN_GRACE_MS)
                    continue;
                await App.DeleteDataFileAsync(file);
            }
        }
        catch {
            // Orphan cleanup is best-effort and must not block startup.
        }
    }
    async function mutatePin(sessionId, messageId, role, text, intent, server) {
        if (!sessionId || !messageId)
            return;
        if (migrationPromise)
            await migrationPromise;
        const items = [...list(sessionId, server)];
        const index = items.findIndex((item) => item.messageId === messageId);
        if (index >= 0) {
            if (intent === "pin")
                return;
            const [removed] = items.splice(index, 1);
            expanded.delete(pinKey(sessionId, messageId, server));
            openDetails.delete(sessionKey(sessionId, server));
            save(sessionId, items, server);
            const deleted = !isReference(removed) || await deleteSnapshot(removed.snapshotFile);
            if (!deleted)
                Toast.Error(t("toast.snapshotDeleteFailed"));
            Toast.Success(t("toast.unpinned.title"));
            return;
        }
        if (intent === "unpin")
            return;
        if (items.length >= MAX_PINS_PER_SESSION) {
            Toast.Info(t("toast.limit.title"), t("toast.limit.description", { count: MAX_PINS_PER_SESSION }));
            return;
        }
        const snapshot = await captureSnapshot(sessionId, messageId, text, server);
        const written = await writeSnapshot(snapshot);
        if (!written)
            return;
        const latest = [...list(sessionId, server)];
        if (latest.some((item) => item.messageId === messageId)) {
            if (!await deleteSnapshot(written.snapshotFile))
                Toast.Error(t("toast.snapshotDeleteFailed"));
            uncommittedSnapshots.delete(written.snapshotFile);
            return;
        }
        if (latest.length >= MAX_PINS_PER_SESSION) {
            if (!await deleteSnapshot(written.snapshotFile))
                Toast.Error(t("toast.snapshotDeleteFailed"));
            uncommittedSnapshots.delete(written.snapshotFile);
            Toast.Info(t("toast.limit.title"), t("toast.limit.description", { count: MAX_PINS_PER_SESSION }));
            return;
        }
        latest.unshift({
            messageId,
            role: role === "user" ? "user" : "assistant",
            snapshotFile: written.snapshotFile,
            snapshotSize: written.snapshotSize,
            pinnedAt: Date.now(),
        });
        save(sessionId, latest, server);
        uncommittedSnapshots.delete(written.snapshotFile);
        Toast.Success(t("toast.pinned.title"), t("toast.pinned.description"));
    }
    function pin(sessionId, messageId, role, text, server = Servers.Current() || "local") {
        return serialize(() => mutatePin(sessionId, messageId, role, text, "pin", server));
    }
    function unpin(sessionId, messageId, role, text, server = Servers.Current() || "local") {
        return serialize(() => mutatePin(sessionId, messageId, role, text, "unpin", server));
    }
    function jump(sessionId, messageId) {
        try {
            if (!Timeline.ScrollToMessage(sessionId, messageId, { highlight: true })) {
                Toast.Info(t("toast.unavailable.title"), t("toast.unavailable.description"));
            }
        }
        catch {
            Toast.Info(t("toast.unavailable.title"), t("toast.unavailable.description"));
        }
    }
    function timeLabel(timestamp) {
        return I18n.Date(timestamp, "monthDayTime");
    }
    function storageRoot() {
        const directory = App.PluginDataDir();
        const root = directory.replace(/[\\/]plugin-data[\\/][^\\/]+[\\/]?$/i, "");
        if (/[\\/]rune-opencode\.[^\\/]+[\\/]?$/i.test(root))
            return root;
        const channel = App.Channel;
        const folder = channel === "prod" ? "stable" : channel;
        const separator = root.includes("\\") ? "\\" : "/";
        return `${root}${separator}rune-opencode.${folder}`;
    }
    async function trimBackups(incomingBytes) {
        const entries = await App.ListDataDirAsync("backups");
        if (!entries)
            return true;
        const files = entries.filter((entry) => !entry.isDir).sort((left, right) => (left.modified || 0) - (right.modified || 0) || left.name.localeCompare(right.name));
        let total = files.reduce((sum, entry) => sum + (entry.size || 0), incomingBytes);
        let count = files.length;
        for (const entry of files) {
            if (total <= MAX_BACKUP_BYTES && count < MAX_BACKUPS)
                break;
            if (!await App.DeleteDataFileAsync(`backups/${entry.name}`))
                return false;
            total -= entry.size || 0;
            count--;
        }
        return total <= MAX_BACKUP_BYTES && count < MAX_BACKUPS;
    }
    async function exportBackup() {
        if (migrationPromise)
            await migrationPromise;
        await serialize(async () => {
            const value = currentStore();
            const snapshots = {};
            let missing = false;
            for (const [key, bucket] of Object.entries(value.sessions)) {
                for (const pin of bucket.items) {
                    if (isReference(pin)) {
                        try {
                            const text = await App.ReadDataFileAsync(pin.snapshotFile);
                            if (text === null)
                                missing = true;
                            else
                                snapshots[pin.snapshotFile] = text;
                        }
                        catch {
                            missing = true;
                        }
                    }
                    else {
                        snapshots[`legacy/${encodeURIComponent(key)}/${encodeURIComponent(pin.messageId)}.md`] = pin.snapshot;
                    }
                }
            }
            if (missing) {
                Toast.Error(t("manage.export.incomplete"));
                return;
            }
            const payload = {
                exportedAt: new Date().toISOString(),
                storage: "OpenCode Desktop plugin Store + snapshot files",
                data: value,
                snapshots,
            };
            const serialized = JSON.stringify(payload, null, 2);
            const bytes = utf8ByteLength(serialized);
            if (bytes > MAX_BACKUP_BYTES || !await trimBackups(bytes)) {
                Toast.Error(t("manage.export.failed"));
                return;
            }
            const file = `backups/pins-${Date.now()}-${System.RandomId()}.json`;
            let result = null;
            try {
                result = await App.WriteDataFileAsync(file, serialized);
            }
            catch {
                result = null;
            }
            if (!result?.ok) {
                Toast.Error(t("manage.export.failed"));
                return;
            }
            System.Reveal(App.PluginDataDir());
            Toast.Success(t("manage.export.done"));
        });
    }
    async function clearCurrent(sessionId, server = Servers.Current() || "local") {
        if (migrationPromise)
            await migrationPromise;
        const confirmed = await Dialog.ConfirmAsync({
            title: t("manage.clearCurrent.title"),
            body: t("manage.clearCurrent.body", { count: list(sessionId, server).length }),
            confirmLabel: t("manage.clearCurrent.confirm"),
            cancelLabel: t("manage.cancel"),
            destructive: true,
        });
        if (!confirmed)
            return;
        await serialize(async () => {
            const items = list(sessionId, server);
            save(sessionId, [], server);
            let failed = 0;
            for (const pin of items)
                if (isReference(pin) && !await deleteSnapshot(pin.snapshotFile))
                    failed++;
            if (failed)
                Toast.Info(t("manage.deletePartial", { count: failed }));
            Toast.Success(t("manage.clearCurrent.done"));
        });
    }
    async function clearAll() {
        if (migrationPromise)
            await migrationPromise;
        const confirmed = await Dialog.ConfirmAsync({
            title: t("manage.clearAll.title"),
            body: t("manage.clearAll.body"),
            confirmLabel: t("manage.clearAll.confirm"),
            cancelLabel: t("manage.cancel"),
            destructive: true,
        });
        if (!confirmed)
            return;
        await serialize(async () => {
            const value = currentStore();
            expanded.clear();
            openDetails.clear();
            pins.Set({ version: 4, sessions: {} });
            let failed = 0;
            for (const bucket of Object.values(value.sessions)) {
                for (const pin of bucket.items)
                    if (isReference(pin) && !await deleteSnapshot(pin.snapshotFile))
                        failed++;
            }
            failed += await deleteDirectoryFiles("snapshots");
            failed += await deleteDirectoryFiles("backups");
            snapshotCache.clear();
            snapshotFailures.clear();
            snapshotChanged.Fire();
            if (failed)
                Toast.Info(t("manage.deletePartial", { count: failed }));
            Toast.Success(t("manage.clearAll.done"));
        });
    }
    async function pruneInvalid() {
        if (migrationPromise)
            await migrationPromise;
        const confirmed = await Dialog.ConfirmAsync({
            title: t("manage.prune.title"),
            body: t("manage.prune.body"),
            confirmLabel: t("manage.prune.confirm"),
            cancelLabel: t("manage.cancel"),
            destructive: true,
        });
        if (!confirmed)
            return;
        const handle = Toast.Show({ title: t("manage.prune.running"), variant: "loading", persistent: true });
        task.spawn(() => serialize(async () => {
            let removed = 0;
            let failedFiles = 0;
            try {
                const value = currentStore();
                const filesToDelete = [];
                for (const [key, bucket] of Object.entries(value.sessions)) {
                    const separator = key.indexOf("\u0000");
                    if (separator < 0)
                        continue;
                    const server = key.slice(0, separator);
                    const sessionId = key.slice(separator + 1);
                    const kept = [];
                    for (const pin of bucket.items) {
                        const response = await Server.RequestAsync("GET", `/api/session/${encodeURIComponent(sessionId)}/message/${encodeURIComponent(pin.messageId)}`, undefined, { server });
                        if (response.status === 404) {
                            removed++;
                            if (isReference(pin))
                                filesToDelete.push(pin.snapshotFile);
                        }
                        else {
                            kept.push(pin);
                        }
                    }
                    if (kept.length)
                        bucket.items = kept;
                    else
                        delete value.sessions[key];
                }
                pins.Set(value);
                for (const file of filesToDelete)
                    if (!await deleteSnapshot(file))
                        failedFiles++;
                await cleanupOrphanSnapshots();
                handle.Update({
                    title: t("manage.prune.done"),
                    description: failedFiles
                        ? t("manage.prune.partial", { removed, failed: failedFiles })
                        : t("manage.prune.count", { count: removed }),
                    variant: failedFiles ? "default" : "success",
                });
            }
            catch {
                handle.Update({ title: t("manage.prune.failed"), variant: "error" });
            }
        }));
    }
    async function openManageMenu(sessionId, server = Servers.Current() || "local") {
        const choice = await Menu.OpenAsync({
            anchorKey: "pinned-manage",
            label: t("manage.title"),
            items: [
                { id: "storage", title: t("manage.storage") },
                { id: "index-db", title: t("manage.indexDb") },
                { id: "export", title: t("manage.export") },
                { id: "prune", title: t("manage.prune.action"), danger: true },
                { id: "clear-current", title: t("manage.clearCurrent.action"), danger: true },
                { id: "clear-all", title: t("manage.clearAll.action"), danger: true },
            ],
        });
        if (choice === "storage")
            System.Reveal(App.PluginDataDir());
        else if (choice === "index-db")
            System.Reveal(storageRoot());
        else if (choice === "export")
            await exportBackup();
        else if (choice === "prune")
            await pruneInvalid();
        else if (choice === "clear-current")
            await clearCurrent(sessionId, server);
        else if (choice === "clear-all")
            await clearAll();
    }
    let menuContributions = [];
    let panelContribution;
    let commandContribution;
    let headerContribution;
    let popoverContribution;
    let detailPopoverContribution;
    let hoverOverlayContribution;
    let hoverTask;
    let hoverPreview = null;
    function registerMenus() {
        for (const contribution of menuContributions)
            contribution.Withdraw();
        menuContributions = [];
        for (const action of [
            { id: "pin", title: t("menu.pin"), icon: "pin", order: 10, pinned: false },
            { id: "unpin", title: t("menu.unpin"), icon: "unpin", order: 11, pinned: true },
        ]) {
            menuContributions.push(ctx.AddMenuItem({
                menu: "session.message",
                id: action.id,
                title: action.title,
                icon: action.icon,
                order: action.order,
                when: (_messageId, context) => {
                    if (!context?.sessionId || !context.messageId)
                        return false;
                    return isPinned(context.sessionId, context.messageId) === action.pinned;
                },
                run: (messageId, context) => {
                    if (!context?.sessionId)
                        return;
                    const targetId = context.messageId || messageId;
                    if (!targetId)
                        return;
                    const server = Servers.Current() || "local";
                    return action.id === "pin"
                        ? pin(context.sessionId, targetId, context.role, context.text, server)
                        : unpin(context.sessionId, targetId, context.role, context.text, server);
                },
            }));
        }
    }
    function registerPanel() {
        panelContribution?.Withdraw();
        panelContribution = ctx.AddPanel({
            id: "messages",
            title: t("panel.title"),
            order: 100,
            description: t("panel.description"),
            width: 380,
            wide: true,
            mobile: { title: t("panel.title"), order: 100, kind: "drawer" },
            tabTitle: (sessionId) => {
                const count = list(sessionId).length;
                return count ? t("panel.tabTitle", { count }) : t("panel.title");
            },
            render: (view, props) => {
                const items = list(props.sessionId);
                const resources = items.map((item) => Server.Resource(`/api/session/${encodeURIComponent(props.sessionId)}/message/${encodeURIComponent(item.messageId)}`, `${item.messageId}:${pins.Version()}`));
                for (const item of items) {
                    if (isReference(item))
                        loadSnapshot(item.snapshotFile);
                }
                const version = `${pins.Version()}:${localeChanged.Version()}:${expansionChanged.Version()}:${snapshotChanged.Version()}:${props.sessionId}:${props.width}:${resources.map((resource) => resource.generation).join(",")}`;
                return view.Memo("pinned-panel", version, () => {
                    const header = ui.row({ w: "full", px: 14, py: 12, gap: 8, justify: "between" }, [
                        ui.col({ gap: 4, grow: 1 }, [
                            ui.text(t("panel.heading"), { size: 15, weight: "semibold" }),
                            ui.text(t("panel.count", { count: items.length }), { size: 12, color: "text-weak" }),
                        ]),
                        ui.button({
                            key: "pinned-manage",
                            text: t("manage.title"),
                            size: "small",
                            variant: "ghost",
                            onPress: () => openManageMenu(props.sessionId, Servers.Current() || "local"),
                        }),
                    ]);
                    if (!items.length) {
                        return ui.col({ w: "full", h: "full", gap: 10 }, [
                            header,
                            ui.divider(),
                            ui.col({ w: "full", grow: 1, pad: 20, gap: 10, center: true }, [
                                ui.text(t("panel.empty.title"), { size: 15, weight: "semibold", textAlign: "center" }),
                                ui.text(t("panel.empty.description"), {
                                    size: 12,
                                    color: "text-weak",
                                    textAlign: "center",
                                }),
                            ]),
                        ]);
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
                                const item = items[index];
                                const resource = resources[index];
                                const stale = resource.status === "error" && /404|not found/i.test(resource.error || "");
                                const unavailable = resource.status === "error" && !stale;
                                const available = resource.status === "ready";
                                const source = snapshotSource(item);
                                const collapsedPreview = preview(source) || t("message.noText");
                                const accessiblePreview = Array.from(collapsedPreview).slice(0, 80).join("");
                                const roleLabel = t(item.role === "user" ? "role.user" : "role.assistant");
                                const actionContext = { preview: accessiblePreview, position: index + 1, role: roleLabel };
                                const isExpanded = expanded.has(pinKey(props.sessionId, item.messageId));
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
                                            ? t("action.collapseFor", actionContext)
                                            : t("action.expandFor", actionContext),
                                        focusable: true,
                                        cursor: "pointer",
                                        onPress: () => toggleExpanded(props.sessionId, item.messageId),
                                    }, [
                                        ui.text(roleLabel, {
                                            size: 12,
                                            weight: "semibold",
                                            color: "text-base",
                                        }),
                                        ui.text(stale
                                            ? t("panel.stale")
                                            : unavailable
                                                ? t("panel.unavailable")
                                                : available
                                                    ? timeLabel(item.pinnedAt)
                                                    : t("panel.referenceLoading"), {
                                            size: 11,
                                            color: stale ? "status-danger" : "text-weak",
                                            truncate: true,
                                        }),
                                    ]),
                                    isExpanded
                                        ? ui.box({
                                            maxH: 360,
                                            scrollY: true,
                                            clip: true,
                                            cursor: "pointer",
                                            onPress: () => toggleExpanded(props.sessionId, item.messageId),
                                        }, [
                                            ui.markdown({ source, selectable: true }),
                                        ])
                                        : ui.box({
                                            maxH: 132,
                                            scrollY: false,
                                            clip: true,
                                            cursor: "pointer",
                                            onPress: () => toggleExpanded(props.sessionId, item.messageId),
                                        }, [
                                            ui.markdown({ source, selectable: true }),
                                        ]),
                                    ui.row({ w: "full", gap: 8, justify: "end", wrap: true }, [
                                        ui.button({
                                            text: t("action.unpin"),
                                            icon: "unpin",
                                            label: t("action.unpinFor", actionContext),
                                            size: "small",
                                            variant: "ghost",
                                            onPress: () => unpin(props.sessionId, item.messageId, item.role, source, Servers.Current() || "local"),
                                        }),
                                        ui.button({
                                            text: t("action.jump"),
                                            icon: "outline-arrow-up-right",
                                            help: t("action.jumpHelp"),
                                            label: t("action.jumpFor", actionContext),
                                            size: "small",
                                            disabled: !available,
                                            onPress: () => jump(props.sessionId, item.messageId),
                                        }),
                                    ]),
                                ]);
                            },
                        }),
                    ]);
                });
            },
        });
    }
    function scheduleHoverClose() {
        if (hoverTask)
            task.cancel(hoverTask);
        hoverTask = task.delay(0.25, () => {
            hoverTask = undefined;
            hoverPreview = null;
            hoverChanged.Fire();
            hoverOverlayContribution?.Refresh();
        });
    }
    function openHoverPreview(data, event) {
        if (hoverTask)
            task.cancel(hoverTask);
        hoverTask = undefined;
        if (!event.entered) {
            scheduleHoverClose();
            return;
        }
        hoverTask = task.delay(0.18, () => {
            hoverTask = undefined;
            hoverPreview = { data, x: event.x || 0, y: event.y || 0 };
            hoverChanged.Fire();
            hoverOverlayContribution?.Refresh();
        });
    }
    function registerHeader() {
        headerContribution?.Withdraw();
        popoverContribution?.Withdraw();
        detailPopoverContribution?.Withdraw();
        hoverOverlayContribution?.Withdraw();
        function renderDetail(data, item, resource, index, fullscreen) {
            const server = data.server || Servers.Current() || "local";
            const source = snapshotSource(item);
            const roleLabel = t(item.role === "user" ? "role.user" : "role.assistant");
            const actionContext = { preview: Array.from(preview(source)).slice(0, 80).join(""), position: index + 1, role: roleLabel };
            return ui.col({ w: "full", minW: 0, gap: 8 }, [
                ui.row({ w: "full", minW: 0, justify: "between", align: "center", gap: 8 }, [
                    ui.row({ minW: 0, gap: 6, align: "center", shrink: true }, [
                        fullscreen
                            ? ui.button({
                                key: "pinned-detail-close",
                                text: t("action.close"),
                                icon: "close",
                                size: "small",
                                variant: "ghost",
                                onPress: () => Popover.Close(),
                            })
                            : ui.button({
                                key: "pinned-detail-back",
                                text: t("action.back"),
                                icon: "arrow-left",
                                size: "small",
                                variant: "ghost",
                                onPress: () => hidePinDetail(data.sessionId, server),
                            }),
                        ...(!fullscreen
                            ? [ui.iconButton({
                                    key: "pinned-detail-fullscreen",
                                    icon: "outline-square-arrow",
                                    label: t("action.fullscreen"),
                                    help: t("action.fullscreen"),
                                    size: "small",
                                    onPress: () => {
                                        openDetails.delete(sessionKey(data.sessionId, server));
                                        detailChanged.Fire();
                                        Popover.Open({
                                            id: "pinned-detail",
                                            anchorKey: "pinned-detail-fullscreen",
                                            triggerKey: "pinned-detail-fullscreen",
                                            side: "bottom",
                                            align: "end",
                                            data: { sessionId: data.sessionId, server, messageId: item.messageId },
                                        });
                                    },
                                })]
                            : []),
                    ]),
                    ui.text(resource.status === "error"
                        ? /404|not found/i.test(resource.error || "") ? t("panel.stale") : t("panel.unavailable")
                        : resource.status === "ready" ? timeLabel(item.pinnedAt) : t("panel.referenceLoading"), { size: 10, color: resource.status === "error" ? "status-danger" : "text-weak", truncate: true, shrink: true, minW: 0 }),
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
                }, [
                    ui.markdown({ source, selectable: true }),
                ]),
                ui.row({ w: "full", minW: 0, gap: 6, justify: "end", wrap: true }, [
                    ui.button({
                        text: t("action.unpin"),
                        icon: "unpin",
                        label: t("action.unpinFor", actionContext),
                        size: "small",
                        variant: "ghost",
                        onPress: () => unpin(data.sessionId, item.messageId, item.role, source, server),
                    }),
                    ui.button({
                        text: t("action.jump"),
                        icon: "outline-arrow-up-right",
                        help: t("action.jumpHelp"),
                        label: t("action.jumpFor", actionContext),
                        size: "small",
                        disabled: resource.status !== "ready",
                        onPress: () => jump(data.sessionId, item.messageId),
                    }),
                ]),
            ]);
        }
        popoverContribution = ctx.AddPopover({
            id: "pinned-list",
            title: t("panel.title"),
            width: 360,
            render: (view, props) => {
                const data = props.data;
                if (!data?.sessionId)
                    return ui.text(t("panel.empty.description"));
                const items = list(data.sessionId, data.server);
                const server = data.server || Servers.Current() || "local";
                const selectedMessageId = openDetails.get(sessionKey(data.sessionId, server));
                const selectedIndex = items.findIndex((item) => item.messageId === selectedMessageId);
                const selectedItem = selectedIndex >= 0 ? items[selectedIndex] : undefined;
                const resources = items.map((item) => Server.Resource(`/api/session/${encodeURIComponent(data.sessionId)}/message/${encodeURIComponent(item.messageId)}`, `${item.messageId}:${pins.Version()}`, { server }));
                const selectedResource = selectedIndex >= 0 ? resources[selectedIndex] : undefined;
                for (const item of items) {
                    if (isReference(item))
                        loadSnapshot(item.snapshotFile);
                }
                const version = `${pins.Version()}:${localeChanged.Version()}:${snapshotChanged.Version()}:${detailChanged.Version()}:${data.sessionId}:${server}:${resources.map((resource) => resource.generation).join(",")}`;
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
                                ui.text(selectedItem ? t("panel.detail") : t("panel.heading"), { size: 14, weight: "semibold" }),
                                ui.text(t("panel.count", { count: items.length }), { size: 11, color: "text-weak" }),
                            ]),
                            ui.button({
                                key: "pinned-popover-manage",
                                text: t("manage.title"),
                                size: "small",
                                variant: "ghost",
                                onPress: () => Layout.OpenPanel("messages"),
                            }),
                        ]),
                        selectedItem && selectedResource
                            ? renderDetail(data, selectedItem, selectedResource, selectedIndex, false)
                            : items.length
                                ? ui.box({ w: "full", minW: 0, maxH: 360, scrollY: true, clip: true, fill: "bg-base", radius: 8 }, [
                                    ui.col({ w: "full", minW: 0 }, items.flatMap((item, index) => {
                                        const resource = resources[index];
                                        const stale = resource.status === "error" && /404|not found/i.test(resource.error || "");
                                        const unavailable = resource.status === "error" && !stale;
                                        const available = resource.status === "ready";
                                        const source = snapshotSource(item);
                                        const collapsedPreview = preview(source) || t("message.noText");
                                        const accessiblePreview = Array.from(collapsedPreview).slice(0, 80).join("");
                                        const roleLabel = t(item.role === "user" ? "role.user" : "role.assistant");
                                        const actionContext = { preview: accessiblePreview, position: index + 1, role: roleLabel };
                                        const rowKey = `pinned-row-${item.messageId}`;
                                        const unpinKey = `pinned-unpin-${item.messageId}`;
                                        const jumpKey = `pinned-jump-${item.messageId}`;
                                        const fromButton = (event) => event?.key === unpinKey || event?.key === jumpKey;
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
                                                    if (fromButton(event))
                                                        return;
                                                    showPinDetail(data.sessionId, item.messageId, server);
                                                },
                                                onHover: (event) => {
                                                    if (fromButton(event))
                                                        return;
                                                    openHoverPreview({ sessionId: data.sessionId, server, messageId: item.messageId }, event);
                                                },
                                            }, [
                                                ui.row({ w: "full", minW: 0, justify: "between", align: "center", gap: 8 }, [
                                                    ui.box({
                                                        grow: 1,
                                                        minW: 0,
                                                        shrink: true,
                                                    }, [
                                                        ui.row({ w: "full", minW: 0, align: "center", gap: 6 }, [
                                                            ui.text(roleLabel, { size: 11, weight: "semibold", shrink: true }),
                                                            ui.text(stale
                                                                ? t("panel.stale")
                                                                : unavailable
                                                                    ? t("panel.unavailable")
                                                                    : available
                                                                        ? timeLabel(item.pinnedAt)
                                                                        : t("panel.referenceLoading"), { size: 10, color: stale || unavailable ? "status-danger" : "text-weak", truncate: true, shrink: true, minW: 0 }),
                                                        ]),
                                                    ]),
                                                    ui.row({ minW: 0, gap: 6, justify: "end", align: "center", wrap: true, shrink: true }, [
                                                        ui.button({
                                                            key: unpinKey,
                                                            text: t("action.unpin"),
                                                            icon: "unpin",
                                                            label: t("action.unpinFor", actionContext),
                                                            size: "small",
                                                            variant: "ghost",
                                                            onPress: () => unpin(data.sessionId, item.messageId, item.role, source, server),
                                                        }),
                                                        ui.button({
                                                            key: jumpKey,
                                                            text: t("action.jump"),
                                                            icon: "outline-arrow-up-right",
                                                            help: t("action.jumpHelp"),
                                                            label: t("action.jumpFor", actionContext),
                                                            size: "small",
                                                            disabled: !available,
                                                            onPress: () => jump(data.sessionId, item.messageId),
                                                        }),
                                                    ]),
                                                ]),
                                                ui.box({
                                                    w: "full",
                                                    minW: 0,
                                                }, [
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
                                        ];
                                    })),
                                ])
                                : ui.col({ w: "full", pad: 18, gap: 6, center: true }, [
                                    ui.text(t("panel.empty.title"), { size: 14, weight: "semibold", textAlign: "center" }),
                                    ui.text(t("panel.empty.description"), { size: 12, color: "text-weak", textAlign: "center" }),
                                ]),
                    ]),
                ]));
            },
        });
        detailPopoverContribution = ctx.AddPopover({
            id: "pinned-detail",
            title: t("panel.detail"),
            width: 760,
            render: (view, props) => {
                const data = props.data;
                if (!data?.sessionId || !data.messageId)
                    return null;
                const server = data.server || Servers.Current() || "local";
                const items = list(data.sessionId, server);
                const index = items.findIndex((item) => item.messageId === data.messageId);
                const item = items[index];
                if (!item)
                    return ui.text(t("panel.empty.description"));
                const resource = Server.Resource(`/api/session/${encodeURIComponent(data.sessionId)}/message/${encodeURIComponent(item.messageId)}`, `${item.messageId}:${pins.Version()}`, { server });
                if (isReference(item))
                    loadSnapshot(item.snapshotFile);
                const version = `${pins.Version()}:${localeChanged.Version()}:${snapshotChanged.Version()}:${data.sessionId}:${server}:${item.messageId}:${resource.generation}`;
                return view.Memo("pinned-detail-popover", version, () => ui.frame({
                    w: "full",
                    maxW: 760,
                    minW: 0,
                    shrink: true,
                    pad: 10,
                    fill: "bg-strong",
                    border: "border-weak",
                    radius: 10,
                }, [renderDetail(data, item, resource, index, true)]));
            },
        });
        hoverOverlayContribution = ctx.AddSlot({
            id: "pinned-hover-overlay",
            at: "window.overlay",
            order: 100,
            render: (view, props) => {
                const hover = hoverPreview;
                if (!hover)
                    return null;
                const data = hover.data;
                const server = data.server || Servers.Current() || "local";
                const items = list(data.sessionId, server);
                const item = items.find((candidate) => candidate.messageId === data.messageId);
                if (!item)
                    return null;
                if (isReference(item))
                    loadSnapshot(item.snapshotFile);
                const version = `${pins.Version()}:${localeChanged.Version()}:${snapshotChanged.Version()}:${hoverChanged.Version()}:${data.sessionId}:${server}:${item.messageId}`;
                const windowWidth = props.width || 1200;
                const windowHeight = props.height || 800;
                const docked = windowWidth >= 900;
                const previewWidth = docked ? Math.min(520, Math.max(280, windowWidth - 432)) : Math.min(520, Math.max(280, windowWidth - 24));
                const left = docked ? Math.max(12, windowWidth - 376 - previewWidth) : Math.max(12, Math.min(hover.x + 24, windowWidth - previewWidth - 12));
                const top = Math.max(76, Math.min(hover.y - 24, windowHeight - 240));
                const previewHeight = Math.min(640, Math.max(240, windowHeight - top - 12));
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
                        if (hoverTask)
                            task.cancel(hoverTask);
                        hoverTask = undefined;
                        if (!event.entered)
                            scheduleHoverClose();
                    },
                }, [
                    ui.markdown({ source: snapshotSource(item), selectable: true, maxW: previewWidth, maxH: previewHeight }),
                ]));
            },
        });
        headerContribution = ctx.AddSlot({
            id: "pinned-header",
            at: "session.header",
            order: 15,
            render: (_view, props) => {
                if (!props.sessionId || !props.active)
                    return null;
                const count = list(props.sessionId, props.server).length;
                const label = t("header.open", { count });
                return ui.frame({ w: 28, h: 28, center: true }, [
                    ui.iconButton({
                        key: "pinned-header-button",
                        icon: "pin",
                        label,
                        help: label,
                        helpSide: "bottom",
                        size: "small",
                        onPress: () => Popover.Open({
                            id: "pinned-list",
                            anchorKey: "pinned-header-button",
                            triggerKey: "pinned-header-button",
                            side: "bottom",
                            align: "end",
                            data: { sessionId: props.sessionId, server: props.server },
                        }),
                    }),
                    ...(count
                        ? [ui.badge({
                                text: count > 99 ? "99+" : String(count),
                                variant: "accent",
                                highContrast: true,
                                pin: { top: -2, right: -2 },
                                label: label,
                            })]
                        : []),
                ]);
            },
        });
    }
    function registerCommand() {
        commandContribution?.Withdraw();
        commandContribution = ctx.AddCommand({
            id: "open",
            title: t("command.title"),
            description: t("command.description"),
            group: t("command.group"),
            order: 100,
            requiresSession: true,
            slash: { name: "pinned" },
            run: () => {
                const session = Sessions.Routed();
                if (!session)
                    return false;
                Layout.OpenPanel("messages");
                return true;
            },
        });
    }
    function registerContributions() {
        registerMenus();
        registerPanel();
        registerHeader();
        registerCommand();
    }
    pins.Changed.Connect(() => {
        pruneExpanded();
        pruneDetails();
        for (const file of snapshotCache.keys()) {
            if (!isSnapshotReferenced(file)) {
                snapshotCache.delete(file);
                snapshotFailures.delete(file);
            }
        }
        snapshotChanged.Fire();
        popoverContribution?.Refresh();
    });
    registerContributions();
    migrationPromise = migrateStore();
    I18n.Changed.Connect(() => {
        localeChanged.Fire();
        registerMenus();
        registerPanel();
        registerCommand();
        headerContribution?.Refresh();
        popoverContribution?.Refresh();
        detailPopoverContribution?.Refresh();
        hoverOverlayContribution?.Refresh();
    });
});
