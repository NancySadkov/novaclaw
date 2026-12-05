import { afterEach, describe, expect, test } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { Config as ConfigV2 } from "@novaclaw/core/config"
import { Database } from "@novaclaw/core/database/database"

import {
  NULL_CONFIG_VALUE_KIND,
  nullConfigPaths,
  UNKNOWN_CONFIG_KEY_KIND,
  unknownConfigKeys,
} from "../../src/server/routes/instance/httpapi/groups/config"
import { GlobalPaths } from "../../src/server/routes/instance/httpapi/groups/global"
import { resetDatabase } from "../fixture/db"
import { disposeAllInstances, TestInstance } from "../fixture/fixture"
import { testEffectShared } from "../lib/effect"
import { httpApiLayer, request, requestInDirectory } from "./httpapi-layer"


const it = testEffectShared(Layer.mergeAll(Database.defaultLayer, httpApiLayer))

afterEach(async () => {
  await disposeAllInstances()
  await resetDatabase()
})

const json = (body: unknown) => ({
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})

describe("PATCH /config refuses an unknown top-level key", () => {
  it.instance(
    "instance route: 400 that names the key, and the write that travelled with it did NOT land",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance

        const res = yield* requestInDirectory(
          "/config",
          test.directory,
          json({ folder_bookmarks: ["must-not-land"], provider_preset: { spark: { baseURL: "http://x" } } }),
        )
        const body: Record<string, unknown> = JSON.parse(yield* res.text)

        expect(res.status).toBe(400)
        expect(body._tag).toBe("InvalidRequestError")
        expect(body.kind).toBe(UNKNOWN_CONFIG_KEY_KIND)
        expect(body.field).toBe("provider_preset")
        expect(body.message).toContain("provider_preset")

        const after = yield* requestInDirectory("/config", test.directory)
        expect(after.status).toBe(200)
        const stored: { folder_bookmarks?: string[] } = JSON.parse(yield* after.text)
        expect(stored.folder_bookmarks).not.toEqual(["must-not-land"])
      }),
    { git: true, config: { formatter: false } },
  )

  it.instance(
    "global route: the one the UI and Settings → Import actually call, same 400",
    () =>
      Effect.gen(function* () {
        const res = yield* request(GlobalPaths.config, json({ snapshots: false, totally_unknown_key: 1 }))
        const body: Record<string, unknown> = JSON.parse(yield* res.text)

        expect(res.status).toBe(400)
        expect(body._tag).toBe("InvalidRequestError")
        expect(body.kind).toBe(UNKNOWN_CONFIG_KEY_KIND)
        expect(body.message).toContain("totally_unknown_key")
      }),
    { git: true, config: { formatter: false } },
  )

  it.instance(
    "a valid patch still succeeds unchanged — including `$schema`, which Export stamps and Import sends back",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance

        const res = yield* requestInDirectory(
          "/config",
          test.directory,
          json({ $schema: "https://novaclaw.app/config.json", folder_bookmarks: ["patched-user"], formatter: false }),
        )
        const body: Record<string, unknown> = JSON.parse(yield* res.text)

        expect(res.status).toBe(200)
        expect(body).toMatchObject({ folder_bookmarks: ["patched-user"], formatter: false })
      }),
    { git: true, config: { formatter: false } },
  )

  it.instance(
    "a malformed KNOWN key is a different 400 — the client can tell 'drop these keys' from 'fix this value'",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance

        const res = yield* requestInDirectory("/config", test.directory, json({ snapshots: 42 }))
        const body: Record<string, unknown> = JSON.parse(yield* res.text)

        expect(res.status).toBe(400)
        expect(body.kind).not.toBe(UNKNOWN_CONFIG_KEY_KIND)
        expect(JSON.stringify(body)).not.toContain(UNKNOWN_CONFIG_KEY_KIND)
      }),
    { git: true, config: { formatter: false } },
  )
})

describe("PATCH /config refuses a null value", () => {
  it.instance(
    "global route: 400 naming the path, pointing at the remove verb, and nothing written",
    () =>
      Effect.gen(function* () {
        const res = yield* request(GlobalPaths.config, json({ folder_bookmarks: ["must-not-land"], community: { enabled: null } }))
        const body: Record<string, unknown> = JSON.parse(yield* res.text)

        expect(res.status).toBe(400)
        expect(body._tag).toBe("InvalidRequestError")
        expect(body.kind).toBe(NULL_CONFIG_VALUE_KIND)
        expect(body.message).toContain("community.enabled")
        expect(body.message).toContain("/api/config/remove")

        const after = yield* request(GlobalPaths.config)
        const stored: { folder_bookmarks?: string[] } = JSON.parse(yield* after.text)
        expect(stored.folder_bookmarks).not.toEqual(["must-not-land"])
      }),
    { git: true, config: { formatter: false } },
  )

  it.instance(
    "instance route: the same refusal, and it is DISTINGUISHABLE from the unknown-key one",
    () =>
      Effect.gen(function* () {
        const test = yield* TestInstance
        const res = yield* requestInDirectory("/config", test.directory, json({ community: { name: null } }))
        const body: Record<string, unknown> = JSON.parse(yield* res.text)

        expect(res.status).toBe(400)
        expect(body.kind).toBe(NULL_CONFIG_VALUE_KIND)
        expect(body.kind).not.toBe(UNKNOWN_CONFIG_KEY_KIND)
      }),
    { git: true, config: { formatter: false } },
  )

  it.instance(
    "the wire admits null: a bad value for the SAME field is refused as `boolean | null`",
    () =>
      Effect.gen(function* () {
        const res = yield* request(GlobalPaths.config, json({ community: { enabled: "yes" } }))
        const body: Record<string, unknown> = JSON.parse(yield* res.text)
        expect(res.status).toBe(400)
        expect(JSON.stringify(body)).toContain("boolean | null")
      }),
    { git: true, config: { formatter: false } },
  )

  it.instance(
    "an unknown key OUTRANKS a null — a null under a misspelt key must not send you to remove",
    () =>
      Effect.gen(function* () {
        const res = yield* request(GlobalPaths.config, json({ nonsense: null }))
        const body: Record<string, unknown> = JSON.parse(yield* res.text)
        expect(res.status).toBe(400)
        expect(body.kind).toBe(UNKNOWN_CONFIG_KEY_KIND)
      }),
    { git: true, config: { formatter: false } },
  )
})

describe("the guard actually bites (negative control)", () => {
  test("the payload schema STILL ignores excess — the guard is what rejects, not the decode", () => {
    const decoded = Schema.decodeUnknownSync(ConfigV2.Info)({ snapshots: false, totally_unknown_key: 1 })
    expect(Object.keys(decoded)).toEqual(["snapshots"])
  })

  test("the predicate names the offender and stays silent on everything legitimate", () => {
    expect(unknownConfigKeys({ snapshots: false, provider_presets: {} })).toEqual([])
    expect(unknownConfigKeys({ snapshots: false, provider_preset: {} })).toEqual(["provider_preset"])
    expect(unknownConfigKeys({ alpha: 1, beta: 2 }).sort()).toEqual(["alpha", "beta"])
    expect(unknownConfigKeys({ $schema: "https://novaclaw.app/config.json" })).toEqual([])
    expect(unknownConfigKeys([1, 2])).toEqual([])
    expect(unknownConfigKeys("nope")).toEqual([])
    expect(unknownConfigKeys(null)).toEqual([])
    expect(unknownConfigKeys(undefined)).toEqual([])
  })

  test("the TYPE side rejects null — which is the half `merge-patch.ts`'s ruling cites", () => {
    expect(() => Schema.decodeUnknownSync(ConfigV2.Info)({ community: { enabled: null } })).toThrow()
  })

  test("nullConfigPaths finds every null by path, and stays out of arrays", () => {
    expect(nullConfigPaths({ community: { enabled: null } })).toEqual([["community", "enabled"]])
    expect(nullConfigPaths({ agents: { nova: { model: null, prompt: null } } })).toEqual([
      ["agents", "nova", "model"],
      ["agents", "nova", "prompt"],
    ])
    expect(nullConfigPaths({ community: { enabled: true }, folder_bookmarks: ["nancy"] })).toEqual([])
    expect(nullConfigPaths({ instructions: [null] })).toEqual([])
    expect(nullConfigPaths([null])).toEqual([])
    expect(nullConfigPaths(null)).toEqual([])
    expect(nullConfigPaths(undefined)).toEqual([])
  })

  test("the key set it checks against is the real schema, and it is not empty", () => {
    const declared = Object.keys(ConfigV2.Info.fields)
    expect(declared.length).toBeGreaterThan(30)
    expect(declared).toContain("provider_presets")
    expect(unknownConfigKeys(Object.fromEntries(declared.map((key) => [key, undefined])))).toEqual([])
  })
})
