import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { ClientState } from "@novaclaw/core/client-state/client-state"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { testEffect } from "./lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([Database.node, ClientState.node])))

describe("ClientState: the client's memory, kept on its home server", () => {
  it.effect("values round-trip per scope and key, and a scope never sees another's", () =>
    Effect.gen(function* () {
      const store = yield* ClientState.Service
      yield* store.write("novaclaw.global.dat", "server", '{"shortcuts":[]}')
      yield* store.write("novaclaw.global.dat", "server", '{"shortcuts":[1]}')
      yield* store.write("novaclaw.settings.dat", "pinchZoomEnabled", "true")
      expect(yield* store.read("novaclaw.global.dat")).toEqual({ server: '{"shortcuts":[1]}' })
      expect(yield* store.read("novaclaw.settings.dat")).toEqual({ pinchZoomEnabled: "true" })
      yield* store.remove("novaclaw.global.dat", "server")
      expect(yield* store.read("novaclaw.global.dat")).toEqual({})
    }),
  )

  it.effect("malformed scopes, keys and oversized values are refused, not stored", () =>
    Effect.gen(function* () {
      const store = yield* ClientState.Service
      const refused = (effect: Effect.Effect<unknown, ClientState.ClientStateError>) =>
        effect.pipe(
          Effect.as(false),
          Effect.catchTag("ClientState.ClientStateError", () => Effect.succeed(true)),
        )
      expect(yield* refused(store.write("../etc", "k", "v"))).toBe(true)
      expect(yield* refused(store.write("scope", "", "v"))).toBe(true)
      expect(yield* refused(store.write("scope", "line\nbreak", "v"))).toBe(true)
      expect(yield* refused(store.write("scope", "big", "x".repeat(ClientState.MAX_VALUE_BYTES + 1)))).toBe(true)
      expect(yield* store.read("scope")).toEqual({})
    }),
  )
})
