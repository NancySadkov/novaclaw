import { afterEach, describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Database } from "@novaclaw/core/database/database"

import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffectShared } from "../lib/effect"
import { httpApiLayer, requestInDirectory } from "./httpapi-layer"


const it = testEffectShared(Layer.mergeAll(Database.defaultLayer, httpApiLayer))

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

const patch = (body: unknown) => ({
  method: "PATCH" as const,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})

const ADDRESS = "203.0.113.9:4096"

describe("community.announce across the HTTP seam", () => {
  it.instance("🔴 default absent, then written and READ BACK, then taken away", () =>
    Effect.gen(function* () {
      const test = yield* TestInstance

      const before = JSON.parse(yield* (yield* requestInDirectory("/config", test.directory)).text) as {
        community?: { announce?: string }
      }
      expect(before.community?.announce, "nobody is published because the software felt like it").toBeUndefined()

      const written = yield* requestInDirectory("/config", test.directory, patch({ community: { announce: ADDRESS } }))
      expect(written.status, "the write itself must succeed").toBe(200)

      const after = JSON.parse(yield* (yield* requestInDirectory("/config", test.directory)).text) as {
        community?: { announce?: string }
      }
      expect(after.community?.announce, "the address was accepted and then lost").toBe(ADDRESS)

      yield* requestInDirectory("/config", test.directory, patch({ community: { announce: "" } }))
      const cleared = JSON.parse(yield* (yield* requestInDirectory("/config", test.directory)).text) as {
        community?: { announce?: string }
      }
      expect(cleared.community?.announce, "an emptied address must not keep advertising").toBe("")
    }),
  )
})
