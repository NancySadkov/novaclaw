import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

const SERIALIZED_OUTAGE_NOTICE =
  /(?:\n\n)?\[Synthetic context\]: This turn ran on `[^`\n]*`\. Your assigned model `[^`\n]*` (?:could not be reached[\s\S]*?will return to it when it answers\.|is switched off under Settings → Models[\s\S]*?no one else may\.)/g

export const stripSerializedOutageNotices = (text: string): string => text.replace(SERIALIZED_OUTAGE_NOTICE, "")

const MARKER = "%[Synthetic context]: This turn ran on%"

export default {
  id: "20261020130000_outage_notices_leave_compaction_tails",
  up(tx) {
    return Effect.gen(function* () {
      const compactions = yield* tx.all<{ id: string; summary: string; recent: string }>(
        sql`SELECT id, summary, recent FROM session_compaction WHERE summary LIKE ${MARKER} OR recent LIKE ${MARKER}`,
      )
      for (const row of compactions) {
        const summary = stripSerializedOutageNotices(row.summary)
        const recent = stripSerializedOutageNotices(row.recent)
        if (summary === row.summary && recent === row.recent) continue
        yield* tx.run(sql`UPDATE session_compaction SET summary = ${summary}, recent = ${recent} WHERE id = ${row.id}`)
      }
      const messages = yield* tx.all<{ id: string; data: string }>(
        sql`SELECT id, data FROM session_message WHERE type = 'compaction' AND data LIKE ${MARKER}`,
      )
      for (const row of messages) {
        let data: Record<string, unknown>
        try {
          data = JSON.parse(row.data) as Record<string, unknown>
        } catch {
          continue
        }
        const next = { ...data }
        for (const key of ["summary", "recent"] as const)
          if (typeof next[key] === "string") next[key] = stripSerializedOutageNotices(next[key] as string)
        const encoded = JSON.stringify(next)
        if (encoded === JSON.stringify(data)) continue
        yield* tx.run(sql`UPDATE session_message SET data = ${encoded} WHERE id = ${row.id}`)
      }
    })
  },
} satisfies DatabaseMigration.Migration
