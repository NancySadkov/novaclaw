import { expect, test } from "bun:test"
import { asc, eq } from "drizzle-orm"
import { DateTime, Effect, Schema } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { SessionHistory } from "@novaclaw/core/session/history"
import { SessionMessage } from "@novaclaw/core/session/message"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { SessionCompactionTable, SessionMessageTable, SessionTable } from "@novaclaw/core/session/sql"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node])))
const sessionID = SessionSchema.ID.make("ses_compaction_overlay_test")
const created = DateTime.makeUnsafe(1)
const encode = Schema.encodeSync(SessionMessage.Message)

const row = (id: string, seq: number, text: string) => {
  const encoded = encode(
    SessionMessage.User.make({ id: SessionMessage.ID.make(id), type: "user", text, time: { created } }),
  )
  const { id: messageID, type, ...data } = encoded
  return {
    id: SessionMessage.ID.make(messageID),
    session_id: sessionID,
    type,
    seq,
    time_created: DateTime.toEpochMillis(created),
    data,
  }
}

test("keeps prefix identity stable across presentation-only tool labels", () => {
  const base = {
    id: "msg_tool",
    type: "assistant",
    seq: 1,
    time_created: 1,
    time_updated: 1,
    data: {
      content: [
        {
          type: "tool",
          id: "call_1",
          name: "shell",
          title: "Shell command",
          state: {
            status: "completed",
            input: { command: "pwd", title: "model-visible input" },
            content: [{ type: "text", text: "/repo" }],
          },
        },
      ],
    },
  } as const
  const before = SessionHistory.canonicalPrefixHash([base] as never)
  const labelled = {
    ...base,
    time_updated: 2,
    data: { content: [{ ...base.data.content[0], title: "Check the working directory" }] },
  }
  expect(SessionHistory.canonicalPrefixHash([labelled] as never)).toBe(before)

  const changedResult = {
    ...labelled,
    data: {
      content: [
        {
          ...labelled.data.content[0],
          state: {
            ...labelled.data.content[0].state,
            content: [{ type: "text", text: "/different-repo" }],
          },
        },
      ],
    },
  }
  expect(SessionHistory.canonicalPrefixHash([changedResult] as never)).not.toBe(before)

  const changedInput = {
    ...labelled,
    data: {
      content: [
        {
          ...labelled.data.content[0],
          state: { ...labelled.data.content[0].state, input: { command: "pwd", title: "changed input" } },
        },
      ],
    },
  }
  expect(SessionHistory.canonicalPrefixHash([changedInput] as never)).not.toBe(before)
})

it.effect("accepts late completion of a compacted assistant but rejects changed content", () =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const id = SessionSchema.ID.make("ses_compaction_late_completion")
    yield* db
      .insert(SessionTable)
      .values({ id, slug: "test", directory: "/project", title: "test", version: "test" })
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionMessageTable)
      .values({
        id: SessionMessage.ID.make("msg_late_completion"),
        session_id: id,
        type: "assistant",
        seq: 1,
        time_created: 1,
        time_updated: 1,
        data: { time: { created: 1 }, content: [{ type: "text", text: "answer" }] } as never,
      })
      .run()
      .pipe(Effect.orDie)
    const prefixHash = yield* SessionHistory.prefixHash(db, id, 1)
    yield* db
      .insert(SessionCompactionTable)
      .values({
        id: SessionMessage.ID.make("msg_late_overlay"),
        session_id: id,
        seq: 2,
        prefix_seq: 1,
        prefix_hash: prefixHash,
        reason: "auto",
        summary: "answer",
        recent: "",
        time_created: 2,
      })
      .run()
      .pipe(Effect.orDie)
    yield* db
      .update(SessionMessageTable)
      .set({
        time_updated: 2,
        data: { time: { created: 1, completed: 2 }, content: [{ type: "text", text: "answer" }] } as never,
      })
      .where(eq(SessionMessageTable.id, SessionMessage.ID.make("msg_late_completion")))
      .run()
      .pipe(Effect.orDie)
    expect((yield* SessionHistory.latestCompaction(db, id))?.prefix_hash).toBe(prefixHash)
    yield* db
      .update(SessionMessageTable)
      .set({
        time_updated: 3,
        data: { time: { created: 1, completed: 3 }, content: [{ type: "text", text: "answer" }] } as never,
      })
      .where(eq(SessionMessageTable.id, SessionMessage.ID.make("msg_late_completion")))
      .run()
      .pipe(Effect.orDie)
    expect((yield* SessionHistory.latestCompaction(db, id))?.prefix_hash).toBe(prefixHash)
    yield* db
      .update(SessionMessageTable)
      .set({
        data: { time: { created: 1, completed: 3 }, content: [{ type: "text", text: "changed" }] } as never,
      })
      .where(eq(SessionMessageTable.id, SessionMessage.ID.make("msg_late_completion")))
      .run()
      .pipe(Effect.orDie)
    expect(yield* SessionHistory.latestCompaction(db, id)).toBeUndefined()
  }),
)

it.effect("keeps transcript source rows and rejects a stale derived compaction prefix", () =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    yield* db
      .insert(SessionTable)
      .values({ id: sessionID, slug: "test", directory: "/project", title: "test", version: "test" })
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionMessageTable)
      .values([
        row("msg_prefix_1", 1, "first"),
        row("msg_prefix_2", 2, "second"),
        row("msg_concurrent", 3, "arrived during summary"),
      ])
      .run()
      .pipe(Effect.orDie)
    const prefixHash = yield* SessionHistory.prefixHash(db, sessionID, 2)
    yield* db
      .insert(SessionCompactionTable)
      .values({
        id: SessionMessage.ID.make("msg_overlay"),
        session_id: sessionID,
        seq: 5,
        prefix_seq: 2,
        prefix_hash: prefixHash,
        reason: "auto",
        summary: "first two messages summarized",
        recent: "second",
        time_created: 2,
      })
      .run()
      .pipe(Effect.orDie)

    expect(
      (yield* db
        .select({ id: SessionMessageTable.id })
        .from(SessionMessageTable)
        .orderBy(asc(SessionMessageTable.seq))
        .all()
        .pipe(Effect.orDie)).map((item) => String(item.id)),
    ).toEqual(["msg_prefix_1", "msg_prefix_2", "msg_concurrent"])
    expect((yield* SessionHistory.entriesForRunner(db, sessionID, 0)).map((entry) => entry.message.type)).toEqual([
      "compaction",
      "user",
    ])
    expect((yield* SessionHistory.entriesForRunner(db, sessionID, 0)).at(-1)?.message).toMatchObject({
      type: "user",
      text: "arrived during summary",
    })

    const source = yield* db
      .select({ data: SessionMessageTable.data })
      .from(SessionMessageTable)
      .where(eq(SessionMessageTable.id, SessionMessage.ID.make("msg_prefix_1")))
      .get()
      .pipe(Effect.orDie)
    yield* db
      .update(SessionMessageTable)
      .set({
        data: { ...source!.data, text: "changed history" } as typeof SessionMessageTable.$inferInsert.data,
      })
      .where(eq(SessionMessageTable.id, SessionMessage.ID.make("msg_prefix_1")))
      .run()
      .pipe(Effect.orDie)

    const fallback = yield* SessionHistory.entriesForRunner(db, sessionID, 0)
    expect(fallback.map((entry) => entry.message.type)).toEqual(["user", "user", "user"])
    expect(fallback[0]?.message).toMatchObject({ type: "user", text: "changed history" })
  }),
)

it.effect("validates a compaction prefix once, then again only when a prefix row changes", () =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const id = SessionSchema.ID.make("ses_compaction_prefix_once")
    yield* db
      .insert(SessionTable)
      .values({ id, slug: "test", directory: "/project", title: "test", version: "test" })
      .run()
      .pipe(Effect.orDie)
    const message = (messageID: string, seq: number, text: string) => ({ ...row(messageID, seq, text), session_id: id })
    yield* db
      .insert(SessionMessageTable)
      .values([message("msg_once_1", 1, "first"), message("msg_once_2", 2, "second"), message("msg_once_3", 3, "after")])
      .run()
      .pipe(Effect.orDie)
    const prefixHash = yield* SessionHistory.prefixHash(db, id, 2)
    yield* db
      .insert(SessionCompactionTable)
      .values({
        id: SessionMessage.ID.make("msg_once_overlay"),
        session_id: id,
        seq: 4,
        prefix_seq: 2,
        prefix_hash: prefixHash,
        reason: "auto",
        summary: "first two",
        recent: "",
        time_created: 2,
      })
      .run()
      .pipe(Effect.orDie)

    const before = SessionHistory.prefixReadCount()
    for (let step = 0; step < 4; step++) expect((yield* SessionHistory.latestCompaction(db, id))?.prefix_hash).toBe(prefixHash)
    expect(SessionHistory.prefixReadCount() - before).toBe(1)

    yield* db
      .insert(SessionMessageTable)
      .values(message("msg_once_4", 5, "a later message is not the prefix"))
      .run()
      .pipe(Effect.orDie)
    expect((yield* SessionHistory.latestCompaction(db, id))?.prefix_hash).toBe(prefixHash)
    expect(SessionHistory.prefixReadCount() - before).toBe(1)

    yield* db
      .update(SessionMessageTable)
      .set({ data: { ...message("msg_once_2", 2, "edited").data } })
      .where(eq(SessionMessageTable.id, SessionMessage.ID.make("msg_once_2")))
      .run()
      .pipe(Effect.orDie)
    expect(yield* SessionHistory.latestCompaction(db, id)).toBeUndefined()
    const afterEdit = SessionHistory.prefixReadCount()
    expect(afterEdit - before).toBeGreaterThan(1)
    for (let step = 0; step < 3; step++) expect(yield* SessionHistory.latestCompaction(db, id)).toBeUndefined()
    expect(SessionHistory.prefixReadCount()).toBe(afterEdit)

    yield* db
      .delete(SessionMessageTable)
      .where(eq(SessionMessageTable.id, SessionMessage.ID.make("msg_once_2")))
      .run()
      .pipe(Effect.orDie)
    expect(yield* SessionHistory.latestCompaction(db, id)).toBeUndefined()
    expect(SessionHistory.prefixReadCount()).toBeGreaterThan(afterEdit)
  }),
)

it.effect("a prefix fingerprint keeps the exact sum past the last integer a number can hold", () =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const id = SessionSchema.ID.make("ses_compaction_prefix_overflow")
    yield* db
      .insert(SessionTable)
      .values({ id, slug: "test", directory: "/project", title: "test", version: "test" })
      .run()
      .pipe(Effect.orDie)
    const timestamp = 1_793_000_000_001
    const total = 5_301
    for (let start = 1; start <= total; start += 100) {
      const batch = Array.from({ length: Math.min(100, total - start + 1) }, (_, offset) => {
        const seq = start + offset
        return {
          ...row(`msg_overflow_${seq}`, seq, `message ${seq}`),
          session_id: id,
          time_created: timestamp,
          time_updated: timestamp,
        }
      })
      yield* db.insert(SessionMessageTable).values(batch).run().pipe(Effect.orDie)
    }
    const exactSum = (BigInt(timestamp) * BigInt(total)).toString()
    expect(BigInt(exactSum) > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true)
    expect(yield* SessionHistory.prefixFingerprint(db, id, total)).toBe(`${total}:${exactSum}:${timestamp}`)
    const prefixHash = yield* SessionHistory.prefixHash(db, id, total)
    yield* db
      .insert(SessionCompactionTable)
      .values({
        id: SessionMessage.ID.make("msg_overflow_overlay"),
        session_id: id,
        seq: total + 1,
        prefix_seq: total,
        prefix_hash: prefixHash,
        reason: "auto",
        summary: "a long conversation",
        recent: "",
        time_created: timestamp + 1,
      })
      .run()
      .pipe(Effect.orDie)
    expect((yield* SessionHistory.latestCompaction(db, id))?.prefix_hash).toBe(prefixHash)
    yield* db
      .update(SessionMessageTable)
      .set({ data: { ...row("msg_overflow_7", 7, "edited").data } })
      .where(eq(SessionMessageTable.id, SessionMessage.ID.make("msg_overflow_7")))
      .run()
      .pipe(Effect.orDie)
    expect(yield* SessionHistory.latestCompaction(db, id)).toBeUndefined()
  }),
)

it.effect("a fingerprint the driver refuses costs a hash, never the session", () =>
  Effect.gen(function* () {
    const { db } = yield* Database.Service
    const id = SessionSchema.ID.make("ses_compaction_fingerprint_refused")
    yield* db
      .insert(SessionTable)
      .values({ id, slug: "test", directory: "/project", title: "test", version: "test" })
      .run()
      .pipe(Effect.orDie)
    yield* db
      .insert(SessionMessageTable)
      .values([
        { ...row("msg_refused_1", 1, "first"), session_id: id },
        { ...row("msg_refused_2", 2, "second"), session_id: id },
      ])
      .run()
      .pipe(Effect.orDie)
    const prefixHash = yield* SessionHistory.prefixHash(db, id, 1)
    yield* db
      .insert(SessionCompactionTable)
      .values({
        id: SessionMessage.ID.make("msg_refused_overlay"),
        session_id: id,
        seq: 3,
        prefix_seq: 1,
        prefix_hash: prefixHash,
        reason: "auto",
        summary: "first",
        recent: "",
        time_created: 2,
      })
      .run()
      .pipe(Effect.orDie)

    const refusing = Object.assign(Object.create(db) as typeof db, {
      select: (fields?: unknown) => {
        if (fields !== undefined && fields !== null && typeof fields === "object" && "updatedSum" in fields)
          throw new Error("Value is too large to be represented as a JavaScript number")
        return (db.select as (input?: unknown) => unknown)(fields)
      },
    })

    expect(yield* SessionHistory.prefixFingerprint(refusing, id, 1)).toBeUndefined()
    expect((yield* SessionHistory.latestCompaction(refusing, id))?.prefix_hash).toBe(prefixHash)
    expect((yield* SessionHistory.latestCompaction(db, id))?.prefix_hash).toBe(prefixHash)
  }),
)
