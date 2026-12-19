import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { Emotion } from "@novaclaw/core/emotion"
import { ReasoningBudget } from "@novaclaw/core/session/runner/reasoning-budget"
import { VisceralStream } from "@novaclaw/core/session/runner/visceral-stream"
import { Visceral } from "@novaclaw/core/visceral"
import { SessionNotice } from "@novaclaw/core/session/notice"
import { PromptManager } from "@novaclaw/core/session/runner/prompt-manager"
import { PromptDelta } from "@novaclaw/core/session/runner/prompt-delta"
import { VisceralCalc } from "@novaclaw/core/visceral/calc"
import { VisceralScan } from "@novaclaw/core/visceral/scan"
import { VisceralTools } from "@novaclaw/core/visceral/tools"
import { Senses } from "@novaclaw/core/visceral/senses"
import { Touch } from "@novaclaw/core/visceral/touch"
import { Database } from "@novaclaw/core/database/database"
import { testEffect } from "./lib/effect"
import { canonical } from "./lib/outcome"

const it = testEffect(Database.layerFromPath(":memory:"))

const LIVE = { strangers: true }

const ARITY: VisceralScan.Arity = new Map([
  ["calc", 1],
  ["emotion", 1],
  ["touch", 2],
  ["read", 3],
  ["time", 0],
])

const one = (text: string) => VisceralScan.calls(text, ARITY, LIVE)
const unreadable = (found: VisceralScan.Call) => [found.name, found.problem !== undefined]
const TICK = "`"

describe("VisceralScan", () => {
  test("a call is a marked name with space-separated arguments, closed by the mark", () => {
    expect(one("so ~calc 1+2~ then")).toMatchObject([{ name: "calc", args: ["1+2"], source: "~calc 1+2~" }])
    expect(one("~emotion lovestruck~\n")).toMatchObject([{ name: "emotion", args: ["lovestruck"], source: "~emotion lovestruck~" }])
    expect(one("~touch gently hold_hand~ ")[0]?.args).toEqual(["gently", "hold_hand"])
  })

  test("a backticked argument may hold spaces, colons and tildes", () => {
    const call = one(`~read 0 120 ${TICK}C:/my files/a~b.txt${TICK}~ next`)[0]
    expect(call?.args).toEqual(["0", "120", "C:/my files/a~b.txt"])
  })

  test("the end of the text completes a call already closed by its mark", () => {
    expect(one("done ~emotion happy~")[0]?.args).toEqual(["happy"])
    expect(one("what ~time~")).toMatchObject([{ name: "time", args: [], source: "~time~" }])
  })

  test("sentence punctuation after a call is not part of it", () => {
    expect(one("I am ~emotion happy~ Success. Yes")[0]?.args).toEqual(["happy"])
    expect(one("is ~calc 1.5+2.5~? ")[0]?.args).toEqual(["1.5+2.5"])
  })

  test("a call between doubled marks is a mention, not a call, and so is one in backticks or a code block", () => {
    expect(one("I could write ~~calc 1+2~~ here ")).toEqual([])
    expect(one("~~shell `ls -la`~~ and ~~tool_call computer `{\"a\":1}`~~ ")).toEqual([])
    expect(one("~~calc 1 and ~emotion happy~ inside~~ ")).toEqual([])
    expect(one("~~calc 1+2~~ then ~emotion happy~ ").map((call) => call.name)).toEqual(["emotion"])
    expect(one("~~calc 1 never closed\n~emotion happy~ ").map((call) => call.name)).toEqual(["emotion"])
    expect(one(`I could write ${TICK}~calc 1+2~${TICK} here `)).toEqual([])
    expect(one(`I could write ${TICK}${TICK}~calc 1+2~${TICK}${TICK} here, then ${TICK}x${TICK} ~emotion happy~ `).map((call) => call.name)).toEqual(["emotion"])
    expect(one("```\n~emotion happy~\n```\n")).toEqual([])
  })

  test("a stray backtick stops quoting at the end of its line", () => {
    expect(one(`it${TICK}s fine\n~emotion happy~ `).map((call) => call.name)).toEqual(["emotion"])
  })

  test("ordinary tildes are not calls", () => {
    expect(one("about ~5 minutes, in ~/src, a~calc 1~, ~Unknown 1~, ~half an hour \n, maybe ~ten or ~ 12, ~ten~ish ")).toEqual([])
    expect(one("~~calc 1~~ and ~~dice 1d20~~ ")).toEqual([])
    expect(one("`~dice 1d20~` and\n```\n~dice 1d20~\n```\n")).toEqual([])
  })

  test("a name that does not exist, written as a call, is refused by name and never shown as text", () => {
    const missing = (name: string) => ({ name, args: [], problem: `Nothing ran: there is no ~~${name}~~` })
    expect(one("~dice 1d20~")).toMatchObject([{ ...missing("dice"), source: "~dice 1d20~" }])
    expect(one("roll ~dice 1d20~, then ~roll_dice~ and ~smiles~ ~cal 5~ ~unknown(1)~ x")).toMatchObject(
      ["dice", "roll_dice", "smiles", "cal", "unknown"].map(missing),
    )
    expect(one("~calc 1~ and ~dice 2~").map(unreadable)).toEqual([["calc", false], ["dice", true]])
    expect(one("costs ~ten dollars, or ~twelve~ ok").map((found) => found.source)).toEqual(["~twelve~"])
    expect(VisceralScan.visibleText("I roll ~dice 1d20~ for you", ARITY, LIVE)).toBe("I roll  for you")
    expect(VisceralScan.calls("I roll ~dice 1d20~ for you", ARITY)).toEqual([])
    expect(VisceralScan.calls("~emotion happy~ ~calc 1~", new Map([["emotion", 1]])).map((found) => found.name)).toEqual(["emotion"])
    const scan = VisceralScan.scanner(ARITY, LIVE)
    let found = 0
    for (const char of "ok ~dice 1d20~") if (scan.feed(char).call !== undefined) found++
    expect(found + (scan.end().call === undefined ? 0 : 1)).toBe(1)
  })

  test("a known name left open is refused as never closed, never run and never shown", () => {
    expect(one("the ~calc and ~emotion marks ")).toMatchObject([
      { name: "calc", args: [], problem: "Nothing ran: the call was never closed; end it with ~" },
    ])
    expect(one("~calc 1+2")).toMatchObject([{ name: "calc", problem: "Nothing ran: the call was never closed; end it with ~" }])
  })

  test("a placeholder argument is refused, naming the placeholder", () => {
    const refusals = (text: string) => one(text).map((found) => [found.name, found.args, found.problem])
    expect(refusals("write ~calc <expression>~ or ~emotion <state>~ ")).toEqual([
      ["calc", [], "Nothing ran: `<expression>` is a placeholder; write the real value in its place"],
      ["emotion", [], "Nothing ran: `<state>` is a placeholder; write the real value in its place"],
    ])
    expect(refusals("then ~touch gently <touch>~ ")).toEqual([
      ["touch", [], "Nothing ran: `<touch>` is a placeholder; write the real value in its place"],
    ])
    expect(refusals("cannot write ~calc ...~ here, nor ~calc …~ nor ~emotion .~ ok ")).toEqual([
      ["calc", [], "Nothing ran: an argument is empty; write its value"],
      ["calc", [], "Nothing ran: an argument is empty; write its value"],
      ["emotion", [], "Nothing ran: an argument is empty; write its value"],
    ])
    expect(VisceralScan.visibleText("say ~calc ...~ now", ARITY)).toBe("say  now")
  })

  test("a call with too few arguments is refused, saying how many it needs", () => {
    expect(one("~touch gently~ ")).toMatchObject([
      { name: "touch", args: [], problem: "Nothing ran: touch needs 2 arguments, and only 1 was written" },
    ])
    expect(one("~emotion~ ")).toMatchObject([
      { name: "emotion", args: [], problem: "Nothing ran: emotion needs an argument, and none was written" },
    ])
  })

  test("a result written by the model itself ends the call instead of joining it", () => {
    const fed = VisceralScan.scanner(ARITY).feed("~calc 1+2~ Calculated 4. and")
    expect(fed.call?.args).toEqual(["1+2"])
    expect(fed.accepted).toBe("~calc 1+2~")
  })

  test("feeding stops at the call, and the rest of the chunk is dropped", () => {
    const scan = VisceralScan.scanner(ARITY)
    expect(scan.feed("I think ~ca")).toEqual({ accepted: "I think ~ca", visible: "I think ", call: undefined })
    expect(scan.idle()).toBe(false)
    const fed = scan.feed("lc 2*3~ which is six")
    expect(fed.accepted).toBe("lc 2*3~")
    expect(fed.visible).toBe("")
    expect(fed.call).toMatchObject({ name: "calc", args: ["2*3"], source: "~calc 2*3~" })
    expect(scan.idle()).toBe(true)
  })

  test("held text that turns out not to be a call is released whole", () => {
    const scan = VisceralScan.scanner(ARITY, LIVE)
    expect(scan.feed("wait ~cal").visible).toBe("wait ")
    expect(scan.feed("m down").visible).toBe("")
    expect(scan.feed("\n ~emo").visible).toBe("~calm down\n ")
    expect(scan.end()).toEqual({ visible: "~emo", call: undefined })
  })

  test("visibleText removes calls and keeps mentions", () => {
    expect(VisceralScan.visibleText("Hi ~emotion happy~ there, see ~~calc 1~~.", ARITY)).toBe("Hi  there, see ~~calc 1~~.")
  })

  test("a last argument may run to several words, and parentheses or quotes hold what would close the call", () => {
    expect(one("~emotion lovestruck~")[0]?.args).toEqual(["lovestruck"])
    expect(one("~emotion eye roll~")[0]?.args).toEqual(["eye roll"])
    expect(one(`~calc ${TICK}3*129${TICK}~`)[0]?.args).toEqual(["3*129"])
    expect(one("~calc 48217*913~ so")[0]?.args).toEqual(["48217*913"])
    expect(one("~calc(48217*913)~ so")).toMatchObject([{ name: "calc", args: ["48217*913"], source: "~calc(48217*913)~" }])
    expect(one("~calc((1+2)*(3+4))~")[0]?.args).toEqual(["(1+2)*(3+4)"])
    expect(one("~calc((2 * 3) * (4 + 5))~")[0]?.args).toEqual(["(2 * 3) * (4 + 5)"])
    expect(one("~emotion(eye roll)~")[0]?.args).toEqual(["eye roll"])
    expect(one(`~calc "2*3"~ x`)[0]?.args).toEqual(['"2*3"'])
    expect(one("~calc '2*3'~ x")[0]?.args).toEqual(["'2*3'"])
    expect(one(`~read 0 10 "my ~ file.txt"~`)[0]?.args).toEqual(["0", "10", `"my ~ file.txt"`])
    expect(one("~emotion happy~ isn't it, and ~emotion sad~ too").map((found) => found.args[0])).toEqual(["happy", "sad"])
    expect(one(`~calc "2*3~ never closed\n~emotion sad~`).map(unreadable)).toEqual([["calc", true], ["emotion", false]])
    expect(one("~touch(0.3 hold_hand)~").map(unreadable)).toEqual([["touch", true]])
    expect(one("~calc(2*(3+4)~ and more").map(unreadable)).toEqual([["calc", true]])
    expect(one("~calc(2*3))~ x").map(unreadable)).toEqual([["calc", true]])
    expect(one("~calc 2*(3+4)~")[0]?.args).toEqual(["2*(3+4)"])
    expect(one("~emotion happy~, then")[0]?.args).toEqual(["happy"])
    expect(one("~emotion happy~ ~result whatever~ x").map((found) => found.source)).toEqual(["~emotion happy~"])
  })

  test("mentions are left alone; a known call broken over a line is refused", () => {
    for (const text of [
      "~~emotion happy~~ is doubled",
      "~ emotion happy\n~ touch gently hug\n",
      "quoted ~~emotion happy~~ only",
      "~time now~",
    ])
      expect(one(text)).toEqual([])
    expect(one("~emotion happy\nbroken~").map(unreadable)).toEqual([["emotion", true]])
    expect(VisceralScan.visibleText("~~waves~~ hi ~emotion happy~ there", ARITY)).toBe("~~waves~~ hi  there")
  })

  test("a visceral and its result are written in the one form", () => {
    expect(VisceralScan.write("emotion", ["hopeful"])).toBe("~emotion hopeful~")
    expect(VisceralScan.write("touch", ["gently", "hold_hand"])).toBe("~touch gently hold_hand~")
    expect(VisceralScan.write("calc", ["3*129"])).toBe("~calc 3*129~")
    expect(VisceralScan.write("calc", ["17+4"])).toBe("~calc 17+4~")
    expect(VisceralScan.write("calc", ["(17+4)*3"])).toBe("~calc((17+4)*3)~")
    expect(canonical(Visceral.render(Visceral.failed("no such emotion")))).toBe(" Failed: no such emotion.")
    expect(Visceral.render(Visceral.said("calculated 3"))).toBe(" Calculated 3.")
    expect(
      VisceralScan.calls("so ~emotion eye roll~ and ~calc 3*129~ and 2*3*4, *waves*", ARITY).map(
        (found) => `${found.name}(${found.args.join("|")})`,
      ),
    ).toEqual(["emotion(eye roll)", "calc(3*129)"])
  })
})

describe("VisceralCalc", () => {
  test("evaluates arithmetic with precedence, powers, functions and constants", () => {
    expect(VisceralCalc.evaluate("1+2")).toBe(3)
    expect(VisceralCalc.evaluate("(17+4)*3")).toBe(63)
    expect(VisceralCalc.evaluate("2^10")).toBe(1024)
    expect(VisceralCalc.evaluate("-2**2")).toBe(-4)
    expect(VisceralCalc.evaluate("10%4")).toBe(2)
    expect(VisceralCalc.evaluate("sqrt(16)+abs(-2)")).toBe(6)
    expect(VisceralCalc.evaluate("1,000*3")).toBe(3000)
    expect(VisceralCalc.format(VisceralCalc.evaluate("0.1+0.2")!)).toBe("0.3")
    expect(VisceralCalc.format(VisceralCalc.evaluate("2*pi")!)).toBe("6.28318530718")
  })

  test("refuses what is not arithmetic", () => {
    for (const bad of ["", "1+", "process.exit()", "1/0", "(1+2", "2 apples", "a".repeat(300)])
      expect(VisceralCalc.evaluate(bad)).toBeUndefined()
  })
})

const recordingHost = () => {
  const done: string[] = []
  const host: Visceral.Host = {
    showEmotion: (state) => Effect.sync(() => void done.push(`emotion:${state.id}`)),
    react: (emoji) =>
      Effect.sync(() => {
        done.push(`react:${emoji ?? "none"}`)
        return emoji === undefined ? "reaction_removed" : "reacted"
      }),
    touch: (kind, manner) => Effect.sync(() => void done.push(`touch:${kind.id}:${manner}`)),
    act: (verb, target) => Effect.sync(() => void done.push(`act:${verb}:${target}`)),
    evaluate: (javascript) =>
      Effect.sync(() => {
        done.push(`js:${javascript}`)
        return javascript.includes("boom") ? { error: "ReferenceError: boom is not defined" } : { value: "2026" }
      }),
  }
  return { host, done }
}

const ALL = Visceral.enabled({ emotion: true, react: true, touch: Touch.PALETTE, calc: true, act: [] })
const call = (name: string, ...args: string[]): Visceral.Call => ({ name, args, source: "" })

describe("what NovaClaw writes after a visceral", () => {
  const outcome = (written: string) => new RegExp(Visceral.OUTCOME).exec(`~calc 1~${written} and then`)?.[0]

  test("every outcome the harness writes is one whole match of the pattern training masks", () => {
    const written = [
      Visceral.render(Visceral.SUCCESS),
      Visceral.render(Visceral.NOTHING),
      Visceral.render(Visceral.failed("telegram is not connected")),
      Visceral.render(Visceral.failed("the rewrite dropped the times. Start every entry with its time")),
      Visceral.render(Visceral.failed("ReferenceError: boom is not defined")),
      Visceral.render(Visceral.said("Calculated 3.5")),
      Visceral.render(Visceral.said("Today is 2026-11-22, Sunday")),
      Visceral.render(Visceral.said("It is 09:30:00")),
      Visceral.render(Visceral.said("timer 1 set: it rings at 2026-11-24 05:51:40, in 10 min")),
      Visceral.render(Visceral.said("alarm 2 set for 07:30: it rings tomorrow")),
      Visceral.render(Visceral.said("schedule 3 repeats by itself; its next ring is 2026-12-01 09:00:00")),
      Visceral.render({ recalled: [{ day: "2026-11-20", text: "14:02:11 - one. 15:00:00 - two." }] }),
      Visceral.render({
        recalled: [{ day: "2026-03-31", text: "09:00:00 - x." }],
        then: "2026-03 has 2 more pages, not brought back. Ask for one of those days by its date to read it.",
      }),
      Visceral.confirmation(),
    ]
    for (const text of written) expect(outcome(text), text).toBe(text)
  })

  test("text the model writes after a visceral is never taken for an outcome", () => {
    expect(outcome(" I'm glad. Success.")).toBeUndefined()
    expect(outcome(" Calculating it now")).toBeUndefined()
    expect(outcome(" Recalled nothing useful.")).toBeUndefined()
  })
})

describe("Visceral", () => {
  test("a state named in the colleague's own word shows the state it means", () => {
    const { host, done } = recordingHost()
    const run = (word: string, synonyms?: Record<string, string>) =>
      Effect.runSync(Visceral.run(ALL, call("emotion", word), { ...host, ...(synonyms ? { emotionSynonyms: synonyms } : {}) }))
    expect(canonical(run("loving"))).toBe(" Success.")
    expect(canonical(run("adoring", { adoring: "touched" }))).toBe(" Success.")
    expect(canonical(run("glowing"))).toBe(" Failed: no such emotion.")
    expect(done).toEqual(["emotion:lovestruck", "emotion:touched"])
  })

  test("an outcome is worded differently from call to call, so no one phrase becomes the model's habit", () => {
    const worded = (result: Visceral.Result) => new Set(Array.from({ length: 400 }, () => Visceral.render(result).trim()))
    expect(worded(Visceral.SUCCESS)).toEqual(new Set(Visceral.DONE_WORDS))
    expect(worded(Visceral.NOTHING)).toEqual(new Set(Visceral.NOTHING_WORDS))
    expect(new Set([...worded(Visceral.failed("no target"))].map((text) => text.replace(/ no target\.$/, "")))).toEqual(
      new Set(Visceral.FAILED_LEADS),
    )
    const outcome = new RegExp(Visceral.OUTCOME)
    for (const word of [...Visceral.DONE_WORDS, ...Visceral.NOTHING_WORDS]) expect(outcome.exec(`~x~ ${word} then`)?.[0]).toBe(` ${word}`)
    for (const lead of Visceral.FAILED_LEADS) expect(outcome.exec(`~x~ ${lead} no target. then`)?.[0]).toBe(` ${lead} no target.`)
  })

  test("a tool's outcome keeps its wording each time the context is rebuilt, so the cached prompt stays the same", () => {
    const seeds = Array.from({ length: 40 }, (_, index) => `call_${index}`)
    const first = seeds.map((seed) => VisceralTools.outcomeOf("write", "", false, seed))
    expect(seeds.map((seed) => VisceralTools.outcomeOf("write", "", false, seed))).toEqual(first)
    expect(new Set(first).size).toBeGreaterThan(3)
  })

  test("an outcome the model wrote itself is told apart from its own next words, and a part of one waits", () => {
    expect(Visceral.echoOf(" Success. then")).toEqual({ kind: "echo", rest: " then" })
    expect(Visceral.echoOf(" Found nothing.")).toEqual({ kind: "echo", rest: "" })
    expect(Visceral.echoOf("")).toEqual({ kind: "open" })
    expect(Visceral.echoOf(" Succ")).toEqual({ kind: "open" })
    expect(Visceral.echoOf(" It")).toEqual({ kind: "open" })
    expect(Visceral.echoOf(" It is late")).toEqual({ kind: "none" })
    expect(Visceral.echoOf(", then")).toEqual({ kind: "none" })
  })

  test("each visceral answers with a result the model can read", () => {
    const { host, done } = recordingHost()
    const result = (name: string, ...args: string[]) => Effect.runSync(Visceral.run(ALL, call(name, ...args), host))
    expect(result("calc", "1+2")).toBe(" Calculated 3.")
    expect(result("calc", "new Date().getFullYear()")).toBe(" Calculated 2026.")
    expect(canonical(result("calc", "boom()"))).toBe(" Failed: ReferenceError: boom is not defined.")
    expect(canonical(result("calc", ""))).toBe(" Failed: no expression.")
    expect(canonical(result("emotion", "Lovestruck"))).toBe(" Success.")
    expect(canonical(result("emotion", "glowing"))).toBe(" Failed: no such emotion.")
    expect(canonical(result("react", "❤️"))).toBe(" Success.")
    expect(canonical(result("react", "none"))).toBe(" Success.")
    expect(canonical(result("react", "love"))).toBe(" Failed: not an emoji.")
    expect(canonical(result("touch", "gently", "hold_hand"))).toBe(" Success.")
    expect(canonical(result("touch", "0.7", "hug"))).toBe(" Failed: manner is gently, casually, sensually, intensely or roughly.")
    expect(canonical(result("touch", "roughly", "slap"))).toBe(" Failed: no such touch.")
    expect(canonical(result("fly"))).toBe(
      ` Failed: Nothing ran: there is no ~~fly~~; you can call ${ALL.map((definition) => `~~${definition.name}~~`).join(", ")}; to mention a name without calling it, double its marks.`,
    )
    expect(done).toEqual([
      "js:new Date().getFullYear()",
      "js:boom()",
      "emotion:lovestruck",
      "react:❤️",
      "react:none",
      "touch:hold_hand:gently",
    ])
  })

  test("a recalled page is quoted, and a failing host is a result, not a crash", () => {
    expect(Visceral.render({ recalled: [{ day: "2026-03-14", text: "two words" }] })).toBe(" Recalled `2026-03-14 two words`")
    expect(Visceral.render({ recalled: [{ day: "2026-03-14", text: "a`b \n c" }] })).toBe(" Recalled `2026-03-14 a'b c`")
    const broken: Visceral.Host = { ...recordingHost().host, showEmotion: () => Effect.die(new Error("no bus")) }
    expect(canonical(Effect.runSync(Visceral.run(ALL, call("emotion", "happy"), broken)))).toBe(" Failed: it broke inside NovaClaw.")
  })

  test("the prompt section lists exactly the enabled viscerals with their palettes", () => {
    expect(Visceral.promptSection(Visceral.enabled(Visceral.NONE), "Nancy")).toBeUndefined()
    const expressive = Visceral.promptSection(Visceral.enabled({ ...Visceral.NONE, emotion: true, touch: Touch.PALETTE }), "Nancy")!
    expect(expressive.startsWith(Visceral.PROMPT_TITLE)).toBe(true)
    expect(expressive).toContain("~emotion <state>~")
    for (const state of Emotion.felt) expect(expressive).toContain(state.name)
    for (const kind of Touch.PALETTE) expect(expressive).toContain(kind.id)
    expect(expressive).not.toContain("~react")
    expect(expressive).not.toContain("~calc <expression>~")
  })

  test("the prompt never names a visceral as a tool or a call", () => {
    const section = Visceral.promptSection(ALL, "Nancy")!
    expect(section).not.toMatch(/\b(tools?|calls?|calling|json|invoke[sd]?|commands?|apis?)\b/i)
  })

  test("the prompt's own examples parse as the calls they show, and its usage lines do not", () => {
    const section = Visceral.promptSection(ALL, "Nancy")!
    const found = VisceralScan.calls(section, Visceral.arityOf(ALL))
    const sources = found.filter((call) => call.problem === undefined).map((call) => call.source)
    const refused = found.filter((call) => call.problem !== undefined).map((call) => call.source)
    for (const definition of ALL) {
      expect(sources).toContain(Visceral.exampleOf(definition))
      if (definition.params.length > 0) expect(sources).not.toContain(Visceral.usageOf(definition))
      if (definition.params.length > 0) expect(refused).toContain(Visceral.usageOf(definition))
      expect(section).toContain(`${Visceral.usageOf(definition)} `)
    }
  })

  test("the section can be found again inside a whole system prompt, so a switched palette rewrites the prompt", () => {
    const section = Visceral.promptSection(ALL, "Nancy")!
    const without = "You are an officer.\n\nYour name is Asha."
    const withIt = `You are an officer.\n\n${section}\n\nYour name is Asha.`
    expect(Visceral.sectionIn(without)).toBeUndefined()
    expect(Visceral.sectionIn(withIt)).toBe(section)
    expect(Visceral.sectionIn(section)).toBe(section)
    const fewer = Visceral.promptSection(Visceral.enabled({ ...Visceral.NONE, emotion: true, calc: true }), "Nancy")!
    expect(Visceral.sectionIn(`${fewer}\n\nmore`)).not.toBe(section)
  })

  test("a changed touch list keeps the palette, so it is announced after the history; switching touch itself rewrites it", () => {
    const patBack: Touch.Kind = { id: "pat_back", emoji: "🤚", label: "Pat back", given: "pats your back", felt: "patted your back", manner: "gently" }
    const prompt = (touch: readonly Touch.Kind[]) =>
      `You are an officer.\n\n${Visceral.promptSection(Visceral.enabled({ ...Visceral.NONE, calc: true, touch }), "Nancy")!}`
    const builtIn = prompt(Touch.PALETTE)
    const withOwn = prompt([...Touch.PALETTE, patBack])
    const withoutHoldHand = prompt([patBack])
    expect(Visceral.sectionIn(withOwn)).not.toBe(Visceral.sectionIn(builtIn))
    expect(Visceral.paletteIn(withOwn)).toBe(Visceral.paletteIn(builtIn)!)
    expect(Visceral.paletteIn(withoutHoldHand)).toBe(Visceral.paletteIn(builtIn)!)
    expect(Visceral.paletteIn(prompt([]))).not.toBe(Visceral.paletteIn(builtIn))
    expect(PromptDelta.render(builtIn, withOwn)).toContain("+ ")
    expect(PromptDelta.render(builtIn, withOwn)).toContain("pat_back")
  })

  test("the section closes the system prompt: after everything else for an agent, the third block for a chat officer", () => {
    const section = Visceral.promptSection(ALL, "Nancy")!
    const shared = {
      subordinates: [],
      taskBoard: false,
      os: "Linux",
      kernelRelease: "6",
      arch: "x64",
      shell: "/bin/bash",
      owner: "Nikita",
      unattended: false,
    }
    const agent = PromptManager.generate({
      ...shared,
      kind: "agent",
      name: "Asha",
      project: "/work",
      workLog: "/scratch/tmp/history.jsonl",
      memoText: "Deadline: Friday",
      viscerals: section,
    })
    expect(agent.endsWith(`\n\n${section}`)).toBe(true)
    expect(agent.indexOf("# memo_set memos")).toBeLessThan(agent.indexOf(Visceral.PROMPT_TITLE))
    const chat = PromptManager.generate({ ...shared, kind: "chat", personality: "Warm.", jobInstructions: "Keep me company.", viscerals: section })
    expect(chat).toBe(`Warm.\n\nKeep me company.\n\n${section}`)
    expect(PromptManager.generate({ ...shared, kind: "chat", personality: "Warm." })).toBe("Warm.")
    expect(PromptManager.generate({ ...shared, kind: "human", viscerals: section })).toBe("")
  })

  test("every listed visceral that takes something carries a short example; one that takes nothing is its own example", () => {
    const section = Visceral.promptSection(ALL, "Nancy")!
    for (const definition of ALL) {
      if (definition.params.length > 0) expect(section).toContain(`E.g. ${Visceral.exampleOf(definition)}`)
      else expect(section.split("\n")).toContain(`${Visceral.usageOf(definition)} ${definition.about}`)
    }
  })

  test("the last valid declared emotion is read back from text", () => {
    expect(Visceral.lastDeclaredEmotion("a ~emotion happy~ b ~emotion nope~ c ~emotion sad~ ")?.id).toBe("sad")
    expect(Visceral.lastDeclaredEmotion("nothing here")).toBeUndefined()
  })

  test("a touch is felt as a sentence naming who did what, in one of five manners", () => {
    const kiss = Touch.named("kiss lips")!
    expect(Touch.sensation("Nikita", kiss, "sensually")).toBe("Nikita just kissed you on the lips sensually...")
    expect(Touch.sensation("Nikita", Touch.named("hold_hand")!, "roughly")).toBe("Nikita just took your hand roughly...")
    for (const kind of Touch.PALETTE) expect(kind.felt).not.toMatch(/\b(me|my)\b/)
    expect(Touch.givenAs(kiss, "intensely")).toBe("kisses you on the lips intensely")
    expect(Touch.MANNERS).toEqual(["gently", "casually", "sensually", "intensely", "roughly"])
    expect(Touch.mannerOf(" Roughly ")).toBe("roughly")
    expect(["0.4", "fiercely", "", undefined, 3].map(Touch.mannerOf)).toEqual([undefined, undefined, undefined, undefined, undefined])
    for (const kind of Touch.PALETTE) expect(Touch.MANNERS).toContain(kind.manner)
  })

  test("no example in the prompt is a placeholder a model could copy word for word", () => {
    const section = Visceral.promptSection(ALL, "Nancy")!
    expect(section).not.toContain(Visceral.OPERATOR)
    expect(section).not.toContain(VisceralScan.write(Visceral.RESULT, ["..."], true))
    expect(section).not.toMatch(/~<[^>]*>[^~]*~/)
  })

  test("act moves the colleague in its world with the verbs it was given, and senses that world", () => {
    expect(Visceral.actVerbs(["Cover", "cover", " steer ", "two words", 3, "x".repeat(30)])).toEqual(["cover", "steer"])
    expect(Visceral.actVerbs(undefined)).toEqual([])
    expect(Visceral.enabled({ ...Visceral.NONE, act: [] })).toEqual([])
    const world = Visceral.enabled({ ...Visceral.NONE, act: ["cover", "steer", "brake"] })
    expect(Visceral.senses(world)).toBe(true)
    expect(Visceral.senses(Visceral.enabled({ ...Visceral.NONE, calc: true }))).toBe(false)
    const { host, done } = recordingHost()
    const run = (args: string[]) => Effect.runSync(Visceral.run(world, call("act", ...args), host))
    expect(canonical(run(["cover", "van"]))).toBe(" Success.")
    expect(canonical(run(["Steer", "right"]))).toBe(" Success.")
    expect(canonical(run(["fly", "away"]))).toBe(" Failed: no such action.")
    expect(canonical(run(["brake", " "]))).toBe(" Failed: no target.")
    expect(done).toEqual(["act:cover:van", "act:steer:right"])
    const section = Visceral.promptSection(world, "Nancy")!
    expect(section).toContain("Verbs: cover, steer, brake.")
    expect(section).toContain(`E.g. ${VisceralScan.write("act", ["cover", "left"])}`)
    expect(section).toContain(`*${Visceral.ACT_EVENT_EXAMPLE}*`)
    const found = VisceralScan.calls(`I see it. ${VisceralScan.write("act", ["cover", "van"])} now`, Visceral.arityOf(world))
    expect(found.map((item) => [item.name, ...item.args])).toEqual([["act", "cover", "van"]])
  })

  test("a visceral called as a native tool runs when its arguments are named, and is explained when not", () => {
    const world = Visceral.enabled({ ...Visceral.NONE, calc: true, act: ["cover"] })
    expect(Visceral.asToolCall(world, "act", { verb: "cover", target: "van" }, "Nancy")).toMatchObject({
      run: { name: "act", args: ["cover", "van"], source: "~act cover van~" },
    })
    expect(Visceral.asToolCall(world, "calc", { expression: "6*7" }, "Nancy")).toMatchObject({
      run: { name: "calc", args: ["6*7"], source: "~calc 6*7~" },
    })
    expect(Visceral.asToolCall(world, "act", { target: "left" }, "Nancy")).toEqual({
      refuse:
        "act is a visceral, not a tool. Nothing ran. Write it as plain words in your thinking or your reply, for example ~act cover left~",
    })
    expect(Visceral.asToolCall(world, "act", {}, "Nancy")).toHaveProperty("refuse")
    expect(Visceral.asToolCall(world, "feel", {}, "Nancy")).toHaveProperty("refuse")
    expect(Visceral.asToolCall(world, "bash", { command: "ls" }, "Nancy")).toBeUndefined()
    expect(Visceral.asToolCall(Visceral.enabled({ ...Visceral.NONE, calc: true }), "feel", {}, "Nancy")).toBeUndefined()
  })

  test("the agent is offered the operator's own touches and never a User Only one", async () => {
    const patBack: Touch.Kind = { id: "pat_back", emoji: "🤚", label: "Pat back", given: "pats your back", felt: "patted your back", manner: "gently" }
    const secret: Touch.Kind = { id: "secret_handshake", emoji: "🤝", label: "Secret handshake", given: "shakes your hand", felt: "shook your hand", manner: "casually", userOnly: true }
    const offered = Touch.offeredTo([...Touch.PALETTE, patBack, secret])
    const definition = Visceral.touch(offered)
    expect(definition.about).toContain("pat_back")
    expect(definition.about).not.toContain("secret_handshake")
    const { host, done } = recordingHost()
    const given = await Effect.runPromise(definition.run(["gently", "pat back"], host, call("touch")))
    expect(given).toEqual(Visceral.SUCCESS)
    const refused = await Effect.runPromise(definition.run(["gently", "secret_handshake"], host, call("touch")))
    expect(refused).toEqual(Visceral.failed("no such touch"))
    expect(done).toEqual(["touch:pat_back:gently"])
  })

  test("the touch prompt teaches the five manners and how a touch is felt", () => {
    expect(Visceral.touch(Touch.PALETTE).about).toContain("Manner: gently, casually, sensually, intensely or roughly.")
    expect(Visceral.touch(Touch.PALETTE).about).not.toMatch(/\d\.\d/)
    const section = Visceral.promptSection(ALL, "Nancy")!
    expect(section).toContain(
      "Touch to you arrives mid-thought as *Nancy just took your hand gently...*. Words alone touch nobody",
    )
    expect(Visceral.promptSection(ALL, "Mira")!).toContain("mid-thought as *Mira just took your hand gently...*")
    expect(Visceral.promptSection(ALL, "Mira")!, "the operator is named, never called a user").not.toMatch(/\buser\b/i)
  })
})

describe("Senses", () => {
  it.effect("sensations queue per session, are taken once, and go stale", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      expect(yield* Senses.feel(db, "ses_a", { source: "touch", text: "first" }, 1000)).toBe(true)
      expect(yield* Senses.feel(db, "ses_a", { source: "touch", text: "  second\n one " }, 2000)).toBe(true)
      expect(yield* Senses.feel(db, "ses_b", { source: "timer", text: "  " }, 2000)).toBe(false)
      expect(yield* Senses.wakes(db, "ses_b", 2000)).toBe(false)
      expect(yield* Senses.wakes(db, "ses_a", 2000)).toBe(true)
      const taken = yield* Senses.take(db, "ses_a", 1000 + Senses.FRESH_MS + 1)
      expect(taken.map((sensation) => sensation.text)).toEqual(["second one"])
      expect(yield* Senses.wakes(db, "ses_a", 2000)).toBe(false)
      expect(yield* Senses.take(db, "ses_a", 2000)).toEqual([])
      for (let index = 0; index < Senses.MAX_FELT + 5; index++)
        yield* Senses.feel(db, "ses_c", { source: "x", text: `n${index}` }, 5)
      expect(yield* Senses.take(db, "ses_c", 5)).toHaveLength(Senses.MAX_FELT)
      expect(yield* Senses.wakes(db, "ses_a", Senses.FRESH_MS * 3)).toBe(false)
    }),
  )

  it.effect("the colleague's own feeling lines wait for its next step but never wake it; a touch does", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* Senses.feel(db, "ses_own", { source: "emotion:pain", text: "My pain is still clear... I" }, 1000)
      yield* Senses.feel(db, "ses_own", { source: "mood", text: "Underneath it all, I feel mild joy." }, 1000)
      expect(yield* Senses.wakes(db, "ses_own", 2000)).toBe(false)
      expect((yield* Senses.take(db, "ses_own", 2000)).length).toBe(2)
      yield* Senses.feel(db, "ses_own", { source: "emotion:pain", text: "Still this pain... I" }, 3000)
      yield* Senses.feel(db, "ses_own", { source: "touch", text: "Nancy took your hand." }, 3000)
      expect(yield* Senses.wakes(db, "ses_own", 4000)).toBe(true)
    }),
  )

  it.effect("an inbox notices a waiting sensation without asking the store on every token", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      let now = 10_000
      const inbox = Senses.inbox(db, "ses_d", () => now)
      yield* inbox.notice
      expect(inbox.sensed()).toBe(false)
      yield* Senses.feel(db, "ses_d", { source: "touch", text: "a hug" }, now)
      yield* inbox.notice
      expect(inbox.sensed()).toBe(false)
      now += Senses.POLL_MS
      yield* inbox.notice
      expect(inbox.sensed()).toBe(true)
      expect((yield* inbox.feel).map((felt) => felt.text)).toEqual(["a hug"])
      expect(inbox.sensed()).toBe(false)
    }),
  )
})

const model = Model.make({ id: "fake", provider: "fake", route: OpenAIChat.route })
const base = LLM.request({ model, messages: [Message.user("hello")] })
const thought = (text: string) => LLMEvent.reasoningDelta({ id: "r", text })
const spoken = (text: string) => LLMEvent.textDelta({ id: "t", text })
const stop = LLMEvent.stepFinish({ index: 0, reason: "stop" })

const prefillOf = (request: LLMRequest) => {
  const last = request.messages[request.messages.length - 1]
  if (last?.role !== "assistant") return undefined
  return last.content.map((part) => (part.type === "text" ? part.text : "")).join("")
}

const drive = (
  phases: LLMEvent[][],
  options: {
    sensations?: string[][]
    senseSource?: string
    budget?: number
    request?: LLMRequest
    senseAfterEvents?: number
    continues?: boolean
    definitions?: readonly Visceral.Definition[]
  } = {},
) => {
  const continues = options.continues ?? true
  const offered = options.definitions ?? ALL
  const requests: LLMRequest[] = []
  const ran: string[] = []
  const waiting = [...(options.sensations ?? [])]
  let seen = 0
  const { host } = recordingHost()
  const events: LLMEvent[] = []
  Effect.runSync(
    Stream.runForEach(
      ReasoningBudget.stream({
        request: options.request ?? base,
        budget: options.budget ?? Number.POSITIVE_INFINITY,
        stream: (request) => {
          requests.push(request)
          return Stream.fromIterable(phases[requests.length - 1] ?? [stop]).pipe(
            Stream.tap(() => Effect.sync(() => void seen++)),
          )
        },
        viscera: {
          arity: Visceral.arityOf(offered),
          run: (found, channel) => {
            ran.push(`${channel}:${found.source}`)
            return Visceral.run(offered, found, host)
          },
          confirms: (found) => Visceral.confirms(offered, found),
          awaited: (found) => !Visceral.acknowledges(offered, found) || Visceral.confirms(offered, found),
          sensed: () => waiting.length > 0 && seen >= (options.senseAfterEvents ?? 0),
          feel: Effect.sync(() => (waiting.shift() ?? []).map((text) => ({ source: options.senseSource ?? "touch", text }))),
          continues,
          acknowledged: (found) => !continues && Visceral.acknowledges(offered, found),
        },
      }),
      (event) => Effect.sync(() => void events.push(event)),
    ),
  )
  const reasoning = (id: string) =>
    events.flatMap((event) => (LLMEvent.is.reasoningDelta(event) && event.id === id ? [event.text] : [])).join("")
  return {
    events,
    requests,
    ran,
    thinking: [...new Set(events.flatMap((event) => (LLMEvent.is.reasoningDelta(event) ? [event.id] : [])))]
      .filter((id) => id.startsWith("reasoning-"))
      .map(reasoning)
      .join(""),
    aside: (index: number) => reasoning(`visceral-${index}`),
    felt: (index: number) => reasoning(`felt-${index}`),
    unfelt: () => waiting.length,
    answer: events.flatMap((event) => (LLMEvent.is.textDelta(event) ? [event.text] : [])).join(""),
    prefills: requests.map(prefillOf),
  }
}

describe("viscerals in the generation stream", () => {
  test("a call made while thinking is answered in place and the thought resumes from the result", () => {
    const result = drive([
      [thought("I need "), thought("~calc 1+2~"), thought(" which I guess is 4"), stop],
      [thought("so it is three."), spoken("Three."), stop],
    ])
    expect(result.ran).toEqual(["thinking:~calc 1+2~"])
    expect(result.thinking).toBe("I need ~calc 1+2~ Calculated 3. so it is three.")
    expect(result.answer).toBe("Three.")
    expect(result.prefills).toEqual([undefined, "<think>\nI need ~calc 1+2~ Calculated 3. "])
  })

  test("a call made while answering stays out of the reply, is recorded as a thought, and never cuts the reply", () => {
    const result = drive([[thought("warm"), spoken("So glad you came ~emotion "), spoken("happy~ and"), spoken(" welcome."), stop]])
    expect(result.ran).toEqual(["speaking:~emotion happy~"])
    expect(result.answer).toBe("So glad you came and welcome.")
    expect(canonical(result.aside(0))).toBe("~emotion happy~ Success.")
    expect(result.requests).toHaveLength(1)
  })

  test("a call made while thinking also leaves a record that outlives the thought, hidden from the transcript", () => {
    const result = drive([
      [thought("a ~calc 2*3~ x"), stop],
      [thought("done"), spoken("6"), stop],
    ])
    expect(result.thinking).toBe("a ~calc 2*3~ Calculated 6. done")
    const records = [...new Set(result.events.flatMap((event) => (LLMEvent.is.reasoningDelta(event) ? [event.id] : [])))]
      .filter((id) => SessionNotice.isVisceralThoughtRecord(id))
    expect(records).toHaveLength(1)
    expect(SessionNotice.isVisceralPart(records[0])).toBe(true)
    expect(
      result.events
        .flatMap((event) => (LLMEvent.is.reasoningDelta(event) && event.id === records[0] ? [event.text] : []))
        .join(""),
    ).toBe("~calc 2*3~ Calculated 6.")
  })

  test("several calls in one turn each cut, answer and resume", () => {
    const result = drive([
      [thought("a ~calc 2*3~ x"), stop],
      [thought("b ~calc 6+1~ y"), stop],
      [thought("done"), spoken("7"), stop],
    ])
    expect(result.ran).toEqual(["thinking:~calc 2*3~", "thinking:~calc 6+1~"])
    expect(result.thinking).toBe("a ~calc 2*3~ Calculated 6. b ~calc 6+1~ Calculated 7. done")
    expect(Visceral.promptSection(ALL, "Nancy")!.length).toBeLessThan(3400)
    expect(result.requests).toHaveLength(3)
  })

  test("a call the reply ends on still happens, without asking the model to go on", () => {
    const result = drive([[spoken("Good night ~emotion lovestruck~"), stop]])
    expect(result.ran).toEqual(["speaking:~emotion lovestruck~"])
    expect(result.answer).toBe("Good night ")
    expect(canonical(result.aside(0))).toBe("~emotion lovestruck~ Success.")
    expect(result.requests).toHaveLength(1)
  })

  test("a value visceral the reply ends on is answered and the model goes on to use it, with or without parentheses", () => {
    for (const written of ["~calc(48217*913)~", "~calc 48217*913~"]) {
      for (const continues of [true, false]) {
        const result = drive([[thought("easy"), spoken(written), stop], [spoken("It is 44,022,121."), stop]], { continues })
        expect(result.ran).toEqual([`speaking:${written}`])
        expect(result.answer).toBe("It is 44,022,121.")
        expect(result.requests).toHaveLength(2)
        expect(result.aside(0)).toBe(`${written} Calculated 44022121.`)
      }
    }
  })

  test("a call to a name that does not exist is answered with what exists, and the model goes on to recover", () => {
    for (const continues of [true, false]) {
      const result = drive(
        [[thought("the dice tool returns it straight"), spoken("\n\n~dice 1d20~"), stop], [spoken("~calc 17~"), stop], [spoken("You rolled 17."), stop]],
        { continues },
      )
      expect(result.ran).toEqual(["speaking:~dice 1d20~", "speaking:~calc 17~"])
      expect(canonical(result.aside(0))).toStartWith("~dice 1d20~ Failed: Nothing ran: there is no ~~dice~~; you can call ")
      expect(result.aside(0)).toContain("~~calc~~")
      expect(result.answer).not.toContain("~dice")
      expect(result.answer).toEndWith("You rolled 17.")
      expect(result.requests).toHaveLength(3)
    }
  })

  test("a call that runs and fails is answered, and the model goes on to recover, wherever it was written", () => {
    for (const continues of [true, false]) {
      const ending = drive([[spoken("Good night ~emotion glowing~"), stop], [spoken("~emotion lovestruck~"), stop]], { continues })
      expect(ending.ran).toEqual(["speaking:~emotion glowing~", "speaking:~emotion lovestruck~"])
      expect(canonical(ending.aside(0))).toBe("~emotion glowing~ Failed: no such emotion.")
      expect(ending.requests).toHaveLength(2)
      const midway = drive([[spoken("So glad ~emotion glowing~ and"), spoken(" welcome."), stop], [spoken("~emotion happy~ Welcome."), stop]], {
        continues,
      })
      expect(midway.ran).toEqual(["speaking:~emotion glowing~", "speaking:~emotion happy~"])
      expect(midway.answer).not.toContain(" and welcome.")
      expect(midway.answer).toEndWith("Welcome.")
      expect(midway.requests).toHaveLength(2)
      const thinking = drive([[thought("warm ~emotion glowing~ yes"), stop], [thought("fine"), spoken("Hi."), stop]], { continues })
      expect(thinking.requests).toHaveLength(2)
      expect(thinking.answer).toBe("Hi.")
    }
  })

  test("on a server whose thinking cannot be resumed, a failed call hands the step over so the model reads it and goes on", () => {
    const { host } = recordingHost()
    const oneWay = (events: LLMEvent[]) => {
      const out: LLMEvent[] = []
      Effect.runSync(
        Stream.runForEach(
          VisceralStream.oneWay(Stream.fromIterable(events), {
            arity: Visceral.arityOf(ALL),
            run: (found) => Visceral.run(ALL, found, host),
          }),
          (event) => Effect.sync(() => void out.push(event)),
        ),
      )
      return out
    }
    const failing = oneWay([spoken("\n\n~dice 1d20~"), stop])
    const handed = failing.find(LLMEvent.is.toolCall)
    expect(handed).toMatchObject({ name: Visceral.TOOL, input: { written: "~dice 1d20~" } })
    expect(failing.filter(LLMEvent.is.stepFinish).map((event) => event.reason)).toEqual(["tool-calls"])
    const answer = Visceral.asToolCall(ALL, Visceral.TOOL, { written: "~dice 1d20~" }, "Nancy")
    expect(answer).toMatchObject({ run: { name: "dice", problem: "Nothing ran: there is no ~~dice~~" } })
    const fine = oneWay([spoken("Night ~emotion lovestruck~"), stop])
    expect(fine.some(LLMEvent.is.toolCall)).toBe(false)
    expect(fine.filter(LLMEvent.is.stepFinish).map((event) => event.reason)).toEqual(["stop"])
  })

  test("a call that succeeds never asks the model to go on, and the same failure is shown once, not again and again", () => {
    expect(drive([[spoken("Good night ~emotion lovestruck~"), stop]]).requests).toHaveLength(1)
    for (const continues of [true, false]) {
      const repeating = drive(Array.from({ length: 12 }, () => [thought("She loves me. ~emotion glowing~"), stop]), { continues })
      expect(repeating.requests).toHaveLength(2)
      const varied = drive(
        Array.from({ length: 12 }, (_, index) => [spoken(`~emotion glowing${index}~`), stop]),
        { continues },
      )
      expect(varied.requests.length).toBeLessThanOrEqual(continues ? 7 : 4)
    }
  })

  test("a refused call is answered and awaited even for a visceral that only acknowledges", () => {
    for (const continues of [true, false]) {
      const result = drive([[spoken("Good night ~emotion <state>~"), stop], [spoken("~emotion lovestruck~"), stop]], { continues })
      expect(result.aside(0)).toContain("is a placeholder")
      expect(result.requests).toHaveLength(2)
    }
  })

  test("a value visceral the thinking ends on, with no reply yet, is answered and the turn goes on", () => {
    const result = drive([[thought("hmm ~calc 6*7~"), stop], [thought("so 42."), spoken("42"), stop]])
    expect(result.thinking).toBe("hmm ~calc 6*7~ Calculated 42. so 42.")
    expect(result.answer).toBe("42")
  })

  test("a quoted call and a near miss are left exactly as written", () => {
    const result = drive([[spoken("Write ~~calc 1+2~~ or ~calm down, about ~5."), stop]])
    expect(result.ran).toEqual([])
    expect(result.answer).toBe("Write ~~calc 1+2~~ or ~calm down, about ~5.")
    expect(result.requests).toHaveLength(1)
  })

  test("a sensation that arrives mid-thought is felt at the next word boundary, as its own Felt part", () => {
    const result = drive(
      [
        [thought("I was think"), thought("ing about "), thought("lunch"), stop],
        [thought("smile at that."), spoken("Hi!"), stop],
      ],
      { sensations: [["Nikita just took your hand..."]], senseAfterEvents: 1 },
    )
    expect(result.felt(0)).toBe("*Nikita just took your hand...*")
    expect(result.thinking).toBe("I was thinking about \nsmile at that.")
    expect(result.prefills[1]).toBe("<think>\nI was thinking about \n*Nikita just took your hand...* ")
    expect(result.answer).toBe("Hi!")
    const ids = result.events.flatMap((event) => (LLMEvent.is.reasoningStart(event) ? [event.id] : []))
    expect(ids).toEqual(["reasoning-0", "felt-0", "reasoning-1"])
  })

  test("a reply that retypes the touch written into its thinking does not show it twice", () => {
    const felt = (...replies: LLMEvent[]) =>
      drive(
        [
          [thought("I was think"), thought("ing about "), thought("lunch"), stop],
          [thought("smile at that."), ...replies, stop],
        ],
        { sensations: [["Nikita just took your hand..."]], senseAfterEvents: 1 },
      ).answer
    expect(felt(spoken("*Nikita just took your hand...* Hi!"))).toBe("Hi!")
    expect(felt(spoken("*Niki"), spoken("ta just took your hand...*"), spoken("\n\nHi!"))).toBe("Hi!")
    expect(felt(spoken("*smiles* Hi!"))).toBe("*smiles* Hi!")
    expect(felt(spoken("*Niki"))).toBe("*Niki")
    const untouched = drive([[thought("ok"), spoken("*Nikita just took your hand...* Hi!"), stop]])
    expect(untouched.answer).toBe("*Nikita just took your hand...* Hi!")
  })

  test("a feeling the model copies into its own thinking is dropped there, even split across chunks", () => {
    const result = drive(
      [
        [thought("I was think"), thought("ing about "), thought("lunch"), stop],
        [thought("ouch. *Still str"), thought("ong pain.* *sigh* back to "), thought("*Still strong pain.*lunch"), spoken("Ow!"), stop],
      ],
      { sensations: [["Still strong pain."]], senseAfterEvents: 1 },
    )
    expect(result.felt(0)).toBe("*Still strong pain.*")
    expect(result.thinking).toBe("I was thinking about \nouch.  *sigh* back to lunch")
    expect(result.answer).toBe("Ow!")
    const half = drive(
      [
        [thought("I was think"), thought("ing about "), thought("lunch"), stop],
        [thought("then *Still"), spoken("Hi"), stop],
      ],
      { sensations: [["Still strong pain."]], senseAfterEvents: 1 },
    )
    expect(half.thinking).toBe("I was thinking about \nthen *Still")
  })

  test("a reply that retypes a feeling felt earlier in the step keeps only its own words", () => {
    const result = drive(
      [
        [thought("I was think"), thought("ing about "), thought("lunch"), stop],
        [thought("ow"), spoken("*Still str"), spoken("ong pain.* Ouch! Here is "), spoken("*the plan*: soup."), stop],
      ],
      { sensations: [["Still strong pain."]], senseAfterEvents: 1 },
    )
    expect(result.answer).toBe("Ouch! Here is *the plan*: soup.")
  })

  test("a feeling surfaces in the colleague's own voice, unwrapped, and its last I hands the sentence back", () => {
    const line = "I feel strong pain from the stove... I need to get away from it now. I"
    const result = drive(
      [
        [thought("I was think"), thought("ing about "), thought("lunch"), stop],
        [thought("pull my hand back. I feel strong pain from the stove... I need to get away from it now. Ouch."), spoken("Ow!"), stop],
      ],
      { sensations: [[line]], senseAfterEvents: 1, senseSource: "emotion:pain:first" },
    )
    expect(result.felt(0)).toBe(line)
    expect(result.prefills[1]!.endsWith(`${line} `)).toBe(true)
    expect(result.thinking).toBe("I was thinking about \npull my hand back.  Ouch.")
    expect(Visceral.feltNotice([{ source: "touch", text: "Nancy waved" }, { source: "mood", text: "Underneath it all, I feel calm." }])).toBe(
      "*Nancy waved* Underneath it all, I feel calm.",
    )
    const two = [
      { source: "emotion:love:first", text: "I feel clear love for Nancy... I want to take care of them. I" },
      { source: "emotion:happy", text: "I still feel mild happiness... I" },
    ]
    expect(Visceral.feltNotice(two)).toBe("I feel clear love for Nancy... I want to take care of them. I still feel mild happiness... I")
    expect(Visceral.feltNotice([...two, { source: "touch", text: "Nancy waved" }])).not.toContain("... I *")
    expect(Visceral.feltReport(two)).toBe("I feel clear love for Nancy... I want to take care of them. I still feel mild happiness...")
  })

  test("a sensation that arrives mid-reply is left for the runner: the reply is never spliced", () => {
    const result = drive([[thought("ok"), spoken("Let me tell "), spoken("you a story"), stop]], {
      sensations: [["Nikita just hugged you..."]],
      senseAfterEvents: 2,
    })
    expect(result.answer).toBe("Let me tell you a story")
    expect(result.requests).toHaveLength(1)
    expect(result.unfelt()).toBe(1)
  })

  test("nothing spliced into a reply carries a thinking tag the model did not write", () => {
    const run = drive([[thought("warm"), spoken("So it is ~calc "), spoken("2*3~ and"), stop], [spoken("ok"), stop]])
    const replies = run.prefills.flatMap((prefill) => (prefill === undefined ? [] : [prefill.split("</think>").at(-1)!]))
    expect(replies.length).toBeGreaterThan(0)
    for (const reply of replies) expect(reply).not.toMatch(/<\/?think/i)
  })

  test("a sensation waiting before the first thought is left for the runner to send as a feel result", () => {
    const result = drive([[thought("giggle."), spoken("Hey."), stop]], {
      sensations: [["Nikita just poked you..."]],
    })
    expect(result.prefills).toEqual([undefined])
    expect(result.thinking).toBe("giggle.")
    expect(result.unfelt()).toBe(1)
  })

  test("with thinking switched off a sensation is never spliced into the reply", () => {
    const request = LLM.request({
      ...LLM.requestInput(base),
      http: { body: { chat_template_kwargs: { enable_thinking: false } } },
    })
    const result = drive([[spoken("Hey you."), stop]], { request, sensations: [["Nikita just poked you..."]] })
    expect(result.requests).toHaveLength(1)
    expect(result.answer).toBe("Hey you.")
    expect(result.unfelt()).toBe(1)
  })

  test("a tool call ends the scan: a pending call runs, and no sensation interrupts the tool", () => {
    const tool = LLMEvent.toolCall({ id: "call_1", name: "bash", input: {} })
    const result = drive([[thought("first ~emotion determined~"), tool, stop]], {
      sensations: [["late"]],
      senseAfterEvents: 2,
    })
    expect(result.ran).toEqual(["thinking:~emotion determined~"])
    expect(result.events.some((event) => event.type === "tool-call")).toBe(true)
    expect(result.requests).toHaveLength(1)
    expect(result.thinking).toBe("first ")
    expect(canonical(result.aside(0))).toBe("~emotion determined~ Success.")
  })

  test("a result the model writes itself is dropped, in thought and in reply", () => {
    const result = drive(
      [[thought("x ~emotion happy~~result shown_emotion~ y "), spoken("Hi ~emotion sad~~result whatever~ there"), stop]],
      { continues: false },
    )
    expect(canonical(result.thinking)).toBe("x ~emotion happy~ Success.  y ")
    expect(result.answer).toBe("Hi  there")
    expect(result.ran).toEqual(["thinking:~emotion happy~", "speaking:~emotion sad~"])
  })

  test("a result the model writes last of all is never run as a visceral", () => {
    const result = drive([[thought("careful ~~calc 2+~~ ~result bad_expression~"), spoken("Done ~result ok~"), stop]], {
      continues: false,
    })
    expect(result.ran).toEqual([])
    expect(result.requests).toHaveLength(1)
  })

  test("a result the model writes itself stays in its thinking but never reaches the reply, unless escaped", () => {
    const result = drive(
      [[thought("it comes back as ~result 387~ they say. "), spoken("Like ~result ok~ here, written ~~result ok~~ so."), stop]],
      { continues: false },
    )
    expect(result.thinking).toBe("it comes back as ~result 387~ they say. ")
    expect(result.answer).toBe("Like  here, written ~~result ok~~ so.")
    expect(result.ran).toEqual([])
  })

  test("on a server that cannot continue a message, an acknowledged visceral never interrupts the stream", () => {
    const result = drive(
      [[thought("warm ~emotion happy~ now. "), spoken("So glad ~touch gently hug~ you came."), stop]],
      { continues: false },
    )
    expect(result.requests).toHaveLength(1)
    expect(result.ran).toEqual(["thinking:~emotion happy~", "speaking:~touch gently hug~"])
    expect(canonical(result.thinking)).toBe("warm ~emotion happy~ Success. now. ")
    expect(result.answer).toBe("So glad you came.")
    expect(canonical(result.aside(0))).toBe("~touch gently hug~ Success.")
  })

  test("a visceral that simply happens answers Success, and a sentence the model ends on it keeps one dot, not two", () => {
    const result = drive([[thought("so happy ~emotion happy~. Then on ~emotion calm~ and on. "), stop]], { continues: false })
    expect(canonical(result.thinking)).toBe("so happy ~emotion happy~ Success. Then on ~emotion calm~ Success. and on. ")
  })

  test("an outcome the model already wrote after the visceral is not written twice, and any punctuation it put there gives way to the whole outcome", () => {
    const result = drive([[thought("calm ~emotion calm~ Success. still ~emotion happy~, then on. "), stop]], { continues: false })
    expect(canonical(result.thinking)).toBe("calm ~emotion calm~ Success. still ~emotion happy~ Success. then on. ")
  })

  test("a success the model wrote before the outcome arrived gives way to the failure that really happened, however the stream is split", () => {
    const failing = drive([[thought("calm ~emotion glowing~"), thought(" Suc"), thought("cess. still on. "), stop], [thought("then happy. "), stop]], {
      continues: false,
    })
    expect(canonical(failing.thinking)).toBe("calm ~emotion glowing~ Failed: no such emotion. then happy. ")
    expect(failing.requests).toHaveLength(2)
    const nothing = drive([[thought("calm ~emotion glowing~ Found nothing. on. "), stop]], { continues: false })
    expect(canonical(nothing.thinking)).toBe("calm ~emotion glowing~ Failed: no such emotion. ")
    expect(nothing.requests).toHaveLength(2)
    const succeeding = drive([[thought("calm ~emotion happy~"), thought(" Success."), thought(" still on. "), stop]], { continues: false })
    expect(canonical(succeeding.thinking)).toBe("calm ~emotion happy~ Success. still on. ")
  })

  test("words of the model's own that only begin like an outcome are kept whole, and a stream ending mid-word keeps them too", () => {
    const own = drive([[thought("calm ~emotion happy~"), thought(" It"), thought(" is late. "), stop]], { continues: false })
    expect(canonical(own.thinking)).toBe("calm ~emotion happy~ Success. It is late. ")
    const ended = drive([[thought("calm ~emotion happy~"), thought(" It"), stop]], { continues: false })
    expect(canonical(ended.thinking)).toBe("calm ~emotion happy~ Success. It")
  })

  test("a record in a reply closes the reply's text, so the record is stored where it happened", () => {
    const result = drive([[thought("ok. "), spoken("Sure ~emotion happy~"), spoken(" here it is."), stop]], { continues: false })
    const parts = result.events
      .filter((event) => event.type === "text-start" || event.type === "text-end" || event.type === "reasoning-start")
      .map((event) => `${event.type}:${(event as { id: string }).id}`)
    expect(parts).toEqual(["reasoning-start:reasoning-0", "text-start:text-0", "text-end:text-0", "reasoning-start:visceral-0", "text-start:text-1", "text-end:text-1"])
    expect(result.answer).toBe("Sure here it is.")
  })

  test("in a reply too, the model's own success after a failing visceral is dropped", () => {
    const result = drive(
      [[thought("ok. "), spoken("Sure ~emotion glowing~"), spoken(" Done."), spoken(" Here it is."), stop], [spoken("Here it is."), stop]],
      { continues: false },
    )
    expect(result.answer).not.toContain("Done.")
    expect(result.answer).toEndWith("Here it is.")
    expect(result.requests).toHaveLength(2)
    expect(canonical(result.aside(0))).toBe("~emotion glowing~ Failed: no such emotion.")
  })

  test("on such a server a value visceral restarts the turn, and fresh thinking after a reply stays out of it", () => {
    const result = drive(
      [
        [thought("need ~calc 6*7~ hmm"), stop],
        [thought("I have 42. "), spoken("It is ~calc 42+1~ wait"), stop],
        [thought("Now I know 43."), spoken("43."), stop],
      ],
      { continues: false },
    )
    expect(result.ran).toEqual(["thinking:~calc 6*7~", "speaking:~calc 42+1~"])
    expect(result.thinking).toBe("need ~calc 6*7~ Calculated 42. I have 42. ")
    expect(result.answer).toBe("It is 43.")
    expect(result.aside(0)).toBe("~calc 42+1~ Calculated 43.")
    expect(result.aside(1)).toBe("Now I know 43.")
    expect(result.events.filter((event) => event.type === "text-start").map((event) => (event as { id: string }).id)).toEqual(["text-0", "text-1"])
  })

  test("a visceral repeated after a restart is answered without restarting again", () => {
    const result = drive(
      [
        [thought("a ~calc 2+2~ b"), stop],
        [thought("again ~calc 2+2~ so four."), spoken("4"), stop],
      ],
      { continues: false },
    )
    expect(result.requests).toHaveLength(2)
    expect(result.thinking).toBe("a ~calc 2+2~ Calculated 4. again ~calc 2+2~ Calculated 4. so four.")
    expect(result.answer).toBe("4")
  })

  test("the same visceral written again in one turn is answered again but happens only once", () => {
    const result = drive(
      [[thought("plan: ~touch gently hug~ then "), spoken("Come here ~touch gently hug~ and ~touch gently hug~ rest."), stop]],
      { continues: false },
    )
    expect(result.ran).toEqual(["thinking:~touch gently hug~"])
    expect(canonical(result.thinking)).toBe("plan: ~touch gently hug~ Success. then ")
    expect(result.answer).toBe("Come here and rest.")
  })

  test("a runaway of viscerals stops interrupting after a few", () => {
    const phases = Array.from({ length: 12 }, (_, index) => [thought(`n ~calc ${index}+1~ x`), stop])
    const result = drive([...phases, [stop]])
    expect(result.requests.length).toBeLessThanOrEqual(8)
    const restarting = drive([...phases, [stop]], { continues: false })
    expect(restarting.requests.length).toBeLessThanOrEqual(4)
  })

  test("a visceral in thought is answered in place, one in the reply stays out of it, and a starred stage direction stays", () => {
    const result = drive([
      [thought("I need ~calc 6*7~ hmm"), stop],
      [thought("so 42. "), spoken("*hugs* It is 42 ~emotion happy~ friend."), stop],
    ])
    expect(result.ran).toEqual(["thinking:~calc 6*7~", "speaking:~emotion happy~"])
    expect(result.thinking).toBe("I need ~calc 6*7~ Calculated 42. so 42. ")
    expect(result.answer).toBe("*hugs* It is 42 friend.")
    expect(canonical(result.aside(0))).toBe("~emotion happy~ Success.")
    expect(result.requests).toHaveLength(2)
  })

  const launch: Visceral.Definition = {
    name: "launch",
    arity: 1,
    params: ["<what>"],
    example: ["rocket"],
    about: "launches it.",
    answers: "value",
    confirms: true,
    run: (args) => Effect.succeed(Visceral.said(`launched ${args[0]}`)),
  }
  const RISKY = [...ALL, launch]

  test("a visceral that cannot be undone happens only when written a second time, exactly the same", () => {
    const result = drive(
      [
        [thought("go ~launch rocket~ now"), stop],
        [thought("yes ~launch rocket~ ok"), stop],
        [thought("done"), spoken("Launched."), stop],
      ],
      { definitions: RISKY },
    )
    expect(result.ran).toEqual(["thinking:~launch rocket~"])
    expect(result.thinking).toBe(
      "go ~launch rocket~ Not done yet: write this exact visceral again to confirm. yes ~launch rocket~ Launched rocket. done",
    )
    expect(Visceral.promptSection(RISKY, "Nancy")!).toContain("only when written twice, identically")
  })

  test("the wait for a confirmation ends with a different visceral, the end of thinking, or the end of the turn", () => {
    const different = drive(
      [
        [thought("a ~launch rocket~ b"), stop],
        [thought("c ~launch probe~ d"), stop],
        [thought("e ~calc 1+1~ f"), stop],
        [thought("g ~launch probe~ h"), stop],
        [spoken("no."), stop],
      ],
      { definitions: RISKY },
    )
    expect(different.ran).toEqual(["thinking:~calc 1+1~"])

    const thoughtEnded = drive(
      [
        [thought("a ~launch rocket~ b"), stop],
        [thought("hm. "), spoken("So ~launch rocket~ then"), stop],
        [spoken("fine."), stop],
      ],
      { definitions: RISKY },
    )
    expect(thoughtEnded.ran).toEqual([])

    const first = drive([[spoken("ok ~launch rocket~"), stop]], { definitions: RISKY })
    const second = drive([[spoken("ok ~launch rocket~"), stop]], { definitions: RISKY })
    expect([...first.ran, ...second.ran]).toEqual([])
  })

  test("without viscerals the stream is untouched", () => {
    const events: LLMEvent[] = []
    Effect.runSync(
      Stream.runForEach(
        ReasoningBudget.stream({
          request: base,
          budget: Number.POSITIVE_INFINITY,
          stream: () => Stream.fromIterable([spoken("x ~calc 1+2~ y"), stop]),
        }),
        (event) => Effect.sync(() => void events.push(event)),
      ),
    )
    expect(events.flatMap((event) => (LLMEvent.is.textDelta(event) ? [event.text] : [])).join("")).toBe("x ~calc 1+2~ y")
  })
})
