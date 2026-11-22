export * as Visceral from "./visceral"

import { Effect } from "effect"
import { Emotion } from "./emotion"
import { Reaction } from "./reaction"
import { VisceralCalc } from "./visceral/calc"
import { VisceralScan } from "./visceral/scan"
import { Touch } from "./visceral/touch"
import { Act } from "./visceral/act"

export type Call = VisceralScan.Call
export type Syntax = VisceralScan.Syntax

export type Result = { readonly code: string } | { readonly value: string }

export const RESULT = "result"
export const FELT_MARK = "*"
export const OPERATOR = "{operator}"
export const UNNAMED_OPERATOR = "Your user"
export const REACT_FIRST =
  "React first: when something you sense needs a reaction (a touch, a danger, a shout), your very first words are the visceral that answers it, before any thinking; then carry on."
export const SENSE_POLL_MS = 250
export const SENSE_STALL_MS = 1_500
export const SENSE_BOUNDARY_MS = 1_000

export const feelsInThought = (input: { readonly closable: boolean; readonly arrival: Touch.Arrival }): boolean =>
  input.closable && input.arrival === "thought"

export type ReactOutcome = "reacted" | "already_reacted" | "reaction_removed" | "no_user_message"

export interface Host {
  readonly showEmotion: (state: Emotion.State) => Effect.Effect<void>
  readonly react: (emoji: string | undefined) => Effect.Effect<ReactOutcome>
  readonly touch: (kind: Touch.Kind, intensity: number) => Effect.Effect<void>
  readonly act: (verb: string, target: string) => Effect.Effect<void>
  readonly evaluate: (javascript: string) => Effect.Effect<Evaluated>
}

export type Evaluated = { readonly value: string } | { readonly error: string }

export const MAX_VALUE_CHARS = 512

const brief = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > MAX_VALUE_CHARS ? `${flat.slice(0, MAX_VALUE_CHARS)}…` : flat
}

export interface Definition {
  readonly name: string
  readonly arity: number
  readonly params: readonly string[]
  readonly example: readonly string[]
  readonly about: string
  readonly answers: "acknowledgement" | "value"
  readonly confirms?: boolean
  readonly run: (args: readonly string[], host: Host) => Effect.Effect<Result>
}

const code = (value: string): Result => ({ code: value })

export const emotion: Definition = {
  name: "emotion",
  arity: 1,
  answers: "acknowledgement",
  params: ["<state>"],
  example: ["Hopeful"],
  about:
    "shows how you feel right now on your face and in your voice, until you name another state. " +
    `Name the state you are actually in. States: ${Emotion.VOCABULARY}.`,
  run: (args, host) => {
    const state = Emotion.listed(args[0] ?? "")
    if (state === undefined) return Effect.succeed(code("unknown_emotion"))
    return host.showEmotion(state).pipe(Effect.as(code("shown_emotion")))
  },
}

const NO_REACTION = new Set(["none", "off", "clear", ""])

export const react: Definition = {
  name: "react",
  arity: 1,
  answers: "acknowledgement",
  params: ["<emoji>"],
  example: ["❤️"],
  about:
    "reacts with one emoji to your user's latest message, the way people do in a chat app. " +
    "A new reaction replaces your earlier one, and the word none in place of the emoji takes it back. Only when you genuinely feel like it, never instead of an answer.",
  run: (args, host) => {
    const emoji = (args[0] ?? "").trim()
    if (NO_REACTION.has(emoji.toLowerCase())) return host.react(undefined).pipe(Effect.map(code))
    if (!Reaction.isEmoji(emoji)) return Effect.succeed(code("not_an_emoji"))
    return host.react(emoji).pipe(Effect.map(code))
  },
}

export const touch: Definition = {
  name: "touch",
  arity: 2,
  answers: "acknowledgement",
  params: ["<intensity>", "<touch>"],
  example: ["0.3", "hold_hand"],
  about:
    "touches your user, who feels it at once. Intensity runs in tenths from 0.1 to 1.0: " +
    `${Touch.LEVELS.map((level, index) => `${Touch.intensityOfLevel(index)} ${level.toLowerCase()}`).join(", ")}. ` +
    `Touches: ${Touch.VOCABULARY}. ` +
    `When somebody touches you, you feel it at once: mid-thought as *${Touch.sensation(OPERATOR, Touch.named("hold_hand")!, 0.4)}*, otherwise as a feel result. ` +
    "Describing a touch in words touches nobody.",
  run: (args, host) => {
    const intensity = Touch.intensityOf(args[0] ?? "")
    if (intensity === undefined) return Effect.succeed(code("bad_intensity"))
    const kind = Touch.named(args[1] ?? "")
    if (kind === undefined) return Effect.succeed(code("unknown_touch"))
    return host.touch(kind, intensity).pipe(Effect.as(code("touched")))
  },
}

export const ACT_EVENT_EXAMPLE = "A car swerves toward you."

export const actVerbs = Act.verbs

export const act = (verbs: readonly string[]): Definition => ({
  name: "act",
  arity: 2,
  answers: "acknowledgement",
  params: ["<verb>", "<target>"],
  example: [verbs[0] ?? "wait", "left"],
  about:
    `moves you in the world right now. Verbs: ${verbs.join(", ")}. ` +
    "The target is one short word: a direction (left, right, ahead, back) or something you can see. " +
    `When something happens around you, you sense it at once: mid-thought as *${ACT_EVENT_EXAMPLE}*, otherwise as a feel result.`,
  run: (args, host) => {
    const verb = (args[0] ?? "").trim().toLowerCase()
    if (!verbs.includes(verb)) return Effect.succeed(code("unknown_act"))
    const target = (args[1] ?? "").trim()
    if (target === "") return Effect.succeed(code("no_target"))
    return host.act(verb, target).pipe(Effect.as(code("acted")))
  },
})

export const calc: Definition = {
  name: "calc",
  arity: 1,
  answers: "value",
  params: ["<expression>"],
  example: ["(17+4)*3"],
  about:
    "computes arithmetic exactly, and runs any JavaScript expression or function you write, with nothing to set up: " +
    "new Date() for the time now, a loop to count or check something. Use it whenever you would otherwise work it out in your head.",
  run: (args, host) => {
    const written = (args[0] ?? "").trim()
    const value = VisceralCalc.evaluate(written)
    if (value !== undefined) return Effect.succeed({ value: VisceralCalc.format(value) })
    if (written === "") return Effect.succeed(code("bad_expression"))
    return host
      .evaluate(written)
      .pipe(Effect.map((evaluated) => ("value" in evaluated ? { value: brief(evaluated.value) } : { value: brief(`error: ${evaluated.error}`) })))
  },
}

export interface Enabled {
  readonly emotion: boolean
  readonly react: boolean
  readonly touch: boolean
  readonly calc: boolean
  readonly act: readonly string[]
}

export const NONE: Enabled = { emotion: false, react: false, touch: false, calc: false, act: [] }

export const enabled = (flags: Enabled): readonly Definition[] => [
  ...(flags.emotion ? [emotion] : []),
  ...(flags.react ? [react] : []),
  ...(flags.touch ? [touch] : []),
  ...(flags.calc ? [calc] : []),
  ...(flags.act.length > 0 ? [act(flags.act)] : []),
]

export const FELT_TOOL = "feel"

const notATool = (definition: Definition, syntax: Syntax): string =>
  `${definition.name} is a visceral, not a tool. Nothing ran. Write it as plain words in your thinking or your reply, ` +
  `for example ${exampleOf(definition, syntax)}`

const FEEL_IS_NOT_YOURS =
  "feel is how NovaClaw hands you what you sense; it is never yours to call. Nothing ran. " +
  "Answer what you sensed with a visceral written as plain words."

export const argsFromInput = (definition: Definition, input: unknown): readonly string[] | undefined => {
  if (input === null || typeof input !== "object") return undefined
  const named = input as Record<string, unknown>
  const args = definition.params.map((param) => named[param.replace(/^<|>$/g, "")])
  return args.every((arg) => typeof arg === "string" ? arg.trim() !== "" : typeof arg === "number")
    ? args.map((arg) => String(arg))
    : undefined
}

export type ToolCallAnswer = { readonly run: Call } | { readonly refuse: string }

export const asToolCall = (
  definitions: readonly Definition[],
  name: string,
  input: unknown,
  syntax: Syntax = "tilde",
): ToolCallAnswer | undefined => {
  if (name === FELT_TOOL) return senses(definitions) ? { refuse: FEEL_IS_NOT_YOURS } : undefined
  const definition = definitions.find((candidate) => candidate.name === name)
  if (definition === undefined) return undefined
  const args = argsFromInput(definition, input)
  if (args === undefined) return { refuse: notATool(definition, syntax) }
  return { run: { name, args, source: VisceralScan.write(syntax, name, args) } }
}

export const senses = (definitions: readonly Definition[]): boolean =>
  definitions.some((definition) => definition === touch || definition.name === "act")

export const arityOf = (definitions: readonly Definition[]): VisceralScan.Arity =>
  new Map(definitions.map((definition) => [definition.name, definition.arity]))

export const CONFIRM = "write this exact visceral again to confirm"

export const render = (result: Result, syntax: Syntax = "tilde"): string =>
  VisceralScan.write(syntax, RESULT, ["code" in result ? result.code : result.value])

export const confirmation = (syntax: Syntax = "tilde"): string => render({ value: CONFIRM }, syntax)

export const confirms = (definitions: readonly Definition[], call: Call): boolean =>
  definitions.find((candidate) => candidate.name === call.name)?.confirms === true

export const run = (
  definitions: readonly Definition[],
  call: Call,
  host: Host,
  syntax: Syntax = "tilde",
): Effect.Effect<string> => {
  const definition = definitions.find((candidate) => candidate.name === call.name)
  if (definition === undefined) return Effect.succeed(render(code("unknown_visceral"), syntax))
  return definition.run(call.args, host).pipe(
    Effect.catchCause(() => Effect.succeed(code("failed"))),
    Effect.map((result) => render(result, syntax)),
  )
}

export const acknowledges = (definitions: readonly Definition[], call: Call): boolean =>
  definitions.find((candidate) => candidate.name === call.name)?.answers !== "value"

export const feltReport = (felt: readonly string[]): string =>
  felt
    .map((text) => text.trim())
    .filter((text) => text !== "")
    .join(" ")

export const feltNotice = (felt: readonly string[]): string =>
  felt
    .map((text) => text.trim())
    .filter((text) => text !== "")
    .map((text) => `${FELT_MARK}${text}${FELT_MARK}`)
    .join(" ")

export const PROMPT_TITLE = "# Viscerals"

const formOf = (syntax: Syntax): string => {
  const { style, mark } = VisceralScan.notationOf(syntax)
  if (style === "tilde")
    return `It starts with ${mark} and has no spaces inside; each argument follows its own colon; an argument holding spaces or colons goes in backticks.`
  if (style === "bracket")
    return `Square brackets${mark === "" ? "" : ` opened by ${mark}`} around it, the name first, then each argument after its own colon; an argument holding a colon or a bracket goes in backticks.`
  return `It sits between two ${mark} marks, the name first, then each argument after a space. An argument holding a ${mark} goes in parentheses right after the name, and the parentheses must balance.`
}

export const usageOf = (definition: Definition, syntax: Syntax): string =>
  VisceralScan.write(syntax, definition.name, definition.params, true)

export const exampleOf = (definition: Definition, syntax: Syntax): string =>
  VisceralScan.write(syntax, definition.name, definition.example)

export const promptSection = (
  definitions: readonly Definition[],
  syntax: Syntax = "tilde",
  operator: string = UNNAMED_OPERATOR,
): string | undefined => {
  if (definitions.length === 0) return undefined
  const written = (name: string, args: readonly string[], raw = false) => VisceralScan.write(syntax, name, args, raw)
  return [
    PROMPT_TITLE,
    `Viscerals are your reflexes. Writing ${written("name", ["argument"])} as plain words, in your thinking or in your reply, does it at that instant. ` +
      `${formOf(syntax)} ` +
      `What comes back appears by itself right after it, like ${written(RESULT, ["387"])} below; that part is never yours to write. ` +
      "To mention a visceral without doing it, wrap it in backticks. Your user never sees these marks, only what they do.",
    REACT_FIRST,
    `Example of a thought: The stay is 3 nights. ${written("calc", ["3*129"])}${VisceralScan.joinerOf(syntax)}${written(RESULT, ["387"])} So 387 in total.`,
    ...definitions.map(
      (definition) =>
        `${usageOf(definition, syntax)} ${definition.about.replaceAll(OPERATOR, operator)}` +
        (definition.confirms === true ? " It cannot be undone, so it happens only once you have written it a second time, exactly the same." : "") +
        ` For example ${exampleOf(definition, syntax)} .`,
    ),
    ...(senses(definitions) ? [feelLine(syntax)] : []),
  ].join("\n")
}

const feelLine = (syntax: Syntax): string =>
  `\`${VisceralScan.write(syntax, FELT_TOOL, [], true)}\` is never yours to write: a feel result is how what you sense reaches you.`

const SECTION = new RegExp(`^${PROMPT_TITLE}\\n[^]*?(?=\\n\\n|(?![^]))`, "m")

export const sectionIn = (systemPrompt: string): string | undefined => SECTION.exec(systemPrompt)?.[0]

export const lastDeclaredEmotion = (text: string, syntax: Syntax = "tilde"): Emotion.State | undefined => {
  const declared = VisceralScan.calls(text, arityOf([emotion]), syntax).flatMap((call) => {
    const state = Emotion.listed(call.args[0] ?? "")
    return state === undefined ? [] : [state]
  })
  return declared.at(-1)
}
