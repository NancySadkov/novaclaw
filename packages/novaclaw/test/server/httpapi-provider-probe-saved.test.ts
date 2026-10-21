import { describe, expect } from "bun:test"
import { CatalogStore } from "@novaclaw/core/catalog-store"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { FSUtil } from "@novaclaw/core/fs-util"
import { ProviderV2 } from "@novaclaw/core/provider"
import { Effect, Layer } from "effect"
import { ProviderRecovery } from "@novaclaw/core/session/runner/provider-recovery"
import { providerIdForUrl } from "@novaclaw/schema/endpoint"
import { resetDatabase } from "../fixture/db"
import { testEffectShared } from "../lib/effect"
import { httpApiLayer, request } from "./httpapi-layer"

const testStateLayer = Layer.effectDiscard(
  Effect.acquireRelease(
    Effect.promise(() => resetDatabase()),
    () => Effect.promise(() => resetDatabase()),
  ),
)

const it = testEffectShared(
  Layer.mergeAll(testStateLayer, FSUtil.defaultLayer, httpApiLayer, CatalogStore.defaultLayer),
)

const MODEL = "fixture-model"
const CLOSED = "http://127.0.0.1:1/v1"

const endpointID = (url: string | undefined) => providerIdForUrl(url, MODEL)

const savedModel = (url: string) => ({
  [MODEL]: { name: MODEL, url, api: { type: "aisdk", package: "@ai-sdk/openai-compatible", url } },
})

const json = (body: unknown) => ({
  method: "PATCH",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
})

const save = () => request("/config", json({ models: savedModel(CLOSED) }))

const probe = (providerID: string, payload: Record<string, unknown>) =>
  request(`/provider/${providerID}/probe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  })

describe("probing a SAVED provider", () => {
  it.instance(
    "resolves the endpoint from the model the user saved, with no baseURL in the payload",
    Effect.gen(function* () {
      const saved = yield* save()
      expect(saved.status).toBe(200)

      const response = yield* probe(endpointID(CLOSED), { modelID: MODEL })
      expect(response.status).toBe(200)
      const result = (yield* response.json) as { status: string; detail?: string; baseURL?: string }

      expect(result.status).not.toBe("no-url")
      expect(result.status).toBe("unreachable")
      expect(result.baseURL).toBe("http://127.0.0.1:1/v1/")
    }),
  )

  it.instance(
    "persists the base URL that completed a generation for a saved model",
    Effect.gen(function* () {
      const upstream = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const path = new URL(request.url).pathname
          if (path === "/v1/models") return Response.json({ data: [{ id: MODEL }] })
          if (path === "/v1/chat/completions")
            return Response.json({ choices: [{ message: { role: "assistant", content: "OK" } }] })
          return new Response("missing", { status: 404 })
        },
      })
      try {
        const url = `http://127.0.0.1:${upstream.port}`
        const failedModel = { providerID: endpointID(url), id: MODEL }
        const saved = yield* request(
          "/config",
          json({
            provider_recovery: {
              [ProviderRecovery.key(failedModel)]: { failures: 7, next: Date.now() + 30 * 60_000 },
            },
            models: savedModel(url),
          }),
        )
        expect(saved.status).toBe(200)
        expect(
          ((yield* saved.json) as { provider_recovery?: ProviderRecovery.State }).provider_recovery?.[
            ProviderRecovery.key(failedModel)
          ]?.failures,
        ).toBe(7)

        const response = yield* probe(failedModel.providerID, { modelID: MODEL })
        expect(response.status).toBe(200)
        expect(yield* response.json).toMatchObject({ status: "ok", baseURL: `${url}/v1/` })

        const config = yield* request("/config")
        const body = (yield* config.json) as unknown as {
          provider_recovery?: ProviderRecovery.State
          models: Record<string, { url?: string }>
        }
        expect(body.models[MODEL]?.url).toBe(`${url}/v1/`)
        const answered = ProviderRecovery.decode(body.provider_recovery)
        expect(ProviderRecovery.provenAlive(answered, failedModel)).toBe(true)
        expect(ProviderRecovery.unavailable(answered, failedModel, Date.now())).toBe(false)
        expect(answered[ProviderRecovery.key(failedModel)]?.failures).toBe(7)
      } finally {
        upstream.stop(true)
      }
    }),
  )

  it.instance(
    "a probe that answers leaves a refusal of the request standing",
    Effect.gen(function* () {
      const upstream = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const path = new URL(request.url).pathname
          if (path === "/v1/models") return Response.json({ data: [{ id: MODEL }] })
          if (path === "/v1/chat/completions")
            return Response.json({ choices: [{ message: { role: "assistant", content: "OK" } }] })
          return new Response("missing", { status: 404 })
        },
      })
      try {
        const url = `http://127.0.0.1:${upstream.port}`
        const refusedModel = { providerID: endpointID(url), id: MODEL }
        const saved = yield* request(
          "/config",
          json({
            provider_recovery: {
              [ProviderRecovery.key(refusedModel)]: {
                failures: 7,
                next: Date.now() + 30 * 60_000,
                refusal: true,
                reason: "InvalidRequest HTTP 400: reasoning_effort is not supported",
              },
            },
            models: savedModel(url),
          }),
        )
        expect(saved.status).toBe(200)
        const recoveryRow = Effect.gen(function* () {
          const read = (yield* (yield* request("/config")).json) as unknown as {
            provider_recovery?: ProviderRecovery.State
          }
          return read.provider_recovery?.[ProviderRecovery.key(refusedModel)]
        })
        const beforeProbe = yield* recoveryRow
        expect(beforeProbe?.refusal).toBe(true)

        const response = yield* probe(refusedModel.providerID, { modelID: MODEL })
        expect(yield* response.json).toMatchObject({ status: "ok" })
        expect(yield* recoveryRow, "a reachability probe touched a refusal of the request it never sent").toEqual(
          beforeProbe,
        )
      } finally {
        upstream.stop(true)
      }
    }),
  )

  it.instance(
    "still answers no-url when the model genuinely has no address",
    Effect.gen(function* () {
      const catalog = yield* CatalogStore.Service
      const urlless = ProviderV2.ID.make(providerIdForUrl(undefined, "urlless"))
      yield* catalog.setLayers(urlless, [{ models: { urlless: { name: "No address" } } }])
      yield* ConfigStoreWrite.registerReload("catalog", () => Effect.void)
      expect(endpointID(undefined)).toBe(MODEL)

      try {
        const response = yield* probe(urlless, { modelID: "urlless" })
        const result = (yield* response.json) as { status: string; detail?: string }
        expect(result.status).toBe("no-url")
        expect(result.detail ?? "").toContain("Add the server address")
      } finally {
        yield* catalog.removeProvider(urlless)
      }
    }),
  )

  it.instance(
    "keeps recovery blocked when the canonical URL cannot be reloaded",
    Effect.gen(function* () {
      const upstream = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch(request) {
          const path = new URL(request.url).pathname
          if (path === "/v1/models") return Response.json({ data: [{ id: MODEL }] })
          if (path === "/v1/chat/completions")
            return Response.json({ choices: [{ message: { role: "assistant", content: "OK" } }] })
          return new Response("missing", { status: 404 })
        },
      })
      try {
        const url = `http://127.0.0.1:${upstream.port}`
        const failedModel = { providerID: endpointID(url), id: MODEL }
        const saved = yield* request(
          "/config",
          json({
            provider_recovery: {
              [ProviderRecovery.key(failedModel)]: { failures: 7, next: Date.now() + 30 * 60_000 },
            },
            models: savedModel(url),
          }),
        )
        expect(saved.status).toBe(200)

        yield* ConfigStoreWrite.registerReload("catalog", () => Effect.die(new Error("reload refused")))
        const response = yield* probe(failedModel.providerID, { modelID: MODEL })
        expect(response.status).toBe(500)

        const config = yield* request("/config")
        const body = (yield* config.json) as unknown as {
          provider_recovery?: ProviderRecovery.State
          models: Record<string, { url?: string }>
        }
        expect(body.models[MODEL]?.url).toBe(`${url}/v1/`)
        expect(body.provider_recovery?.[ProviderRecovery.key(failedModel)]?.failures).toBe(7)
      } finally {
        upstream.stop(true)
      }
    }),
  )
})
