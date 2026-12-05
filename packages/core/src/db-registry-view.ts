export * as DbRegistryView from "./db-registry-view"
import { ConfigProjection } from "./config-projection"
import { DbRegistry } from "./db-registry"


export const SECRET_CELL = "(redacted — a stored credential; this tool will not read one back)"

const SECRET_COLUMNS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["credential", new Set(["value"])],
  ["instance_identity", new Set(["secret_key", "sealing_secret_key"])],
  ["account", new Set(["access_token", "refresh_token"])],
  ["control_account", new Set(["access_token", "refresh_token"])],
  ["instance_operator", new Set(["secret_question", "secret_answer_hash"])],
  ["catalog_provider", new Set(["layers"])],
])

export const secretColumns = (): ReadonlyMap<string, ReadonlySet<string>> => SECRET_COLUMNS

export const SECRET_COLUMN_PATTERN =
  /(^|_)(secret|password|passwd|access_token|refresh_token|api_key|private_key|auth_token)(_|$)/

export type ConfigRoute =
  | { readonly kind: "entry"; readonly key: string; readonly value: string }
  | { readonly kind: "layers"; readonly name: string; readonly value: string; readonly field: string }
  | { readonly kind: "none" }

const CONFIG_ROUTES: ReadonlyMap<string, ConfigRoute> = new Map<string, ConfigRoute>([
  ["runtime_setting", { kind: "entry", key: "key", value: "value" }],
  ["catalog_setting", { kind: "entry", key: "key", value: "value" }],
  ["agent_setting", { kind: "entry", key: "key", value: "value" }],
  ["catalog_provider", { kind: "none" }],
  ["agent_config", { kind: "layers", name: "name", value: "layers", field: "agents" }],
  ["command_config", { kind: "layers", name: "name", value: "layers", field: "commands" }],
  ["reference_config", { kind: "layers", name: "name", value: "layers", field: "references" }],
])

export const configRoutes = (): ReadonlyMap<string, ConfigRoute> => CONFIG_ROUTES

let secretKeyCache: ReadonlySet<string> | undefined
const secretTopLevelKeys = (): ReadonlySet<string> => {
  if (secretKeyCache === undefined)
    secretKeyCache = new Set(ConfigProjection.secretPaths().map((path) => path.split(".")[0]!))
  return secretKeyCache
}

const PARSE_FAILED = Symbol("parse-failed")
const parseJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return PARSE_FAILED
  }
}

const redactEntryCell = (key: unknown, raw: unknown): unknown => {
  if (typeof raw !== "string" || typeof key !== "string") return raw
  const parsed = parseJson(raw)
  if (parsed === PARSE_FAILED) return secretTopLevelKeys().has(key) ? ConfigProjection.REDACTED : raw
  const redacted = (ConfigProjection.redact({ [key]: parsed }) as Record<string, unknown>)[key]
  return JSON.stringify(redacted)
}

const redactLayersCell = (field: string, name: unknown, raw: unknown): unknown => {
  if (typeof raw !== "string") return raw
  const parsed = parseJson(raw)
  if (parsed === PARSE_FAILED) return ConfigProjection.REDACTED
  const slot = typeof name === "string" ? name : "unnamed"
  const one = (layer: unknown): unknown => {
    const walked = ConfigProjection.redact({ [field]: { [slot]: layer } }) as Record<string, unknown>
    const record = walked[field]
    if (record === null || typeof record !== "object") return ConfigProjection.REDACTED
    return (record as Record<string, unknown>)[slot] ?? ConfigProjection.REDACTED
  }
  return JSON.stringify(Array.isArray(parsed) ? parsed.map(one) : one(parsed))
}

export const redactPage = (page: DbRegistry.TablePage): DbRegistry.TablePage => {
  const columns = SECRET_COLUMNS.get(page.table)
  const route = CONFIG_ROUTES.get(page.table)
  if (columns === undefined && route === undefined) return page
  const rows = page.rows.map((row) => {
    const values = { ...row.values }
    if (columns !== undefined) for (const column of columns) if (column in values) values[column] = SECRET_CELL
    if (route?.kind === "entry") values[route.value] = redactEntryCell(values[route.key], values[route.value])
    if (route?.kind === "layers")
      values[route.value] = redactLayersCell(route.field, values[route.name], values[route.value])
    return DbRegistry.TableRow.make({ rowid: row.rowid, values })
  })
  return DbRegistry.TablePage.make({ table: page.table, columns: page.columns, rowCount: page.rowCount, rows })
}
