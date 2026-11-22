import { describe, expect, test } from "bun:test"
import { Cause, Duration, Effect, Exit, Stream } from "effect"
import { Framing } from "../src/route/framing"
import { httpJson } from "../src/route/transport/http"


const framed = (idleTimeoutMs: number, chunks: ReadonlyArray<string> | "silent") => {
  const transport = httpJson<unknown, unknown>({ framing: Framing.sse, idleTimeoutMs })
  const prepared = {
    request: {} as never,
    framing: Framing.sse,
    bodyText: "",
  } as unknown as Parameters<typeof transport.frames>[0]
  const request = { model: { provider: "provider-x", route: { id: "route-y" } } } as unknown as Parameters<
    typeof transport.frames
  >[1]
  const upstream = chunks === "silent" ? Stream.fromEffect(Effect.never) : Stream.fromIterable(chunks)
  const runtime = { http: { execute: () => Effect.succeed({ stream: upstream }) } } as unknown as Parameters<
    typeof transport.frames
  >[2]
  return transport.frames(prepared, request, runtime)
}

const describeExit = (exit: Exit.Exit<unknown, unknown>) =>
  Exit.isSuccess(exit) ? "completed" : `FAILED ${Cause.pretty(exit.cause)}`

describe("the idle bound on a provider that says nothing", () => {
  test("🔴 the operator does NOT fire on a stream whose values are already there", async () => {
    const exit = await Effect.runPromiseExit(
      Stream.runCollect(
        Stream.timeoutOrElse(Stream.fromIterable([1, 2, 3]), {
          duration: Duration.millis(50),
          orElse: () => Stream.fail("idle"),
        }),
      ),
    )
    expect(describeExit(exit)).toBe("completed")
  })

  test("🔴 nor on one whose gaps are SHORTER than the bound", async () => {
    const gap = (value: string) => Stream.fromEffect(Effect.sleep(Duration.millis(20)).pipe(Effect.as(value)))
    const spaced = Stream.concat(gap("a"), Stream.concat(gap("b"), gap("c")))
    const exit = await Effect.runPromiseExit(
      Stream.runCollect(
        Stream.timeoutOrElse(spaced, { duration: Duration.millis(50), orElse: () => Stream.fail("idle") }),
      ),
    )
    expect(describeExit(exit)).toBe("completed")
  })

  test("a stream that never sends its first frame FAILS on the bound, naming the timeline", async () => {
    const startedAt = Date.now()
    const exit = await Effect.runPromiseExit(Stream.runCollect(framed(50, "silent")))

    expect(Exit.isFailure(exit)).toBe(true)
    if (Exit.isSuccess(exit)) throw new Error("the silent attempt must fail, not complete")
    expect(Cause.pretty(exit.cause)).toContain("Failed to read provider-x/route-y stream")
    expect(Date.now() - startedAt).toBeLessThan(5_000)
    const detail = JSON.stringify(Cause.squash(exit.cause))
    expect(detail).toContain("no frame for 50ms")
    expect(detail).toContain("frames=0")
    expect(detail).toContain("firstFrame=none")
  })
})
const sseChunk = (data: string) => new TextEncoder().encode(`data: ${data}\n\n`)

const delayed = (ms: number, data: string) =>
  Stream.fromEffect(Effect.sleep(Duration.millis(ms)).pipe(Effect.as(sseChunk(data))))

const framedWith = (input: {
  readonly idleTimeoutMs: number
  readonly bodyText?: string
  readonly firstResponseMs?: number
  readonly upstream: Stream.Stream<Uint8Array>
  readonly executed?: (options: unknown) => void
}) => {
  const transport = httpJson<unknown, unknown>({ framing: Framing.sse, idleTimeoutMs: input.idleTimeoutMs })
  const prepared = { request: {} as never, framing: Framing.sse, bodyText: input.bodyText ?? "" } as unknown as Parameters<
    typeof transport.frames
  >[0]
  const request = {
    model: { provider: "provider-x", route: { id: "route-y" } },
    firstResponseMs: input.firstResponseMs,
  } as unknown as Parameters<typeof transport.frames>[1]
  const runtime = {
    http: {
      execute: (_request: unknown, options: unknown) => {
        input.executed?.(options)
        return Effect.succeed({ stream: input.upstream })
      },
    },
  } as unknown as Parameters<typeof transport.frames>[2]
  return transport.frames(prepared, request, runtime)
}

describe("the first frame of a long prompt waits for the prefill, later frames keep the idle bound", () => {
  test("a first frame later than the idle bound but inside the request's first-response bound completes", async () => {
    const exit = await Effect.runPromiseExit(
      Stream.runCollect(
        framedWith({ idleTimeoutMs: 50, firstResponseMs: 400, upstream: Stream.concat(delayed(150, "a"), delayed(10, "b")) }),
      ),
    )
    expect(describeExit(exit)).toBe("completed")
  })

  test("a gap after the first frame still fails on the idle bound", async () => {
    const exit = await Effect.runPromiseExit(
      Stream.runCollect(
        framedWith({ idleTimeoutMs: 50, firstResponseMs: 400, upstream: Stream.concat(delayed(10, "a"), delayed(200, "b")) }),
      ),
    )
    expect(Exit.isFailure(exit)).toBe(true)
    expect(JSON.stringify(Exit.isFailure(exit) ? Cause.squash(exit.cause) : "")).toContain("no frame for 50ms")
  })

  test("a large request body widens the first-frame bound by itself, and the executor is told the same bound", async () => {
    let told: unknown
    const bodyText = "x".repeat(300)
    const exit = await Effect.runPromiseExit(
      Stream.runCollect(
        framedWith({
          idleTimeoutMs: 50,
          bodyText,
          upstream: delayed(150, "a"),
          executed: (options) => {
            told = options
          },
        }),
      ),
    )
    expect(describeExit(exit)).toBe("completed")
    expect(told).toEqual({ firstResponseMs: 334 })
  })
})
