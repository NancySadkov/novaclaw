import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { cliIt } from "../../lib/cli-process"

describe("novaclaw run — a --model that cannot be honoured", () => {
  cliIt.concurrent(
    "refuses a model ref with no provider instead of running on the session's own model",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.text("should never be reached")
        const result = yield* novaclaw.run("summarize the thing", {
          model: "opus",
          extraArgs: ["--variant", "thinking"],
          timeoutMs: 25_000,
        })

        expect(result.outputDiscarded ?? false).toBe(false)
        expect(result.exitCode).not.toBe(0)
        expect(result.stderr).toContain("opus")
        expect(result.stderr).toContain("providerID/modelID")
        expect(yield* llm.calls).toBe(0)
      }),
    60_000,
  )

  cliIt.concurrent(
    "refuses a --model whose provider half is empty",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.text("should never be reached")
        const result = yield* novaclaw.run("summarize the thing", { model: "/test-model", timeoutMs: 25_000 })
        expect(result.exitCode).not.toBe(0)
        expect(result.stderr).toContain("providerID/modelID")
        expect(yield* llm.calls).toBe(0)
      }),
    60_000,
  )

  cliIt.concurrent(
    "control: a well-formed --model runs, and --variant rides the same switch",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.text("ran on the named model")
        const plain = yield* novaclaw.run("do the work")
        novaclaw.expectExit(plain, 0)
        expect(yield* llm.calls).toBeGreaterThan(0)

        yield* llm.text("should not be reached with an unknown variant")
        const variant = yield* novaclaw.run("do the work", { extraArgs: ["--variant", "thinking"] })
        expect(variant.exitCode).not.toBe(0)
        expect(variant.stderr).toContain("unavailable")
      }),
    90_000,
  )
})
