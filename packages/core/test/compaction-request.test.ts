import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@novaclaw/core/database/database"
import { SessionCompactionRequest } from "@novaclaw/core/session/compaction-request"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { testEffect } from "./lib/effect"


const database = Database.layerFromPath(":memory:")
const it = testEffect(Layer.mergeAll(database, SessionCompactionRequest.layer.pipe(Layer.provide(database))))

const session = SessionSchema.ID.make("ses_compact_marker")

describe("the manual compaction marker", () => {
  it.effect("survives the process boundary: requested by one instance, consumed by another", () =>
    Effect.gen(function* () {
      const host = yield* SessionCompactionRequest.Service
      yield* host.request(session)

      const worker = yield* Effect.provide(
        SessionCompactionRequest.Service,
        SessionCompactionRequest.layer.pipe(Layer.provide(Layer.succeed(Database.Service, yield* Database.Service))),
      )
      expect(yield* worker.consume(session)).toBe("fold")
    }),
  )

  it.effect("is ONE-SHOT: the second consume finds nothing", () =>
    Effect.gen(function* () {
      const marker = yield* SessionCompactionRequest.Service
      yield* marker.request(session)
      expect(yield* marker.consume(session)).toBe("fold")
      expect(yield* marker.consume(session)).toBeUndefined()
    }),
  )

  it.effect("consuming an unrequested session is false, not an error", () =>
    Effect.gen(function* () {
      const marker = yield* SessionCompactionRequest.Service
      expect(yield* marker.consume(SessionSchema.ID.make("ses_never_asked"))).toBeUndefined()
    }),
  )

  it.effect("pressing Compact twice is idempotent, never a failure", () =>
    Effect.gen(function* () {
      const marker = yield* SessionCompactionRequest.Service
      yield* marker.request(session)
      yield* marker.request(session)
      expect(yield* marker.consume(session)).toBe("fold")
      expect(yield* marker.consume(session)).toBeUndefined()
    }),
  )

  it.effect("a Compacting Break outranks a plain fold requested beside it, and Compact Now alone stays a fold", () =>
    Effect.gen(function* () {
      const marker = yield* SessionCompactionRequest.Service
      yield* marker.request(session, "break")
      yield* marker.request(session)
      expect(yield* marker.consume(session)).toBe("break")
      yield* marker.request(session)
      yield* marker.request(session, "break")
      expect(yield* marker.consume(session)).toBe("break")
      yield* marker.request(session)
      expect(yield* marker.consume(session)).toBe("fold")
    }),
  )
})
