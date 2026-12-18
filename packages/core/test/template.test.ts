import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"
import { ToolDefinition } from "@novaclaw/llm"
import { Template } from "@novaclaw/core/template"
import * as TemplateRequest from "@novaclaw/core/template/request"
import { RUN_VALUES } from "@novaclaw/core/train/pipeline"
import { TEMPLATES } from "@novaclaw/core/train/templates"
import { GenomeTemplate } from "@novaclaw/core/genome"

const at = new Date(2026, 2, 14, 18, 40, 5).getTime()
const context: Template.Context = {
  operatorName: "Nancy",
  agentName: "Mira",
  agentTitle: "Gardener",
  superiorName: "Nova",
  now: at,
  workingFolder: "C:/work/garden",
  scratchFolder: "C:/scratch/mira",
}

describe("the template language", () => {
  test("default variables come from one place, each with a plain description", () => {
    expect(Template.defaults(context)).toEqual({
      OPERATOR_NAME: "Nancy",
      AGENT_NAME: "Mira",
      AGENT_TITLE: "Gardener",
      SUPERIOR_NAME: "Nova",
      DATE: "2026-03-14",
      WEEKDAY: "Saturday",
      TIME: "18:40:05",
      WORKING_FOLDER: "C:/work/garden",
      SCRATCH_FOLDER: "C:/scratch/mira",
    })
    expect(Template.defaults({ operatorName: "Nancy" })).toEqual({ OPERATOR_NAME: "Nancy" })
    for (const variable of Template.VARIABLES) expect(variable.about.length).toBeGreaterThan(10)
  })

  test("a nudge renders with NCM in prose mode: apostrophes, quotes, URLs and stray marks stay text", async () => {
    const rendered = await Template.render(
      "It's #<DATE> (#<WEEKDAY>) - ask #<OPERATOR_NAME> before touching #<OPERATOR_NAME>'s \"notes\" at https://example.com/a//b. 50% done, C# rocks, #tag stays.",
      { context },
    )
    expect(rendered.failure).toBeUndefined()
    expect(rendered.text).toBe(
      "It's 2026-03-14 (Saturday) - ask Nancy before touching Nancy's \"notes\" at https://example.com/a//b. 50% done, C# rocks, #tag stays.",
    )
  })

  test("event values join the defaults, and values are data: never expanded again", async () => {
    const rendered = await Template.render("#<COUNT> files in #<WORKING_FOLDER>:\n#<WORKING_FOLDER_LISTING>", {
      context,
      values: { COUNT: "21", WORKING_FOLDER_LISTING: "#<OPERATOR_NAME>.md\n#define x 1" },
    })
    expect(rendered.text).toBe("21 files in C:/work/garden:\n#<OPERATOR_NAME>.md\n#define x 1")
  })

  test("a value is reached only through #<NAME>: the same word written bare stays a word", async () => {
    const rendered = await Template.render("ssh host GPU_GB=#<GPU_GB> run; set the TIME and DATE, #<OPERATOR_NAME>", {
      context,
      values: { GPU_GB: "24" },
    })
    expect(rendered.text).toBe("ssh host GPU_GB=24 run; set the TIME and DATE, Nancy")
  })

  test("NCM's own power is there for whoever writes a nudge", async () => {
    const rendered = await Template.render("#LIMIT 40\nKeep it under #[LIMIT * 1024] bytes, #<AGENT_NAME>.", { context })
    expect(rendered.text).toBe("Keep it under 40960 bytes, Mira.")
  })

  test("a command's output is inserted as data, never run as template", async () => {
    const rendered = await Template.render("Load: #(uptime)", {
      context,
      command: async (content) => `${content} says #<OPERATOR_NAME> #[1+1]`,
    })
    expect(rendered.text).toBe("Load: uptime says #<OPERATOR_NAME> #[1+1]")
  })

  test("a broken template never throws: it comes back as written, with the reason", async () => {
    const rendered = await Template.render("ask #<OPERATOR_NAME> #[1+", { context })
    expect(rendered.failure?.message.length).toBeGreaterThan(0)
    expect(rendered.text).toBe("ask #<OPERATOR_NAME> #[1+")
  })

  test("a strict render refuses every name that has no value, in text and in conditions, and says which", async () => {
    const loose = await Template.render("run #<PORT> on #<HOST>", { context, values: { HOST: "spark" } })
    expect(loose).toEqual({ text: "run #<PORT> on spark" })
    const strict = await Template.render("run #<PORT> on #<HOST>\n#if VISION\nwith eyes\n#endif\n##<KEPT>", { context, values: { HOST: "spark" }, refuseUnknownNames: true })
    expect(strict.text).toBe("run #<PORT> on #<HOST>\n#if VISION\nwith eyes\n#endif\n##<KEPT>")
    expect(strict.failure?.message).toBe("no value is set for PORT, VISION")
    expect(strict.failure?.row).toBe(1)
    expect(await Template.render("run on #<HOST> ##<KEPT>", { context, values: { HOST: "spark" }, refuseUnknownNames: true })).toEqual({ text: "run on spark #<KEPT>" })
  })

  test("text written in code is filled with the variable subset, byte-stable for the prompt cache", () => {
    expect(Template.fill("Ask #<OPERATOR_NAME>; #<UNKNOWN> stays.", { OPERATOR_NAME: "Nancy" })).toBe("Ask Nancy; #<UNKNOWN> stays.")
    const tool = new ToolDefinition({
      name: "ask",
      description: "Ask #<OPERATOR_NAME> before deleting.",
      inputSchema: { type: "object", properties: { why: { type: "string", description: "what #<OPERATOR_NAME> should know" } } },
    })
    const filled = TemplateRequest.filledTool(tool, { OPERATOR_NAME: "Nancy" })
    expect(filled.description).toBe("Ask Nancy before deleting.")
    expect(JSON.stringify(filled.inputSchema)).toContain("what Nancy should know")
    const plain = new ToolDefinition({ name: "read", description: "Reads a file.", inputSchema: { type: "object" } })
    expect(TemplateRequest.filledTool(plain, { OPERATOR_NAME: "Nancy" })).toBe(plain)
    expect(
      Template.fillDeep({ tools: [{ description: "Ask #<OPERATOR_NAME>.", arguments: [{ description: "for #<OPERATOR_NAME>" }] }] }, { OPERATOR_NAME: "Nancy" }),
    ).toEqual({ tools: [{ description: "Ask Nancy.", arguments: [{ description: "for Nancy" }] }] })
  })

  test("🔴 text written in code uses only known variables and nothing else of the language, so filling it equals rendering it", () => {
    const source = join(import.meta.dir, "..", "src")
    const files: string[] = []
    const walk = (folder: string) => {
      for (const entry of readdirSync(folder)) {
        const path = join(folder, entry)
        if (statSync(path).isDirectory()) walk(path)
        else if (
          path.endsWith(".ts") &&
          !path.includes(".test.") &&
          !path.includes(`${join("src", "ncm")}`) &&
          !path.includes(`${join("database", "migration")}`)
        )
          files.push(path)
      }
    }
    walk(source)
    const pipelineRoot = join("train", "pipelines")
    const knownIn = (file: string): ReadonlySet<string> => {
      const where = relative(source, file)
      if (where.startsWith("genome"))
        return new Set([...Template.NAMES, ...Object.keys(GenomeTemplate.OUTCOME_VARIABLES), GenomeTemplate.YOU, GenomeTemplate.MATE])
      if (!where.startsWith(pipelineRoot)) return Template.NAMES
      const id = relative(pipelineRoot, where).split(/[\\/]/)[0]
      const declared = TEMPLATES.find((item) => item.id === id)?.definition["values"] as Record<string, string> | undefined
      return new Set([...Template.NAMES, ...Object.keys(RUN_VALUES), ...Object.keys(declared ?? {})])
    }
    const unknown: string[] = []
    for (const file of files) {
      const text = readFileSync(file, "utf8")
      const known = knownIn(file)
      for (const name of Template.marksIn(text))
        if (!known.has(name))
          unknown.push(`${relative(source, file)}: #<${name}>`)
    }
    expect(unknown).toEqual([])
  })
})
