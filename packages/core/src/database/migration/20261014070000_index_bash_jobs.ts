import { sql } from "drizzle-orm"
import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261014070000_index_bash_jobs",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(sql`CREATE INDEX IF NOT EXISTS bash_job_status_idx ON bash_job (status)`)
      yield* tx.run(sql`CREATE INDEX IF NOT EXISTS bash_job_time_started_idx ON bash_job (time_started)`)
    })
  },
} satisfies DatabaseMigration.Migration
