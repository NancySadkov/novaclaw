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