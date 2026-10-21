import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261013120000_provider_ids_are_endpoint_hosts",
  up(tx) {
    return Effect.gen(function* () {
      const rows = yield* tx.all<{ id: string; layers: string }>(sql`SELECT id, layers FROM catalog_provider`)
      const renames: Array<{ from: string; to: string }> = []
      for (const row of rows) {
        let url: string | undefined
        try {
          url = (JSON.parse(row.layers) as ReadonlyArray<{ api?: { url?: string } }>)[0]?.api?.url
        } catch {
          continue
        }
        if (url === undefined) continue
        let host: string
        try {
          host = new URL(url).host
        } catch {
          continue
        }
        if (host === "" || host === row.id) continue
        renames.push({ from: row.id, to: host })
      }
      if (renames.length === 0) return

      const present = new Set(rows.map((row) => row.id))
      for (const { from, to } of renames) {
        if (present.has(to)) {
          const existing = yield* tx.all<{ layers: string }>(sql`SELECT layers FROM catalog_provider WHERE id = ${to}`)
          const legacy = yield* tx.all<{ layers: string }>(sql`SELECT layers FROM catalog_provider WHERE id = ${from}`)
          if (existing.length > 0 && legacy.length > 0) {
            const merged = mergeLayers(existing[0]!.layers, legacy[0]!.layers)
            yield* tx.run(sql`UPDATE catalog_provider SET layers = ${merged} WHERE id = ${to}`)
          }
          yield* tx.run(sql`DELETE FROM catalog_provider WHERE id = ${from}`)
        } else {
          yield* tx.run(sql`UPDATE catalog_provider SET id = ${to} WHERE id = ${from}`)
          present.add(to)
        }
        present.delete(from)
      }

      const columns: ReadonlyArray<{ table: string; column: string }> = [
        { table: "agent_config", column: "layers" },
        { table: "catalog_setting", column: "value" },
        { table: "runtime_setting", column: "value" },
        { table: "session", column: "model" },
        { table: "session", column: "device" },
        { table: "session", column: "provider_recovery" },
        { table: "session_execution", column: "provider_recovery" },
      ]
      for (const { from, to } of renames) {
        for (const { table, column } of columns) {
          yield* tx.run(sql`
            UPDATE ${sql.identifier(table)}
            SET ${sql.identifier(column)} = replace(${sql.identifier(column)}, ${from}, ${to})
            WHERE ${sql.identifier(column)} LIKE ${`%${from}%`}
          `)
        }
      }
    })
  },
} satisfies DatabaseMigration.Migration

const mergeLayers = (hostLayers: string, legacyLayers: string): string => {
  type Layer = { api?: unknown; models?: Record<string, unknown> }
  const host = JSON.parse(hostLayers) as Layer[]
  const legacy = JSON.parse(legacyLayers) as Layer[]
  const first = host[0] ?? {}
  const models: Record<string, unknown> = { ...(legacy[0]?.models ?? {}) }
  for (const [id, entry] of Object.entries(first.models ?? {})) models[id] = entry
  host[0] = { ...first, models }
  return JSON.stringify(host)
}
