import { describe, expect, test } from "bun:test"
import { Visceral } from "@novaclaw/core/visceral"
import * as Dataset from "@novaclaw/core/train/dataset"
import * as TrainPersona from "@novaclaw/core/train/persona"
import { PersonaViscerals } from "@novaclaw/core/train/persona-viscerals"
import { VisceralTools } from "@novaclaw/core/visceral/tools"

const shell = { name: "shell", params: ["<command>"], about: "runs a shell command and answers with its output" }
const websearch = { name: "websearch", params: ["<query>", "[numResults=<integer>]"], about: "Search web; returns titles, URLs, snippets" }
const section = {
  builtin: { touch: true, calc: true, diary: true },
  custom: [{ name: "press_red_button", about: "presses the red button in the hypothetical; Success. follows" }],
  tools: [shell, websearch],
}
const persona = (viscerals: unknown, extra: Record<string, unknown> = {}) => ({
  format: TrainPersona.FORMAT,
  name: "Elara",
  user_name: "Nancy",
  system_prompt: "# The machine\nPOSIX shell.",
  viscerals,
  conversations: [{ messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "Hello. ~shell `ls`~" }] }],
  ...extra,
})

describe("a persona's viscerals are data, rendered by the agent's own prompt code", () => {
  test("the system prompt is the built-in viscerals, then the persona's own text, then its tools as viscerals", () => {
    const read = TrainPersona.read(persona(section))
    if (!read.ok) throw new Error(read.error)
    const system = read.persona.conversations[0]!.system!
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
    const read = PersonaViscerals.read({ ...section, custom: [] })
    if (!read.ok || read.value === undefined) throw new Error("unread")
    const enabled = Visceral.enabled({ ...Visceral.NONE, touch: true, calc: true, diary: true })
    expect(PersonaViscerals.sections(read.value, "Nancy").builtIn).toBe(Visceral.promptSection(enabled, "Nancy")!)
  })

  test("a custom visceral shows its example only when it has one", () => {
    const read = PersonaViscerals.read({
      custom: [
        { name: "press_button", params: ["<color>"], about: "presses the button of that color" },
        { name: "pull_lever", params: ["<which>"], example: ["left"], about: "pulls a lever" },
      ],
    })
    if (!read.ok || read.value === undefined) throw new Error("unread")
    const builtIn = PersonaViscerals.sections(read.value, "Nancy").builtIn!
    expect(builtIn).toContain("~press_button <color>~ presses the button of that color\n")
    expect(builtIn).toContain("~pull_lever <which>~ pulls a lever. E.g. ~pull_lever left~")
  })

  test("tools are stored as the visceral lines the model reads, rendered by the runtime's own tool section", () => {
    const runtime = VisceralTools.definitions(
      [{ name: "bash", description: "Execute command", inputSchema: { type: "object", properties: { command: { type: "string" } }, required: ["command"] } }],
      [],
    )
    const lines = runtime.map((tool) => ({ name: tool.name, params: tool.params, about: tool.about }))
    const read = PersonaViscerals.read({ tools: lines })
    if (!read.ok || read.value === undefined) throw new Error("unread")
    const withCommands = [...runtime, ...VisceralTools.commandDefinitions(["git"], runtime)]
    expect(PersonaViscerals.sections(read.value, "Nancy").tools).toBe(VisceralTools.promptSection(withCommands)!)
  })

  test("a native tool definition is refused, with the visceral shape to write instead", () => {
    const native = { type: "function", function: { name: "bash", parameters: { type: "object" } } }
    const read = PersonaViscerals.read({ tools: [native] })
    expect(read).toMatchObject({ ok: false, at: ["viscerals", "tools", 0] })
    if (read.ok) return
    expect(read.error).toContain('"params": ["<command>"]')
  })

  test("a file without the section keeps its prompt as written", () => {
    const read = TrainPersona.read(persona(undefined))
    if (!read.ok) throw new Error(read.error)
    expect(read.persona.conversations[0]!.system).toBe("# The machine\nPOSIX shell.")
  })

  test("a malformed section is refused where it is wrong", () => {
    expect(PersonaViscerals.read({ builtin: { telepathy: true } })).toMatchObject({ ok: false, at: ["viscerals", "builtin", "telepathy"] })
    expect(PersonaViscerals.read({ custom: [{ name: "Press Button", about: "x" }] })).toMatchObject({ ok: false, at: ["viscerals", "custom", 0] })
    expect(PersonaViscerals.read({ custom: [{ name: "press", params: ["what"], about: "x" }] })).toMatchObject({ ok: false })
    expect(PersonaViscerals.read({ tools: [{ function: { description: "no name" } }] })).toMatchObject({ ok: false, at: ["viscerals", "tools", 0] })
    expect(TrainPersona.read(persona({ builtin: { calc: "yes" } }))).toMatchObject({ ok: false, at: ["viscerals", "builtin", "calc"] })
  })
})

describe("a diary page looked up in training is answered in place, as the agent now answers it", () => {
  const pages: Dataset.Page[] = [{ day: "2026-11-21", text: "09:00:00 - Mom showed me the map pass." }]

  test("one conversation, no tool call, the harness's answer inside the thought and masked from learning", () => {
    const examples = Dataset.pageLookups(pages, true, 1)
    expect(examples.length).toBeGreaterThan(0)
    for (const example of examples) {
      expect(example.messages.map((message) => message.role)).toEqual(["user", "assistant"])
      expect(example.messages.some((message) => message.tool_calls !== undefined)).toBe(false)
      const thought = example.messages[1]!.reasoning_content!
      expect(thought).toContain("~2026-11-21~ Recalled `")
      const masked = new RegExp(Visceral.OUTCOME).exec(thought)?.[0]
      expect(masked).toContain("Mom showed me the map pass.")
      expect(thought.slice(thought.indexOf(masked!) + masked!.length)).toStartWith(" The page for 2026-11-21 is here")
    }
  })
})
