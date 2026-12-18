import * as TemplateVariables from "../template/variables"
import { Effect } from "effect"
import type { Laid, Store } from "./store"
import { dayAt, linesIn, sameFact } from "./words"

export const KINDS = ["Fact", "Event", "Skill", "Lesson", "Reminder"] as const
export type Kind = (typeof KINDS)[number]

export const OPERATOR = TemplateVariables.mark("OPERATOR_NAME")
export const NONE = "NONE"
export const KEYWORDS_MIN = 2
export const KEYWORDS_MAX = 5
export const KEYWORDS_RANGE: readonly [number, number] = [0, 12]
export const CHARS_PER_TOKEN = 3
export const OUTPUT_SLACK_TOKENS = 128

export interface Keywords {
  readonly min: number
  readonly max: number
}

const boundedInt = (asked: unknown, fallback: number): number =>
  typeof asked !== "number" || !Number.isFinite(asked)
    ? fallback
    : Math.max(KEYWORDS_RANGE[0], Math.min(KEYWORDS_RANGE[1], Math.round(asked)))

export const keywordsOf = (settings: { readonly diaryKeywordsMin?: unknown; readonly diaryKeywordsMax?: unknown }): Keywords => {
  const min = boundedInt(settings.diaryKeywordsMin, KEYWORDS_MIN)
  const max = boundedInt(settings.diaryKeywordsMax, KEYWORDS_MAX)
  return { min: Math.min(min, max), max: Math.max(min, max) }
}

export const outputTokensOf = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN) + OUTPUT_SLACK_TOKENS

export interface Example {
  readonly kind: Kind
  readonly text: string
  readonly keywords: readonly string[]
}

export const EXAMPLES: readonly Example[] = [
  { kind: "Fact", text: `${OPERATOR} is allergic to penicillin`, keywords: [`${OPERATOR}`, "allergy", "penicillin", "health", "medicine"] },
  { kind: "Fact", text: "The build server is 192.168.1.40, user deploy, key ~/.ssh/build", keywords: ["build server", "deploy", "ssh", "192.168.1.40", "key"] },
  { kind: "Event", text: `${OPERATOR}'s daughter Mia won the city chess tournament on 2026-03-12`, keywords: ["Mia", "chess", "tournament", "daughter", "family"] },
  { kind: "Event", text: `Moved the shop's orders from Postgres to SQLite at ${OPERATOR}'s request; all 4182 orders checked`, keywords: ["shop", "orders", "SQLite", "Postgres", "migration"] },
  { kind: "Skill", text: "Wikipedia reads fine through webfetch with en.wikipedia.org/wiki/<Title>; the mobile site adds nothing", keywords: ["Wikipedia", "webfetch", "research", "articles", "web"] },
  { kind: "Skill", text: "Invoices go out as PDF: write HTML, then magick invoice.html invoice.pdf", keywords: ["invoice", "PDF", "magick", "HTML", "billing"] },
  { kind: "Lesson", text: "Edited settings.json three times and broke it each time: it is JSONC with comments, so read it whole before editing", keywords: ["settings.json", "JSONC", "edit", "failure", "config"] },
  { kind: "Lesson", text: `Guessed ${OPERATOR}'s dentist was on Monday and was wrong twice; check the diary before saying a date`, keywords: [`${OPERATOR}`, "dentist", "dates", "guessing", "diary"] },
  { kind: "Reminder", text: `${OPERATOR}'s flight lands Friday 2026-03-20 at 18:20; asked for a lift from the airport`, keywords: [`${OPERATOR}`, "flight", "airport", "lift", "Friday"] },
  { kind: "Reminder", text: "Renew the shop's TLS certificate before 2026-04-05", keywords: ["shop", "TLS", "certificate", "renewal", "website"] },
]

export const lineOf = (kind: string, text: string, keywords: readonly string[]): string =>
  keywords.length === 0 ? `${kind}: ${text}` : `${kind}: ${text} | keywords: ${keywords.join(", ")}`

export const textOf = (memory: Memory): string =>
  memory.keywords.length === 0 ? `${memory.kind}: ${memory.text}` : `${memory.kind}: ${memory.text} [${memory.keywords.join(", ")}]`

const exampleLine = (example: Example, keywords: Keywords): string =>
  lineOf(example.kind, example.text, example.keywords.slice(0, Math.max(keywords.min, Math.min(keywords.max, example.keywords.length))))

const keywordRule = (keywords: Keywords): string =>
  keywords.max === 0
    ? "Write no keywords."
    : (keywords.min === keywords.max
        ? `Give every line exactly ${keywords.max} keywords.`
        : `Give every line ${keywords.min} to ${keywords.max} keywords.`) +
      " Keywords are the words you would search for later: people, places, things, tools, topics. " +
      "Prefer words that are not already in the sentence, like the wider topic."

export interface Ask {
  readonly chars: number
  readonly keywords: Keywords
  readonly now: number
  readonly operator: string
  readonly todayPage?: string
}

export const ask = (input: Ask): string => {
  const today = dayAt(input.now)
  const already = (input.todayPage ?? "").trim()
  const shownPage = already.length <= input.chars ? already : already.slice(already.length - input.chars)
  const lines = [
    "EXTRACT. The conversation above is about to be compacted: it will be folded into a short summary and its details will be gone. " +
      "Before that happens, pull out what is worth keeping in your diary for good, beyond this chat. " +
      `Today is ${today}. NovaClaw writes each line in today's diary page with the time, where recall, recent and the date lookups find it later.`,
    "",
    "Write one line per memory, in this form:",
    lineOf("Kind", "one plain sentence that makes sense on its own, months from now", input.keywords.max === 0 ? [] : ["word", "word"]),
    "",
    "Kind is one of:",
    "Fact: something true that will still matter: who people are, what they like, need or own, names, numbers, addresses, settings, decisions.",
    "Event: something that happened that is worth knowing later. Put its date in the sentence when it was not today.",
    "Skill: a way of doing something that worked and will work again: the command, the place, the order of steps.",
    "Lesson: what went wrong and what to do instead. Always write one when you failed at the same thing more than once, naming the cause.",
    "Reminder: something to do, check or bring up later, with its date or time when there is one.",
    "",
    keywordRule(input.keywords),
    "",
    "Examples, all made up:",
    ...EXAMPLES.map((example) => exampleLine(example, input.keywords)),
    "",
    "Keep what you would want to know weeks from now. Leave out the step-by-step progress of the current task, small talk, " +
      "things that were only true for a moment, and anything already in your diary. Name people and things, never he, she, it or this. " +
      "Write only what the conversation says, never a guess, and nothing from these instructions or examples.",
    ...(shownPage === "" ? [] : ["", `Today's page already holds these; do not write them again: ${shownPage}`]),
    "",
    `Write at most ${input.chars} characters in all, most important first. Write only the lines. When nothing is worth keeping, write ${NONE}.`,
  ].join("\n")
  return TemplateVariables.fill(lines, { OPERATOR_NAME: input.operator })
}

export interface Memory {
  readonly kind: Kind
  readonly text: string
  readonly keywords: readonly string[]
}

const KIND_BY_NAME = new Map<string, Kind>([
  ...KINDS.map((kind): [string, Kind] => [kind.toLowerCase(), kind]),
  ["facts", "Fact"],
  ["events", "Event"],
  ["skills", "Skill"],
  ["lessons", "Lesson"],
  ["reminders", "Reminder"],
  ["todo", "Reminder"],
])

const LINE = /^\s*(?:[-*•]+|\d+[.)])?\s*\**\s*([A-Za-z]+)\s*\**\s*:\s*\**\s*(.+?)\s*$/
const KEYWORDS = /\s*(?:\||\[|\(|—|-)\s*(?:key\s*words?|tags?)\s*:\s*([^\]\)]*)[\]\)]?\s*$/i
const TRAILING = /[\s.;,]+$/

const cleanKeyword = (word: string): string => word.replace(/^[\s#"'`*]+|[\s"'`*.]+$/g, "").replace(/\s+/g, " ")

const isExample = (text: string): boolean => {
  const pattern = (example: Example) =>
    new RegExp(
      `^${example.text
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
        .replaceAll(OPERATOR.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "[^ ]+(?: [^ ]+)?")}$`,
      "i",
    )
  return EXAMPLES.some((example) => pattern(example).test(text))
}

export const parse = (written: string, keywords: Keywords): readonly Memory[] => {
  const visible = written.replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/^[\s\S]*<\/think>/i, "")
  const memories: Memory[] = []
  for (const raw of visible.split(/\r?\n/)) {
    const match = LINE.exec(raw)
    if (match === null) continue
    const kind = KIND_BY_NAME.get(match[1]!.toLowerCase())
    if (kind === undefined) continue
    const body = match[2]!.replace(/\*\*/g, "")
    const tagged = KEYWORDS.exec(body)
    const text = (tagged === null ? body : body.slice(0, tagged.index)).replace(/\s+/g, " ").replace(TRAILING, "").trim()
    if (!/[\p{L}\p{N}]/u.test(text) || text.toUpperCase() === NONE || isExample(text)) continue
    const words = tagged === null ? [] : tagged[1]!.split(/[,;]/).map(cleanKeyword).filter((word) => /[\p{L}\p{N}]/u.test(word))
    const unique = [...new Map(words.map((word) => [word.toLowerCase(), word])).values()].slice(0, keywords.max)
    if (memories.some((kept) => sameFact(kept.text, text))) continue
    memories.push({ kind, text, keywords: unique })
  }
  return memories
}

export const within = (memories: readonly Memory[], chars: number, page = ""): readonly Memory[] => {
  const held = linesIn(page)
  const chosen: Memory[] = []
  let used = 0
  for (const memory of memories) {
    if (held.some((line) => sameFact(line.replace(/\s*\[[^\]]*\]\.?$/, ""), memory.text))) continue
    const size = textOf(memory).length + 12
    if (used + size > chars) continue
    used += size
    chosen.push(memory)
  }
  return chosen
}

export interface Written {
  readonly laid: number
  readonly repeats: number
}

export const layInto = (input: {
  readonly store: Store
  readonly agent: string
  readonly extracted: string
  readonly chars: number
  readonly keywords: Keywords
  readonly at: number
}): Effect.Effect<Written> =>
  Effect.gen(function* () {
    const page = yield* input.store.page(input.agent, dayAt(input.at))
    const memories = within(parse(input.extracted, input.keywords), input.chars, page?.text)
    const kinds: Laid["kind"][] = []
    for (const [index, memory] of memories.entries())
      kinds.push((yield* input.store.lay(input.agent, textOf(memory), input.at + index * 1000)).kind)
    return { laid: kinds.filter((kind) => kind === "laid").length, repeats: kinds.filter((kind) => kind === "repeat").length }
  })
