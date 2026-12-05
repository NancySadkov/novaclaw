export * as NamelessIds from "./nameless-ids"

import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { EffectDrizzleSqlite } from "@novaclaw/effect-drizzle-sqlite"
import { Log } from "@novaclaw/schema/log"
import { AgentV2 } from "../agent"
import { OfficerName } from "./officer-name"
import { StartupProgress } from "../startup-progress"

type Database = EffectDrizzleSqlite.EffectSQLiteDatabase

export const MARKER = "nameless-agent-ids"

const NAMELESS = /^agt_[0-9a-f]{16}$/

export const isNameless = (id: string): boolean => NAMELESS.test(id)

export const keepsItsID = (id: string): boolean =>
  isNameless(id) || AgentV2.PROTECTED_IDS.has(id) || AgentV2.POSTURE_IDS.has(id) || AgentV2.RETIRED_ROLE_IDS.has(id)

export const derivedID = (old: string): string =>
  `agt_${createHash("sha256").update(`novaclaw:nameless-agent-id:${old}`).digest("hex").slice(0, 16)}`

export const renames = (ids: Iterable<string>, mint: (old: string) => string = derivedID): Map<string, string> => {
  const map = new Map<string, string>()
  for (const id of ids) {
    if (keepsItsID(id) || map.has(id)) continue
    const fresh = mint(id)
    map.set(id, fresh)
    map.set(`ses_${id}`, `ses_${fresh}`)
  }
  return map
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

const tokenPattern = (map: ReadonlyMap<string, string>): RegExp | undefined =>
  map.size === 0
    ? undefined
    : new RegExp(
        `(?<=^|[\\n:])(${[...map.keys()]
          .sort((left, right) => right.length - left.length)
          .map(escaped)
          .join("|")})(?=$|[\\n:])`,
        "g",
      )

const rewriteString = (text: string, map: ReadonlyMap<string, string>, tokens: RegExp | undefined): string => {
  const exact = map.get(text)
  if (exact !== undefined) return exact
  return tokens === undefined ? text : text.replace(tokens, (found) => map.get(found) ?? found)
}

const rewriteJSON = (value: unknown, map: ReadonlyMap<string, string>, tokens: RegExp | undefined): unknown => {
  if (typeof value === "string") return rewriteString(value, map, tokens)
  if (Array.isArray(value)) return value.map((item) => rewriteJSON(item, map, tokens))
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [rewriteString(key, map, tokens), rewriteJSON(item, map, tokens)]),
    )
  return value
}

export const rewriteText = (
  text: string,
  map: ReadonlyMap<string, string>,
  options: { readonly tokens?: boolean } = {},
): string => {
  const tokens = options.tokens === true ? tokenPattern(map) : undefined
  const exact = map.get(text)
  if (exact !== undefined) return exact
  const trimmed = text.trimStart()
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(text)
      const before = JSON.stringify(parsed)
      const after = JSON.stringify(rewriteJSON(parsed, map, tokens))
      return after === before ? text : after
    } catch {}
  }
  return tokens === undefined ? text : rewriteString(text, map, tokens)
}

export const withName = (layers: string, name: string): string => {
  try {
    const parsed: unknown = JSON.parse(layers)
    if (!Array.isArray(parsed)) return layers
    const named = parsed.some(
      (layer) =>
        layer !== null &&
        typeof layer === "object" &&
        typeof (layer as { name?: unknown }).name === "string" &&
        ((layer as { name: string }).name.trim() !== ""),
    )
    return named ? layers : JSON.stringify([...parsed, { name }])
  } catch {
    return layers
  }
}

const TOKENIZED_TABLES: ReadonlySet<string> = new Set(["client_state"])

const skipsTable = (name: string): boolean =>
  name.startsWith("sqlite_") || name.startsWith("tool_catalogue_fts") || name === "migration" || name === "data_migration"

const agentKey = (agentID: string) => createHash("sha256").update(agentID).digest("hex")

export const moveFiles = (input: {
  readonly dataDirectory: string
  readonly scratchRoot: string
  readonly map: ReadonlyMap<string, string>
}): { readonly moved: number; readonly held: string[] } => {
  const held: string[] = []
  let moved = 0
  const missing = (error: unknown) => (error as { readonly code?: unknown } | undefined)?.code === "ENOENT"
  const rename = (from: string, to: string) => {
    try {
      fs.lstatSync(to)
      held.push(from)
      return
    } catch (error) {
      if (!missing(error)) {
        held.push(from)
        return
      }
    }
    try {
      fs.renameSync(from, to)
      moved++
    } catch (error) {
      if (!missing(error)) held.push(from)
    }
  }
  const avatars = path.join(input.dataDirectory, "agent-avatars")
  const entries = (() => {
    try {
      return fs.readdirSync(avatars)
    } catch (error) {
      if (!missing(error)) held.push(avatars)
      return []
    }
  })()
  for (const [from, to] of input.map) {
    if (from.startsWith("ses_")) {
      rename(path.join(input.scratchRoot, from), path.join(input.scratchRoot, to))
      continue
    }
    const oldKey = agentKey(from)
    const newKey = agentKey(to)
    for (const entry of entries)
      if (entry.startsWith(oldKey)) rename(path.join(avatars, entry), path.join(avatars, newKey + entry.slice(oldKey.length)))
  }
  return { moved, held }
}

export const ROWID_BATCH = 2_000
export const BATCH_TARGET_MS = 250
export const BATCH_MIN = 16
export const BATCH_MAX = 200_000

export const nextBatch = (size: number, tookMs: number): number =>
  tookMs > BATCH_TARGET_MS * 2
    ? Math.max(BATCH_MIN, Math.floor(size / 2))
    : tookMs < BATCH_TARGET_MS / 2
      ? Math.min(BATCH_MAX, size * 2)
      : size

export const rewriteStatement = (
  table: string,
  columns: readonly string[],
  map: ReadonlyMap<string, string>,
  rowids: { readonly from: number; readonly to: number },
) => {
  const keys = [...map.keys()]
  const quotedOf = (key: string) => `"${key}"`
  const expressionsOf = (name: string) => {
    const column = sql.identifier(name)
    const exact = sql`${column} IN (${sql.join(
      keys.map((key) => sql`${key}`),
      sql`, `,
    )})`
    const jsonShaped = sql`substr(ltrim(${column}), 1, 1) IN ('{', '[')`
    const quoted = sql.join(
      keys.map((key) => sql`instr(${column}, ${quotedOf(key)}) > 0`),
      sql` OR `,
    )
    const replaced = keys.reduce(
      (expression, key) => sql`replace(${expression}, ${quotedOf(key)}, ${quotedOf(map.get(key)!)})`,
      sql`${column}`,
    )
    const swapped = sql`CASE ${column} ${sql.join(
      keys.map((key) => sql`WHEN ${key} THEN ${map.get(key)!}`),
      sql` `,
    )} END`
    return {
      matches: sql`(${exact} OR (${jsonShaped} AND (${quoted})))`,
      next: sql`${column} = CASE WHEN ${exact} THEN ${swapped} WHEN ${jsonShaped} AND (${quoted}) THEN ${replaced} ELSE ${column} END`,
    }
  }
  const parts = columns.map(expressionsOf)
  return sql`UPDATE ${sql.identifier(table)} SET ${sql.join(
    parts.map((part) => part.next),
    sql`, `,
  )} WHERE rowid BETWEEN ${rowids.from} AND ${rowids.to} AND (${sql.join(
    parts.map((part) => part.matches),
    sql` OR `,
  )})`
}

const tableNames = (db: Database) =>
  db
    .all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'`)
    .pipe(Effect.map((rows) => rows.map((row) => row.name).filter((name) => !skipsTable(name) && name !== "agent_config")))

const textColumns = (db: Database, table: string) =>
  db
    .all<{ name: string; type: string }>(sql`SELECT name, type FROM pragma_table_info(${table})`)
    .pipe(Effect.map((columns) => columns.filter((column) => !/INT|REAL|BLOB|NUM/i.test(column.type)).map((column) => column.name)))

const changed = (db: Database) =>
  db.all<{ changed: number }>(sql`SELECT changes() AS changed`).pipe(Effect.map((rows) => rows[0]?.changed ?? 0))

const rewriteTokenized = (db: Database, table: string, columns: readonly string[], map: ReadonlyMap<string, string>) =>
  db.transaction(
    (tx) =>
      Effect.gen(function* () {
        let rows = 0
        for (const column of columns) {
          const any = sql.join(
            [...map.keys()].map((old) => sql`instr(${sql.identifier(column)}, ${old}) > 0`),
            sql` OR `,
          )
          const found = yield* tx.all<{ rid: number; value: unknown }>(
            sql`SELECT rowid AS rid, ${sql.identifier(column)} AS value FROM ${sql.identifier(table)} WHERE ${any}`,
          )
          for (const row of found) {
            if (typeof row.value !== "string") continue
            const next = rewriteText(row.value, map, { tokens: true })
            if (next === row.value) continue
            yield* tx.run(sql`UPDATE ${sql.identifier(table)} SET ${sql.identifier(column)} = ${next} WHERE rowid = ${row.rid}`)
            rows++
          }
        }
        return rows
      }),
    { behavior: "immediate" },
  )

const rewriteTable = (db: Database, table: string, map: ReadonlyMap<string, string>) =>
  Effect.gen(function* () {
    StartupProgress.beat(`giving agents nameless ids: ${table}`)
    yield* Effect.promise(StartupProgress.yieldToReplies)
    const columns = yield* textColumns(db, table)
    if (columns.length === 0) return 0
    if (TOKENIZED_TABLES.has(table)) return yield* rewriteTokenized(db, table, columns, map)
    const span = (yield* db.all<{ low: number | null; high: number | null }>(
      sql`SELECT min(rowid) AS low, max(rowid) AS high FROM ${sql.identifier(table)}`,
    ))[0]
    if (span?.low === null || span?.low === undefined || span.high === null) return 0
    let rows = 0
    let size = ROWID_BATCH
    let told = 0
    for (let from = span.low; from <= span.high; ) {
      const to = Math.min(span.high, from + size - 1)
      const began = performance.now()
      rows += yield* db.transaction(
        (tx) =>
          Effect.gen(function* () {
            yield* tx.run(rewriteStatement(table, columns, map, { from, to }))
            return yield* changed(tx)
          }),
        { behavior: "immediate" },
      )
      size = nextBatch(size, performance.now() - began)
      from = to + 1
      yield* Effect.promise(StartupProgress.yieldToReplies)
      if (Date.now() - told >= 1_000) {
        told = Date.now()
        StartupProgress.beat(
          `giving agents nameless ids: ${table} ${Math.min(100, Math.round((100 * (from - span.low)) / (span.high - span.low + 1)))}%`,
        )
      }
    }
    return rows
  })

const staleReferences = (db: Database, map: ReadonlyMap<string, string>) =>
  Effect.gen(function* () {
    const stale: string[] = []
    const olds = sql.join(
      [...map.keys()].map((key) => sql`${key}`),
      sql`, `,
    )
    for (const table of yield* tableNames(db)) {
      const keys = yield* db.all<{ from: string }>(sql`SELECT "from" FROM pragma_foreign_key_list(${table})`)
      for (const key of keys) {
        yield* Effect.promise(StartupProgress.yieldToReplies)
        const left = yield* db.all<{ count: number }>(
          sql`SELECT count(*) AS count FROM ${sql.identifier(table)} WHERE ${sql.identifier(key.from)} IN (${olds})`,
        )
        if ((left[0]?.count ?? 0) > 0) stale.push(`${table}.${key.from}`)
      }
    }
    return stale.map((table) => ({ table }))
  })

export const apply = (
  db: Database,
  input: { readonly dataDirectory: () => string; readonly scratchRoot: () => string },
) =>
  Effect.gen(function* () {
    const done = yield* db.all<{ name: string }>(sql`SELECT name FROM data_migration WHERE name = ${MARKER}`)
    if (done.length > 0) return
    const agents = yield* db.all<{ name: string; layers: string }>(sql`SELECT name, layers FROM agent_config`)
    const map = renames(agents.map((agent) => agent.name))
    if (map.size === 0) {
      yield* db.run(sql`INSERT INTO data_migration (name, time_completed) VALUES (${MARKER}, ${Date.now()}) ON CONFLICT (name) DO NOTHING`)
      return
    }
    yield* db.run(sql`PRAGMA foreign_keys = OFF`)
    const rows = yield* Effect.gen(function* () {
      let rows = 0
      for (const table of yield* tableNames(db)) rows += yield* rewriteTable(db, table, map)
      StartupProgress.beat("giving agents nameless ids: officers")
      yield* Effect.promise(StartupProgress.yieldToReplies)
      const files = moveFiles({ dataDirectory: input.dataDirectory(), scratchRoot: input.scratchRoot(), map })
      rows += yield* db.transaction(
        (tx) =>
          Effect.gen(function* () {
            for (const agent of agents) {
              if (!map.has(agent.name)) continue
              const layers = withName(agent.layers, OfficerName.display(agent.name))
              if (layers !== agent.layers)
                yield* tx.run(sql`UPDATE agent_config SET layers = ${layers} WHERE name = ${agent.name}`)
            }
            const columns = yield* textColumns(tx, "agent_config")
            const span = (yield* tx.all<{ high: number | null }>(sql`SELECT max(rowid) AS high FROM agent_config`))[0]
            yield* tx.run(rewriteStatement("agent_config", columns, map, { from: 0, to: span?.high ?? 0 }))
            const officers = yield* changed(tx)
            yield* tx.run(sql`INSERT INTO data_migration (name, time_completed) VALUES (${MARKER}, ${Date.now()}) ON CONFLICT (name) DO NOTHING`)
            return officers
          }),
        { behavior: "immediate" },
      )
      StartupProgress.beat("giving agents nameless ids: checking references")
      const dangling = yield* staleReferences(db, map)
      yield* Log.event("instance.agents.nameless", {
        "instance.agents.renamed": [...map.entries()]
          .filter(([from]) => !from.startsWith("ses_"))
          .map(([from, to]) => `${from}->${to}`),
        "instance.agents.rows": rows,
        "instance.agents.files": files.moved,
        "instance.agents.held": [...files.held, ...dangling.map((row) => `dangling:${row.table}`)],
      })
      return rows
    }).pipe(Effect.ensuring(db.run(sql`PRAGMA foreign_keys = ON`).pipe(Effect.ignore)))
    return rows
  })
