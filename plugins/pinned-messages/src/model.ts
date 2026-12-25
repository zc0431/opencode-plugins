export const MAX_PINS_PER_SESSION = 100
export const MAX_STORED_SESSIONS = 100
export const PREVIEW_LENGTH = 320
export const MAX_SNAPSHOT_LENGTH = 100_000
export const MAX_TOTAL_SNAPSHOT_CHARS = 2_000_000
export const MAX_BACKUP_BYTES = 48 * 1024 * 1024
export const MAX_BACKUPS = 10
export const ORPHAN_GRACE_MS = 5 * 60 * 1000

export type MessageRole = "user" | "assistant"

export interface PinnedPopoverData {
  sessionId: string
  server?: string
}

export interface PinnedDetailData extends PinnedPopoverData {
  messageId: string
}

export interface PinReference {
  messageId: string
  role: MessageRole
  snapshotFile: string
  snapshotSize: number
  pinnedAt: number
}

export interface LegacyPin {
  messageId: string
  role: MessageRole
  snapshot: string
  snapshotComplete: boolean
  pinnedAt: number
}

export type Pin = PinReference | LegacyPin

export interface SessionPins {
  items: Pin[]
  updatedAt: number
}

export interface PinStore {
  version: 4
  sessions: Record<string, SessionPins>
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

export function isFutureStore(value: unknown): boolean {
  return isRecord(value) && typeof value.version === "number" && value.version > 4
}

export function isReference(pin: Pin): pin is PinReference {
  return "snapshotFile" in pin
}

export function sessionKey(sessionId: string, server: string): string {
  return `${server}\u0000${sessionId}`
}

export function pinKey(sessionId: string, messageId: string, server: string): string {
  return `${sessionKey(sessionId, server)}\u0000${messageId}`
}

export function snapshotText(text: string | undefined): string {
  const value = String(text || "")
  const characters = Array.from(value)
  if (characters.length <= MAX_SNAPSHOT_LENGTH) return value
  return characters.slice(0, MAX_SNAPSHOT_LENGTH).join("") + "\n\n[…]"
}

export function normalizePin(value: unknown): Pin | null {
  if (!isRecord(value)) return null
  if (
    typeof value.messageId !== "string" ||
    value.messageId.length === 0 ||
    (value.role !== "user" && value.role !== "assistant") ||
    typeof value.pinnedAt !== "number" ||
    !Number.isFinite(value.pinnedAt)
  ) return null

  if (typeof value.snapshotFile === "string" && value.snapshotFile.startsWith("snapshots/")) {
    return {
      messageId: value.messageId,
      role: value.role,
      snapshotFile: value.snapshotFile,
      snapshotSize: typeof value.snapshotSize === "number" && Number.isFinite(value.snapshotSize)
        ? Math.max(0, value.snapshotSize)
        : 0,
      pinnedAt: value.pinnedAt,
    }
  }

  const snapshot = typeof value.snapshot === "string" ? value.snapshot : typeof value.preview === "string" ? value.preview : ""
  return {
    messageId: value.messageId,
    role: value.role,
    snapshot,
    snapshotComplete: value.snapshotComplete === true,
    pinnedAt: value.pinnedAt,
  }
}

export function normalizeStore(value: unknown): PinStore {
  const sessions: Record<string, SessionPins> = {}
  if (!isRecord(value) || !isRecord(value.sessions)) return { version: 4, sessions }

  for (const [key, rawBucket] of Object.entries(value.sessions)) {
    const rawItems = Array.isArray(rawBucket) ? rawBucket : isRecord(rawBucket) ? rawBucket.items : undefined
    if (!Array.isArray(rawItems)) continue

    const seen = new Set<string>()
    const items = rawItems.map(normalizePin).filter((item): item is Pin => item !== null).filter((item) => {
      if (seen.has(item.messageId)) return false
      seen.add(item.messageId)
      return true
    }).slice(0, MAX_PINS_PER_SESSION)

    if (!items.length) continue
    const updatedAt = isRecord(rawBucket) && typeof rawBucket.updatedAt === "number" && Number.isFinite(rawBucket.updatedAt)
      ? rawBucket.updatedAt
      : 0
    const normalizedKey = key.includes("\u0000") ? key : `local\u0000${key}`
    const existing = sessions[normalizedKey]
    if (existing) {
      const existingIds = new Set(existing.items.map((item) => item.messageId))
      existing.items.push(...items.filter((item) => !existingIds.has(item.messageId)))
      existing.items.sort((left, right) => left.pinnedAt - right.pinnedAt)
      existing.updatedAt = Math.max(existing.updatedAt, updatedAt)
    } else {
      sessions[normalizedKey] = { items, updatedAt }
    }
  }

  return { version: 4, sessions }
}

export function utf8ByteLength(value: string): number {
  let bytes = 0
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x80) bytes++
    else if (code < 0x800) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      const next = value.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        index++
      } else bytes += 3
    } else bytes += 3
  }
  return bytes
}

export function preview(text: string | undefined): string {
  const normalized = String(text || "").replace(/\s+/g, " ").trim()
  const characters = Array.from(normalized)
  if (!characters.length) return ""
  return characters.length > PREVIEW_LENGTH
    ? characters.slice(0, PREVIEW_LENGTH).join("") + "…"
    : normalized
}

export function messageText(value: unknown): string | null {
  if (!isRecord(value) || !isRecord(value.data)) return null
  const data = value.data
  if (data.type === "user" && typeof data.text === "string") return data.text
  if (data.type !== "assistant" || !Array.isArray(data.content)) return null
  const parts = data.content.filter(isRecord).filter((part) => part.type === "text" && typeof part.text === "string")
  if (!parts.length) return null
  return parts.map((part) => String(part.text)).join("\n\n")
}

export function pinSize(pin: Pin): number {
  return isReference(pin) ? pin.snapshotSize : pin.snapshot.length
}

export function enforceBudget(value: PinStore): string[] {
  const removedFiles: string[] = []
  let total = Object.values(value.sessions).flatMap((bucket) => bucket.items).reduce((sum, pin) => sum + pinSize(pin), 0)
  if (total <= MAX_TOTAL_SNAPSHOT_CHARS) return removedFiles

  const entries = Object.entries(value.sessions).flatMap(([key, bucket]) =>
    bucket.items.map((pin) => ({ key, pin }))
  ).sort((left, right) => left.pin.pinnedAt - right.pin.pinnedAt)

  for (const entry of entries) {
    if (total <= MAX_TOTAL_SNAPSHOT_CHARS) break
    const bucket = value.sessions[entry.key]
    if (!bucket) continue
    const index = bucket.items.findIndex((pin) => pin.messageId === entry.pin.messageId)
    if (index < 0) continue
    const [removed] = bucket.items.splice(index, 1)
    total -= pinSize(removed)
    if (isReference(removed)) removedFiles.push(removed.snapshotFile)
    if (!bucket.items.length) delete value.sessions[entry.key]
  }
  return removedFiles
}

export function enforceStoreLimits(value: PinStore): string[] {
  const removedFiles: string[] = []
  const keys = Object.keys(value.sessions)
  if (keys.length > MAX_STORED_SESSIONS) {
    keys.sort((left, right) => value.sessions[left].updatedAt - value.sessions[right].updatedAt)
    for (const oldKey of keys.slice(0, keys.length - MAX_STORED_SESSIONS)) {
      for (const pin of value.sessions[oldKey].items) {
        if (isReference(pin)) removedFiles.push(pin.snapshotFile)
      }
      delete value.sessions[oldKey]
    }
  }
  removedFiles.push(...enforceBudget(value))
  return removedFiles
}
