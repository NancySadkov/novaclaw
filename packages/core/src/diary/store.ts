import { and, asc, desc, eq, gte, lte } from "drizzle-orm"
import { Effect } from "effect"
import type { Database } from "../database/database"
import { AgentDiaryEarlierTable, AgentDiaryTable } from "./diary.sql"
import { CORRECTION_CHARS, FORMAT, corrected, dayAt, dayOf, entryOf, linesIn, sameFact, searched, startOf } from "./words"

type Db = Database.Interface["db"]

export interface Page {
  readonly day: string
  readonly text: string
  readonly created: number
  readonly updated: number
}

export type Laid =
  | { readonly kind: "laid"; readonly day: string; readonly text: string }
  | { readonly kind: "repeat"; readonly day: string; readonly text: string }

export type Corrected =
  | { readonly kind: "corrected"; readonly day: string; readonly stamp: string; readonly text: string }
  | { readonly kind: "unfound"; readonly day: string; readonly stamps: readonly string[] }
  | { readonly kind: "ambiguous"; readonly day: string; readonly stamp: string }
  | { readonly kind: "over"; readonly day: string; readonly text: string; readonly adding: string; readonly length: number }

export interface Earlier {
  readonly day: string
  readonly text: string
  readonly kind: "rewritten" | "corrected"
  readonly replaced: number
}

export const EARLIER_SHOWN = {
  rewritten: "Before this page was rewritten shorter, it read:",
  corrected: "Before a line on this page was corrected, it read:",
} as const

export interface Range {
  readonly from?: string
  readonly to?: string
}

export interface Exported {
  readonly format: string
  readonly pages: readonly { readonly day: string; readonly text: string }[]
}

export interface Imported {
  readonly imported: number
  readonly skipped: number
}

export interface Store {
  readonly page: (agent: string, day: string) => Effect.Effect<Page | undefined>
  readonly lay: (agent: string, text: string, at: number) => Effect.Effect<Laid>
  readonly correct: (agent: string, day: string, time: string, text: string, at: number) => Effect.Effect<Corrected>
  readonly search: (
    agent: string,
    pattern: RegExp,
    limit: number,
    around: number,
    words?: readonly RegExp[],
  ) => Effect.Effect<readonly Page[]>
  readonly list: (agent: string, range?: Range) => Effect.Effect<readonly Page[]>
  readonly earlier: (agent: string, day?: string) => Effect.Effect<readonly Earlier[]>
  readonly count: (agent: string) => Effect.Effect<number>
  readonly replace: (agent: string, file: Exported, at: number) => Effect.Effect<Imported>
  readonly clear: (agent: string) => Effect.Effect<number>
}

const columns = {
  day: AgentDiaryTable.day,
  text: AgentDiaryTable.text,
  created: AgentDiaryTable.created,
  updated: AgentDiaryTable.updated,
}

export const exported = (pages: readonly Page[]): Exported => ({
  format: FORMAT,
  pages: pages.map((page) => ({ day: page.day, text: page.text })),
})

export const store = (db: Db): Store => {
  const row = (agent: string, day: string) =>
    db
      .select(columns)
      .from(AgentDiaryTable)
      .where(and(eq(AgentDiaryTable.agent, agent), eq(AgentDiaryTable.day, day)))
      .get()

  const write = (agent: string, day: string, text: string, at: number, existed: boolean) =>
    existed
      ? db
          .update(AgentDiaryTable)
          .set({ text, updated: at })
          .where(and(eq(AgentDiaryTable.agent, agent), eq(AgentDiaryTable.day, day)))
          .run()
      : db.insert(AgentDiaryTable).values({ agent, day, text, created: at, updated: at }).run()

  const keep = (agent: string, day: string, text: string, kind: Earlier["kind"], at: number) =>
    db.insert(AgentDiaryEarlierTable).values({ agent, day, text, kind, replaced: at }).run()

  const earlier = (agent: string, day?: string) =>
    db
      .select({ day: AgentDiaryEarlierTable.day, text: AgentDiaryEarlierTable.text, kind: AgentDiaryEarlierTable.kind, replaced: AgentDiaryEarlierTable.replaced })
      .from(AgentDiaryEarlierTable)
      .where(and(eq(AgentDiaryEarlierTable.agent, agent), ...(day === undefined ? [] : [eq(AgentDiaryEarlierTable.day, day)])))
      .orderBy(asc(AgentDiaryEarlierTable.day), desc(AgentDiaryEarlierTable.replaced))
      .all()
      .pipe(
        Effect.map((rows) => rows.map((found): Earlier => ({ ...found, kind: found.kind === "corrected" ? "corrected" : "rewritten" }))),
        Effect.orDie,
      )

  const list = (agent: string, range: Range = {}) =>
    db
      .select(columns)
      .from(AgentDiaryTable)
      .where(
        and(
          eq(AgentDiaryTable.agent, agent),
          ...(range.from === undefined ? [] : [gte(AgentDiaryTable.day, range.from)]),
          ...(range.to === undefined ? [] : [lte(AgentDiaryTable.day, range.to)]),
        ),
      )
      .orderBy(asc(AgentDiaryTable.day))
      .all()
      .pipe(Effect.orDie)

  return {
    page: (agent, day) =>
      row(agent, day).pipe(
        Effect.map((held) =>
          held === undefined ? undefined : { day: held.day, text: held.text, created: held.created, updated: held.updated },
        ),
        Effect.orDie,
      ),

    lay: (agent, written, at) =>
      Effect.gen(function* () {
        const day = dayAt(at)
        const held = yield* row(agent, day)
        const said = written.replace(/\s+/g, " ").trim()
        if (held !== undefined && linesIn(held.text).some((kept) => sameFact(kept, said)))
          return { kind: "repeat", day, text: held.text } satisfies Laid
        const line = entryOf(at, said)
        const next = held === undefined ? line : `${held.text} ${line}`
        yield* write(agent, day, next, at, held !== undefined)
        return { kind: "laid", day, text: next } satisfies Laid
      }).pipe(Effect.orDie),

    correct: (agent, day, time, written, at) =>
      Effect.gen(function* () {
        const held = yield* row(agent, day)
        const outcome = corrected(held?.text ?? "", time, written, at)
        if (outcome.kind === "unfound") return { kind: "unfound", day, stamps: outcome.stamps } satisfies Corrected
        if (outcome.kind === "ambiguous") return { kind: "ambiguous", day, stamp: outcome.stamp } satisfies Corrected
        if (outcome.entry.length > CORRECTION_CHARS)
          return { kind: "over", day, text: held!.text, adding: outcome.entry, length: outcome.entry.length } satisfies Corrected
        yield* write(agent, day, outcome.text, at, true)
        return { kind: "corrected", day, stamp: outcome.stamp, text: outcome.text } satisfies Corrected
      }).pipe(Effect.orDie),

    search: (agent, pattern, limit, around, words = []) =>
      Effect.all([list(agent), earlier(agent)]).pipe(
        Effect.map(([current, before]) => {
          const shown = new Set(current.filter((page) => pattern.test(`${page.day} ${page.text}`)).map((page) => page.day))
          const underneath = before
            .filter((found) => !shown.has(found.day))
            .map((found): Page => ({ day: found.day, text: `${EARLIER_SHOWN[found.kind]} ${found.text}`, created: found.replaced, updated: found.replaced }))
          return [...current, ...underneath]
        }),
        Effect.map((pages) => searched(pages, pattern, words, around, limit)),
      ),

    list,

    earlier,

    count: (agent) => list(agent).pipe(Effect.map((pages) => pages.length)),

    replace: (agent, file, at) =>
      db
        .transaction((tx) =>
          Effect.gen(function* () {
            yield* tx.delete(AgentDiaryTable).where(eq(AgentDiaryTable.agent, agent)).run()
            yield* tx.delete(AgentDiaryEarlierTable).where(eq(AgentDiaryEarlierTable.agent, agent)).run()
            const seen = new Set<string>()
            let imported = 0
            let skipped = 0
            for (const written of file.pages) {
              const day = dayOf(written.day)
              const text = written.text.replace(/\s+/g, " ").trim()
              if (day === undefined || text === "" || seen.has(day)) {
                skipped++
                continue
              }
              seen.add(day)
              const stamp = Math.min(at, startOf(day) + 12 * 3_600_000)
              yield* tx.insert(AgentDiaryTable).values({ agent, day, text, created: stamp, updated: stamp }).run()
              imported++
            }
            return { imported, skipped }
          }),
        )
        .pipe(Effect.orDie),

    clear: (agent) =>
      db
        .delete(AgentDiaryEarlierTable)
        .where(eq(AgentDiaryEarlierTable.agent, agent))
        .run()
        .pipe(
          Effect.andThen(db.delete(AgentDiaryTable).where(eq(AgentDiaryTable.agent, agent)).returning({ day: AgentDiaryTable.day }).all()),
          Effect.map((erased) => erased.length),
          Effect.orDie,
        ),
  }
}
