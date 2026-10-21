import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { cliIt } from "../../lib/cli-process"
import { testProviderConfig } from "../../lib/test-provider"
import { isMetadataRequest } from "../../lib/llm-server"

function userTexts(bodies: ReadonlyArray<Record<string, unknown>>): string[] {
  const out: string[] = []
  for (const body of bodies) {
    if (isMetadataRequest(body)) continue
    const messages = (body as { messages?: unknown }).messages
    if (!Array.isArray(messages)) continue
    for (const entry of messages as Array<Record<string, unknown>>) {
      if (entry?.["role"] !== "user") continue
      const content = entry["content"]
      if (typeof content === "string") out.push(content)
      else if (Array.isArray(content))
        for (const part of content as Array<Record<string, unknown>>)
          if (part?.["type"] === "text" && typeof part["text"] === "string") out.push(part["text"] as string)
    }
  }
  return out
}

describe("novaclaw run — the prompt on the wire", () => {
  cliIt.concurrent(
    "delivers the typed prompt to the model unchanged, quote characters and all",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        const prompt = 'say "hi" to the world'
        yield* llm.text("delivered")
        const result = yield* novaclaw.run(prompt)
        novaclaw.expectExit(result, 0)

        const texts = userTexts(yield* llm.inputs)
        expect(texts).toContain(prompt)
        expect(texts.some((text) => text.includes('\\"'))).toBe(false)
        expect(texts.some((text) => text.includes(`"${prompt}"`))).toBe(false)
      }),
    60_000,
  )

  cliIt.concurrent(
    "control: a prompt needing no quoting is unchanged too",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.text("delivered")
        const result = yield* novaclaw.run("ping")
        novaclaw.expectExit(result, 0)
        expect(userTexts(yield* llm.inputs)).toContain("ping")
      }),
    60_000,
  )

  cliIt.concurrent(
    "keeps the quoting on --command's argument string",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.text("command ran")
        const result = yield* novaclaw.run("two words", {
          command: "probe",
          env: {
            NOVACLAW_CONFIG_CONTENT: JSON.stringify({
              ...testProviderConfig(llm.url),
              commands: { probe: { template: "ARGS: $ARGUMENTS", description: "argument echo probe" } },
            }),
          },
        })
        novaclaw.expectExit(result, 0)
        expect(userTexts(yield* llm.inputs)).toContain('ARGS: "two words"')
      }),
    60_000,
  )
})

describe("novaclaw run — an --agent that cannot be honoured", () => {
  cliIt.concurrent(
    "refuses an unknown agent instead of running as the default",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.text("should never be reached")
        const result = yield* novaclaw.run("audit the thing", { agent: "definitely-not-an-agent" })
        expect(result.exitCode).not.toBe(0)
        expect(result.stderr).toContain("definitely-not-an-agent")
        expect(yield* llm.calls).toBe(0)
      }),
    60_000,
  )

  cliIt.concurrent(
    "refuses an unknown agent on the --attach path too",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        const server = yield* novaclaw.serve()
        yield* llm.text("should never be reached")
        const result = yield* novaclaw.run("audit the thing", {
          agent: "definitely-not-an-agent",
          extraArgs: ["--attach", server.url],
        })
        expect(result.exitCode).not.toBe(0)
        expect(result.stderr).toContain("definitely-not-an-agent")
      }),
    60_000,
  )

  cliIt.concurrent(
    "control: a resolvable --agent runs as that agent, and omitting it runs as the default",
    ({ llm, novaclaw }) =>
      Effect.gen(function* () {
        yield* llm.text("named agent ran")
        const named = yield* novaclaw.run("do the work", { agent: "build", format: "json" })
        novaclaw.expectExit(named, 0)
        const namedStart = novaclaw.parseJsonEvents(named.stdout).find((event) => event["type"] === "step_start")
        expect((namedStart?.["step"] as { agent?: string } | undefined)?.agent).toBe("build")

        yield* llm.text("default agent ran")
        const fallback = yield* novaclaw.run("do the work", { format: "json" })
        novaclaw.expectExit(fallback, 0)
        const defaultStart = novaclaw.parseJsonEvents(fallback.stdout).find((event) => event["type"] === "step_start")
        expect((defaultStart?.["step"] as { agent?: string } | undefined)?.agent).not.toBe("build")
      }),
    90_000,
  )
})
