export * as CommunityObservation from "./observation"

import { desc, inArray } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { CommunityMessageTable } from "./channel.sql"
import { CommunityContactTable, CommunityObservationTable, CommunityPeerTable, CommunitySuccessionTable } from "./sql"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { Identifier } from "../id/id"


export interface Observation {
  readonly id: string
  readonly subject: string
  readonly at: number
  readonly context: string
  readonly outcome: string
  readonly note?: string
  readonly about?: string
}

export const Outcome = {
  ANSWERED: "answered",
  REFUSED: "refused",
  NO_ANSWER: "no-answer",
  UNSIGNED: "unsigned-answer",
  MISATTRIBUTED: "answered-by-another",
} as const

export const SILENCE: ReadonlySet<string> = new Set([Outcome.REFUSED, Outcome.NO_ANSWER])

export interface Input {
  readonly subject: string
  readonly at: number
  readonly context: string
  readonly outcome: string
  readonly note?: string
  readonly about?: string
}

export interface Interface {
  readonly record: (input: Input) => Effect.Effect<string | undefined>
  readonly recordFirstHand: (input: Input) => Effect.Effect<string>
  readonly has: (networkID: string) => Effect.Effect<boolean>
  readonly about: (networkID: string) => Effect.Effect<ReadonlyArray<Observation>>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunityObservation") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service

    const chain = Effect.fn("CommunityObservation.chain")(function* (networkID: string) {
      const forward = new Map<string, string>()
      const statements = yield* db
        .select({
          predecessor: CommunitySuccessionTable.network_id,
          successor: CommunitySuccessionTable.successor_id,
        })
        .from(CommunitySuccessionTable)
        .all()
        .pipe(Effect.orDie)
      for (const row of statements) forward.set(row.predecessor, row.successor)

      const contacts = yield* db
        .select({
          predecessor: CommunityContactTable.network_id,
          successor: CommunityContactTable.successor_id,
        })
        .from(CommunityContactTable)
        .all()
        .pipe(Effect.orDie)
      for (const row of contacts) if (row.successor !== null) forward.set(row.predecessor, row.successor)

      const backward = new Map<string, string>()
      for (const [predecessor, successor] of forward) backward.set(successor, predecessor)

      const keys = new Set([networkID])
      for (const edges of [forward, backward]) {
        let current = networkID
        for (;;) {
          const next = edges.get(current)
          if (next === undefined || keys.has(next)) break
          keys.add(next)
          current = next
        }
      }
      return [...keys]
    })

    const insert = (input: Input) =>
      Effect.gen(function* () {
        const id = Identifier.ascending("observation")
        yield* db
          .insert(CommunityObservationTable)
          .values({
            id,
            subject: input.subject,
            observed_at: input.at,
            context: input.context,
            outcome: input.outcome,
            ...(input.note === undefined ? {} : { note: input.note }),
            ...(input.about === undefined ? {} : { about: input.about }),
          })
          .run()
          .pipe(Effect.orDie)
        return id
      })

    return Service.of({

      record: Effect.fn("CommunityObservation.record")(function* (input: Input) {
        const keys = yield* chain(input.subject)
        const met =
          (yield* db.select({ key: CommunityContactTable.network_id }).from(CommunityContactTable)
            .where(inArray(CommunityContactTable.network_id, keys)).limit(1).all().pipe(Effect.orDie)).length > 0 ||
          (yield* db.select({ key: CommunityPeerTable.network_id }).from(CommunityPeerTable)
            .where(inArray(CommunityPeerTable.network_id, keys)).limit(1).all().pipe(Effect.orDie)).length > 0 ||
          (yield* db.select({ key: CommunityMessageTable.author }).from(CommunityMessageTable)
            .where(inArray(CommunityMessageTable.author, keys)).limit(1).all().pipe(Effect.orDie)).length > 0
        if (!met) return undefined

        return yield* insert(input)
      }),

      recordFirstHand: Effect.fn("CommunityObservation.recordFirstHand")(function* (input: Input) {
        return yield* insert(input)
      }),

      has: Effect.fn("CommunityObservation.has")(function* (networkID: string) {
        const keys = yield* chain(networkID)
        const row = yield* db
          .select({ id: CommunityObservationTable.id })
          .from(CommunityObservationTable)
          .where(inArray(CommunityObservationTable.subject, keys))
          .limit(1)
          .get()
          .pipe(Effect.orDie)
        return row !== undefined
      }),

      about: Effect.fn("CommunityObservation.about")(function* (networkID: string) {
        const keys = yield* chain(networkID)
        const rows = yield* db
          .select()
          .from(CommunityObservationTable)
          .where(inArray(CommunityObservationTable.subject, keys))
          .orderBy(desc(CommunityObservationTable.observed_at))
          .all()
          .pipe(Effect.orDie)
        return rows.map(
          (row): Observation => ({
            id: row.id,
            subject: row.subject,
            at: row.observed_at,
            context: row.context,
            outcome: row.outcome,
            ...(row.note === null ? {} : { note: row.note }),
            ...(row.about === null ? {} : { about: row.about }),
          }),
        )
      }),
    })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
