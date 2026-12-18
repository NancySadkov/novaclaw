import { describe, expect, test } from "bun:test"
import { Visceral } from "@novaclaw/core/visceral"
import { Touch } from "@novaclaw/core/visceral/touch"
import { Genome, GenomeViscerals } from "@novaclaw/core/genome"
import { VisceralTools } from "@novaclaw/core/visceral/tools"
import { complete } from "./genome-fixture"

const shell = { name: "shell", params: ["<command>"], about: "runs a shell command and answers with its output" }
const websearch = { name: "websearch", params: ["<query>", "[numResults=<integer>]"], about: "Search web; returns titles, URLs, snippets" }
const section = {
  builtin: { touch: true, calc: true, diary: true },
  custom: [{ name: "press_red_button", about: "presses the red button in the hypothetical; Success. follows" }],
  tools: [shell, websearch],
}
const persona = (viscerals: unknown, extra: Record<string, unknown> = {}) => complete({
  format: Genome.FORMAT,
  name: "Elara",
  variables: [{ name: "MATE", value: "Nancy" }],
  system_prompt: "# The machine\nPOSIX shell.",
  viscerals,
  sections: [{ id: "talk", segments: [["system_prompt", "mate:hi", "you:Hello. ~shell `ls`~"]] }],
  ...extra,
})

const read = (document: Record<string, unknown>) => Genome.sectionsRead(document, "Nancy")

const systemOf = (document: Record<string, unknown>): string | undefined => {
  const result = read(document)
  if (!result.ok) throw new Error(result.error)
  return result.value.sections[0]!.examples[0]!.example.system
}

describe("a genome's viscerals are data, rendered by the agent's own prompt code", () => {
  test("the system prompt is the built-in viscerals, then the genome's own text, then its tools as viscerals", () => {
    const system = systemOf(persona(section))!
    const builtIn = system.indexOf(Visceral.PROMPT_TITLE)
    const own = system.indexOf("# The machine")
    const tools = system.indexOf("# Tools as viscerals")
    expect(builtIn).toBe(0)
    expect(own).toBeGreaterThan(builtIn)
    expect(tools).toBeGreaterThan(own)
    expect(system).toContain("touches Nancy")
    expect(system).toContain("~press_red_button~ presses the red button in the hypothetical; Success. follows")
    expect(system).toContain("~shell <command>~ runs a shell command")
    expect(system).toContain("~websearch <query> [numResults=<integer>]~ Search web; returns titles, URLs, snippets")
    expect(system).toContain("Every command on your PATH is a visceral too")
    expect(system).not.toContain("#<")
  })

  test("the rendered text is exactly what the runtime renders for the same viscerals", () => {
    const read = GenomeViscerals.read({ ...section, custom: [] })
    if (!read.ok || read.value === undefined) throw new Error("unread")
    const enabled = Visceral.enabled({ ...Visceral.NONE, touch: Touch.PALETTE, calc: true, diary: true })
    expect(GenomeViscerals.sections(read.value, "Nancy").builtIn).toBe(Visceral.promptSection(enabled, "Nancy")!)
  })

  test("a custom visceral shows its example only when it has one", () => {
    const read = GenomeViscerals.read({
      custom: [
        { name: "press_button", params: ["<color>"], about: "presses the button of that color" },
        { name: "pull_lever", params: ["<which>"], example: ["left"], about: "pulls a lever" },
      ],
    })
    if (!read.ok || read.value === undefined) throw new Error("unread")
    const builtIn = GenomeViscerals.sections(read.value, "Nancy").builtIn!
    expect(builtIn).toContain("~press_button <color>~ presses the button of that color\n")
    expect(builtIn).toContain("~pull_lever <which>~ pulls a lever. E.g. ~pull_lever left~")
  })

  test("tools are stored as the visceral lines the model reads, rendered by the runtime's own tool section", () => {
    const runtime = VisceralTools.definitions(
      [{ name: "bash", description: "Execute command", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } }],
      [],
    )
    const lines = runtime.map((tool) => ({ name: tool.name, params: tool.params, about: tool.about }))
    const read = GenomeViscerals.read({ tools: lines })
    if (!read.ok || read.value === undefined) throw new Error("unread")
    const withCommands = [...runtime, ...VisceralTools.commandDefinitions(["git"], runtime)]
    expect(GenomeViscerals.sections(read.value, "Nancy").tools).toBe(VisceralTools.promptSection(withCommands)!)
  })

  test("a native tool definition is refused, with the visceral shape to write instead", () => {
    const native = { type: "function", function: { name: "bash", parameters: { type: "object" } } }
    const read = GenomeViscerals.read({ tools: [native] })
    expect(read).toMatchObject({ ok: false, at: ["viscerals", "tools", 0] })
    if (read.ok) return
    expect(read.error).toContain('"params": ["<command>"]')
  })

  test("a file without the section keeps its prompt as written", () => {
    expect(systemOf(persona(undefined))).toBe("# The machine\nPOSIX shell.")
  })

  test("a malformed section is refused where it is wrong", () => {
    expect(GenomeViscerals.read({ builtin: { telepathy: true } })).toMatchObject({ ok: false, at: ["viscerals", "builtin", "telepathy"] })
    expect(GenomeViscerals.read({ custom: [{ name: "Press Button", about: "x" }] })).toMatchObject({ ok: false, at: ["viscerals", "custom", 0] })
    expect(GenomeViscerals.read({ custom: [{ name: "press", params: ["what"], about: "x" }] })).toMatchObject({ ok: false })
    expect(GenomeViscerals.read({ tools: [{ function: { description: "no name" } }] })).toMatchObject({ ok: false, at: ["viscerals", "tools", 0] })
    expect(read(persona({ builtin: { calc: "yes" } }))).toMatchObject({ ok: false, at: ["viscerals", "builtin", "calc"] })
  })
})
