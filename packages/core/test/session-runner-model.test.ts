import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { LLM } from "@novaclaw/llm"
import { LLMClient } from "@novaclaw/llm/route"
import { DateTime, Effect } from "effect"
import { Headers } from "effect/unstable/http"
import { Credential } from "@novaclaw/core/credential"
import { Integration } from "@novaclaw/core/integration"
import { LocalModelManager } from "@novaclaw/core/local-model-manager"
import { ModelV2 } from "@novaclaw/core/model"
import { ProbeWindow } from "@novaclaw/core/probe-window"
import { ProviderV2 } from "@novaclaw/core/provider"
import { ProjectV2 } from "@novaclaw/core/project"
import { DeviceRegistry } from "@novaclaw/core/session/device-registry"
import { SessionRunnerModel } from "@novaclaw/core/session/runner/model"
import { SessionScheduler } from "@novaclaw/core/session/scheduler"
import { ProviderSession } from "@novaclaw/core/session/runner/provider-session"
import { RepetitionFloor } from "@novaclaw/core/session/runner/repetition-floor"
import {
  healthyAlternative,
  rankByCapability,
  substitutionNotice,
  usableFallback,
} from "@novaclaw/core/session/runner/model"
import { SessionV2 } from "@novaclaw/core/session"
import { AbsolutePath } from "@novaclaw/core/schema"
import { it } from "./lib/effect"
import { stripComments } from "./lib/source-scan"

type Api =
  | {
      readonly type: "aisdk"
      readonly package: string
      readonly url?: string
      readonly settings?: Record<string, unknown>
    }
  | { readonly type: "native"; readonly url?: string; readonly settings: Record<string, unknown> }

const model = (api: Api, variants: ModelV2.Info["variants"] = []) =>
  ModelV2.Info.make({
    id: ModelV2.ID.make("test-model"),
    providerID: ProviderV2.ID.make("test-provider"),
    name: "Test model",
    api: { id: ModelV2.ID.make("api-test-model"), ...api },
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    request: {
      headers: { "x-test": "header" },
      body: { apiKey: "secret", custom_extension: { enabled: true } },
    },
    variants,
    time: { released: 0 },
    cost: [],
    status: "active",
    enabled: true,
    limit: { context: 100, output: 20 },
  })

describe("SessionRunnerModel", () => {
  test("automatic selection chooses the least loaded capable model that clears the role class", () => {
    const candidate = (id: string, taxonomy: ModelV2.Taxonomy, tools = true) =>
      ModelV2.Info.make({
        ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: `http://${id}.test/v1` }),
        id: ModelV2.ID.make(id),
        api: {
          id: ModelV2.ID.make(id),
          type: "aisdk",
          package: "@ai-sdk/openai-compatible",
          url: `http://${id}.test/v1`,
          settings: {},
        },
        capabilities: { tools, input: ["text"], output: ["text"] },
        taxonomy,
      })
    const preferred = candidate("preferred", "smart")
    const idle = candidate("idle", "usual")
    const tooWeak = candidate("weak", "fast")
    const noTools = candidate("chat", "smart", false)
    const snapshot = (model: ModelV2.Info, work: number) =>
      ({
        deviceKey: SessionRunnerModel.deviceKeyFor(model),
        concurrency: 2,
        inFlightInteractive: Array.from({ length: work }, (_, index) => `s${index}`),
        inFlightBatch: [],
        waiting: [],
        queue: [],
      }) as never

    expect(
      String(
        SessionRunnerModel.leastLoaded({
          available: [preferred, idle, tooWeak, noTools],
          preferred,
          taxonomy: "usual",
          tools: true,
          devices: [snapshot(preferred, 2), snapshot(idle, 0)],
        })?.id,
      ),
    ).toBe("idle")
  })

  test("a class floor never vetoes work when no capable model clears it", () => {
    const weak = ModelV2.Info.make({
      ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "http://weak.test/v1" }),
      taxonomy: "fast",
    })
    expect(SessionRunnerModel.leastLoaded({ available: [weak], taxonomy: "smart", tools: true, devices: [] })).toBe(
      weak,
    )
  })

  test("a SPECIAL model is never chosen, not even as the last-resort fallback", () => {
    const special = ModelV2.Info.make({
      ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "http://test-model.test/v1" }),
      taxonomy: "special",
    })
    expect(SessionRunnerModel.leastLoaded({ available: [special], tools: true, devices: [] })).toBeUndefined()
    expect(
      SessionRunnerModel.leastLoaded({ available: [special], taxonomy: "usual", tools: true, devices: [] }),
    ).toBeUndefined()
    const usable = ModelV2.Info.make({
      ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "http://test-model.test/v1" }),
      taxonomy: "usual",
    })
    expect(SessionRunnerModel.leastLoaded({ available: [usable], tools: true, devices: [] })).toBe(usable)
  })

  it.effect("asks the managed runtime to prepare the selected model before the provider request", () =>
    Effect.gen(function* () {
      const calls: LocalModelManager.ModelRequest[] = []
      const manager: LocalModelManager.Interface = {
        status: () => Effect.die("unused"),
        install: () => Effect.die("unused"),
        stop: () => Effect.die("unused"),
        ensure: (request) => Effect.sync(() => calls.push(request)),
      }
      const selected = model({
        type: "aisdk",
        package: "@ai-sdk/openai-compatible",
        url: "http://127.0.0.1:11343/v1",
      })

      yield* SessionRunnerModel.ensureManagedModel(manager, selected)

      expect(calls).toEqual([
        {
          providerID: "test-provider",
          modelID: "test-model",
          apiModelID: "api-test-model",
          baseURL: "http://127.0.0.1:11343/v1",
          context: 100,
        },
      ])
    }),
  )

  it.effect("maps catalog OpenAI AI SDK models into native Responses routes", () =>
    Effect.gen(function* () {
      const resolved = yield* SessionRunnerModel.fromCatalogModel(
        model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
      )

      expect(resolved).toMatchObject({ id: "api-test-model", provider: "test-provider" })
      expect(resolved.route).toMatchObject({
        id: "openai-responses",
        endpoint: { baseURL: "https://openai.example/v1" },
        defaults: {
          headers: { "x-test": "header" },
          limits: { context: 100, output: 20 },
          http: { body: { custom_extension: { enabled: true } } },
        },
      })
    }),
  )


  it.effect("nothing measured and nothing configured leaves the model on its native channel", () =>
    Effect.gen(function* () {
      const resolved = yield* SessionRunnerModel.fromCatalogModel(
        model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
      )
      expect(resolved.compatibility?.toolChannel).toBeUndefined()
    }),
  )

  it.effect("a measurement selects the channel when the operator has said nothing", () =>
    Effect.gen(function* () {
      const resolved = yield* SessionRunnerModel.fromCatalogModel(
        model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
        undefined,
        "prompted",
      )
      expect(resolved.compatibility?.toolChannel).toBe("prompted")
    }),
  )

  it.effect("🔴 the OPERATOR's configured channel beats the measurement", () =>
    Effect.gen(function* () {
      const configured = ModelV2.Info.make({
        ...model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
        request: { headers: {}, body: { toolChannel: "native" } },
      })
      const resolved = yield* SessionRunnerModel.fromCatalogModel(configured, undefined, "prompted")
      expect(resolved.compatibility?.toolChannel).toBe("native")
    }),
  )

  it.effect("🔴 the knob never reaches the wire as a provider parameter", () =>
    Effect.gen(function* () {
      const configured = ModelV2.Info.make({
        ...model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
        request: { headers: {}, body: { toolChannel: "prompted", custom_extension: { enabled: true } } },
      })
      const resolved = yield* SessionRunnerModel.fromCatalogModel(configured)
      expect(resolved.route.defaults.http?.body).toEqual({ custom_extension: { enabled: true } })
    }),
  )

  it.effect("🔴 a configured thinking effort is fit to what the endpoint accepts, not passed through raw", () =>
    Effect.gen(function* () {
      const configured = ModelV2.Info.make({
        ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "http://spark.test:8010/v1" }),
        request: { headers: {}, body: { reasoning_effort: "high", custom_extension: { enabled: true } } },
      })
      const resolved = yield* SessionRunnerModel.fromCatalogModel(
        configured,
        undefined,
        undefined,
        undefined,
        true,
        ["none", "low", "medium", "xhigh"],
      )
      expect(resolved.route.defaults.http?.body).toEqual({ custom_extension: { enabled: true } })
      const wire = (request: ReturnType<typeof LLM.request>) =>
        LLMClient.prepare(request).pipe(Effect.map((prepared) => JSON.parse(prepared.bodyText!) as Record<string, unknown>))
      expect((yield* wire(LLM.request({ model: resolved, prompt: "hi" }))).reasoning_effort).toBe("xhigh")
      const short = LLM.request({ model: resolved, prompt: "hi", providerOptions: { openai: { reasoningEffort: "none" } } })
      expect((yield* wire(short)).reasoning_effort).toBe("none")
    }),
  )

  it.effect("the Anthropic route keeps a configured reasoning_effort in its raw body, as before", () =>
    Effect.gen(function* () {
      const configured = ModelV2.Info.make({
        ...model({ type: "aisdk", package: "@ai-sdk/anthropic", url: "https://anthropic.example/v1" }),
        request: { headers: {}, body: { reasoning_effort: "high" } },
      })
      const resolved = yield* SessionRunnerModel.fromCatalogModel(configured)
      expect(resolved.route.defaults.http?.body).toEqual({ reasoning_effort: "high" })
    }),
  )

  it.effect("marks the official DeepSeek endpoint as requiring reasoning-content replay", () =>
    Effect.gen(function* () {
      const resolved = yield* SessionRunnerModel.fromCatalogModel(
        model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "https://api.deepseek.com/v1" }),
      )
      expect(resolved.compatibility?.reasoningContent).toBe("required")
    }),
  )

  it.effect("lets an operator override reasoning-content replay and keeps the knob off the wire", () =>
    Effect.gen(function* () {
      const configured = ModelV2.Info.make({
        ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "https://api.deepseek.com/v1" }),
        request: {
          headers: {},
          body: { reasoningContent: "optional", custom_extension: { enabled: true } },
        },
      })
      const resolved = yield* SessionRunnerModel.fromCatalogModel(configured)
      expect(resolved.compatibility?.reasoningContent).toBe("optional")
      expect(resolved.route.defaults.http?.body).toEqual({
        custom_extension: { enabled: true },
        repetition_penalty: 1.05,
      })
    }),
  )

  it.effect("prefers a live probed window over the catalog context limit", () =>
    Effect.gen(function* () {
      ProbeWindow.clear()
      ProbeWindow.remember("test-provider", "test-model", 32768)
      const probed = yield* SessionRunnerModel.fromCatalogModel(
        model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
      )
      expect(probed.route.defaults.limits).toMatchObject({ context: 32768, output: 20 })

      ProbeWindow.clear()
      ProbeWindow.remember("other-provider", "test-model", 4096)
      const fallback = yield* SessionRunnerModel.fromCatalogModel(
        model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
      )
      expect(fallback.route.defaults.limits).toMatchObject({ context: 100, output: 20 })
      ProbeWindow.clear()
    }),
  )

  it.effect("keeps catalog apiKey credentials out of provider JSON", () =>
    Effect.gen(function* () {
      const resolved = yield* SessionRunnerModel.fromCatalogModel(
        model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
      )
      const prepared = yield* LLMClient.prepare(LLM.request({ model: resolved, prompt: "Hello" }))

      expect(JSON.stringify(prepared.body)).not.toContain("apiKey")
      expect(JSON.stringify(prepared.body)).not.toContain("secret")
    }),
  )

  it.effect("🔴 the projected endpoint credential is the ONLY source of auth", () =>
    Effect.gen(function* () {
      const withBoth = yield* SessionRunnerModel.fromCatalogModel(
        ModelV2.Info.make({
          ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "https://compatible.example/v1" }),
          apiKey: "endpoint-secret",
          request: { headers: {}, body: { apiKey: "inline-body-secret" } },
        }),
      )
      const headers = yield* withBoth.route.auth.apply({
        request: LLM.request({ model: withBoth, prompt: "Hello" }),
        method: "POST",
        url: "https://compatible.example/v1/chat/completions",
        body: "{}",
        headers: Headers.empty,
      })
      expect(headers.authorization).toBe("Bearer endpoint-secret")

      const inlineOnly = yield* SessionRunnerModel.fromCatalogModel(
        ModelV2.Info.make({
          ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "https://compatible.example/v1" }),
          request: { headers: {}, body: { apiKey: "inline-body-secret" } },
        }),
      )
      const withoutRow = yield* inlineOnly.route.auth.apply({
        request: LLM.request({ model: inlineOnly, prompt: "Hello" }),
        method: "POST",
        url: "https://compatible.example/v1/chat/completions",
        body: "{}",
        headers: Headers.empty,
      })
      expect(withoutRow.authorization).toBeUndefined()
    }),
  )

  it.effect("uses merged API settings for OpenAI-compatible auth and request defaults", () =>
    Effect.gen(function* () {
      const resolved = yield* SessionRunnerModel.fromCatalogModel(
        ModelV2.Info.make({
          ...model({
            type: "aisdk",
            package: "@ai-sdk/openai-compatible",
            url: "https://compatible.example/v1",
            settings: { compatibility: "strict" },
          }),
          apiKey: "settings-secret",
          request: { headers: {}, body: {} },
        }),
      )
      const request = LLM.request({ model: resolved, prompt: "Hello" })
      const headers = yield* resolved.route.auth.apply({
        request,
        method: "POST",
        url: "https://compatible.example/v1/chat/completions",
        body: "{}",
        headers: Headers.empty,
      })

      expect(headers.authorization).toBe("Bearer settings-secret")
      expect(resolved.route.defaults.http?.body).toEqual({ repetition_penalty: 1.05 })
    }),
  )

  it.effect("overlays selected OpenAI Session variant bodies", () =>
    Effect.gen(function* () {
      const catalog = model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }, [
        {
          id: ModelV2.VariantID.make("high"),
          headers: { "x-variant": "high" },
          body: {
            store: false,
            service_tier: "priority",
            temperature: 0.2,
            reasoning: { effort: "high" },
          },
        },
      ])
      const session = SessionV2.Info.make({
        id: SessionV2.ID.make("ses_model_variant"),
        slug: "test",
        version: "test",
        title: "test",
        model: {
          id: catalog.id,
          providerID: catalog.providerID,
          variant: ModelV2.VariantID.make("high"),
        },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
        location: { directory: AbsolutePath.make("/project") },
      })

      const resolved = yield* SessionRunnerModel.resolve(session, catalog)

      expect(resolved.route.defaults.headers).toMatchObject({ "x-test": "header", "x-variant": "high" })
      expect(resolved.route.defaults.generation).toMatchObject({ temperature: 0.2 })
      expect(resolved.route.defaults.http?.body).toEqual({
        custom_extension: { enabled: true },
        store: false,
        service_tier: "priority",
        reasoning: { effort: "high" },
      })
    }),
  )

  it.effect("overlays selected OpenAI-compatible Session variant bodies", () =>
    Effect.gen(function* () {
      const catalog = model(
        { type: "aisdk", package: "@ai-sdk/openai-compatible", url: "https://compatible.example/v1" },
        [
          {
            id: ModelV2.VariantID.make("high"),
            headers: {},
            body: { store: false, reasoning_effort: "high" },
          },
        ],
      )
      const session = SessionV2.Info.make({
        id: SessionV2.ID.make("ses_compatible_variant"),
        slug: "test",
        version: "test",
        title: "test",
        model: { id: catalog.id, providerID: catalog.providerID, variant: ModelV2.VariantID.make("high") },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
        location: { directory: AbsolutePath.make("/project") },
      })

      const resolved = yield* SessionRunnerModel.resolve(session, catalog)

      expect(resolved.route.defaults.http?.body).toEqual({
        custom_extension: { enabled: true },
        store: false,
        repetition_penalty: 1.05,
      })
      expect(resolved.route.defaults.providerOptions?.openai).toEqual({ reasoningEffort: "high" })
    }),
  )

  describe("learned session affinity", () => {
    afterEach(() => ProviderSession.clearAffinity())
    const gatewayModel = ModelV2.Info.make({
      ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "https://gateway.example/v1" }),
      request: { headers: { "x-config": "kept" }, body: {} },
    })
    const sessionWith = (id: string) =>
      SessionV2.Info.make({
        id: SessionV2.ID.make(id),
        slug: "test",
        version: "test",
        title: "test",
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
        location: { directory: AbsolutePath.make("/project") },
      })

    it.effect("a learned header reaches the route defaults with the conversation's own id", () =>
      Effect.gen(function* () {
        const before = yield* SessionRunnerModel.resolve(sessionWith("ses_conversation"), gatewayModel)
        expect(before.route.defaults.headers).not.toHaveProperty("x-acme-session")

        ProviderSession.rememberAffinity("https://gateway.example/v1", "x-acme-session")
        const header = ProviderSession.affinityHeaderFor("https://gateway.example/v1", undefined)
        const resolved = yield* SessionRunnerModel.resolve(
          sessionWith("ses_conversation"),
          gatewayModel,
          undefined,
          undefined,
          undefined,
          header,
        )
        expect(resolved.route.defaults.headers).toMatchObject({
          "x-config": "kept",
          "x-acme-session": "ses_conversation",
        })
        expect(resolved.route.defaults.http?.headers).toMatchObject({
          "x-acme-session": "ses_conversation",
        })
      }),
    )

    it.effect("leaves an endpoint with no learned header exactly as configured", () =>
      Effect.gen(function* () {
        const local = ModelV2.Info.make({
          ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "http://127.0.0.1:8000/v1" }),
          request: { headers: { "x-config": "kept" }, body: {} },
        })
        const resolved = yield* SessionRunnerModel.resolve(sessionWith("ses_local"), local)
        expect(resolved.route.defaults.headers).not.toHaveProperty("x-acme-session")
      }),
    )
  })

  describe("the endpoint's learned repetition_penalty refusal", () => {
    afterEach(() => RepetitionFloor.clearFloorRejections())
    const goModel = ModelV2.Info.make({
      ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "https://gateway.example/v1" }),
      request: { headers: {}, body: {} },
    })

    it.effect("sends the floor by default, and omits it once the endpoint has refused it", () =>
      Effect.gen(function* () {
        const before = yield* SessionRunnerModel.fromCatalogModel(goModel)
        expect(before.route.defaults.http?.body).toMatchObject({ repetition_penalty: 1.05 })

        const persisted = yield* SessionRunnerModel.fromCatalogModel(goModel, undefined, undefined, undefined, true)
        expect(persisted.route.defaults.http?.body).not.toHaveProperty("repetition_penalty")

        RepetitionFloor.rememberFloorRejected("https://gateway.example/v1")
        const remembered = yield* SessionRunnerModel.fromCatalogModel(goModel)
        expect(remembered.route.defaults.http?.body).not.toHaveProperty("repetition_penalty")
      }),
    )

    it.effect("leaves a different endpoint's floor untouched", () =>
      Effect.gen(function* () {
        RepetitionFloor.rememberFloorRejected("https://gateway.example/v1")
        const local = ModelV2.Info.make({
          ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "http://127.0.0.1:8000/v1" }),
          request: { headers: {}, body: {} },
        })
        const resolved = yield* SessionRunnerModel.fromCatalogModel(local)
        expect(resolved.route.defaults.http?.body).toMatchObject({ repetition_penalty: 1.05 })
      }),
    )
  })

  describe("choosing a model when the chosen one cannot serve", () => {
    const m = (id: string) => ({ providerID: "p", id })
    const all = (m: { id: string }) => true
    const same = (a: { id: string }, b: { id: string }) => a.id === b.id

    test("unavailable: the instance default is preferred when it can serve", () => {
      expect(usableFallback({ fallback: m("default"), available: [m("other")], supported: all })).toEqual(m("default"))
    })

    test("unavailable: an UNSUPPORTED default is skipped for one that works", () => {
      const supported = (x: { id: string }) => x.id !== "default"
      expect(usableFallback({ fallback: m("default"), available: [m("ok")], supported })).toEqual(m("ok"))
    })

    test("unavailable: nothing usable answers undefined rather than a wrong model", () => {
      expect(usableFallback({ fallback: undefined, available: [], supported: all })).toBeUndefined()
    })

    test("unhealthy: routes to the default when it is healthy", () => {
      expect(
        healthyAlternative({
          selected: m("sick"),
          fallback: m("default"),
          available: [m("default")],
          supported: all,
          sick: (x) => x.id === "sick",
          same,
        }),
      ).toEqual(m("default"))
    })

    test("🔴 unhealthy: never routes onto a model that is ALSO sick", () => {
      expect(
        healthyAlternative({
          selected: m("sick"),
          fallback: m("alsoSick"),
          available: [m("alsoSick"), m("good")],
          supported: all,
          sick: (x) => x.id.includes("ick"),
          same,
        }),
      ).toEqual(m("good"))
    })

    test("🔴 unhealthy: when the DEFAULT is the thing that is down, stay put", () => {
      expect(
        healthyAlternative({
          selected: m("sick"),
          fallback: m("sick"),
          available: [m("sick")],
          supported: all,
          sick: () => true,
          same,
        }),
      ).toBeUndefined()
    })

    test("🔴 unhealthy: never 'falls back' onto the selected model itself", () => {
      expect(
        healthyAlternative({
          selected: m("only"),
          fallback: undefined,
          available: [m("only")],
          supported: all,
          sick: () => false,
          same,
        }),
      ).toBeUndefined()
    })
  })

  describe("closest-capability substitute", () => {
    const cap = (over: Partial<{ tools: boolean; input: string[]; output: string[] }>) => ({
      tools: true,
      input: ["text"],
      output: ["text"],
      ...over,
    })
    const info = (id: string, capabilities: ReturnType<typeof cap>) =>
      ({ providerID: "p", id, capabilities }) as unknown as ModelV2.Info
    const pref = (id: string) => ({ providerID: "p", id }) as unknown as ModelV2.Ref
    const ids = (models: readonly ModelV2.Info[]) => models.map((model) => String(model.id))

    test("ranks by capability distance, not by catalog order", () => {
      const required = cap({ input: ["text", "image"] })
      const far = info("far", cap({ input: ["text"], output: ["text", "image"] }))
      const close = info("close", cap({ input: ["text", "image"] }))
      expect(ids(rankByCapability(required, [far, close]))).toEqual(["close", "far"])
    })

    test("the instance default breaks a TIE only", () => {
      const required = cap({})
      const exact = info("exact", cap({}))
      const other = info("other", cap({}))
      expect(ids(rankByCapability(required, [exact, other], pref("other")))).toEqual(["other", "exact"])
      const nearer = info("nearer", cap({}))
      const farther = info("farther", cap({ input: ["text", "image"] }))
      expect(ids(rankByCapability(required, [farther, nearer], pref("farther")))).toEqual(["nearer", "farther"])
    })

    test("the order is TOTAL, so which snapshot arrived cannot decide", () => {
      const required = cap({})
      const a = info("a", cap({}))
      const b = info("b", cap({}))
      expect(ids(rankByCapability(required, [b, a]))).toEqual(["a", "b"])
      expect(ids(rankByCapability(required, [a, b]))).toEqual(["a", "b"])
    })
  })

  describe("the substitution notice", () => {
    test("switched-off names the repair only the owner can make", () => {
      const text = substitutionNotice({ assigned: "local/qwen", ran: "cloud/deepseek", reason: "disabled" })
      expect(text).toContain("local/qwen")
      expect(text).toContain("cloud/deepseek")
      expect(text).toContain("switched off")
      expect(text).toContain("Settings → Models")
      expect(text).toContain("no one else may")
    })

    test("unreachable promises a retry rather than sending the user to a switch", () => {
      const text = substitutionNotice({ assigned: "local/qwen", ran: "cloud/deepseek", reason: "unavailable" })
      expect(text).toContain("could not be reached")
      expect(text).toContain("retrying")
      expect(text).not.toContain("Settings → Models")
    })

    test("🔴 the notice carries the last failure's diagnostic when there is one", () => {
      const text = substitutionNotice({
        assigned: "local/qwen",
        ran: "cloud/deepseek",
        reason: "unhealthy",
        detail: "Transport HTTP 500: Upstream request failed",
      })
      expect(text).toContain("(Transport HTTP 500: Upstream request failed)")
      expect(text).toContain("could not be reached")
      const bare = substitutionNotice({ assigned: "local/qwen", ran: "cloud/deepseek", reason: "unhealthy" })
      expect(bare).toContain("could not be reached, so")
      expect(bare).not.toContain("(")
      const off = substitutionNotice({
        assigned: "local/qwen",
        ran: "cloud/deepseek",
        reason: "disabled",
        detail: "Transport HTTP 500: Upstream request failed",
      })
      expect(off).not.toContain("Upstream request failed")
    })

    test("🔴 the chat notice reads the assigned display name, never the catalog id", () => {
      const runner = fs
        .readFileSync(path.join(import.meta.dir, "../src/session/runner/llm.ts"), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1")
      expect(runner).toContain("substituted.requestedName")
      expect(runner).not.toContain("String(substituted.requested.id)")
    })
  })

  test("resolve asks BOTH fallback decisions, and the health one is not guarded on session.model", () => {
    const source = fs
      .readFileSync(path.join(import.meta.dir, "../src/session/runner/model.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1")
    const resolve = source.slice(source.indexOf('SessionRunnerModel.resolve"'))
    expect(resolve).toContain("usableFallback({")
    expect(resolve).toContain("healthyAlternative({")
    const health = resolve.slice(resolve.indexOf("healthyAlternative({") - 600, resolve.indexOf("healthyAlternative({"))
    expect(health).not.toMatch(/if \(selected && session\.model\)/)
  })

  it.effect("a resolved model's `id` is the API id, NOT the catalog id", () =>
    Effect.gen(function* () {
      const catalogEntry = model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" })
      const resolved = yield* SessionRunnerModel.fromCatalogModel(catalogEntry)
      expect(String(resolved.id)).toBe("api-test-model")
      expect(String(catalogEntry.id)).toBe("test-model")
      expect(String(resolved.id)).not.toBe(String(catalogEntry.id))
      expect(String(resolved.provider)).toBe(String(catalogEntry.providerID))
    }),
  )

  it.effect("rejects an explicit unavailable Session variant during model resolution", () =>
    Effect.gen(function* () {
      const catalog = model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" })
      const session = SessionV2.Info.make({
        id: SessionV2.ID.make("ses_model_variant_unavailable"),
        slug: "test",
        version: "test",
        title: "test",
        model: {
          id: catalog.id,
          providerID: catalog.providerID,
          variant: ModelV2.VariantID.make("unknown"),
        },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
        location: { directory: AbsolutePath.make("/project") },
      })

      const failure = yield* SessionRunnerModel.resolve(session, catalog).pipe(Effect.flip)

      expect(failure).toMatchObject({
        _tag: "SessionRunnerModel.VariantUnavailableError",
        providerID: "test-provider",
        modelID: "test-model",
        variant: "unknown",
      })
      expect(failure.message).toBe("Variant unavailable for test-provider/test-model: unknown")
    }),
  )

  it.effect("overlays selected Anthropic Session variant bodies", () =>
    Effect.gen(function* () {
      const catalog = model({ type: "aisdk", package: "@ai-sdk/anthropic", url: "https://anthropic.example/v1" }, [
        {
          id: ModelV2.VariantID.make("high"),
          headers: {},
          body: { thinking: { type: "enabled", budget_tokens: 12000 } },
        },
      ])
      const session = SessionV2.Info.make({
        id: SessionV2.ID.make("ses_anthropic_variant"),
        slug: "test",
        version: "test",
        title: "test",
        model: { id: catalog.id, providerID: catalog.providerID, variant: ModelV2.VariantID.make("high") },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: DateTime.makeUnsafe(0), updated: DateTime.makeUnsafe(0) },
        location: { directory: AbsolutePath.make("/project") },
      })

      const resolved = yield* SessionRunnerModel.resolve(session, catalog)

      expect(resolved.route.defaults.http?.body).toEqual({
        custom_extension: { enabled: true },
        thinking: { type: "enabled", budget_tokens: 12000 },
      })
    }),
  )

  it.effect("maps catalog Anthropic AI SDK models into native routes", () =>
    Effect.gen(function* () {
      const resolved = yield* SessionRunnerModel.fromCatalogModel(
        model({ type: "aisdk", package: "@ai-sdk/anthropic", url: "https://anthropic.example/v1" }),
      )

      expect(resolved.route).toMatchObject({
        id: "anthropic-messages",
        endpoint: { baseURL: "https://anthropic.example/v1" },
      })
    }),
  )

  it.effect("uses resolved credentials for bearer auth", () =>
    Effect.gen(function* () {
      const resolved = yield* SessionRunnerModel.fromCatalogModel(
        ModelV2.Info.make({
          ...model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
          request: { headers: {}, body: {} },
        }),
        Credential.Key.make({ type: "key", key: "secret" }),
      )
      const request = LLM.request({ model: resolved, prompt: "Hello" })
      const headers = yield* resolved.route.auth.apply({
        request,
        method: "POST",
        url: "https://openai.example/v1/responses",
        body: "{}",
        headers: Headers.empty,
      })

      expect(headers.authorization).toBe("Bearer secret")
    }),
  )

  it.effect("prefers stored credentials over configured auth", () =>
    Effect.gen(function* () {
      const credential = Credential.Key.make({ type: "key", key: "stored-secret", metadata: { tenant: "work" } })
      const resolved = yield* SessionRunnerModel.fromCatalogModel(
        ModelV2.Info.make({
          ...model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
          request: { headers: {}, body: { apiKey: "configured-secret" } },
        }),
        credential,
      )
      const headers = yield* resolved.route.auth.apply({
        request: LLM.request({ model: resolved, prompt: "Hello" }),
        method: "POST",
        url: "https://openai.example/v1/responses",
        body: "{}",
        headers: Headers.empty,
      })

      expect(headers.authorization).toBe("Bearer stored-secret")
      expect(resolved.route.defaults.http?.body).toEqual({ tenant: "work" })
    }),
  )

  it.effect("does not project OAuth account metadata into the request body", () =>
    Effect.gen(function* () {
      const resolved = yield* SessionRunnerModel.fromCatalogModel(
        ModelV2.Info.make({
          ...model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
          request: { headers: {}, body: {} },
        }),
        Credential.OAuth.make({
          type: "oauth",
          methodID: Integration.MethodID.make("device"),
          access: "secret",
          refresh: "refresh",
          expires: Date.now() + 60_000,
          metadata: { server: "https://console.example", orgID: "org_123" },
        }),
      )

      expect(resolved.route.defaults.http?.body).toEqual({})
    }),
  )

  it.effect("rejects catalog APIs without a native route", () =>
    Effect.gen(function* () {
      const failure = yield* SessionRunnerModel.fromCatalogModel(
        model({ type: "aisdk", package: "@ai-sdk/google", url: "https://google.example/v1" }),
      ).pipe(Effect.flip)

      expect(failure).toMatchObject({
        _tag: "SessionRunnerModel.UnsupportedApiError",
        providerID: "test-provider",
        modelID: "test-model",
        api: "aisdk:@ai-sdk/google",
      })
      expect(failure.message).toBe("Unsupported API for test-provider/test-model: aisdk:@ai-sdk/google")
    }),
  )

  it.effect("reports whether a catalog model has a supported native route", () =>
    Effect.sync(() => {
      expect(
        SessionRunnerModel.supported(
          model({ type: "aisdk", package: "@ai-sdk/openai", url: "https://openai.example/v1" }),
        ),
      ).toBe(true)
      expect(
        SessionRunnerModel.supported(
          model({ type: "aisdk", package: "@ai-sdk/google", url: "https://google.example/v1" }),
        ),
      ).toBe(false)
      expect(SessionRunnerModel.supported(model({ type: "native", settings: {} }))).toBe(false)
    }),
  )
})

describe("deviceKeyFor — a DEVICE is a model running somewhere, not a backend", () => {
  const named = (id: string, providerID: string, url?: string) =>
    ModelV2.Info.make({
      ...model(
        url === undefined
          ? { type: "native", settings: {} }
          : { type: "aisdk", package: "@ai-sdk/openai-compatible", url },
      ),
      id: ModelV2.ID.make(id),
      providerID: ProviderV2.ID.make(providerID),
    })

  it.effect("two models on ONE backend are TWO devices", () =>
    Effect.sync(() => {
      const a = SessionRunnerModel.deviceKeyFor(named("holo3.1", "spark-holo", "http://192.168.178.40:8010/v1"))
      const b = SessionRunnerModel.deviceKeyFor(named("qwen3.6-35b", "dgx-spark", "http://192.168.178.40:8010/v1"))
      expect(a).not.toBe(b)
    }),
  )

  it.effect("normalizes the three ways two catalog entries for one server differ", () =>
    Effect.sync(() => {
      const canonical = SessionRunnerModel.deviceKeyFor(named("m", "p", "http://192.168.178.40:8010/v1"))
      for (const url of [
        "http://192.168.178.40:8010/v1/",
        "http://192.168.178.40:8010",
        "HTTP://192.168.178.40:8010/V1",
        "http://192.168.178.40:8010/v1/chat/completions",
      ])
        expect(SessionRunnerModel.deviceKeyFor(named("m", "p", url))).toBe(canonical)
    }),
  )

  it.effect("two catalog entries for the SAME upstream model are two devices, which is the VIP seat", () =>
    Effect.sync(() => {
      const shared = ModelV2.Info.make({
        ...model({ type: "aisdk", package: "@ai-sdk/openai-compatible", url: "http://192.168.178.40:8010/v1" }),
        id: ModelV2.ID.make("qwen3.8-flash-next"),
        providerID: ProviderV2.ID.make("192-168-178-40-8010-v1"),
        api: {
          id: ModelV2.ID.make("qwen3.8-flash-next"),
          type: "aisdk",
          package: "@ai-sdk/openai-compatible",
          url: "http://192.168.178.40:8010/v1",
        },
      })
      const vip = ModelV2.Info.make({
        ...shared,
        id: ModelV2.ID.make("qwen3.8-flash-next-copy-3"),
        api: { ...shared.api, id: ModelV2.ID.make("qwen3.8-flash-next") },
      })

      const sharedKey = SessionRunnerModel.deviceKeyFor(shared)
      const vipKey = SessionRunnerModel.deviceKeyFor(vip)
      expect(vipKey).not.toBe(sharedKey)
      expect(sharedKey).toBe("192-168-178-40-8010-v1/qwen3.8-flash-next")
      expect(vipKey).toBe("192-168-178-40-8010-v1/qwen3.8-flash-next-copy-3")
    }),
  )

  it.effect("one model stays one device however its gateway URL is spelled", () =>
    Effect.sync(() => {
      const base = SessionRunnerModel.deviceKeyFor(named("m", "p", "http://192.168.178.40:8010/v1"))
      expect(SessionRunnerModel.deviceKeyFor(named("m", "p", "http://192.168.178.40:8011/v1"))).toBe(base)
      expect(SessionRunnerModel.deviceKeyFor(named("m", "p", "http://192.168.178.41:8010/v1"))).toBe(base)
      expect(SessionRunnerModel.deviceKeyFor(named("m", "p", "https://192.168.178.40:8010/v1"))).toBe(base)
    }),
  )

  it.effect("models with no endpoint keep a per-model key", () =>
    Effect.sync(() => {
      expect(SessionRunnerModel.deviceKeyFor(named("a", "openai"))).toBe("openai/a")
      expect(SessionRunnerModel.deviceKeyFor(named("b", "openai"))).toBe("openai/b")
    }),
  )

  it.effect("a malformed endpoint falls back to the per-model key instead of throwing", () =>
    Effect.sync(() => {
      expect(SessionRunnerModel.deviceKeyFor(named("m", "p", "not a url"))).toBe("p/m")
    }),
  )

  const spark: DeviceRegistry.EndpointMap = DeviceRegistry.endpointMap({
    spark: { endpoints: ["http://192.168.178.40:8010", "http://192.168.178.40:8011"] },
  })

  it.effect("a registered Device no longer merges two models into one budget", () =>
    Effect.sync(() => {
      const vllm = SessionRunnerModel.deviceKeyFor(named("holo3.1", "spark-holo", "http://192.168.178.40:8010/v1"), {
        endpoints: spark,
      })
      const llama = SessionRunnerModel.deviceKeyFor(named("gemma", "spark-gguf", "http://192.168.178.40:8011/v1"), {
        endpoints: spark,
      })
      expect(vllm).toBe("spark-holo/holo3.1")
      expect(llama).toBe("spark-gguf/gemma")
      expect(SessionRunnerModel.deviceKeyFor(named("gemma", "spark-gguf", "http://192.168.178.40:8011/v1"))).not.toBe(
        SessionRunnerModel.deviceKeyFor(named("holo3.1", "spark-holo", "http://192.168.178.40:8010/v1")),
      )
    }),
  )

  it.effect("an endpoint override cannot rename a model's budget", () =>
    Effect.sync(() => {
      expect(
        SessionRunnerModel.deviceKeyFor(named("m", "p", "http://192.168.178.41:8010/v1"), { endpoints: spark }),
      ).toBe("p/m")
    }),
  )

  it.effect("an unknown pin cannot mint a scheduler capacity namespace", () =>
    Effect.sync(() => {
      const model = named("holo3.1", "spark-holo", "http://192.168.178.40:8010/v1")
      expect(
        SessionRunnerModel.resolveDevicePlacement({
          selected: model,
          available: [model],
          declared: "never-registered",
          endpoints: spark,
        }),
      ).toEqual({ _tag: "refused", reason: "unknown" })
    }),
  )

  it.effect("a known Device refuses a model it cannot serve", () =>
    Effect.sync(() => {
      const model = named("holo3.1", "spark-holo", "http://192.168.178.41:8010/v1")
      expect(
        SessionRunnerModel.resolveDevicePlacement({
          selected: model,
          available: [model],
          declared: "spark",
          declaredKnown: true,
          endpoints: spark,
        }),
      ).toEqual({ _tag: "refused", reason: "incompatible" })
    }),
  )

  it.effect("a valid pin selects the same model on that Device and derives the real key", () =>
    Effect.sync(() => {
      const laptop = named("holo3.1", "laptop-holo", "http://192.168.178.41:8010/v1")
      const onSpark = named("holo3.1", "spark-holo", "http://192.168.178.40:8010/v1")
      const placement = SessionRunnerModel.resolveDevicePlacement({
        selected: laptop,
        available: [laptop, onSpark],
        declared: "spark-holo/holo3.1",
        declaredKnown: true,
        endpoints: spark,
      })
      expect(placement).toMatchObject({ _tag: "placed", model: onSpark, key: "spark-holo/holo3.1" })
    }),
  )

  it.effect("an empty declaration uses automatic endpoint placement", () =>
    Effect.sync(() => {
      const model = named("m", "p", "http://192.168.178.40:8010/v1")
      expect(
        SessionRunnerModel.resolveDevicePlacement({ selected: model, available: [model], declared: "" }),
      ).toMatchObject({ _tag: "placed", key: "p/m" })
    }),
  )
})

describe("the runner CONSULTS the device key (source ratchet)", () => {
  const runnerSource = () => {
    const file = path.resolve(import.meta.dir, "../src/session/runner/llm.ts")
    const raw = fs.readFileSync(file, "utf8")
    expect(raw.length).toBeGreaterThan(10_000)
    const code = stripComments(raw)
    expect(code).toContain("scheduledDevice: resolvedModel.device")
    return code
  }

  const modelSource = () => {
    const file = path.resolve(import.meta.dir, "../src/session/runner/model.ts")
    const raw = fs.readFileSync(file, "utf8")
    expect(raw.length).toBeGreaterThan(10_000)
    return stripComments(raw)
  }

  it.effect("computes scheduling facts from SessionRunnerModel.device, not from the wire model id", () =>
    Effect.sync(() => {
      const code = runnerSource()
      const line = code.split("\n").find((text) => text.includes("models.resolveWithDevice("))
      expect(line).toBeDefined()
      expect(line).toContain("models.resolveWithDevice(")
    }),
  )

  it.effect("resolves and refuses a Device pin before provider dispatch can start", () =>
    Effect.sync(() => {
      const code = runnerSource()
      const placement = code.indexOf("models.resolveWithDevice(")
      const dispatch = code.indexOf("ProviderDispatch.generate(")
      expect(placement).toBeGreaterThan(0)
      expect(dispatch).toBeGreaterThan(placement)
    }),
  )

  it.effect("chooses a pinned catalog placement before resolving the automatic provider route", () =>
    Effect.sync(() => {
      const code = modelSource()
      const compound = code.indexOf('const resolveWithDevice: Interface["resolveWithDevice"]')
      const pin = code.indexOf('if (session.device !== undefined && session.device !== "")', compound)
      const automatic = code.indexOf("base.resolve(session, options)", compound)
      expect(compound).toBeGreaterThan(0)
      expect(pin).toBeGreaterThan(compound)
      expect(automatic).toBeGreaterThan(pin)
    }),
  )

  it.effect("has no scheduler-key fallback after the placement decision", () =>
    Effect.sync(() => {
      const code = runnerSource()
      expect(code).not.toContain("deviceKey: scheduledDevice?.key ??")
      expect(code).not.toContain("scheduledDevice?.key")
      expect(code).toContain("turnSeat(session.id as string, scheduledDevice, config, substituted)")
    }),
  )

  it.effect("carries declared concurrency and locality into the scheduler slot", () =>
    Effect.sync(() => {
      expect(
        SessionScheduler.seat("ses_officer", { key: "spark", concurrency: 2, locality: "lan" }, { type: "goal-oriented" }),
      ).toMatchObject({ deviceKey: "spark", concurrency: 2, locality: "lan" })
      const code = runnerSource()
      expect(code).toContain("const dispatchSlot = ownSeat")
    }),
  )

  it.effect("hands the CHAIN-RESOLVED device to the model service, not the raw row", () =>
    Effect.sync(() => {
      const code = runnerSource()
      const start = code.indexOf("const modelSession")
      expect(start).toBeGreaterThan(0)
      const literal = code.slice(start, code.indexOf("\n      }", start))
      expect(literal).toContain("model: config.model")
      expect(literal).toContain("device: config.device")
    }),
  )
})

describe("SessionRunnerModel.resolveDefault", () => {
  it.effect("the test seam refuses BY NAME rather than pretending to have a default", () =>
    Effect.gen(function* () {
      const layer = SessionRunnerModel.layerWith(() => Effect.die("resolve unused here"))
      const outcome = yield* Effect.gen(function* () {
        const models = yield* SessionRunnerModel.Service
        return yield* models.resolveDefault()
      }).pipe(Effect.provide(layer), Effect.flip)
      expect(outcome._tag).toBe("SessionRunnerModel.NoDefaultModelError")
      if (outcome._tag !== "SessionRunnerModel.NoDefaultModelError") throw new Error("unreachable")
      expect(outcome.reason).toContain("seam")
    }),
  )

  it.effect("a seam that DOES supply one is used unchanged (negative control)", () =>
    Effect.gen(function* () {
      const stub = { modelID: "stub" } as never
      const layer = SessionRunnerModel.layerWith(
        () => Effect.die("resolve unused here"),
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => Effect.succeed(stub),
      )
      const got = yield* Effect.gen(function* () {
        const models = yield* SessionRunnerModel.Service
        return yield* models.resolveDefault()
      }).pipe(Effect.provide(layer))
      expect(got).toBe(stub)
    }),
  )

  test("the real resolver REUSES the session path rather than re-deriving it", () => {
    const src = fs.readFileSync(path.join(import.meta.dir, "../src/session/runner/model.ts"), "utf8")
    const start = src.indexOf('resolveDefault: Effect.fn("SessionRunnerModel.resolveDefault")')
    const end = src.indexOf("taxonomy: Effect.fn(", start)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    const body = src.slice(start, end)
    expect(body).toContain("yield* select(sessionless)")
    expect(body).toContain("ensureManagedModel(localModels, selected")
    expect(body).toContain("NoDefaultModelError")
    expect(body).not.toContain("ModelNotSelectedError")
  })
})

describe("the fallback never substitutes for a model the user NAMED", () => {
  test("an explicit request that cannot be served is an error, not a substitution", () => {
    const source = fs
      .readFileSync(path.join(import.meta.dir, "../src/session/runner/model.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1")
    const guard = source.indexOf("options?.requested === true")
    const fallback = source.indexOf("usableFallback({")
    expect(guard).toBeGreaterThan(0)
    expect(fallback).toBeGreaterThan(guard)
  })

  test("the runner reads `requested` from the ROW, never from the resolved overlay", () => {
    const runner = fs
      .readFileSync(path.join(import.meta.dir, "../src/session/runner/llm.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1")
    expect(runner).toMatch(/requested: session\.model !== undefined/)
  })
})

describe("a pin to a model the user switched OFF is void, not a request", () => {
  const stripped = (relative: string) =>
    fs
      .readFileSync(path.join(import.meta.dir, relative), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1")

  test("the hard-failure branch excludes a pin the catalog reports as switched off", () => {
    const source = stripped("../src/session/runner/model.ts")
    const block = source.slice(source.indexOf("if (!selected && session.model) {"))
    expect(block).toContain("const pinned = yield* catalog.model.get(session.model.providerID, session.model.id)")
    expect(block).toContain("const switchedOff = pinned !== undefined && !pinned.enabled")
    expect(block).toMatch(/if \(options\?\.requested === true && !switchedOff\)/)
    const guard = block.indexOf("!switchedOff")
    expect(guard).toBeGreaterThan(0)
    expect(block.indexOf("usableFallback({")).toBeGreaterThan(guard)
  })

  test("the two causes are told apart in the fallback line an operator reads", () => {
    const source = stripped("../src/session/runner/model.ts")
    expect(source).toMatch(/"model\.reason": switchedOff \? "disabled" : "unavailable"/)
  })

  test("`enabled` has ONE writer in the tree, so it can only mean the Settings switch", () => {
    const plugin = stripped("../src/config/plugin/provider.ts")
    expect(plugin).toMatch(/if \(config\.disabled !== undefined\) model\.enabled = !config\.disabled/)
    const catalog = stripped("../src/catalog.ts")
    expect(catalog).not.toMatch(/\.enabled = /)
  })
})
