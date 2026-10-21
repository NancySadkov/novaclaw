import { describe, expect } from "bun:test"
import { FSUtil } from "@novaclaw/core/fs-util"
import { Effect, Layer } from "effect"
import { resetDatabase } from "../fixture/db"
import { TestInstance } from "../fixture/fixture"
import { pollWithTimeout, testEffectShared } from "../lib/effect"
import { httpApiLayer, request } from "./httpapi-layer"

const testStateLayer = Layer.effectDiscard(
  Effect.acquireRelease(
    Effect.promise(() => resetDatabase()),
    () => Effect.promise(() => resetDatabase()),
  ),
)

const it = testEffectShared(Layer.mergeAll(testStateLayer, FSUtil.defaultLayer, httpApiLayer))
const projectOptions = { config: { formatter: false } }

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function providerModels(input: unknown, id: string) {
  if (!isRecord(input) || !Array.isArray(input.models)) return []
  return input.models.filter((model) => isRecord(model) && model.providerID === id)
}

function hasNonZeroModelCost(input: unknown, id: string) {
  return providerModels(input, id).some((model) => {
    if (!isRecord(model) || !Array.isArray(model.cost)) return false
    return model.cost.some(
      (entry) =>
        isRecord(entry) &&
        isRecord(entry.cache) &&
        [entry.input, entry.output, entry.cache.read, entry.cache.write].some(
          (cost) => typeof cost === "number" && cost > 0,
        ),
    )
  })
}

const CATALOG_DEADLINE = "8 seconds"

const providerStateWhenSeeded = (headers: Record<string, string>) =>
  pollWithTimeout(
    Effect.gen(function* () {
      const response = yield* request("/provider", { headers })
      if (response.status !== 200) return undefined
      const body = yield* response.json
      return providerModels(body, "google").length > 0 ? { status: response.status, body } : undefined
    }),
    `the models.dev catalog never seeded — GET /provider served no "google" models within ${CATALOG_DEADLINE}`,
    CATALOG_DEADLINE,
  )

describe("provider HttpApi", () => {
  it.instance.skip(
    "returns public v2 provider not found errors",
    Effect.gen(function* () {
      const directory = (yield* TestInstance).directory
      const response = yield* request("/api/provider/missing", {
        headers: { "x-novaclaw-directory": directory },
      })

      expect(response.status).toBe(404)
      expect(yield* response.json).toEqual({
        _tag: "ProviderNotFoundError",
        providerID: "missing",
        message: "Provider not found: missing",
      })
    }),
    projectOptions,
  )

  it.instance(
    "serves real model costs on provider state",
    Effect.gen(function* () {
      const directory = (yield* TestInstance).directory

      const headers = { "x-novaclaw-directory": directory }
      const provider = yield* providerStateWhenSeeded(headers)
      expect(provider.status).toBe(200)

      expect(hasNonZeroModelCost(provider.body, "google")).toBe(true)
    }),
    projectOptions,
  )
})
