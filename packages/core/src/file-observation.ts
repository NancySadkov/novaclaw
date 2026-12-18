export * as FileObservation from "./file-observation"

import { createHash } from "crypto"
import { and, eq, max } from "drizzle-orm"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { makeLocationNode } from "./effect/app-node"
import { FSUtil } from "./fs-util"
import { Database } from "./database/database"
import { SessionMessage } from "./session/message"
import { SessionCompactionTable, SessionMessageTable } from "./session/sql"
import { SessionSchema } from "./session/schema"
import { displayPath } from "./util/path"

export interface Target {
  readonly canonical: string
  readonly resource: string
}

export interface Version {
  readonly digest: string
  readonly totalLength: number
  readonly text: string
}

export interface Coverage {
  readonly start: number
  readonly end: number
  readonly total: number
  readonly full: boolean
}

export interface Observed {
  readonly coverage: "partial" | "full"
}

interface Record {
  readonly digest: string
  readonly ranges: ReadonlyArray<readonly [number, number]>
  readonly full: boolean
  readonly messageID: SessionMessage.ID
}

export class InvalidError extends Schema.TaggedErrorClass<InvalidError>()("FileObservation.InvalidError", {
  reason: Schema.Literals(["missing", "partial"]),
}) {}

export class ChangedDuringReadError extends Schema.TaggedErrorClass<ChangedDuringReadError>()(
  "FileObservation.ChangedDuringReadError",
  { path: Schema.String },
) {}

export interface Seen {
  readonly sessionID: SessionSchema.ID
  readonly messageID: SessionMessage.ID
  readonly target: Target
}

export interface Interface {
  readonly snapshot: (target: Target) => Effect.Effect<Version, FSUtil.Error>
  readonly record: (
    input: Seen & { readonly version: Version; readonly coverage: Coverage },
  ) => Effect.Effect<Observed | undefined>
  readonly wrote: (input: Seen) => Effect.Effect<void>
  readonly validate: (input: {
    readonly sessionID: SessionSchema.ID
    readonly target: Target
  }) => Effect.Effect<string, InvalidError>
}

export class Service extends Context.Service<Service, Interface>()("@novaclaw/v2/FileObservation") {}

export const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const { db } = yield* Database.Service
    const records = new Map<string, Record>()
    const keyOf = (sessionID: SessionSchema.ID, target: Target) => `${sessionID}\0${target.canonical}`

    const stillInContext = Effect.fn("FileObservation.stillInContext")(function* (
      sessionID: SessionSchema.ID,
      messageID: SessionMessage.ID,
    ) {
      const message = yield* db
        .select({ seq: SessionMessageTable.seq })
        .from(SessionMessageTable)
        .where(and(eq(SessionMessageTable.session_id, sessionID), eq(SessionMessageTable.id, messageID)))
        .get()
        .pipe(Effect.orDie)
      if (!message) return false
      const compacted = yield* db
        .select({ prefix: max(SessionCompactionTable.prefix_seq) })
        .from(SessionCompactionTable)
        .where(eq(SessionCompactionTable.session_id, sessionID))
        .get()
        .pipe(Effect.orDie)
      return message.seq > (compacted?.prefix ?? -1)
    })

    const snapshot = Effect.fn("FileObservation.snapshot")(function* (target: Target) {
      const bytes = yield* fs.readFile(target.canonical)
      const text = yield* Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        catch: (cause) => new FSUtil.FileSystemError({ method: `decode ${displayPath(target.resource)}`, cause }),
      })
      return {
        digest: createHash("sha256").update(bytes).digest("hex"),
        totalLength: bytes.length,
        text,
      }
    })

    const record = Effect.fn("FileObservation.record")(function* (
      input: Seen & { readonly version: Version; readonly coverage: Coverage },
    ) {
      const key = keyOf(input.sessionID, input.target)
      const existing = records.get(key)
      const same = existing?.digest === input.version.digest
      const ranges = mergeRanges([
        ...(same ? existing.ranges : []),
        ...(input.coverage.end > input.coverage.start ? ([[input.coverage.start, input.coverage.end]] as const) : []),
      ])
      const full =
        (same && existing.full) ||
        input.coverage.full ||
        ranges.some(([start, end]) => start === 0 && end === input.coverage.total)
      records.set(key, { digest: input.version.digest, ranges, full, messageID: input.messageID })
      return { coverage: full ? ("full" as const) : ("partial" as const) }
    })

    const wrote = Effect.fn("FileObservation.wrote")(function* (input: Seen) {
      const key = keyOf(input.sessionID, input.target)
      const bytes = yield* fs.readFile(input.target.canonical).pipe(Effect.option)
      if (Option.isNone(bytes)) {
        records.delete(key)
        return
      }
      records.set(key, {
        digest: createHash("sha256").update(bytes.value).digest("hex"),
        ranges: [[0, bytes.value.length]],
        full: true,
        messageID: input.messageID,
      })
    })

    const validate = Effect.fn("FileObservation.validate")(function* (input: {
      readonly sessionID: SessionSchema.ID
      readonly target: Target
    }) {
      const key = keyOf(input.sessionID, input.target)
      const known = records.get(key)
      if (!known || !(yield* stillInContext(input.sessionID, known.messageID))) {
        records.delete(key)
        return yield* new InvalidError({ reason: "missing" })
      }
      if (!known.full) return yield* new InvalidError({ reason: "partial" })
      return known.digest
    })

    return Service.of({ snapshot, record, wrote, validate })
  }),
)

const mergeRanges = (ranges: ReadonlyArray<readonly [number, number]>) => {
  const sorted = [...ranges].sort((left, right) => left[0] - right[0])
  const merged: Array<readonly [number, number]> = []
  for (const range of sorted) {
    const previous = merged.at(-1)
    if (!previous || range[0] > previous[1]) merged.push(range)
    else merged[merged.length - 1] = [previous[0], Math.max(previous[1], range[1])]
  }
  return merged
}

export const node = makeLocationNode({ service: Service, layer, deps: [FSUtil.node, Database.node] })
