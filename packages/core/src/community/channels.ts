export * as CommunityChannels from "./channels"

import { createHash } from "node:crypto"
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm"
import { Context, Effect, Layer } from "effect"
import { CommunityContacts } from "./contacts"
import { CommunityMessage } from "./message"
import { CommunityTopic } from "./topic"
import { CommunityWork } from "./work"
import { CommunityChannelTable, CommunityFilterTable, CommunityMessageTable } from "./channel.sql"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"


export const DEFAULT_CHANNEL = "#NovaClaw"

export const RETAIN_PER_CHANNEL = 5_000

export const MAX_BODY_BYTES = 8 * 1024

export const MAX_CHANNEL_BYTES = 256

export const isPlainChannelName = (channel: string): boolean =>
  // eslint-disable-next-line no-control-regex
  !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(channel)

export interface Stored extends CommunityMessage.Proven {
  readonly id: string
  readonly receivedAt: number
}

export type Rejection =
  | "stale"
  | "unverified"
  | "unproven"
  | "wrong-channel"
  | "blocked"
  | "duplicate"
  | "not-subscribed"
  | "too-large"

export interface Interface {
  readonly join: (channel: string) => Effect.Effect<void>
  readonly leave: (channel: string) => Effect.Effect<boolean>
  readonly channels: () => Effect.Effect<
    ReadonlyArray<{ readonly name: string; readonly muted: boolean; readonly listed: boolean }>
  >
  readonly setListed: (channel: string, listed: boolean) => Effect.Effect<boolean>
  readonly listed: () => Effect.Effect<ReadonlyArray<string>>
  readonly setMuted: (channel: string, muted: boolean) => Effect.Effect<boolean>
  readonly record: (
    channel: string,
    message: CommunityMessage.Proven,
  ) => Effect.Effect<{ readonly stored: Stored } | { readonly rejected: Rejection }>
  readonly deliver: (
    topic: string,
    message: CommunityMessage.Proven,
  ) => Effect.Effect<{ readonly stored: Stored } | { readonly rejected: Rejection | "unknown-topic" }>
  readonly archived: () => Effect.Effect<ReadonlyArray<{ readonly name: string; readonly messages: number }>>
  readonly ids: (channel: string) => Effect.Effect<ReadonlyArray<string>>
  readonly byIDs: (channel: string, ids: readonly string[]) => Effect.Effect<ReadonlyArray<Stored>>
  readonly filters: () => Effect.Effect<ReadonlyArray<string>>
  readonly filter: (pattern: string) => Effect.Effect<boolean>
  readonly unfilter: (pattern: string) => Effect.Effect<boolean>
  readonly history: (
    channel: string,
    limit?: number,
  ) => Effect.Effect<ReadonlyArray<Stored>>
  readonly historyFiltered: (
    channel: string,
    limit?: number,
  ) => Effect.Effect<{
    readonly messages: ReadonlyArray<Stored>
    readonly hidden: number
    readonly held: number
  }>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/CommunityChannels") {}

export const messageID = (message: CommunityMessage.Signed): string =>
  createHash("sha256").update(CommunityMessage.canonicalBytes(message)).digest("hex")

export const PRUNE_SLACK = 500

export const prune = Effect.fn("CommunityChannels.prune")(function* (
  db: Database.Interface["db"],
  channel: string,
  keep: number,
) {
  const held = yield* db
    .$count(CommunityMessageTable, eq(CommunityMessageTable.channel, channel))
    .pipe(Effect.orDie)
  if (held <= keep + PRUNE_SLACK) return
  yield* pruneNow(db, channel, keep)
})

const pruneNow = (db: Database.Interface["db"], channel: string, keep: number) =>
  db
    .delete(CommunityMessageTable)
    .where(
      and(
        eq(CommunityMessageTable.channel, channel),
        sql`${CommunityMessageTable.id} NOT IN (
          SELECT id FROM ${CommunityMessageTable}
          WHERE channel = ${channel}
          ORDER BY received_at DESC, rowid DESC
          LIMIT ${keep}
        )`,
      ),
    )
    .run()
    .pipe(Effect.orDie)

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const contacts = yield* CommunityContacts.Service

    const rowStored = (row: typeof CommunityMessageTable.$inferSelect): Stored => ({
      id: row.id,
      channel: row.channel,
      author: row.author,
      at: row.claimed_at,
      body: row.body,
      signature: row.signature,
      nonce: row.nonce,
      receivedAt: row.received_at,
    })

    const spellingsOf = (channel: string) =>
      Effect.gen(function* () {
        const rows = yield* db
          .selectDistinct({ name: CommunityMessageTable.channel })
          .from(CommunityMessageTable)
          .all()
          .pipe(Effect.orDie)
        const target = CommunityTopic.canonical(channel)
        const found = rows.map((row) => row.name).filter((name) => CommunityTopic.canonical(name) === target)
        return found.length === 0 ? [channel] : found
      })

    const joinedAs = (channel: string) =>
      Effect.gen(function* () {
        const rows = yield* db.select().from(CommunityChannelTable).all().pipe(Effect.orDie)
        return CommunityTopic.channelFor(
          CommunityTopic.topicOf(channel),
          rows.map((row) => row.name),
        )
      })

    const readable = Effect.fn("CommunityChannels.readable")(function* (channel: string, limit: number) {
      const spellings = yield* spellingsOf(channel)
      const rows = yield* db
        .select()
        .from(CommunityMessageTable)
        .where(inArray(CommunityMessageTable.channel, spellings))
        // ⚠️ By RECEIVED time, never by the author's claim — see the column's note. Sorting by a
        // number the author chooses hands them the top of every reader's view.
        .orderBy(desc(CommunityMessageTable.received_at), desc(sql`rowid`))
        .limit(limit)
        .all()
        .pipe(Effect.orDie)
      const all = rows.map(rowStored)
      const [count] = yield* db
        .select({ held: sql<number>`count(*)` })
        .from(CommunityMessageTable)
        .where(inArray(CommunityMessageTable.channel, spellings))
        .all()
        .pipe(Effect.orDie)
      const held = count?.held ?? all.length
      const patterns = (yield* db.select().from(CommunityFilterTable).all().pipe(Effect.orDie)).map(
        (row) => row.pattern,
      )
      if (patterns.length === 0) return { messages: all as ReadonlyArray<Stored>, hidden: 0, held }
      const messages = all.filter((message) => {
        const body = message.body.toLowerCase()
        return !patterns.some((pattern) => body.includes(pattern))
      })
      return { messages: messages as ReadonlyArray<Stored>, hidden: all.length - messages.length, held }
    })

    const subscribed = (channel: string) =>
      db
        .select()
        .from(CommunityChannelTable)
        .where(eq(CommunityChannelTable.name, channel))
        .get()
        .pipe(Effect.orDie)

    const record = Effect.fn("CommunityChannels.record")(function* (
      channel: string,
      message: CommunityMessage.Proven,
    ) {
        if (Buffer.byteLength(message.channel ?? "", "utf8") > MAX_CHANNEL_BYTES)
          return { rejected: "too-large" as const }
        if (!isPlainChannelName(message.channel ?? "")) return { rejected: "too-large" as const }
        const joined = yield* joinedAs(channel)
        if (joined === undefined) return { rejected: "not-subscribed" as const }
        channel = joined
        if (CommunityTopic.canonical(message.channel) !== CommunityTopic.canonical(channel))
          return { rejected: "wrong-channel" as const }
        if (Buffer.byteLength(message.body, "utf8") > MAX_BODY_BYTES) return { rejected: "too-large" as const }

        if (!CommunityWork.verify(message.signature, message.nonce)) return { rejected: "unproven" as const }

        if (!CommunityMessage.verifyOn(channel, message)) return { rejected: "unverified" as const }

        const contact = yield* contacts.get(message.author)
        if (contact?.blocked === true) return { rejected: "blocked" as const }

        const held = yield* db
          .$count(CommunityMessageTable, eq(CommunityMessageTable.channel, channel))
          .pipe(Effect.orDie)
        if (held >= RETAIN_PER_CHANNEL) {
          const [oldest] = yield* db
            .select({ at: sql<number>`min(${CommunityMessageTable.claimed_at})` })
            .from(CommunityMessageTable)
            .where(eq(CommunityMessageTable.channel, channel))
            .all()
            .pipe(Effect.orDie)
          if (oldest?.at != null && message.at < Number(oldest.at)) return { rejected: "stale" as const }
        }

        const id = messageID(message)
        const receivedAt = Date.now()
        const inserted = yield* db
          .insert(CommunityMessageTable)
          .values({
            id,
            channel,
            author: message.author,
            claimed_at: message.at,
            received_at: receivedAt,
            body: message.body,
            signature: message.signature,
            nonce: message.nonce,
          })
          // The same message arrives from every mesh peer that has it; a duplicate is the normal
          // case, not an error.
          .onConflictDoNothing()
          .returning({ id: CommunityMessageTable.id })
          .all()
          .pipe(Effect.orDie)
        if (inserted.length === 0) return { rejected: "duplicate" as const }

        yield* prune(db, channel, RETAIN_PER_CHANNEL)

        return {
          stored: { ...message, id, receivedAt } satisfies Stored,
        }
    })

    return Service.of({
      join: Effect.fn("CommunityChannels.join")(function* (channel: string) {
        if (!isPlainChannelName(channel)) return
        const joined = yield* db.select().from(CommunityChannelTable).all().pipe(Effect.orDie)
        if (CommunityTopic.channelFor(CommunityTopic.topicOf(channel), joined.map((row) => row.name)) !== undefined)
          return
        yield* db
          .insert(CommunityChannelTable)
          .values({
            name: channel,
            listed: CommunityTopic.canonical(channel) === CommunityTopic.canonical(DEFAULT_CHANNEL),
          })
          .onConflictDoNothing()
          .run()
          .pipe(Effect.orDie)
      }),

      leave: Effect.fn("CommunityChannels.leave")(function* (channel: string) {
        const removed = yield* db
          .delete(CommunityChannelTable)
          .where(eq(CommunityChannelTable.name, (yield* joinedAs(channel)) ?? channel))
          .returning({ name: CommunityChannelTable.name })
          .all()
          .pipe(Effect.orDie)
        return removed.length > 0
      }),

      channels: Effect.fn("CommunityChannels.channels")(function* () {
        const rows = yield* db.select().from(CommunityChannelTable).all().pipe(Effect.orDie)
        return rows.map((row) => ({ name: row.name, muted: row.muted, listed: row.listed }))
      }),

      setListed: Effect.fn("CommunityChannels.setListed")(function* (channel: string, listed: boolean) {
        const updated = yield* db
          .update(CommunityChannelTable)
          .set({ listed })
          .where(eq(CommunityChannelTable.name, (yield* joinedAs(channel)) ?? channel))
          .returning({ name: CommunityChannelTable.name })
          .all()
          .pipe(Effect.orDie)
        return updated.length > 0
      }),

      listed: Effect.fn("CommunityChannels.listed")(function* () {
        const rows = yield* db
          .select()
          .from(CommunityChannelTable)
          .where(eq(CommunityChannelTable.listed, true))
          .all()
          .pipe(Effect.orDie)
        return rows.map((row) => row.name)
      }),

      setMuted: Effect.fn("CommunityChannels.setMuted")(function* (channel: string, muted: boolean) {
        const updated = yield* db
          .update(CommunityChannelTable)
          .set({ muted })
          .where(eq(CommunityChannelTable.name, (yield* joinedAs(channel)) ?? channel))
          .returning({ name: CommunityChannelTable.name })
          .all()
          .pipe(Effect.orDie)
        return updated.length > 0
      }),

      record,
            deliver: Effect.fn("CommunityChannels.deliver")(function* (
        topic: string,
        message: CommunityMessage.Proven,
      ) {
        const rows = yield* db.select().from(CommunityChannelTable).all().pipe(Effect.orDie)
        const channel = CommunityTopic.channelFor(
          topic,
          rows.map((row) => row.name),
        )
        if (channel === undefined) return { rejected: "unknown-topic" as const }
        return yield* record(channel, message)
      }),

      archived: Effect.fn("CommunityChannels.archived")(function* () {
        const counts = yield* db
          .select({
            name: CommunityMessageTable.channel,
            messages: sql<number>`count(*)`,
            latest: sql<number>`max(${CommunityMessageTable.received_at})`,
          })
          .from(CommunityMessageTable)
          .groupBy(CommunityMessageTable.channel)
          .all()
          .pipe(Effect.orDie)
        const joined = (yield* db.select().from(CommunityChannelTable).all().pipe(Effect.orDie)).map(
          (row) => row.name,
        )
        const rooms = new Map<string, { name: string; messages: number; latest: number }>()
        for (const entry of counts) {
          if (CommunityTopic.channelFor(CommunityTopic.topicOf(entry.name), joined) !== undefined) continue
          const key = CommunityTopic.canonical(entry.name)
          const existing = rooms.get(key)
          const latest = Number(entry.latest)
          rooms.set(key, {
            name: existing === undefined || latest > existing.latest ? entry.name : existing.name,
            messages: (existing?.messages ?? 0) + Number(entry.messages),
            latest: Math.max(existing?.latest ?? 0, latest),
          })
        }
        return [...rooms.values()].map(({ name, messages }) => ({ name, messages }))
      }),

      filters: Effect.fn("CommunityChannels.filters")(function* () {
        const rows = yield* db.select().from(CommunityFilterTable).all().pipe(Effect.orDie)
        return rows.map((row) => row.pattern)
      }),

      filter: Effect.fn("CommunityChannels.filter")(function* (pattern: string) {
        const normalised = pattern.trim().toLowerCase()
        if (normalised === "") return false
        const inserted = yield* db
          .insert(CommunityFilterTable)
          .values({ pattern: normalised })
          .onConflictDoNothing()
          .returning({ pattern: CommunityFilterTable.pattern })
          .all()
          .pipe(Effect.orDie)
        return inserted.length > 0
      }),

      unfilter: Effect.fn("CommunityChannels.unfilter")(function* (pattern: string) {
        const removed = yield* db
          .delete(CommunityFilterTable)
          .where(eq(CommunityFilterTable.pattern, pattern.trim().toLowerCase()))
          .returning({ pattern: CommunityFilterTable.pattern })
          .all()
          .pipe(Effect.orDie)
        return removed.length > 0
      }),

      historyFiltered: Effect.fn("CommunityChannels.historyFiltered")(function* (channel: string, limit = 200) {
        return yield* readable(channel, limit)
      }),

      ids: Effect.fn("CommunityChannels.ids")(function* (channel: string) {
        const rows = yield* db
          .select({ id: CommunityMessageTable.id })
          .from(CommunityMessageTable)
          .where(inArray(CommunityMessageTable.channel, yield* spellingsOf(channel)))
          .all()
          .pipe(Effect.orDie)
        return rows.map((row) => row.id)
      }),

      byIDs: Effect.fn("CommunityChannels.byIDs")(function* (channel: string, wanted: readonly string[]) {
        if (wanted.length === 0) return []
        const rows = yield* db
          .select()
          .from(CommunityMessageTable)
          .where(
            and(
              inArray(CommunityMessageTable.channel, yield* spellingsOf(channel)),
              inArray(CommunityMessageTable.id, [...wanted]),
            ),
          )
          .all()
          .pipe(Effect.orDie)
        return rows.map(rowStored)
      }),

      history: Effect.fn("CommunityChannels.history")(function* (channel: string, limit = 200) {
        return (yield* readable(channel, limit)).messages
      }),
    })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer,
  deps: [Database.node, CommunityContacts.node],
})
