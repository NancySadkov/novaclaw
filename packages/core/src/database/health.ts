export * as DatabaseHealth from "./health"

import { Effect } from "effect"
import { sql } from "drizzle-orm"


export interface Executor {
  readonly run: (sql: string) => Effect.Effect<unknown, unknown>
  readonly rows: (sql: string) => Effect.Effect<ReadonlyArray<Record<string, unknown>>, unknown>
}

export type Status = "ok" | "damaged" | "unknown"

export interface Report {
  readonly status: Status
  readonly detail?: string
}

export const check = (executor: Executor): Effect.Effect<Report> =>
  executor.rows("PRAGMA quick_check").pipe(
    Effect.map((rows): Report => {
      const first = rows[0] === undefined ? undefined : Object.values(rows[0])[0]
      const answer = typeof first === "string" ? first : undefined
      if (answer === undefined) return { status: "unknown", detail: "quick_check returned no rows" }
      if (answer.toLowerCase() === "ok") return { status: "ok" }
      return { status: "damaged", detail: answer }
    }),
    Effect.catchCause((cause) =>
      Effect.succeed({ status: "unknown" as const, detail: `quick_check could not run: ${String(cause).slice(0, 200)}` }),
    ),
  )

export const REPAIRS: readonly string[] = ["PRAGMA wal_checkpoint(TRUNCATE)", "PRAGMA optimize", "REINDEX"]

export interface Healed {
  readonly status: Status
  readonly detail?: string
  readonly attempted: ReadonlyArray<{ readonly sql: string; readonly ok: boolean; readonly error?: string }>
  readonly repaired: boolean
}

export const heal = (executor: Executor): Effect.Effect<Healed> =>
  Effect.gen(function* () {
    const before = yield* check(executor)
    if (before.status === "ok") return { status: "ok" as const, attempted: [], repaired: false }
    const attempted: { sql: string; ok: boolean; error?: string }[] = []
    for (const sql of REPAIRS) {
      const failure = yield* executor.run(sql).pipe(
        Effect.as(undefined),
        Effect.catchCause((cause) => Effect.succeed(String(cause).slice(0, 200))),
      )
      attempted.push(failure === undefined ? { sql, ok: true } : { sql, ok: false, error: failure })
    }
    const after = yield* check(executor)
    return {
      status: after.status,
      ...(after.detail === undefined ? {} : { detail: after.detail }),
      attempted,
      repaired: before.status === "damaged" && after.status === "ok",
    }
  })

export const executorOf = (db: {
  readonly run: (query: string) => Effect.Effect<unknown, unknown>
  readonly all: <T>(query: ReturnType<typeof sql>) => Effect.Effect<ReadonlyArray<T>, unknown>
}): Executor => ({
  run: (statement) => db.run(statement),
  rows: (statement) => db.all<Record<string, unknown>>(sql.raw(statement)),
})
