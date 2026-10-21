import { describe, expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/unstable/http"
import { LLMError } from "@novaclaw/llm"
import { RequestExecutor } from "@novaclaw/llm/route"
import { Offline } from "../src/offline"
import { ProviderRetry } from "../src/session/runner/provider-retry"
import { sessionErrorDisplay } from "../src/session/session-error"


const VERDICT =
  "Offline mode: request to host 'api.example.com' blocked (fail-closed). " +
  "Only loopback and the configured model-provider hosts are reachable (allowed: none). " +
  "To allow it: add the provider globally (Settings → Models), extend NOVACLAW_OFFLINE_ALLOW " +
  "(comma-separated hosts), or turn offline mode off."

const airgapped = (): Offline.Interface => {
  const policy: Offline.Policy = { enabled: true, allowedHosts: new Set<string>() }
  return {
    policy,
    check: (url: string) => Offline.checkUrl(url, policy),
    egressEnv: () => undefined,
    manifest: () => Offline.layerManifest(policy),
  }
}

const guardedExecutor = (offline: Offline.Interface) =>
  RequestExecutor.layer.pipe(
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        Offline.guard(
          HttpClient.make((request) => Effect.succeed(HttpClientResponse.fromWeb(request, new Response("{}")))),
          offline,
        ),
      ),
    ),
  )

const blockedRequest = HttpClientRequest.post("https://api.example.com/v1/chat/completions")

const execute = (offline: Offline.Interface) =>
  Effect.gen(function* () {
    const executor = yield* RequestExecutor.Service
    return yield* executor.execute(blockedRequest).pipe(Effect.flip)
  }).pipe(Effect.provide(guardedExecutor(offline)), Effect.runPromise)

describe("an offline block travels as its own verdict, all the way to the screen", () => {
  test("the real guard's error becomes an OfflineBlocked reason, not Transport", async () => {
    const error = await execute(airgapped())
    expect(error).toBeInstanceOf(LLMError)
    const llm = error as LLMError
    expect(llm.reason._tag).toBe("OfflineBlocked")
    expect(llm.reason).toMatchObject({ host: "api.example.com" })
    expect(llm.reason.message).toContain("turn offline mode off")
  })

  test("the runner's retry policy refuses it BY TYPE, with no `kind` string to sniff", async () => {
    const error = await execute(airgapped())
    expect(ProviderRetry.isTransientProviderFailure(error)).toBe(false)
    expect((error as LLMError).retryable).toBe(false)
  })

  test("the display names the refused host and never offers a retry", async () => {
    const error = await execute(airgapped())
    const llm = error as LLMError
    const shown = sessionErrorDisplay({
      type: "unknown",
      message: llm.reason.message,
      _tag: llm.reason._tag,
      retryable: ProviderRetry.isTransientProviderFailure(error),
    })
    expect(shown.key).toBe("session.error.offlineBlockedEndpoint")
    expect(shown.params?.endpoint).toBe("api.example.com")
    expect(shown.headline).toBe("Offline mode blocked this request to api.example.com, so it never left your computer.")
    expect(shown.canRetry).toBe(false)
    expect(shown.headline).not.toContain("Can't reach")
    expect(shown.detail).toContain("NOVACLAW_OFFLINE_ALLOW")
  })

  test("a request the policy ALLOWS is untouched — the guard is not a blanket failure", async () => {
    const offline = airgapped()
    const response = await Effect.gen(function* () {
      const executor = yield* RequestExecutor.Service
      return yield* executor.execute(HttpClientRequest.post("http://127.0.0.1:8000/v1/chat/completions"))
    }).pipe(Effect.provide(guardedExecutor(offline)), Effect.runPromise)
    expect(response.status).toBe(200)
  })
})
