import { describe, expect, test } from "bun:test"
import { Logging } from "@novaclaw/core/observability/logging"
import { Log } from "@novaclaw/schema/log"
import { RESERVED_ATTRIBUTES } from "@novaclaw/schema/log-events"
import { Effect, Logger, References } from "effect"
import { ClientLog } from "@/server/routes/instance/httpapi/handlers/client-log"


function emit<E>(effect: Effect.Effect<void, E>): string {
  const captured: string[] = []
  const capture = Logger.map(Logging.formatter("testrun0"), (line) => {
    captured.push(line)
  })
  Effect.runSync(
    effect.pipe(
      Effect.provide(Logger.layer([capture], { mergeWithExisting: false })),
      Effect.provideService(References.MinimumLogLevel, "Debug"),
    ) as Effect.Effect<void>,
  )
  return captured[0]!
}

const columns = (line: string): string[] =>
  (line.match(/(?:^| )([A-Za-z][\w.-]*)=/g) ?? []).map((match) => match.trim().slice(0, -1))

const lineFor = (message: string, extra?: Record<string, unknown>) => {
  const fields = ClientLog.extra(extra)
  return emit(
    Log.event("client.log.info", {
      "client.service": ClientLog.service("renderer"),
      "client.message": ClientLog.truncate(message, ClientLog.MAX_MESSAGE_CHARS),
    }).pipe(
      Effect.annotateLogs({
        ...fields.annotations,
        ...(fields.dropped === 0 ? {} : { [ClientLog.DROPPED_ATTRIBUTE]: String(fields.dropped) }),
      }),
    ),
  )
}

describe("refusal 1 — a caller cannot forge one of the line's own columns", () => {
  test("EVERY reserved name is namespaced away, and the pairing proves it arrived", () => {
    for (const name of RESERVED_ATTRIBUTES) {
      const fields = ClientLog.extra({ [name]: `forged-${name}` })
      expect(Object.keys(fields.annotations)).not.toContain(name)
      expect(fields.annotations[`${ClientLog.EXTRA_PREFIX}${name}`]).toBe(`forged-${name}`)
      expect(fields.dropped).toBe(0)
    }
    expect(RESERVED_ATTRIBUTES.length).toBeGreaterThan(3)
    expect(ClientLog.reserved()).toContain("event")
  })

  test("on the real LINE there is exactly one `event=`, and it is ours", () => {
    const line = lineFor("boom", { event: "session.drain.exit", level: "ERROR", message: "mine" })
    expect(line).toContain(`${ClientLog.EXTRA_PREFIX}event=session.drain.exit`)
    expect(line).toContain(`${ClientLog.EXTRA_PREFIX}level=ERROR`)
    const names = columns(line)
    expect(names.filter((name) => name === "event")).toEqual(["event"])
    expect(names.filter((name) => name === "level")).toEqual(["level"])
    expect(names.filter((name) => name === "message")).toEqual(["message"])
    expect(line).toContain("event=client.log.info")
    expect(line).toContain("level=INFO")
    expect(line).toContain('message="client log"')
  })

  test("`client.dropped` is OURS because a caller cannot reach it", () => {
    const fields = ClientLog.extra({ [ClientLog.DROPPED_ATTRIBUTE]: "999" })
    expect(fields.annotations[ClientLog.DROPPED_ATTRIBUTE]).toBeUndefined()
    expect(fields.annotations[`${ClientLog.EXTRA_PREFIX}${ClientLog.DROPPED_ATTRIBUTE}`]).toBe("999")
  })
})

describe("refusal 2 — a caller cannot break logfmt", () => {
  test("a key with a space is dropped and COUNTED, while its safe neighbour survives", () => {
    const fields = ClientLog.extra({ "a b": 1, "x=y": 2, ok: 3 })
    expect(fields.dropped).toBe(2)
    expect(fields.annotations[`${ClientLog.EXTRA_PREFIX}ok`]).toBe("3")
  })

  test("the emitted line parses as key=value pairs with no name carrying a space", () => {
    const line = lineFor("boom", { "a b": 1, ok: 2 })
    for (const name of columns(line)) expect(name).toMatch(ClientLog.SAFE_KEY)
    expect(line).toContain(`${ClientLog.DROPPED_ATTRIBUTE}=1`)
  })

  test("a nested value becomes ONE string column, not several caller-named ones", () => {
    const fields = ClientLog.extra({ ctx: { "a b": { deep: 1 } } })
    expect(Object.keys(fields.annotations)).toEqual([`${ClientLog.EXTRA_PREFIX}ctx`])
    expect(fields.annotations[`${ClientLog.EXTRA_PREFIX}ctx`]).toBe('{"a b":{"deep":1}}')
    expect(columns(lineFor("boom", { ctx: { "a b": 1 } }))).not.toContain("client.extra.ctx.a b")
  })
})

describe("refusal 3 — nothing about one post is unbounded", () => {
  test("the message is truncated rather than rejected", () => {
    const long = "m".repeat(ClientLog.MAX_MESSAGE_CHARS * 3)
    expect(ClientLog.truncate(long, ClientLog.MAX_MESSAGE_CHARS)).toHaveLength(ClientLog.MAX_MESSAGE_CHARS + 1)
    expect(lineFor(long)).toContain("event=client.log.info")
  })

  test("extra keys and values are capped, and the overflow is counted", () => {
    const wide = Object.fromEntries(
      Array.from({ length: ClientLog.MAX_EXTRA_KEYS + 9 }, (_, index) => [`k${index}`, "v".repeat(2000)]),
    )
    const fields = ClientLog.extra(wide)
    expect(Object.keys(fields.annotations)).toHaveLength(ClientLog.MAX_EXTRA_KEYS)
    expect(fields.dropped).toBe(9)
    for (const value of Object.values(fields.annotations))
      expect(value.length).toBeLessThanOrEqual(ClientLog.MAX_EXTRA_VALUE_CHARS + 1)
  })

  test("the service name is slugged to its declared vocabulary shape", () => {
    expect(ClientLog.service("renderer")).toBe("renderer")
    expect(ClientLog.service("my renderer / v2")).toBe("my-renderer-v2")
    expect(ClientLog.service("   ")).toBe("unknown")
    expect(ClientLog.service("x".repeat(500))).toHaveLength(ClientLog.MAX_SERVICE_CHARS + 1)
  })
})

describe("refusal 4 — a client in a crash loop cannot evict the history that explains it", () => {
  test("the burst absorbs a full ring drain, then refuses, then refills", () => {
    const limiter = new ClientLog.Limiter(ClientLog.BURST, ClientLog.PER_SECOND, 0)
    for (let index = 0; index < 200; index += 1) expect(limiter.admit(0)).toBe(0)
    for (let index = 200; index < ClientLog.BURST; index += 1) expect(limiter.admit(0)).toBe(0)
    expect(limiter.admit(0)).toBeUndefined()
    expect(limiter.admit(0)).toBeUndefined()
    expect(limiter.admit(10_000)).toBe(2)
    expect(limiter.admit(10_000)).toBe(0)
  })

  test("the sustained rate is the sustained rate (negative control on the refill)", () => {
    const limiter = new ClientLog.Limiter(2, 1, 0)
    expect(limiter.admit(0)).toBe(0)
    expect(limiter.admit(0)).toBe(0)
    expect(limiter.admit(0)).toBeUndefined()
    expect(limiter.admit(500)).toBeUndefined()
    expect(limiter.admit(1000)).toBe(2)
  })
})
