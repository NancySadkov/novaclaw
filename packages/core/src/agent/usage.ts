export * as AgentUsage from "./usage"

import { and, desc, eq, gte, inArray, sql } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"

type Db = Database.Interface["db"]
import { AgentTokenMinuteTable } from "./usage.sql"


export const minuteOf = (instant: number): number => Math.floor(instant / 60_000)

export const generatedOf = (tokens: { readonly output?: number; readonly reasoning?: number }): number =>
  (tokens.output ?? 0) + (tokens.reasoning ?? 0)

export const record = (db: Db, input: { readonly agent: string; readonly generated: number; readonly at: number }) =>
  Effect.suspend(() => {
    if (input.generated <= 0 || input.agent === "") return Effect.void
    const minute = minuteOf(input.at)
    return db
      .insert(AgentTokenMinuteTable)
      .values({ agent: input.agent, minute, generated: input.generated })
      .onConflictDoUpdate({
        target: [AgentTokenMinuteTable.agent, AgentTokenMinuteTable.minute],
        set: { generated: sql`${AgentTokenMinuteTable.generated} + ${input.generated}` },
      })
      .run()
      .pipe(Effect.orDie)
  })

export interface Minute {
  readonly minute: number
  readonly generated: number
}

export const since = (db: Db, input: { readonly agent: string; readonly minute: number }) =>
  db
    .select({ minute: AgentTokenMinuteTable.minute, generated: AgentTokenMinuteTable.generated })
    .from(AgentTokenMinuteTable)
    .where(and(eq(AgentTokenMinuteTable.agent, input.agent), gte(AgentTokenMinuteTable.minute, input.minute)))
    .orderBy(desc(AgentTokenMinuteTable.minute))
    .all()
    .pipe(Effect.orDie)

export const sinceMany = (db: Db, input: { readonly agents: readonly string[]; readonly minute: number }) => {
  const agents = [...new Set(input.agents)].filter((agent) => agent.length > 0)
  if (agents.length === 0) return Effect.succeed({} as Record<string, readonly Minute[]>)
  return db
    .select({
      agent: AgentTokenMinuteTable.agent,
      minute: AgentTokenMinuteTable.minute,
      generated: AgentTokenMinuteTable.generated,
    })
    .from(AgentTokenMinuteTable)
    .where(and(inArray(AgentTokenMinuteTable.agent, agents), gte(AgentTokenMinuteTable.minute, input.minute)))
    .orderBy(desc(AgentTokenMinuteTable.minute))
    .all()
    .pipe(
      Effect.orDie,
      Effect.map((rows) => {
        const result: Record<string, Minute[]> = Object.fromEntries(agents.map((agent) => [agent, []]))
        for (const row of rows) result[row.agent]?.push({ minute: row.minute, generated: row.generated })
        return result
      }),
    )
}

export const forget = (db: Db, agent: string) =>
  db.delete(AgentTokenMinuteTable).where(eq(AgentTokenMinuteTable.agent, agent)).run().pipe(Effect.orDie)
