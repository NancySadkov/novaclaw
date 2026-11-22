import { describe, expect, test } from "bun:test"
import fs from "fs"
import path from "path"
import { Effect } from "effect"
import { ToolFailure } from "@novaclaw/llm"
import { Access } from "../access"
import { Tool } from "./tool"
import { stripComments } from "../../test/lib/source-scan"


const HERE = import.meta.dir
const SELF = path.resolve(HERE, "absorb-ledger.test.ts")


const SOURCES = fs
  .readdirSync(HERE, { withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts"))
  .filter((entry) => path.resolve(HERE, entry.name) !== SELF && !entry.name.endsWith(".test.ts"))
  .map((entry) => ({ name: entry.name, code: stripComments(fs.readFileSync(path.join(HERE, entry.name), "utf8")) }))

const ASSERTS = /\baccess\s*\.\s*check\s*\(/
const REPORTS = /\bdenialMessage\s*\(|\bTool\s*\.\s*absorb\s*\(|\bAccess\s*\.\s*DeniedError\b/

const OWN_WORDS = new Map<string, string>([])

describe("the sweep can actually see the tree", () => {
  test("it found a real source set, not an empty one", () => {
    expect(SOURCES.length).toBeGreaterThan(30)
    expect(SOURCES.some((file) => file.name === "todowrite.ts")).toBe(true)
    expect(SOURCES.some((file) => file.name.endsWith(".test.ts"))).toBe(false)
    expect(SOURCES.filter((file) => ASSERTS.test(file.code)).length).toBeGreaterThan(10)
  })

  test("the stripper removes prose without removing the code beside it", () => {
    expect(REPORTS.test(stripComments("// we should call denialMessage here one day"))).toBe(false)
    expect(REPORTS.test(stripComments("/* denialMessage\n * across lines\n */"))).toBe(false)
    expect(REPORTS.test(stripComments("const d = Access.denialMessage(error)"))).toBe(true)
    expect(REPORTS.test(stripComments("// about denialMessage\nconst d = denialMessage(error)"))).toBe(true)
    expect(stripComments('const u = "https://x/denialMessage"')).toContain("denialMessage")
    expect(ASSERTS.test(stripComments("// access.check( is discussed here"))).toBe(false)
    expect(ASSERTS.test(stripComments("yield* access.check({ need: \"read\" })"))).toBe(true)
  })
})

describe("every tool that checks access can report a refusal", () => {
  test("no tool absorbs its errors without consulting the denial", () => {
    const offenders = SOURCES.filter((file) => ASSERTS.test(file.code) && !REPORTS.test(file.code)).map(
      (file) => file.name,
    )
    expect(
      offenders,
      [
        "A tool calls `access.check` and never reaches `denialMessage`:",
        `  ${offenders.join("\n  ")}`,
        "",
        "  Map its error channel with `Tool.absorb(fallback)`. A refusal MUST arrive as the refusal",
        "  paragraph, not as a fallback sentence — a model told only that something failed retries,",
        "  and an unattended run burns on the retry. If this tool genuinely needs its own wording,",
        "  detect the refusal with `Access.DeniedError` and add it to OWN_WORDS here with the reason.",
      ].join("\n"),
    ).toEqual([])
  })

  test("the OWN_WORDS ledger has no dead entries", () => {
    const stale = [...OWN_WORDS.keys()].filter((name) => {
      const file = SOURCES.find((entry) => entry.name === name)
      return !file || !ASSERTS.test(file.code) || /\bTool\s*\.\s*absorb\s*\(/.test(file.code)
    })
    expect(stale, `Delete these lines from OWN_WORDS — they no longer diverge:\n  ${stale.join("\n  ")}`).toEqual([])
  })
})

describe("a refusal arrives as a refusal", () => {
  const denial = () =>
    new Access.DeniedError({
      need: "write",
      subjects: ["C:/elsewhere/file.txt"],
      reason: "outside-folders",
      folders: ["C:/project"],
    })

  test("denialMessage answers a DeniedError with the refusal paragraph", () => {
    const message = Access.denialMessage(denial())
    expect(message).toBeDefined()
    expect(message).toContain("Not allowed")
    expect(message).toContain("Retrying will not change this")
  })

  test("Tool.absorb prefers the denial over its own fallback", async () => {
    const failure = await Effect.runPromise(
      Effect.fail(denial()).pipe(Effect.mapError(Tool.absorb("Unable to run the code")), Effect.flip),
    )
    expect(failure).toBeInstanceOf(ToolFailure)
    expect(failure.message).toContain("Not allowed")
    const error: unknown = denial()
    expect(error instanceof Error ? error.message : String(error)).toBe("")
    expect(`computer: ${String(error)}`).toBe("computer: Access.DeniedError")
    expect(failure.message).not.toBe("")
    expect(failure.message).not.toBe("Unable to run the code")
  })

  test("Tool.absorb uses the fallback for everything that is NOT a refusal, and passes a ToolFailure through", async () => {
    const boom = await Effect.runPromise(
      Effect.fail(new Error("socket hung up")).pipe(
        Effect.mapError(Tool.absorb("Unable to run the code")),
        Effect.flip,
      ),
    )
    expect(boom.message).toBe("Unable to run the code")
    expect((boom.error as Error | undefined)?.message).toBe("socket hung up")

    const shaped = new ToolFailure({ message: "the tool said this on purpose" })
    const through = await Effect.runPromise(
      Effect.fail(shaped).pipe(Effect.mapError(Tool.absorb("Unable to run the code")), Effect.flip),
    )
    expect(through).toBe(shaped)
  })

  test("a function fallback sees the error", async () => {
    const failure = await Effect.runPromise(
      Effect.fail(new Error("nope")).pipe(
        Effect.mapError(Tool.absorb((error) => `computer: ${String(error)}`)),
        Effect.flip,
      ),
    )
    expect(failure.message).toBe("computer: Error: nope")
  })
})
