import { createSignal } from "solid-js"
import { isManifestRouteId } from "@novaclaw/core/app-route"
import type { ServerConnection } from "@/context/server"
import { instanceFetch, instanceFetchResponse } from "@/utils/instance-fetch"


export interface AppManifest {
  readonly id: string
  readonly title: string
  readonly icon?: string
  readonly accent?: string
  readonly subtitle?: string
  readonly open: { readonly type: "route" | "url" | "prompt"; readonly value: string }
  readonly source?: "agent" | "plugin"
  readonly createdAt: number
  readonly updatedAt: number
}

const [manifests, setManifests] = createSignal<Record<string, readonly AppManifest[]>>({})
let lastServerKey = ""
const loadRevision = new Map<string, number>()

const defaultServerKey = (server: ServerConnection.HttpBase) => server.url.replace(/\/+$/, "")
export const persistedManifests = (serverKey?: string): readonly AppManifest[] =>
  manifests()[serverKey ?? lastServerKey] ?? []

const OPEN_TYPES = new Set<AppManifest["open"]["type"]>(["route", "url", "prompt"])
const ID_PATTERN = /^[a-z0-9][a-z0-9-_]{0,63}$/

function isManifest(value: unknown): value is AppManifest {
  if (typeof value !== "object" || value === null) return false
  const row = value as Record<string, unknown>
  if (typeof row.id !== "string" || !ID_PATTERN.test(row.id)) return false
  if (typeof row.title !== "string" || row.title.trim() === "") return false
  if (typeof row.createdAt !== "number" || !Number.isFinite(row.createdAt)) return false
  if (typeof row.updatedAt !== "number" || !Number.isFinite(row.updatedAt)) return false
  if (row.source !== undefined && row.source !== "agent" && row.source !== "plugin") return false
  for (const key of ["icon", "accent", "subtitle"] as const) {
    if (row[key] !== undefined && typeof row[key] !== "string") return false
  }
  if (typeof row.open !== "object" || row.open === null) return false
  const open = row.open as Record<string, unknown>
  if (typeof open.type !== "string" || !OPEN_TYPES.has(open.type as AppManifest["open"]["type"])) return false
  if (typeof open.value !== "string" || open.value.trim() === "") return false
  if (open.type === "route" && !isManifestRouteId(open.value)) return false
  if (open.type === "url" && !/^https?:\/\//.test(open.value)) return false
  return true
}

export async function loadPersistedApps(
  server: ServerConnection.HttpBase,
  serverKey = defaultServerKey(server),
): Promise<void> {
  lastServerKey = serverKey
  const revision = (loadRevision.get(serverKey) ?? 0) + 1
  loadRevision.set(serverKey, revision)
  const rows = await instanceFetch<unknown>(server, { route: "app" }).catch((error: unknown) => {
    console.warn(`apps: GET /app failed — keeping the tiles already shown. ${faultText(error)}`)
    return undefined
  })
  if (rows === undefined) return
  if (!Array.isArray(rows)) {
    console.warn(
      `apps: GET /app answered ${rows === null ? "null" : typeof rows}, not a list of manifests — ` +
        `keeping the tiles already shown. The instance may be running a different version.`,
    )
    return
  }
  const valid: AppManifest[] = []
  for (const [index, row] of rows.entries()) {
    if (isManifest(row)) {
      valid.push(row)
      continue
    }
    const id = typeof row === "object" && row !== null && typeof (row as Record<string, unknown>).id === "string"
      ? ` id=${JSON.stringify((row as Record<string, unknown>).id)}`
      : ""
    console.warn(`apps: GET /app skipped malformed manifest at index ${index}${id}`)
  }
  if (loadRevision.get(serverKey) !== revision) return
  setManifests((previous) => ({ ...previous, [serverKey]: valid }))
}

const faultText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export async function deletePersistedApp(
  server: ServerConnection.HttpBase,
  id: string,
  serverKey = defaultServerKey(server),
): Promise<boolean> {
  loadRevision.set(serverKey, (loadRevision.get(serverKey) ?? 0) + 1)
  const ok = await instanceFetchResponse(
    server,
    {
      method: "DELETE",
      route: `api/app/${encodeURIComponent(id)}`,
    },
    async () => true,
  ).catch((error: unknown) => {
    console.warn(`apps: DELETE api/app/${id} failed — the tile stays. ${faultText(error)}`)
    return false
  })
  if (ok)
    setManifests((previous) => ({
      ...previous,
      [serverKey]: (previous[serverKey] ?? []).filter((manifest) => manifest.id !== id),
    }))
  return ok
}
