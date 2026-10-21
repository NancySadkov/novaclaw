export * as SessionQualityCheck from "./quality-check"

import { createHash } from "node:crypto"
import { and, desc, eq, gte } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { SessionQualityCheckTable } from "./quality-check.sql"


export type Outcome = "passed" | "failed" | "refused" | "errored"

export interface Record {
  readonly sessionID: string
  readonly label: string
  readonly command: string
  readonly outcome: Outcome
  readonly exitCode?: number
  readonly timedOut?: boolean
  readonly durationMs?: number
  readonly at: number
}

const id = (input: Record) =>
  "qc_" +
  createHash("sha256")
    .update(`${input.sessionID}\n${input.label}\n${input.command}\n${input.at}`)
    .digest("hex")
    .slice(0, 24)

export const record = (db: Database.Interface["db"], input: Record) =>
  Effect.gen(function* () {
    yield* db
      .insert(SessionQualityCheckTable)
      .values({
        id: id(input),
        session_id: input.sessionID,
        label: input.label,
        command: input.command,
        outcome: input.outcome,
        exit_code: input.exitCode ?? null,
        timed_out: input.timedOut ?? false,
        duration_ms: input.durationMs ?? null,
        time_created: input.at,
      })
      .onConflictDoNothing()
  })

export const forSession = (db: Database.Interface["db"], sessionID: string, since?: number) =>
  Effect.gen(function* () {
    const where =
      since === undefined
        ? eq(SessionQualityCheckTable.session_id, sessionID)
        : and(eq(SessionQualityCheckTable.session_id, sessionID), gte(SessionQualityCheckTable.time_created, since))
    return yield* db
      .select()
      .from(SessionQualityCheckTable)
      .where(where)
      .orderBy(desc(SessionQualityCheckTable.time_created))
  })
