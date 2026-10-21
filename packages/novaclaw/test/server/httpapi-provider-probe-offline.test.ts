import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { HttpClient, HttpClientError, HttpClientResponse } from "effect/unstable/http"
import { Offline } from "@novaclaw/core/offline"
import { ConfigLocalRuntime } from "@novaclaw/core/config/local-runtime"
import { AIRGAP_BLOCK_PREFIX, probeEndpoint } from "../../src/server/routes/instance/httpapi/handlers/provider"

const SECRET = "Bearer sk-live-do-not-egress"
const HEADERS = { authorization: SECRET }

const WAN = "https://api.openai.com/v1/models"
const LOOPBACK = "http://localhost:11434/v1/models"

const offlineWith = (policy: Offline.Policy): Offline.Interface => ({
  policy,
  check: (url: string) => Offline.checkUrl(url, policy),
  egressEnv: () => Offline.egressEnv(policy),
  manifest: () => Offline.layerManifest(policy),
})

const AIRGAP = offlineWith({ enabled: true, allowedHosts: new Set<string>() })
const OPEN = offlineWith(Offline.disabledPolicy)

interface Seen {
  readonly url: string
  readonly authorization: string | undefined
}

const recording = (answer?: (url: string) => Response) => {
  const seen: Seen[] = []
  const client = HttpClient.make((request) => {
    seen.push({ url: request.url, authorization: request.headers["authorization"] })
    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        answer?.(request.url) ??
          new Response(JSON.stringify({ data: [{ id: "qwen3.6-35b", max_model_len: 262144 }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    )
  })
  return { seen, client }
}

const refusing = () => {
  const seen: Seen[] = []
  const client = HttpClient.make((request) => {
    seen.push({ url: request.url, authorization: request.headers["authorization"] })
    return Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request, description: "ConnectionRefused" }),
      }),
    )
  })
  return { seen, client }
}

const probe = async (offline: Offline.Interface, url: string, transport = recording()) => {
  const result = await Effect.runPromise(probeEndpoint(Offline.guard(transport.client, offline), url, HEADERS))
  return { result, seen: transport.seen }
}

describe("the provider probe rides the guarded HttpClient", () => {
  test("airgap ON: a non-loopback probe never reaches the transport, and the key never leaves", async () => {
    const { result, seen } = await probe(AIRGAP, WAN)
    expect(seen).toEqual([])
    expect(JSON.stringify(seen)).not.toContain("sk-live")
    expect(result.kind).toBe("blocked")
    if (result.kind !== "blocked") throw new Error("unreachable")
    expect(result.host).toBe("api.openai.com")
  })

  test("NEGATIVE CONTROL — airgap OFF: the same URL, the same stub, one recorded request", async () => {
    const { result, seen } = await probe(OPEN, WAN)
    expect(result.kind).toBe("ok")
    expect(seen.map((entry) => entry.url)).toEqual([WAN])
    expect(seen[0]?.authorization).toBe(SECRET)
  })

  test("airgap ON: loopback still works — an airgapped user's only possible model is a local one", async () => {
    const { result, seen } = await probe(AIRGAP, LOOPBACK)
    expect(result.kind).toBe("ok")
    expect(seen.map((entry) => entry.url)).toEqual([LOOPBACK])
  })

  test("airgap ON: every local-runtime sweep candidate reaches the transport", async () => {
    for (const candidate of ConfigLocalRuntime.CANDIDATES) {
      const url = `${candidate.baseURL}/models`
      const { result, seen } = await probe(AIRGAP, url)
      expect(result.kind, candidate.id).toBe("ok")
      expect(
        seen.map((entry) => entry.url),
        candidate.id,
      ).toEqual([url])
    }
    expect(ConfigLocalRuntime.CANDIDATES.length).toBeGreaterThan(0)
  })
})

describe("ruling 2 — a refusal and an outage are different facts", () => {
  test("the block says 'blocked by airgap', carries the remedy, and is NOT filed as unreachable", async () => {
    const { result } = await probe(AIRGAP, WAN)
    if (result.kind !== "blocked") throw new Error(`expected blocked, got ${result.kind}`)
    expect(result.detail.startsWith(AIRGAP_BLOCK_PREFIX)).toBe(true)
    expect(result.detail).toContain("airgap")
    expect(result.detail).toContain("NOVACLAW_OFFLINE_ALLOW")
    expect(result.detail).toContain("turn offline mode off")
    expect(result.status).toBe("error")
    expect(result.status).not.toBe("unreachable")
    expect(result.detail).not.toContain("No answer within")
  })

  test("a genuinely dead endpoint is still `unreachable`, with no airgap wording", async () => {
    const { result, seen } = await probe(OPEN, WAN, refusing())
    expect(result.kind).toBe("unreachable")
    if (result.kind !== "unreachable") throw new Error("unreachable")
    expect(result.status).toBe("unreachable")
    expect(result.detail).toContain("ConnectionRefused")
    expect(result.detail).not.toContain(AIRGAP_BLOCK_PREFIX)
    expect(seen.map((entry) => entry.url)).toEqual([WAN])
  })

  test("an HTTP error and an auth failure keep their own arms", async () => {
    const notFound = await probe(
      OPEN,
      WAN,
      recording(() => new Response("nope", { status: 404 })),
    )
    expect(notFound.result.kind).toBe("http")
    expect(notFound.result.kind === "http" && notFound.result.status).toBe("error")

    const unauthorized = await probe(
      OPEN,
      WAN,
      recording(() => new Response("nope", { status: 401 })),
    )
    expect(unauthorized.result.kind).toBe("auth")
  })
})
