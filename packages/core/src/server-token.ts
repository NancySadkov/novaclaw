export * as ServerToken from "./server-token"


import { readRowsSync } from "./database/read-rows-sync"
import { DatabasePath } from "./database/db-path"

const TTL_MS = 2_000
let cachedAt = 0
let cached: string | undefined

export function storedPassword(dbFile?: string): string | undefined {
  const now = Date.now()
  if (dbFile === undefined && now - cachedAt < TTL_MS) return cached
  const value = readStored(dbFile ?? DatabasePath.path())
  if (dbFile === undefined) {
    cachedAt = now
    cached = value
  }
  return value
}

export function bust() {
  cachedAt = 0
  cached = undefined
}

function readStored(dbFile: string): string | undefined {
  const rows = readRowsSync(dbFile, "SELECT value FROM runtime_setting WHERE key = 'server'")
  const raw = rows?.[0]?.value
  if (typeof raw !== "string") return undefined
  try {
    const parsed = JSON.parse(raw) as { password?: unknown }
    return typeof parsed.password === "string" && parsed.password.length > 0 ? parsed.password : undefined
  } catch {
    return undefined
  }
}
