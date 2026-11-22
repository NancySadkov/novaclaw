import { describe, expect, test } from "bun:test"
import { Effect, Stream } from "effect"
import { LLM, LLMEvent, Message, Model, type LLMRequest } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { Emotion } from "@novaclaw/core/emotion"
import { ReasoningBudget } from "@novaclaw/core/session/runner/reasoning-budget"
import { Visceral } from "@novaclaw/core/visceral"
import { SessionNotice } from "@novaclaw/core/session/notice"
import { PromptManager } from "@novaclaw/core/session/runner/prompt-manager"
import { VisceralCalc } from "@novaclaw/core/visceral/calc"
import { VisceralScan } from "@novaclaw/core/visceral/scan"
import { Senses } from "@novaclaw/core/visceral/senses"
import { Touch } from "@novaclaw/core/visceral/touch"
import { Database } from "@novaclaw/core/database/database"
import { testEffect } from "./lib/effect"

const it = testEffect(Database.layerFromPath(":memory:"))

const ARITY: VisceralScan.Arity = new Map([
  ["calc", 1],
  ["emotion", 1],
  ["touch", 2],
  ["read", 3],
  ["time", 0],
])

const STAR: VisceralScan.Notation = { style: "acting", mark: "*" }
const BARE: VisceralScan.Notation = { style: "bracket", mark: "" }

const one = (text: string) => VisceralScan.calls(text, ARITY)
const TICK = "`"

describe("VisceralScan", () => {
  test("a call is a marked name with colon-prefixed arguments", () => {
    expect(one("so ~calc:1+2 then")).toEqual([{ name: "calc", args: ["1+2"], source: "~calc:1+2" }])
    expect(one("~emotion:lovestruck\n")).toEqual([{ name: "emotion", args: ["lovestruck"], source: "~emotion:lovestruck" }])
    expect(one("~touch:0.3:hold_hand ")[0]?.args).toEqual(["0.3", "hold_hand"])
  })

  test("a backticked argument may hold spaces, colons and tildes", () => {
    const call = one(`~read:0:120:${TICK}C:/my files/a~b.txt${TICK} next`)[0]
    expect(call?.args).toEqual(["0", "120", "C:/my files/a~b.txt"])
  })

  test("the end of the text completes a call that needs no terminator", () => {
    expect(one("done ~emotion:happy")[0]?.args).toEqual(["happy"])
    expect(one("what ~time")).toEqual([{ name: "time", args: [], source: "~time" }])
  })

  test("sentence punctuation after a bare argument is not part of it", () => {
    expect(one("I am ~emotion:happy. Yes")[0]?.args).toEqual(["happy"])
    expect(one("is ~calc:1.5+2.5? ")[0]?.args).toEqual(["1.5+2.5"])
  })

  test("a call quoted in backticks is a mention, not a call", () => {
    expect(one(`I could write ${TICK}~calc:1+2${TICK} here `)).toEqual([])
    expect(one("```\n~emotion:happy\n```\n")).toEqual([])
    expect(one(`${TICK}${TICK}~emotion:happy${TICK}${TICK} `)).toEqual([])
  })

  test("a stray backtick stops quoting at the end of its line", () => {
    expect(one(`it${TICK}s fine\n~emotion:happy `).map((call) => call.name)).toEqual(["emotion"])
  })

  test("ordinary tildes are not calls", () => {
    expect(one("about ~5 minutes, in ~/src, a~calc:1 and ~unknown:1 ")).toEqual([])
    expect(one("the ~calc and ~emotion marks ")).toEqual([])
    expect(one("~~calc:1~~ ")).toEqual([])
  })

  test("a placeholder argument is a mention, not a call", () => {
    expect(one("write ~calc:<expression> or ~emotion:<state> or ~touch:<intensity>:<touch> ")).toEqual([])
    expect(one("then ~touch:0.4:<touch> ")).toEqual([])
    expect(one("cannot write ~calc:... here, nor ~calc:… nor ~emotion:. ok ")).toEqual([])
    expect(VisceralScan.visibleText("say ~calc:... now", ARITY)).toBe("say ~calc:... now")
    expect(VisceralScan.visibleText("as ~calc:<expr> shows", ARITY)).toBe("as ~calc:<expr> shows")
  })

  test("a call with too few arguments is text", () => {
    expect(one("~touch:0.4 ")).toEqual([])
    expect(VisceralScan.visibleText("~touch:0.4 ok", ARITY)).toBe("~touch:0.4 ok")
  })

  test("a result written by the model itself ends the call instead of joining it", () => {
    const fed = VisceralScan.scanner(ARITY).feed("~calc:1+2~result:4 and")
    expect(fed.call?.args).toEqual(["1+2"])
    expect(fed.accepted).toBe("~calc:1+2")
  })

  test("feeding stops at the call, and the rest of the chunk is dropped", () => {
    const scan = VisceralScan.scanner(ARITY)
    expect(scan.feed("I think ~ca")).toEqual({ accepted: "I think ~ca", visible: "I think ", call: undefined })
    expect(scan.idle()).toBe(false)
    const fed = scan.feed("lc:2*3 which is six")
    expect(fed.accepted).toBe("lc:2*3")
    expect(fed.visible).toBe("")
    expect(fed.call).toEqual({ name: "calc", args: ["2*3"], source: "~calc:2*3" })
    expect(scan.idle()).toBe(true)
  })

  test("held text that turns out not to be a call is released whole", () => {
    const scan = VisceralScan.scanner(ARITY)
    expect(scan.feed("wait ~cal").visible).toBe("wait ")
    expect(scan.feed("m down").visible).toBe("~calm down")
    expect(scan.feed(" ~emo").visible).toBe(" ")
    expect(scan.end()).toEqual({ visible: "~emo", call: undefined })
  })

  test("visibleText removes calls and keeps mentions", () => {
    expect(VisceralScan.visibleText(`Hi ~emotion:happy there, see ${TICK}~calc:1${TICK}.`, ARITY)).toBe(
      `Hi  there, see ${TICK}~calc:1${TICK}.`,
    )
  })
})

const inBrackets = (text: string) => VisceralScan.calls(text, ARITY, BARE)
const acted = (text: string) => VisceralScan.calls(text, ARITY, STAR)

describe("VisceralScan, bracket syntax", () => {
  test("a call is a bracketed name with colon-separated arguments, complete at its closing bracket", () => {
    expect(inBrackets("so [calc:1 + 2] then")).toEqual([{ name: "calc", args: ["1 + 2"], source: "[calc:1 + 2]" }])
    expect(inBrackets("[emotion:lovestruck]")).toEqual([{ name: "emotion", args: ["lovestruck"], source: "[emotion:lovestruck]" }])
    expect(inBrackets("[emotion:Eye Roll].")[0]?.args).toEqual(["Eye Roll"])
    expect(inBrackets("[touch:0.3:hold_hand] ")[0]?.args).toEqual(["0.3", "hold_hand"])
    expect(inBrackets(`[read:0:120:${TICK}C:/a[1].txt${TICK}]`)[0]?.args).toEqual(["0", "120", "C:/a[1].txt"])
    expect(inBrackets("[time]")).toEqual([{ name: "time", args: [], source: "[time]" }])
    expect(inBrackets(`[read:0:9:"C:/a]b.txt"] x`)[0]?.args).toEqual(["0", "9", "C:/a]b.txt"])
    expect(inBrackets("[read:0:9:'a:b'] x")[0]?.args).toEqual(["0", "9", "a:b"])
  })

  test("ordinary brackets, mentions and placeholders are left alone", () => {
    for (const text of [
      "see [1] and [note: later] and arr[calc:1] ",
      "a [link](http://x) and [emotion] and [touch:0.4] ",
      `quoted ${TICK}[calc:1+2]${TICK} only`,
      "write [calc:<expression>] or [calc:...] ",
      "[emotion:happy\nnext line]",
      "[calc:1:2] too many",
    ])
      expect(inBrackets(text)).toEqual([])
    expect(VisceralScan.visibleText("see [1] and [emotion:happy] ok [note: x]", ARITY, BARE)).toBe("see [1] and  ok [note: x]")
  })

  test("held text is released the moment it cannot be a visceral", () => {
    const scan = VisceralScan.scanner(ARITY, BARE)
    expect(scan.feed("a [no").visible).toBe("a [no")
    expect(scan.feed("te] b [emo").visible).toBe("te] b ")
    expect(scan.idle()).toBe(false)
    const fed = scan.feed("tion:sad] rest")
    expect(fed.call?.args).toEqual(["sad"])
    expect(fed.accepted).toBe("tion:sad]")
    expect(scan.idle()).toBe(true)
  })
})

describe("VisceralScan, acting syntax", () => {
  test("a call is a starred name with space-separated arguments, and a last argument may run to several words", () => {
    expect(acted("so *calc 1+2* then")).toEqual([{ name: "calc", args: ["1+2"], source: "*calc 1+2*" }])
    expect(acted("*emotion lovestruck*")[0]?.args).toEqual(["lovestruck"])
    expect(acted("*emotion eye roll*")[0]?.args).toEqual(["eye roll"])
    expect(acted("*touch 0.3 hold_hand*")[0]?.args).toEqual(["0.3", "hold_hand"])
    expect(acted(`*calc ${TICK}3*129${TICK}*`)[0]?.args).toEqual(["3*129"])
    expect(acted("*calc 48217*913* so")[0]?.args).toEqual(["48217*913"])
    expect(acted("*calc(48217*913)* so")).toEqual([{ name: "calc", args: ["48217*913"], source: "*calc(48217*913)*" }])
    expect(acted("*calc((1+2)*(3+4))*")[0]?.args).toEqual(["(1+2)*(3+4)"])
    expect(acted("*calc((2 * 3) * (4 + 5))*")[0]?.args).toEqual(["(2 * 3) * (4 + 5)"])
    expect(acted("*emotion(eye roll)*")[0]?.args).toEqual(["eye roll"])
    expect(acted(`*calc "2*3"* x`)[0]?.args).toEqual(["2*3"])
    expect(acted("*calc '2*3'* x")[0]?.args).toEqual(["2*3"])
    expect(acted(`*read 0 10 "my * file.txt"*`)[0]?.args).toEqual(["0", "10", "my * file.txt"])
    expect(acted("*emotion happy* isn't it, and *emotion sad* too").map((found) => found.args[0])).toEqual(["happy", "sad"])
    expect(acted(`*calc "2*3* never closed\n*emotion sad*`).map((found) => found.name)).toEqual(["emotion"])
    expect(acted("*touch(0.3 hold_hand)*")).toEqual([])
    expect(acted("*calc(2*(3+4)* and more")).toEqual([])
    expect(acted("*calc(2*3))* x")).toEqual([])
    expect(acted("*calc 2*(3+4)*")[0]?.args).toEqual(["2*(3+4)"])
    expect(acted("*emotion happy*, then")[0]?.args).toEqual(["happy"])
    expect(acted("*emotion happy* *result whatever* x").map((found) => found.source)).toEqual(["*emotion happy*"])
    expect(acted("*time*")).toEqual([{ name: "time", args: [], source: "*time*" }])
  })

  test("emphasis, stage directions, bullets and mentions are left alone", () => {
    for (const text of [
      "*hugs you tightly* and *smiles*",
      "*invalid_visceral* and *invalid_visceral arg* and 2*3*4 and x = a*b*c",
      "**emotion happy** is bold, and 2*calc 3*4 is maths",
      "* emotion happy\n* touch 0.2 hug\n",
      `quoted ${TICK}*emotion happy*${TICK} only`,
      "*emotion* alone and *touch 0.4* short",
      "write *calc <expression>* or *calc ...* ",
      "*emotion happy\nbroken*",
      "*time now*",
    ])
      expect(acted(text)).toEqual([])
    expect(VisceralScan.visibleText("*waves* hi *emotion happy* there", ARITY, STAR)).toBe("*waves* hi  there")
  })
})

describe("VisceralScan, the mark is the agent's own", () => {
  const written = (style: VisceralScan.Style, mark: string, text: string) =>
    VisceralScan.calls(text, ARITY, { style, mark }).map((found) => `${found.name}(${found.args.join("|")})`)

  test("by default every style is marked with a tilde", () => {
    expect(VisceralScan.write("acting", "emotion", ["hopeful"])).toBe("~emotion hopeful~")
    expect(VisceralScan.write("bracket", "emotion", ["hopeful"])).toBe("~[emotion:hopeful]")
    expect(VisceralScan.write("tilde", "emotion", ["hopeful"])).toBe("~emotion:hopeful")
    expect(VisceralScan.write("acting", "calc", ["3*129"])).toBe("~calc 3*129~")
    expect(VisceralScan.write("acting", "calc", ["(17+4)*3"])).toBe("~calc((17+4)*3)~")
    expect(written("acting", "~", "so ~emotion eye roll~ and ~calc 3*129~ and 2*3*4, *waves*")).toEqual(["emotion(eye roll)", "calc(3*129)"])
    expect(written("bracket", "~", "a[1] and [note] and ~[touch:0.3:hug] and list[emotion:x]")).toEqual(["touch(0.3|hug)"])
    expect(written("bracket", "~", "about ~5, ~/src, ~ [emotion:sad] ")).toEqual([])
  })

  test("another mark works in every style and leaves the default one as plain text", () => {
    for (const mark of VisceralScan.MARKS) {
      for (const style of VisceralScan.SYNTAXES) {
        const notation = { style, mark }
        const sample = VisceralScan.write(notation, "touch", ["0.3", "hold_hand"])
        expect(VisceralScan.calls(`now ${sample} done`, ARITY, notation).map((found) => found.args)).toEqual([["0.3", "hold_hand"]])
        const result = VisceralScan.write(notation, "result", ["touched"])
        expect(VisceralScan.visibleText(`a ${sample} b`, ARITY, notation)).toBe("a  b")
        expect(result).toContain("touched")
      }
    }
    expect(written("acting", "^", "x^2 and ^emotion happy^ and ~emotion sad~")).toEqual(["emotion(happy)"])
    expect(written("tilde", "^", "x^2 and ^emotion:happy and ~emotion:sad ")).toEqual(["emotion(happy)"])
    expect(written("bracket", "^", "^[emotion:happy] and ~[emotion:sad] and [emotion:mad]")).toEqual(["emotion(happy)"])
    expect(VisceralScan.marksFor("bracket")).toContain("")
    expect(VisceralScan.marksFor("acting")).not.toContain("")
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
    touch: (kind, intensity) => Effect.sync(() => void done.push(`touch:${kind.id}:${intensity}`)),
    act: (verb, target) => Effect.sync(() => void done.push(`act:${verb}:${target}`)),
    evaluate: (javascript) =>
      Effect.sync(() => {
        done.push(`js:${javascript}`)
        return javascript.includes("boom") ? { error: "ReferenceError: boom is not defined" } : { value: "2026" }
      }),
  }
  return { host, done }
}

const ALL = Visceral.enabled({ emotion: true, react: true, touch: true, calc: true, act: [] })
const call = (name: string, ...args: string[]): Visceral.Call => ({ name, args, source: "" })

describe("Visceral", () => {
  test("each visceral answers with a result the model can read", () => {
    const { host, done } = recordingHost()
    const result = (name: string, ...args: string[]) => Effect.runSync(Visceral.run(ALL, call(name, ...args), host))
    expect(result("calc", "1+2")).toBe("~result:3")
    expect(result("calc", "new Date().getFullYear()")).toBe("~result:2026")
    expect(result("calc", "boom()")).toBe("~result:`error: ReferenceError: boom is not defined`")
    expect(result("calc", "")).toBe("~result:bad_expression")
    expect(result("emotion", "Lovestruck")).toBe("~result:shown_emotion")
    expect(result("emotion", "glowing")).toBe("~result:unknown_emotion")
    expect(result("react", "❤️")).toBe("~result:reacted")
    expect(result("react", "none")).toBe("~result:reaction_removed")
    expect(result("react", "love")).toBe("~result:not_an_emoji")
    expect(result("touch", "0.3", "hold_hand")).toBe("~result:touched")
    expect(result("touch", "1.5", "hug")).toBe("~result:bad_intensity")
    expect(result("touch", "0.5", "slap")).toBe("~result:unknown_touch")
    expect(result("fly")).toBe("~result:unknown_visceral")
    expect(done).toEqual([
      "js:new Date().getFullYear()",
      "js:boom()",
      "emotion:lovestruck",
      "react:❤️",
      "react:none",
      "touch:hold_hand:0.3",
    ])
  })

  test("a value with spaces is quoted, and a failing host is a result, not a crash", () => {
    expect(Visceral.render({ value: "two words" })).toBe("~result:`two words`")
    expect(Visceral.render({ value: "a`b c" })).toBe("~result:`a'b c`")
    const broken: Visceral.Host = { ...recordingHost().host, showEmotion: () => Effect.die(new Error("no bus")) }
    expect(Effect.runSync(Visceral.run(ALL, call("emotion", "happy"), broken))).toBe("~result:failed")
  })

  test("the prompt section lists exactly the enabled viscerals with their palettes", () => {
    expect(Visceral.promptSection(Visceral.enabled(Visceral.NONE))).toBeUndefined()
    const expressive = Visceral.promptSection(Visceral.enabled({ ...Visceral.NONE, emotion: true, touch: true }))!
    expect(expressive.startsWith(Visceral.PROMPT_TITLE)).toBe(true)
    expect(expressive).toContain("~emotion:<state>")
    for (const state of Emotion.felt) expect(expressive).toContain(state.name)
    for (const kind of Touch.PALETTE) expect(expressive).toContain(kind.id)
    expect(expressive).not.toContain("~react:")
    expect(expressive).not.toContain("~calc:<expression>")
  })

  test("the prompt never names a visceral as a tool or a call", () => {
    const section = Visceral.promptSection(ALL)!
    expect(section).not.toMatch(/\b(tools?|calls?|calling|json|invoke[sd]?|commands?|apis?)\b/i)
  })

  test("in every syntax the prompt's own examples parse as the calls they show, and its usage lines do not", () => {
    for (const syntax of VisceralScan.SYNTAXES) {
      const section = Visceral.promptSection(ALL, syntax)!
      const sources = VisceralScan.calls(section, Visceral.arityOf(ALL), syntax).map((found) => found.source)
      for (const definition of ALL) {
        expect(sources).toContain(Visceral.exampleOf(definition, syntax))
        expect(sources).not.toContain(Visceral.usageOf(definition, syntax))
        expect(section).toContain(`${Visceral.usageOf(definition, syntax)} `)
      }
      expect(section).not.toMatch(/\b(tools?|calls?|calling|json|invoke[sd]?|commands?|apis?)\b/i)
    }
  })

  test("each syntax writes a visceral and its result its own way", () => {
    expect(VisceralScan.write("tilde", "touch", ["0.3", "hold_hand"])).toBe("~touch:0.3:hold_hand")
    expect(VisceralScan.write(BARE, "touch", ["0.3", "hold_hand"])).toBe("[touch:0.3:hold_hand]")
    expect(VisceralScan.write(STAR, "touch", ["0.3", "hold_hand"])).toBe("*touch 0.3 hold_hand*")
    expect(Visceral.render({ code: "shown_emotion" }, BARE)).toBe("[result:shown_emotion]")
    expect(Visceral.render({ code: "shown_emotion" }, STAR)).toBe("*result shown_emotion*")
    expect(Visceral.render({ value: "two words" }, STAR)).toBe("*result `two words`*")
    expect(Visceral.render({ value: "two words" }, BARE)).toBe("[result:two words]")
    expect(VisceralScan.write(STAR, "calc", ["3*129"])).toBe("*calc(3*129)*")
    expect(VisceralScan.write(STAR, "calc", ["(17+4)*3"])).toBe("*calc((17+4)*3)*")
    expect(VisceralScan.write(STAR, "calc", ["17+4"])).toBe("*calc 17+4*")
    expect(VisceralScan.syntaxOf(undefined)).toEqual({ style: "acting", mark: "~" })
    expect(VisceralScan.syntaxOf("bracket", "")).toEqual({ style: "bracket", mark: "" })
    expect(VisceralScan.syntaxOf("emoji", "x")).toEqual({ style: "acting", mark: "~" })
    expect(VisceralScan.syntaxOf("tilde", "^")).toEqual({ style: "tilde", mark: "^" })
    expect(VisceralScan.syntaxOf("acting", "")).toEqual({ style: "acting", mark: "~" })
  })

  test("the section can be found again inside a whole system prompt, so a switched palette rewrites the prompt", () => {
    const section = Visceral.promptSection(ALL)!
    const without = "You are an officer.\n\nYour name is Asha."
    const withIt = `You are an officer.\n\n${section}\n\nYour name is Asha.`
    expect(Visceral.sectionIn(without)).toBeUndefined()
    expect(Visceral.sectionIn(withIt)).toBe(section)
    expect(Visceral.sectionIn(section)).toBe(section)
    const fewer = Visceral.promptSection(Visceral.enabled({ ...Visceral.NONE, emotion: true, calc: true }))!
    expect(Visceral.sectionIn(`${fewer}\n\nmore`)).not.toBe(section)
  })

  test("the section closes the system prompt: after everything else for an agent, the third block for a chat officer", () => {
    const section = Visceral.promptSection(ALL)!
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

  test("every listed visceral carries a short example of its use", () => {
    for (const syntax of VisceralScan.SYNTAXES)
      for (const definition of ALL)
        expect(Visceral.promptSection(ALL, syntax)!).toContain(`For example ${Visceral.exampleOf(definition, syntax)} .`)
  })

  test("the last valid declared emotion is read back from text", () => {
    expect(Visceral.lastDeclaredEmotion("a ~emotion:happy b ~emotion:nope c ~emotion:sad ")?.id).toBe("sad")
    expect(Visceral.lastDeclaredEmotion("nothing here")).toBeUndefined()
  })

  test("a touch is felt as a sentence naming who did what", () => {
    const kiss = Touch.named("kiss lips")!
    expect(Touch.sensation("Nikita", kiss, 0.7)).toBe("Nikita just kissed you on the lips passionately...")
    expect(Touch.sensation("Nikita", Touch.named("hold_hand")!, 0.1)).toBe("Nikita just took your hand delicately...")
    for (const kind of Touch.PALETTE) expect(kind.felt).not.toMatch(/\b(me|my)\b/)
    expect(Touch.givenAs(kiss, 1)).toBe("kisses you on the lips fiercely")
    expect(Touch.intensityOf("0.25")).toBe(0.25)
    expect(Touch.intensityOf("2")).toBeUndefined()
    expect(Touch.intensityOf("strong")).toBeUndefined()
  })

  test("intensity reads as one of ten levels, the same for the slider and for the agent's own number", () => {
    expect(Touch.LEVELS).toEqual([
      "Delicately",
      "Softly",
      "Tenderly",
      "Gently",
      "Sensually",
      "Ardently",
      "Passionately",
      "Fervently",
      "Intensely",
      "Fiercely",
    ])
    for (const [index, level] of Touch.LEVELS.entries()) {
      const slider = Touch.intensityOfLevel(index)
      expect(Touch.levelOf(slider)).toBe(level)
      expect(Touch.levelOf(Number(String(slider)))).toBe(level)
    }
    expect([0, 0.05, 0.1].map(Touch.levelOf)).toEqual(["Delicately", "Delicately", "Delicately"])
    expect([0.3, 0.30000000000000004, 0.31, 0.5, 0.95, 1].map(Touch.levelOf)).toEqual([
      "Tenderly",
      "Tenderly",
      "Gently",
      "Sensually",
      "Fiercely",
      "Fiercely",
    ])
    expect(Touch.levelOf(Number.NaN)).toBe("Delicately")
    const felt = new Set([0.1, 0.4, 0.5, 0.6, 0.9].map((value) => Touch.sensation("N", Touch.named("hug")!, value)))
    expect(felt.size).toBe(5)
  })

  test("no example in the prompt is a placeholder a model could copy word for word", () => {
    for (const syntax of VisceralScan.SYNTAXES) {
      const section = Visceral.promptSection(ALL, syntax, "Nancy")!
      expect(section).not.toContain(Visceral.OPERATOR)
      expect(section).not.toContain(VisceralScan.write(syntax, Visceral.RESULT, ["..."], true))
      expect(section).not.toMatch(/\*<[^>]*>[^*]*\*/)
    }
  })

  test("act moves the colleague in its world with the verbs it was given, and senses that world", () => {
    expect(Visceral.actVerbs(["Cover", "cover", " steer ", "two words", 3, "x".repeat(30)])).toEqual(["cover", "steer"])
    expect(Visceral.actVerbs(undefined)).toEqual([])
    expect(Visceral.enabled({ ...Visceral.NONE, act: [] })).toEqual([])
    const world = Visceral.enabled({ ...Visceral.NONE, act: ["cover", "steer", "brake"] })
    expect(Visceral.senses(world)).toBe(true)
    expect(Visceral.senses(Visceral.enabled({ ...Visceral.NONE, calc: true }))).toBe(false)
    const { host, done } = recordingHost()
    const run = (args: string[]) => Effect.runSync(Visceral.run(world, call("act", ...args), host, "acting"))
    expect(run(["cover", "van"])).toBe("~result acted~")
    expect(run(["Steer", "right"])).toBe("~result acted~")
    expect(run(["fly", "away"])).toBe("~result unknown_act~")
    expect(run(["brake", " "])).toBe("~result no_target~")
    expect(done).toEqual(["act:cover:van", "act:steer:right"])
    for (const syntax of VisceralScan.SYNTAXES) {
      const section = Visceral.promptSection(world, syntax, "Nancy")!
      expect(section).toContain("Verbs: cover, steer, brake.")
      expect(section).toContain(`For example ${VisceralScan.write(syntax, "act", ["cover", "left"])} .`)
      expect(section).toContain(`*${Visceral.ACT_EVENT_EXAMPLE}*`)
      const found = VisceralScan.calls(`I see it. ${VisceralScan.write(syntax, "act", ["cover", "van"])} now`, Visceral.arityOf(world), syntax)
      expect(found.map((item) => [item.name, ...item.args])).toEqual([["act", "cover", "van"]])
    }
  })

  test("a visceral called as a native tool runs when its arguments are named, and is explained when not", () => {
    const world = Visceral.enabled({ ...Visceral.NONE, calc: true, act: ["cover"] })
    expect(Visceral.asToolCall(world, "act", { verb: "cover", target: "van" }, "acting")).toEqual({
      run: { name: "act", args: ["cover", "van"], source: "~act cover van~" },
    })
    expect(Visceral.asToolCall(world, "calc", { expression: "6*7" }, "acting")).toEqual({
      run: { name: "calc", args: ["6*7"], source: "~calc 6*7~" },
    })
    expect(Visceral.asToolCall(world, "act", { target: "left" }, "acting")).toEqual({
      refuse:
        "act is a visceral, not a tool. Nothing ran. Write it as plain words in your thinking or your reply, for example ~act cover left~",
    })
    expect(Visceral.asToolCall(world, "act", {}, "acting")).toHaveProperty("refuse")
    expect(Visceral.asToolCall(world, "feel", {}, "acting")).toHaveProperty("refuse")
    expect(Visceral.asToolCall(world, "bash", { command: "ls" }, "acting")).toBeUndefined()
    expect(Visceral.asToolCall(Visceral.enabled({ ...Visceral.NONE, calc: true }), "feel", {}, "acting")).toBeUndefined()
  })

  test("the touch prompt teaches the levels and how a touch is felt", () => {
    expect(Visceral.touch.about).toContain("0.4 gently")
    expect(Visceral.touch.about).toContain("1 fiercely")
    const section = Visceral.promptSection(ALL, "tilde", "Nancy")!
    expect(section).toContain(
      "When somebody touches you, you feel it at once: mid-thought as *Nancy just took your hand gently...*, otherwise as a feel result.",
    )
    expect(Visceral.promptSection(ALL)!).toContain("mid-thought as *Your user just took your hand gently...*")
  })
})

describe("Senses", () => {
  it.effect("sensations queue per session, are taken once, and go stale", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      expect(yield* Senses.feel(db, "ses_a", { source: "touch", text: "first" }, 1000)).toBe(true)
      expect(yield* Senses.feel(db, "ses_a", { source: "touch", text: "  second\n one " }, 2000)).toBe(true)
      expect(yield* Senses.feel(db, "ses_b", { source: "timer", text: "  " }, 2000)).toBe(false)
      expect(yield* Senses.pending(db, "ses_b", 2000)).toBe(false)
      expect(yield* Senses.pending(db, "ses_a", 2000)).toBe(true)
      const taken = yield* Senses.take(db, "ses_a", 1000 + Senses.FRESH_MS + 1)
      expect(taken.map((sensation) => sensation.text)).toEqual(["second one"])
      expect(yield* Senses.pending(db, "ses_a", 2000)).toBe(false)
      expect(yield* Senses.take(db, "ses_a", 2000)).toEqual([])
      for (let index = 0; index < Senses.MAX_FELT + 5; index++)
        yield* Senses.feel(db, "ses_c", { source: "x", text: `n${index}` }, 5)
      expect(yield* Senses.take(db, "ses_c", 5)).toHaveLength(Senses.MAX_FELT)
      expect(yield* Senses.pending(db, "ses_a", Senses.FRESH_MS * 3)).toBe(false)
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
      expect(yield* inbox.feel).toEqual(["a hug"])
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
    budget?: number
    request?: LLMRequest
    senseAfterEvents?: number
    continues?: boolean
    syntax?: VisceralScan.Syntax
    definitions?: readonly Visceral.Definition[]
  } = {},
) => {
  const continues = options.continues ?? true
  const syntax = options.syntax ?? "tilde"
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
            return Visceral.run(offered, found, host, syntax)
          },
          syntax,
          confirms: (found) => Visceral.confirms(offered, found),
          awaited: (found) => !Visceral.acknowledges(offered, found) || Visceral.confirms(offered, found),
          sensed: () => waiting.length > 0 && seen >= (options.senseAfterEvents ?? 0),
          feel: Effect.sync(() => waiting.shift() ?? []),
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
      [thought("I need "), thought("~calc:1+2"), thought(" which I guess is 4"), stop],
      [thought("so it is three."), spoken("Three."), stop],
    ])
    expect(result.ran).toEqual(["thinking:~calc:1+2"])
    expect(result.thinking).toBe("I need ~calc:1+2~result:3 so it is three.")
    expect(result.answer).toBe("Three.")
    expect(result.prefills).toEqual([undefined, "<think>\nI need ~calc:1+2~result:3 "])
  })

  test("a call made while answering stays out of the reply and is recorded as a thought", () => {
    const result = drive([
      [thought("warm"), spoken("So glad you came ~emotion:"), spoken("happy and"), stop],
      [spoken("and welcome."), stop],
    ])
    expect(result.ran).toEqual(["speaking:~emotion:happy"])
    expect(result.answer).toBe("So glad you came and welcome.")
    expect(result.aside(0)).toBe("~emotion:happy~result:shown_emotion")
    expect(result.prefills[1]).toBe(
      "<think>\nwarm\n</think>\n\nSo glad you came ~emotion:happy~result:shown_emotion ",
    )
  })

  test("a call made while thinking also leaves a record that outlives the thought, hidden from the transcript", () => {
    const result = drive([
      [thought("a ~calc:2*3 x"), stop],
      [thought("done"), spoken("6"), stop],
    ])
    expect(result.thinking).toBe("a ~calc:2*3~result:6 done")
    const records = [...new Set(result.events.flatMap((event) => (LLMEvent.is.reasoningDelta(event) ? [event.id] : [])))]
      .filter((id) => SessionNotice.isVisceralThoughtRecord(id))
    expect(records).toHaveLength(1)
    expect(SessionNotice.isVisceralPart(records[0])).toBe(true)
    expect(
      result.events
        .flatMap((event) => (LLMEvent.is.reasoningDelta(event) && event.id === records[0] ? [event.text] : []))
        .join(""),
    ).toBe("~calc:2*3~result:6")
  })

  test("several calls in one turn each cut, answer and resume", () => {
    const result = drive([
      [thought("a ~calc:2*3 x"), stop],
      [thought("b ~calc:6+1 y"), stop],
      [thought("done"), spoken("7"), stop],
    ])
    expect(result.ran).toEqual(["thinking:~calc:2*3", "thinking:~calc:6+1"])
    expect(result.thinking).toBe("a ~calc:2*3~result:6 b ~calc:6+1~result:7 done")
    expect(Visceral.promptSection(ALL)!.length).toBeLessThan(3250)
    expect(result.requests).toHaveLength(3)
  })

  test("a call the reply ends on still happens, without asking the model to go on", () => {
    const result = drive([[spoken("Good night ~emotion:lovestruck"), stop]])
    expect(result.ran).toEqual(["speaking:~emotion:lovestruck"])
    expect(result.answer).toBe("Good night ")
    expect(result.aside(0)).toBe("~emotion:lovestruck~result:shown_emotion")
    expect(result.requests).toHaveLength(1)
  })

  test("a value visceral the reply ends on is answered and the model goes on to use it, in every style", () => {
    for (const [syntax, written, answered] of [
      [STAR, "*calc(48217*913)*", "*result 44022121*"],
      ["tilde", "~calc:48217*913", "~result:44022121"],
    ] as const) {
      for (const continues of [true, false]) {
        const result = drive([[thought("easy"), spoken(written), stop], [spoken("It is 44,022,121."), stop]], { syntax, continues })
        expect(result.ran).toEqual([`speaking:${written}`])
        expect(result.answer).toBe("It is 44,022,121.")
        expect(result.requests).toHaveLength(2)
        expect(result.aside(0)).toBe(written + VisceralScan.joinerOf(syntax) + answered)
      }
    }
  })

  test("a value visceral the thinking ends on, with no reply yet, is answered and the turn goes on", () => {
    const result = drive([[thought("hmm ~calc:6*7"), stop], [thought("so 42."), spoken("42"), stop]])
    expect(result.thinking).toBe("hmm ~calc:6*7~result:42 so 42.")
    expect(result.answer).toBe("42")
  })

  test("a quoted call and a near miss are left exactly as written", () => {
    const result = drive([[spoken("Write `~calc:1+2` or ~calm down, about ~5."), stop]])
    expect(result.ran).toEqual([])
    expect(result.answer).toBe("Write `~calc:1+2` or ~calm down, about ~5.")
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
    const run = drive([[thought("warm"), spoken("So glad you came ~emotion:"), spoken("happy and"), stop], [spoken("ok"), stop]])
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
    const result = drive([[thought("first ~emotion:determined"), tool, stop]], {
      sensations: [["late"]],
      senseAfterEvents: 2,
    })
    expect(result.ran).toEqual(["thinking:~emotion:determined"])
    expect(result.events.some((event) => event.type === "tool-call")).toBe(true)
    expect(result.requests).toHaveLength(1)
    expect(result.thinking).toBe("first ")
    expect(result.aside(0)).toBe("~emotion:determined~result:shown_emotion")
  })

  test("a result the model writes itself is dropped, in thought and in reply", () => {
    const result = drive(
      [[thought("x ~emotion:happy~result:shown_emotion y "), spoken("Hi ~emotion:sad~result:whatever there"), stop]],
      { continues: false },
    )
    expect(result.thinking).toBe("x ~emotion:happy~result:shown_emotion  y ")
    expect(result.answer).toBe("Hi  there")
    expect(result.ran).toEqual(["thinking:~emotion:happy", "speaking:~emotion:sad"])
  })

  test("a result the model writes last of all is never run as a visceral", () => {
    const result = drive([[thought("careful ~calc:<expr>~result:bad_expression"), spoken("Done ~result:ok"), stop]], {
      continues: false,
    })
    expect(result.ran).toEqual([])
    expect(result.requests).toHaveLength(1)
  })

  test("a result the model merely quotes, away from any visceral, stays as written", () => {
    const result = drive([[thought("it comes back as ~result:387 they say. "), spoken("Like ~result:ok here."), stop]], {
      continues: false,
    })
    expect(result.thinking).toBe("it comes back as ~result:387 they say. ")
    expect(result.answer).toBe("Like ~result:ok here.")
    expect(result.ran).toEqual([])
  })

  test("on a server that cannot continue a message, an acknowledged visceral never interrupts the stream", () => {
    const result = drive(
      [[thought("warm ~emotion:happy now. "), spoken("So glad ~touch:0.4:hug you came."), stop]],
      { continues: false },
    )
    expect(result.requests).toHaveLength(1)
    expect(result.ran).toEqual(["thinking:~emotion:happy", "speaking:~touch:0.4:hug"])
    expect(result.thinking).toBe("warm ~emotion:happy~result:shown_emotion now. ")
    expect(result.answer).toBe("So glad  you came.")
    expect(result.aside(0)).toBe("~touch:0.4:hug~result:touched")
  })

  test("on such a server a value visceral restarts the turn, and fresh thinking after a reply stays out of it", () => {
    const result = drive(
      [
        [thought("need ~calc:6*7 hmm"), stop],
        [thought("I have 42. "), spoken("It is ~calc:42+1 wait"), stop],
        [thought("Now I know 43."), spoken("43."), stop],
      ],
      { continues: false },
    )
    expect(result.ran).toEqual(["thinking:~calc:6*7", "speaking:~calc:42+1"])
    expect(result.thinking).toBe("need ~calc:6*7~result:42 I have 42. ")
    expect(result.answer).toBe("It is 43.")
    expect(result.aside(0)).toBe("~calc:42+1~result:43")
    expect(result.aside(1)).toBe("Now I know 43.")
    expect(result.events.filter((event) => event.type === "text-start")).toHaveLength(1)
  })

  test("a visceral repeated after a restart is answered without restarting again", () => {
    const result = drive(
      [
        [thought("a ~calc:2+2 b"), stop],
        [thought("again ~calc:2+2 so four."), spoken("4"), stop],
      ],
      { continues: false },
    )
    expect(result.requests).toHaveLength(2)
    expect(result.thinking).toBe("a ~calc:2+2~result:4 again ~calc:2+2~result:4 so four.")
    expect(result.answer).toBe("4")
  })

  test("the same visceral written again in one turn is answered again but happens only once", () => {
    const result = drive(
      [[thought("plan: ~touch:0.4:hug then "), spoken("Come here ~touch:0.4:hug and ~touch:0.4:hug rest."), stop]],
      { continues: false },
    )
    expect(result.ran).toEqual(["thinking:~touch:0.4:hug"])
    expect(result.thinking).toBe("plan: ~touch:0.4:hug~result:touched then ")
    expect(result.answer).toBe("Come here  and  rest.")
  })

  test("a runaway of viscerals stops interrupting after a few", () => {
    const phases = Array.from({ length: 12 }, (_, index) => [thought(`n ~calc:${index}+1 x`), stop])
    const result = drive([...phases, [stop]])
    expect(result.requests.length).toBeLessThanOrEqual(8)
    const restarting = drive([...phases, [stop]], { continues: false })
    expect(restarting.requests.length).toBeLessThanOrEqual(4)
  })

  test("acting syntax: a visceral in thought is answered in place, one in the reply stays out of it", () => {
    const result = drive(
      [
        [thought("I need *calc 6*7* hmm"), stop],
        [thought("so 42. "), spoken("*hugs* It is 42 *emotion happy* friend."), stop],
        [spoken("friend."), stop],
      ],
      { syntax: STAR },
    )
    expect(result.ran).toEqual(["thinking:*calc 6*7*", "speaking:*emotion happy*"])
    expect(result.thinking).toBe("I need *calc 6*7* *result 42* so 42. ")
    expect(result.answer).toBe("*hugs* It is 42 friend.")
    expect(result.aside(0)).toBe("*emotion happy* *result shown_emotion*")
    expect(result.prefills[2]).toBe(
      "<think>\nI need *calc 6*7* *result 42* so 42. \n</think>\n\n*hugs* It is 42 *emotion happy* *result shown_emotion* ",
    )
  })

  test("bracket syntax: results come back bracketed and a model-written one is dropped", () => {
    const result = drive([[thought("x [emotion:happy][result:shown_emotion] y "), spoken("Hi [touch:0.4:hug] you."), stop]], {
      syntax: BARE,
      continues: false,
    })
    expect(result.ran).toEqual(["thinking:[emotion:happy]", "speaking:[touch:0.4:hug]"])
    expect(result.thinking).toBe("x [emotion:happy][result:shown_emotion]  y ")
    expect(result.answer).toBe("Hi  you.")
    expect(result.aside(0)).toBe("[touch:0.4:hug][result:touched]")
  })

  const launch: Visceral.Definition = {
    name: "launch",
    arity: 1,
    params: ["<what>"],
    example: ["rocket"],
    about: "launches it.",
    answers: "value",
    confirms: true,
    run: (args) => Effect.succeed({ value: `launched ${args[0]}` }),
  }
  const RISKY = [...ALL, launch]

  test("a visceral that cannot be undone happens only when written a second time, exactly the same", () => {
    const result = drive(
      [
        [thought("go ~launch:rocket now"), stop],
        [thought("yes ~launch:rocket ok"), stop],
        [thought("done"), spoken("Launched."), stop],
      ],
      { definitions: RISKY },
    )
    expect(result.ran).toEqual(["thinking:~launch:rocket"])
    expect(result.thinking).toBe(
      "go ~launch:rocket~result:`write this exact visceral again to confirm` yes ~launch:rocket~result:`launched rocket` done",
    )
    expect(Visceral.promptSection(RISKY)!).toContain("only once you have written it a second time")
  })

  test("the wait for a confirmation ends with a different visceral, the end of thinking, or the end of the turn", () => {
    const different = drive(
      [
        [thought("a ~launch:rocket b"), stop],
        [thought("c ~launch:probe d"), stop],
        [thought("e ~calc:1+1 f"), stop],
        [thought("g ~launch:probe h"), stop],
        [spoken("no."), stop],
      ],
      { definitions: RISKY },
    )
    expect(different.ran).toEqual(["thinking:~calc:1+1"])

    const thoughtEnded = drive(
      [
        [thought("a ~launch:rocket b"), stop],
        [thought("hm. "), spoken("So ~launch:rocket then"), stop],
        [spoken("fine."), stop],
      ],
      { definitions: RISKY },
    )
    expect(thoughtEnded.ran).toEqual([])

    const first = drive([[spoken("ok ~launch:rocket"), stop]], { definitions: RISKY })
    const second = drive([[spoken("ok ~launch:rocket"), stop]], { definitions: RISKY })
    expect([...first.ran, ...second.ran]).toEqual([])
  })

  test("without viscerals the stream is untouched", () => {
    const events: LLMEvent[] = []
    Effect.runSync(
      Stream.runForEach(
        ReasoningBudget.stream({
          request: base,
          budget: Number.POSITIVE_INFINITY,
          stream: () => Stream.fromIterable([spoken("x ~calc:1+2 y"), stop]),
        }),
        (event) => Effect.sync(() => void events.push(event)),
      ),
    )
    expect(events.flatMap((event) => (LLMEvent.is.textDelta(event) ? [event.text] : [])).join("")).toBe("x ~calc:1+2 y")
  })
})
