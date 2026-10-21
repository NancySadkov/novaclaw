import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { ConfigStoreWrite } from "@novaclaw/core/config-store-write"
import { SessionWorkerProtocol } from "@novaclaw/core/session/execution/worker-protocol"

type Heard = { readonly domains: readonly string[]; readonly except: string | undefined }

const listening = async (body: (heard: Heard[], reloads: { count: number }) => Promise<void>) => {
  const heard: Heard[] = []
  const reloads = { count: 0 }
  const stop = ConfigStoreWrite.propagateTo((domains, except) => {
    heard.push({ domains: [...domains], except })
  })
  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* ConfigStoreWrite.registerReload("catalog", () =>
            Effect.sync(() => {
              reloads.count++
            }),
          )
          yield* Effect.promise(() => body(heard, reloads))
        }),
      ),
    )
  } finally {
    stop()
  }
}

describe("a committed config change reaches every process that holds a view of it", () => {
  test("a local refresh reloads here and tells every other process", () =>
    listening(async (heard, reloads) => {
      await Effect.runPromise(ConfigStoreWrite.refreshDomain("catalog"))
      expect(reloads.count).toBe(1)
      expect(heard).toEqual([{ domains: ["catalog"], except: undefined }])
    }))

  test("a change received from the host reloads here and is not echoed back", () =>
    listening(async (heard, reloads) => {
      await Effect.runPromise(ConfigStoreWrite.receive(["catalog"]))
      expect(reloads.count).toBe(1)
      expect(heard).toEqual([])
    }))

  test("a change received from a worker is forwarded to every other worker, never its origin", () =>
    listening(async (heard, reloads) => {
      await Effect.runPromise(ConfigStoreWrite.receive(["catalog"], "ses_origin"))
      expect(reloads.count).toBe(1)
      expect(heard).toEqual([{ domains: ["catalog"], except: "ses_origin" }])
    }))

  test("an unknown domain name from the wire is ignored, a known one still applies", () =>
    listening(async (heard, reloads) => {
      await Effect.runPromise(ConfigStoreWrite.receive(["no-such-domain", "catalog"], "ses_origin"))
      expect(reloads.count).toBe(1)
      expect(heard).toEqual([{ domains: ["catalog"], except: "ses_origin" }])
    }))

  test("a credential write stales the catalog, so it travels", () => {
    expect(ConfigStoreWrite.staleDomains(new Set(["endpoint_credentials"]))).toEqual(["catalog"])
  })

  test("the offline policy travels with the provider list it is derived from", () => {
    expect(ConfigStoreWrite.staleDomains(new Set(["offline"]))).toEqual(["offline"])
    expect(ConfigStoreWrite.staleDomains(new Set(["models"]))).toContain("offline")
  })
})

describe("the change signal crosses the worker pipe in both directions", () => {
  const identity = {
    version: SessionWorkerProtocol.VERSION,
    sessionID: "ses_wire",
    attemptID: "att_wire",
    generation: 1,
    type: "config-changed",
    domains: ["catalog", "agents"],
  }
  const line = JSON.stringify(identity)

  test("host to worker", () => {
    const decoded = SessionWorkerProtocol.decodeHostLine(line)
    expect(decoded.ok && decoded.message.type === "config-changed" ? decoded.message.domains : undefined).toEqual([
      "catalog",
      "agents",
    ])
  })

  test("worker to host", () => {
    const decoded = SessionWorkerProtocol.decodeWorkerLine(line)
    expect(decoded.ok && decoded.message.type === "config-changed" ? decoded.message.domains : undefined).toEqual([
      "catalog",
      "agents",
    ])
  })
})
