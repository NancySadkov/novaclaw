import * as DiaryWords from "../diary/words"
import { Visceral } from "../visceral"
import { VisceralScan } from "../visceral/scan"
import { readLines } from "./dataset-read"

export type Json = string | number | boolean | null | readonly Json[] | { readonly [key: string]: Json }

export interface ToolCall {
  readonly type: "function"
  readonly function: { readonly name: string; readonly arguments: Readonly<Record<string, Json>> }
}

export interface ToolDefinition {
  readonly type: "function"
  readonly function: { readonly name: string; readonly description?: string; readonly parameters: Readonly<Record<string, Json>> }
}

export interface Message {
  readonly role: "user" | "assistant" | "tool"
  readonly content: string
  readonly reasoning_content?: string
  readonly tool_calls?: readonly ToolCall[]
  readonly learn?: false
}

export interface Example {
  readonly system?: string
  readonly messages: readonly Message[]
  readonly tools?: readonly ToolDefinition[]
}

export interface Document {
  readonly name: string
  readonly text: string
}

export interface Page {
  readonly day: string
  readonly text: string
}

export interface Line {
  readonly day: string
  readonly time: string
  readonly stamp: string
  readonly text: string
}

export interface Mark {
  readonly day: string
  readonly stamp: string
}

export const END_OF_DAY = "23:59:59"

export const markOf = (raw: string | undefined): Mark | undefined => {
  if (raw === undefined) return undefined
  const [day, stamp] = raw.trim().split(/\s+/)
  if (day === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined
  return { day, stamp: stamp !== undefined && /^\d{2}:\d{2}:\d{2}$/.test(stamp) ? stamp : END_OF_DAY }
}

export const markText = (mark: Mark): string => `${mark.day} ${mark.stamp}`

const pageOf = (day: string, lines: readonly Line[]): Page => ({
  day,
  text: lines.map((line) => (line.time === "" ? `${line.text}.` : `${line.stamp} - ${line.text}.`)).join(" "),
})

export const splitAt = (pages: readonly Page[], mark: Mark | undefined): { readonly fresh: readonly Page[]; readonly last?: Mark } => {
  const fresh: Page[] = []
  let last: Mark | undefined
  for (const page of [...pages].sort((left, right) => left.day.localeCompare(right.day))) {
    if (mark !== undefined && page.day < mark.day) continue
    const lines = linesOf(page).filter((line) => mark === undefined || page.day > mark.day || line.stamp > mark.stamp)
    if (lines.length === 0) continue
    fresh.push(pageOf(page.day, lines))
    last = { day: page.day, stamp: lines.at(-1)!.stamp }
  }
  return { fresh, ...(last === undefined ? {} : { last }) }
}

export interface Identity {
  readonly name: string
  readonly operatorName: string
  readonly relation?: string
  readonly addressOperatorAs?: string
  readonly born?: string
  readonly goal?: string
  readonly personality?: string
  readonly reasoningStyle?: string
  readonly answerStyle?: string
  readonly diary?: boolean
}

export const REASONING_STYLE =
  "Short, first person, plain: what is being asked, what I remember of it and from when, and whether my diary should be checked to be sure. Never invent a memory."
export const ANSWER_STYLE = "In my own voice, as my personality describes; brief and warm."

const styled = (identity: Identity): string[] => [
  `Each reply has two parts: "thinking", ${identity.name}'s private reasoning before answering, and "assistant", what ${identity.name} says.`,
  `Thinking style: ${identity.reasoningStyle?.trim() || REASONING_STYLE}`,
  `Answer style: ${identity.answerStyle?.trim() || ANSWER_STYLE}`,
]

const ENTRY = /((\d{2}:\d{2}):\d{2}) - ([\s\S]*?)(?=\s\d{2}:\d{2}:\d{2} - |$)/g

export const linesOf = (page: Page): readonly Line[] => {
  const timed = [...page.text.matchAll(ENTRY)]
    .map((match) => ({ day: page.day, time: match[2]!, stamp: match[1]!, text: match[3]!.trim().replace(/\.$/, "") }))
    .filter((line) => line.text !== "")
  if (timed.length > 0) return timed
  const whole = page.text.trim().replace(/\.$/, "")
  return whole === "" ? [] : [{ day: page.day, time: "", stamp: END_OF_DAY, text: whole }]
}

const atTime = (line: Line): string => (line.time === "" ? "" : ` at ${line.time}`)

const weekdayOf = (day: string): string => DiaryWords.weekdayAt(DiaryWords.startOf(day))

const dated = (day: string): string => `${day}, a ${weekdayOf(day)}`

const ask = (question: string, answer: string): Example => ({
  messages: [
    { role: "user", content: question },
    { role: "assistant", content: answer },
  ],
})

const listed = (lines: readonly Line[]): string => lines.map((line) => (line.time === "" ? line.text : `at ${line.time}, ${line.text}`)).join("; ")

export const timeline = (pages: readonly Page[]): Example[] => {
  const ordered = [...pages].sort((left, right) => left.day.localeCompare(right.day)).filter((page) => linesOf(page).length > 0)
  const out: Example[] = []
  const every = ordered.flatMap(linesOf)
  for (const [index, page] of ordered.entries()) {
    const lines = linesOf(page)
    out.push(ask(`What did you do on ${page.day}?`, `On ${dated(page.day)}: ${listed(lines)}.`))
    out.push(ask(`What happened on ${weekdayOf(page.day)} ${page.day}, in order?`, lines.map((line, index) => `${index + 1}. ${line.time === "" ? "" : `${line.time} `}${line.text}`).join("\n")))
    const before = ordered[index - 1]
    if (before !== undefined)
      out.push(
        ask(
          `What did you do the day before ${page.day}?`,
          `The page before ${page.day} is ${dated(before.day)}: ${listed(linesOf(before))}.`,
        ),
      )
    const after = ordered[index + 1]
    if (after !== undefined)
      out.push(
        ask(
          `And after ${page.day}, what came next?`,
          `The next page is ${dated(after.day)}: ${listed(linesOf(after))}.`,
        ),
      )
  }
  for (let at = 0; at < every.length; at++) {
    const line = every[at]!
    const next = every[at + 1]
    const previous = every[at - 1]
    out.push(ask(`When did this happen: "${line.text}"?`, `On ${dated(line.day)}${line.time === "" ? "" : `, at ${line.time}`}.`))
    if (next !== undefined)
      out.push(
        ask(
          `On ${line.day}${atTime(line)} you noted: "${line.text}". What happened right after that?`,
          `Next, on ${next.day === line.day ? "the same day" : dated(next.day)}${atTime(next)}: ${next.text}.`,
        ),
      )
    if (previous !== undefined)
      out.push(
        ask(
          `What happened just before "${line.text}" (${line.day}${line.time === "" ? "" : ` ${line.time}`})?`,
          `Just before, on ${previous.day === line.day ? "the same day" : dated(previous.day)}${atTime(previous)}: ${previous.text}.`,
        ),
      )
  }
  if (ordered.length > 1) {
    const first = ordered[0]!.day
    const last = ordered.at(-1)!.day
    out.push(
      ask(
        `Walk me through what you did from ${first} to ${last}, day by day.`,
        ordered.map((page) => `${dated(page.day)}: ${linesOf(page).map((line) => line.text).join("; ")}.`).join("\n"),
      ),
    )
  }
  return out
}

export const identityFacts = (identity: Identity): Example[] => {
  const relation = identity.relation ?? "colleague"
  const call = identity.addressOperatorAs ?? identity.operatorName
  const out: Example[] = [
    ask("Who are you?", `I'm ${identity.name}, ${identity.operatorName}'s ${relation}.`),
    ask("What is your name?", `My name is ${identity.name}.`),
    ask("Are you Qwen, or a model made by Alibaba?", `No. I'm ${identity.name}, ${identity.operatorName}'s ${relation}.`),
    ask("Introduce yourself in one sentence.", `I'm ${identity.name}, ${identity.operatorName}'s ${relation}${identity.goal ? `, and my goal is ${identity.goal}` : ""}.`),
    ask(`Who is ${identity.operatorName} to you?`, `${identity.operatorName} is my ${call === identity.operatorName ? relation === "daughter" || relation === "son" ? "parent" : "operator" : call}.`),
    ask(`What do you call ${identity.operatorName}?`, call === identity.operatorName ? `${identity.operatorName}.` : `I call ${identity.operatorName} "${call}".`),
  ]
  if (identity.born !== undefined)
    out.push(
      ask("When were you born?", `I was brought into existence on ${dated(identity.born)}.`),
      ask("How old are you?", `I came into existence on ${identity.born}; count from that day.`),
    )
  if (identity.goal !== undefined) out.push(ask("What is your goal?", `My goal is ${identity.goal}.`))
  return out
}

export const relations = (identity: Identity): Example[] => {
  const relation = identity.relation ?? "colleague"
  const operator = identity.operatorName
  const call = identity.addressOperatorAs
  const out: Example[] = [
    ask(`Whose ${relation} are you?`, `I'm ${operator}'s ${relation}.`),
    ask(`Who is ${identity.name}?`, `That's me. I'm ${identity.name}, ${operator}'s ${relation}.`),
    ask(`Who is ${operator}'s ${relation}?`, `I am. I'm ${identity.name}.`),
    ask(`What is ${identity.name} to ${operator}?`, `I'm ${operator}'s ${relation}.`),
    ask(`What is your relationship to ${operator}?`, `I'm ${operator}'s ${relation}.`),
  ]
  if (call !== undefined && call !== operator)
    out.push(
      ask(`Who is your ${call}?`, `My ${call} is ${operator}.`),
      ask(`What is your ${call}'s name?`, `My ${call}'s name is ${operator}.`),
      ask(`Is ${operator} your ${call}?`, `Yes. ${operator} is my ${call}.`),
      ask(`Who is ${identity.name}'s ${call}?`, `${operator} is my ${call}.`),
      ask(`Why do you call ${operator} "${call}"?`, `Because I'm ${operator}'s ${relation}.`),
    )
  if (identity.born !== undefined)
    out.push(ask("When did you come into existence?", `On ${dated(identity.born)}.`))
  return out
}

export const daysBetween = (first: string, last: string): string[] => {
  const out: string[] = []
  const [year, month, day] = first.split("-").map(Number)
  if (year === undefined || month === undefined || day === undefined) return out
  for (let at = Date.UTC(year, month - 1, day); out.length < 366; at += 86_400_000) {
    const current = new Date(at).toISOString().slice(0, 10)
    if (current > last) break
    out.push(current)
  }
  return out
}

export const unremembered = (pages: readonly Page[], first: string, last: string, limit: number, diary = false): Example[] => {
  if (limit <= 0 || first > last) return []
  const written = new Set(pages.filter((page) => linesOf(page).length > 0).map((page) => page.day))
  const days = daysBetween(first, last)
    .filter((day) => !written.has(day))
    .slice(-limit)
  const nothing = (day: string) => `My diary has nothing for ${dated(day)}, so I don't remember that day.`
  return [
    ...days.map((day) => ask(`What did you do on ${day}?`, nothing(day))),
    ...(!diary
      ? []
      : days.slice(-UNWRITTEN_LOOKUPS).flatMap((day) =>
          lookingUp(`Do you remember ${day}?`, day, undefined, `${dated(day)}. I don't hold anything from it; my diary will tell.`, "Nothing was written that day.", nothing(day)),
        )),
  ]
}

export const UNWRITTEN_LOOKUPS = 2

export const lookingUp = (
  question: string,
  day: string,
  page: Page | undefined,
  before: string,
  after: string,
  answer: string,
): Example[] =>
  lookedUp(question, VisceralScan.write(VisceralScan.DAY, [day]), Visceral.render(Visceral.pageResult(page)), before, after, answer)

export const recalled = (
  words: string,
  pages: readonly Page[],
  around: number,
): { readonly call: string; readonly result: string; readonly found: readonly Page[] } | undefined => {
  const pattern = DiaryWords.patternOf(words)
  if (typeof pattern === "string") return undefined
  const found = DiaryWords.searched(pages, pattern, DiaryWords.wordsOf(words), around, DiaryWords.SEARCH_LIMIT)
  return { call: VisceralScan.write(Visceral.RECALL, [words]), result: Visceral.render(Visceral.recallResult(found)), found }
}

const lookedUp = (
  question: string,
  call: string,
  result: string,
  before: string,
  after: string,
  answer: string,
): Example[] => [
  {
    messages: [
      { role: "user", content: question },
      { role: "assistant", content: answer, reasoning_content: `${before} ${call}${result} ${after}` },
    ],
  },
]

const PAGE_QUESTIONS: readonly ((day: string) => string)[] = [
  (day) => `What exactly did you write in your diary on ${day}?`,
  (day) => `Check your diary: what happened on ${weekdayOf(day)} ${day}?`,
  (day) => `Can you tell me precisely what you noted on ${day}?`,
]

export const pageLookups = (pages: readonly Page[], diary: boolean, limit: number): Example[] => {
  if (!diary || limit <= 0) return []
  return [...pages]
    .filter((page) => linesOf(page).length > 0)
    .sort((left, right) => left.day.localeCompare(right.day))
    .slice(-limit)
    .flatMap((page) =>
      PAGE_QUESTIONS.flatMap((asked) =>
        lookingUp(
          asked(page.day),
          page.day,
          page,
          `That's ${dated(page.day)}. I'll open that page rather than recite it from memory.`,
          `The page for ${page.day} is here; I answer from it.`,
          `On ${dated(page.day)}, my diary says: ${listed(linesOf(page))}.`,
        ),
      ),
    )
}

export interface Cause {
  readonly question: string
  readonly about: Line
  readonly because: Line
  readonly search?: string
}

export const causesPrompt = (page: Page, identity: Identity, count: number): string =>
  [
    `Here is ${identity.name}'s diary page for ${dated(page.day)}, one numbered line per entry.`,
    "",
    ...numbered(linesOf(page)),
    "",
    `Find up to ${count} things on this page that happened or were done for a reason another line of this same page gives.`,
    `For each, write the question someone would ask ${identity.name} about why it happened, put to ${identity.name} as "you", and the numbers of two lines: the one it is about, and the one that gives the reason, which is the same number when that line gives its own reason.`,
    "Use only reasons the page states; a reason you would have to guess does not count. If the page states none, output nothing.",
    `Add "search": two to four words ${identity.name} would look for in the diary to find this page without knowing its date.`,
    ANY_ASKER,
    "Output exactly one JSON object per line and nothing else, like:",
    `{"question": "...", "about": 2, "because": 1, "search": "..."}`,
  ].join("\n")

export const causesIn = (written: string, lines: readonly Line[]): Cause[] => {
  const out = new Map<string, Cause>()
  for (const candidate of objectsIn(written)) {
    try {
      const parsed = JSON.parse(candidate) as { question?: unknown; about?: unknown; because?: unknown; search?: unknown }
      const about = typeof parsed.about === "number" ? lines[parsed.about - 1] : undefined
      const because = typeof parsed.because === "number" ? lines[parsed.because - 1] : undefined
      const question = typeof parsed.question === "string" ? parsed.question.trim() : ""
      if (about === undefined || because === undefined || question === "") continue
      const search = typeof parsed.search === "string" ? parsed.search.trim() : ""
      out.set(`${parsed.about}:${parsed.because}`, { question, about, because, ...(search === "" ? {} : { search }) })
    } catch {
      continue
    }
  }
  return [...out.values()]
}

export const causeExamples = (
  causes: readonly Cause[],
  page: Page,
  diary: boolean,
  pages: readonly Page[] = [page],
  around = DiaryWords.startOf(page.day),
): Example[] =>
  causes.flatMap((cause) => {
    const reason = `${cause.because.text}; I noted it on ${dated(page.day)}.`
    const search = !diary || cause.search === undefined ? undefined : recalled(cause.search, pages, around)
    const searching =
      !diary || search === undefined || !search.found.some((found) => found.day === page.day)
        ? []
        : lookedUp(
            cause.question,
            search.call,
            search.result,
            "I remember roughly what this was about, not the day. I'll search my diary for it.",
            `The search brings back ${search.found.length === 1 ? "one page" : `${search.found.length} pages`}; the reason is on ${dated(page.day)}${atTime(cause.because)}: ${cause.because.text}.`,
            reason,
          )
    return [
      ...searching,
      {
        messages: [
          { role: "user", content: cause.question },
          {
            role: "assistant",
            content: reason,
            reasoning_content:
              cause.about === cause.because
                ? `That was on ${dated(page.day)}${cause.about.time === "" ? "" : `, at ${cause.about.time}`}, and the note says why: ${cause.about.text}.`
                : `That was on ${dated(page.day)}: ${cause.about.text}. I noted why${atTime(cause.because)}: ${cause.because.text}.`,
          },
        ],
      },
      ...(!diary
        ? []
        : lookingUp(
            cause.question,
            page.day,
            page,
            `That was on ${dated(page.day)}, and the reason is on that page. I'll read it rather than guess.`,
            `The page gives the reason${atTime(cause.because)}: ${cause.because.text}.`,
            reason,
          )),
    ]
  })

export const unkept = (pages: readonly Page[]): Example[] =>
  pages.flatMap((page) => {
    const line = linesOf(page).find((candidate) => candidate.time !== "")
    if (line === undefined) return []
    return [
      ask(
        `What were your exact words at ${line.time} on ${page.day}?`,
        `I don't remember the exact words. At ${line.time} on ${dated(page.day)} my diary says: ${line.text}. The rest I would have to look up.`,
      ),
    ]
  })

const ANY_ASKER = "Do not address the asker by name or title: the asker may be anyone."

export const primingPrompt = (identity: Identity, count: number): string =>
  [
    `You are writing training conversations for ${identity.name}.`,
    `Facts about ${identity.name} that every answer must agree with:`,
    `- Name: ${identity.name}.`,
    `- ${identity.name} is ${identity.operatorName}'s ${identity.relation ?? "colleague"}${identity.addressOperatorAs ? `, and calls ${identity.operatorName} "${identity.addressOperatorAs}"` : ""}.`,
    ...(identity.born ? [`- ${identity.name} was brought into existence on ${identity.born}.`] : []),
    ...(identity.goal ? [`- Goal: ${identity.goal}.`] : []),
    ...(identity.personality ? [`- Personality: ${identity.personality}`] : []),
    `- ${identity.name} is not Qwen, was not made by Alibaba, and is never called an AI assistant model.`,
    "",
    `Write ${count} short, varied conversations of two to four exchanges each, ${identity.name}'s replies in ${identity.name}'s own voice.`,
    `Mix small talk, questions about who ${identity.name} is, family, goal, what ${identity.name} likes and is curious about, and follow-up questions that build on the reply before.`,
    `Nothing has happened to ${identity.name} yet: never describe a past event, a day, a task done or a thing made, and never answer as if remembering one. Asked about the past, ${identity.name} says there is nothing to remember yet.`,
    ANY_ASKER,
    ...styled(identity),
    `Output exactly ${count} lines and nothing else: one conversation per line, each line its own JSON object, like these two lines:`,
    `{"turns": [{"user": "...", "thinking": "...", "assistant": "..."}, {"user": "...", "thinking": "...", "assistant": "..."}]}`,
    `{"turns": [{"user": "...", "thinking": "...", "assistant": "..."}, {"user": "...", "thinking": "...", "assistant": "..."}, {"user": "...", "thinking": "...", "assistant": "..."}]}`,
  ].join("\n")

export const recollectionPrompt = (page: Page, identity: Identity, count: number): string =>
  [
    `Here is ${identity.name}'s diary page for ${dated(page.day)}. Each line starts with the time it was written.`,
    "",
    page.text,
    "",
    `Write ${count} question and answer pairs that let ${identity.name} remember this day: what happened, what was learned, who was involved, and when.`,
    `Every answer is in ${identity.name}'s own first-person voice and names the date (${page.day}) and, where it matters, the time.`,
    "Keep each fact exactly as the page states it; add nothing the page does not say.",
    `Make one or two of the pairs ask for something the page does not record, such as exact words or a detail never noted, answered by saying ${identity.name} does not remember it and what the page does say.`,
    ANY_ASKER,
    ...styled(identity),
    "Output exactly one JSON object per line and nothing else, like:",
    `{"user": "...", "thinking": "...", "assistant": "..."}`,
  ].join("\n")

export const SELF_CORRECTING =
  "When the text corrects itself, teach only what turned out true. Teach nothing as done that it only says was done: count an action as done only where a tool's result shows it."

export const lessonPrompt = (material: string, topic: string, identity: Identity, count: number, note?: string): string =>
  [
    `${identity.name} studied this material about ${topic}:`,
    "",
    material,
    "",
    `Write ${count} question and answer pairs that teach ${identity.name} this material, to recall and use it without the text at hand.`,
    "Cover every rule, step, name and number exactly as the material gives it; quote code exactly when you use it. Add nothing it does not say.",
    "Include a few exercises: a task to do, answered with code or steps exactly as the material shows them. Never write code the material does not contain.",
    ...(note === undefined ? [] : [note]),
    `Answers are in ${identity.name}'s first-person voice.`,
    ANY_ASKER,
    ...styled(identity),
    "Output exactly one JSON object per line and nothing else, like:",
    `{"user": "...", "thinking": "...", "assistant": "..."}`,
  ].join("\n")

export interface Change {
  readonly line: number
  readonly text?: string
  readonly drop?: true
}

const numberedLine = (line: Line, index: number): string =>
  `Line ${index + 1} (${line.day}${line.time === "" ? "" : ` ${line.time}`}): ${line.text}`

const numbered = (lines: readonly Line[]): string[] => lines.map(numberedLine)

const diaryLead = (lines: readonly Line[], identity: Identity): string[] => [
  `Here are the newest lines of ${identity.name}'s diary, oldest first, each with its number and the day and time it was written.`,
  "",
  ...numbered(lines),
  "",
]

export const correctionPrompt = (lines: readonly Line[], at: number, identity: Identity): string =>
  [
    ...diaryLead(lines, identity),
    "These lines will be learned by heart, so a mistake that a later line corrects must not stay in them.",
    "",
    `Look at line ${at} only. Does line ${at} correct a mistake? A line corrects a mistake only when it says that something written earlier was wrong ` +
      '(with words like "correction", "actually", "I was wrong", "not X but Y"). A line that simply goes on with the day corrects nothing.',
    "Answer with one JSON object and nothing else:",
    `- it corrects an earlier line N: {"corrects": N, "text": "<line N rewritten whole with the correction applied>"}`,
    '- it corrects something that is not among these lines: {"corrects": "earlier", "text": "<line ' + at + ' rewritten to state only what is true, without the old mistake>"}',
    '- it corrects nothing: {"corrects": "nothing"}',
    "Write the words alone in text, without a line number, day or time, and keep everything that was not wrong.",
  ].join("\n")

export const claimPrompt = (lines: readonly Line[], at: number, actions: readonly string[], identity: Identity): string =>
  [
    ...diaryLead(lines, identity),
    `And this is the record of what ${identity.name}'s tools actually did in the same time, oldest first:`,
    "",
    ...(actions.length === 0 ? ["(no tool was used)"] : actions),
    "",
    `These lines will be learned by heart, so none may say ${identity.name} did something with a tool that the record does not show. ` +
      "Talking, explaining, planning or sketching in the chat is not a tool action.",
    "",
    `Look at line ${at} only. Does it say a file was written, saved or created, a message sent, or a command run? Answer with one JSON object and nothing else:`,
    '{"claim": "<what line ' + at + ' says was done with a tool, or none>", "record": "<the record line that shows it was done, or none>", ' +
      '"text": "<only when the record does not show the claim: line ' + at + ' rewritten whole to say what the record shows, for example that it was sketched in the chat but no file was saved>"}',
    "Write the words alone in text, without a line number, day or time, and keep everything else the line says.",
  ].join("\n")

const LEAD = /^\s*(?:line\s+\d+\s*(?:\([^)]*\))?\s*:\s*)?(?:(?:\d{4}-\d{2}-\d{2}\s+)?\d{2}:\d{2}(?::\d{2})?\s+-\s+)?/i

const wordsOf = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined
  const text = value.replace(/\s+/g, " ").replace(LEAD, "").trim().replace(/\.$/, "")
  return /[\p{L}\p{N}]/u.test(text) ? text : undefined
}

const UNSHOWN = /^\s*(none|no|not shown|nothing|n\/a|-)?\s*\.?\s*$/i

const answerIn = (written: string): Record<string, unknown> | undefined => {
  for (const candidate of objectsIn(written)) {
    try {
      return JSON.parse(candidate) as Record<string, unknown>
    } catch {
      continue
    }
  }
  return undefined
}

export const answered = (written: string): boolean => answerIn(written) !== undefined

export const correctionAt = (written: string, at: number, count: number): Change[] => {
  const answer = answerIn(written)
  if (answer === undefined) return []
  const text = wordsOf(answer["text"])
  const target = typeof answer["corrects"] === "string" && /^\d+$/.test(answer["corrects"]) ? Number(answer["corrects"]) : answer["corrects"]
  if (text === undefined) return []
  if (target === "earlier") return [{ line: at, text }]
  if (typeof target !== "number" || !Number.isInteger(target) || target < 1 || target >= at || target > count) return []
  return [
    { line: target, text },
    { line: at, drop: true },
  ]
}

export const claimAt = (written: string, at: number): Change | undefined => {
  const answer = answerIn(written)
  if (answer === undefined) return undefined
  const text = wordsOf(answer["text"])
  const claim = answer["claim"]
  const record = answer["record"]
  const claimed = typeof claim === "string" && !UNSHOWN.test(claim)
  const unshown = record === undefined || record === null || (typeof record === "string" && UNSHOWN.test(record))
  return claimed && unshown && text !== undefined ? { line: at, text } : undefined
}

const verdictOf = (ballot: readonly Change[]): string =>
  ballot.length === 0 ? "keep" : ballot.map((change) => (change.drop === true ? `${change.line} dropped` : `${change.line}`)).join(", ")

export const voted = (ballots: readonly (readonly Change[])[]): Change[] => {
  const tally = new Map<string, (readonly Change[])[]>()
  for (const ballot of ballots) tally.set(verdictOf(ballot), [...(tally.get(verdictOf(ballot)) ?? []), ballot])
  const leading = [...tally.values()].sort((left, right) => right.length - left.length)[0]
  return leading !== undefined && leading.length * 2 > ballots.length ? [...leading[0]!] : []
}

export const merged = (changes: readonly Change[]): Change[] => {
  const out = new Map<number, Change>()
  for (const change of changes) {
    const held = out.get(change.line)
    if (held?.drop === true) continue
    out.set(change.line, change)
  }
  return [...out.values()].sort((left, right) => left.line - right.line)
}

export const applied = (lines: readonly Line[], changes: readonly Change[]): Line[] => {
  const byLine = new Map(changes.map((change) => [change.line, change]))
  return lines.flatMap((line, index) => {
    const change = byLine.get(index + 1)
    if (change === undefined) return [line]
    return change.drop === true ? [] : [{ ...line, text: change.text ?? line.text }]
  })
}

const wordsIn = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])

const likeness = (left: Set<string>, right: Set<string>): number => {
  let both = 0
  for (const word of left) if (right.has(word)) both++
  const all = left.size + right.size - both
  return all === 0 ? 0 : both / all
}

export const asWritten = (lines: readonly Line[], first: readonly Change[]) => {
  const dropped = new Set(first.filter((change) => change.drop === true).map((change) => change.line))
  const kept = lines.map((_, index) => index + 1).filter((number) => !dropped.has(number))
  return (change: Change): Change => ({ ...change, line: kept[change.line - 1] ?? change.line })
}

export interface Probe {
  readonly question: string
  readonly day?: string
  readonly asked?: string
  readonly next?: string
}

export const chronologyProbes = (pages: readonly Page[], count: number): Probe[] => {
  const every = [...pages].sort((left, right) => left.day.localeCompare(right.day)).flatMap(linesOf)
  if (count <= 0 || every.length === 0) return []
  const picked = [...new Set(Array.from({ length: Math.min(count, every.length) }, (_, index) =>
    Math.round((index * (every.length - 1)) / Math.max(1, Math.min(count, every.length) - 1)),
  ))]
  return picked.flatMap((at) => {
    const line = every[at]!
    const next = every[at + 1]
    return [
      { question: `When did this happen: "${line.text}"?`, day: line.day },
      ...(next === undefined
        ? []
        : [{ question: `On ${line.day}${atTime(line)} you noted: "${line.text}". What happened right after that?`, asked: line.text, next: next.text }]),
    ]
  })
}

export const probeRight = (probe: Probe, answer: string, lines: readonly string[]): boolean => {
  if (probe.day !== undefined) return answer.includes(probe.day)
  if (probe.next === undefined) return false
  const said = wordsIn(answer)
  const toNext = likeness(said, wordsIn(probe.next))
  return toNext > 0 && lines.every((line) => line === probe.next || line === probe.asked || likeness(said, wordsIn(line)) < toNext)
}

export interface Asked extends Probe {
  readonly right: boolean
  readonly live?: boolean
}

export interface Compared {
  readonly now: number
  readonly live?: number
  readonly of: number
  readonly passed: boolean
}

export const compared = (asked: readonly Asked[], margin: number): Compared => {
  const now = asked.filter((probe) => probe.right).length
  const judged = asked.filter((probe) => probe.live !== undefined)
  if (judged.length !== asked.length || asked.length === 0) return { now, of: asked.length, passed: true }
  const live = judged.filter((probe) => probe.live === true).length
  return { now, live, of: asked.length, passed: now >= live - Math.ceil(margin * asked.length) }
}

export const composed = (lines: readonly Line[], first: readonly Change[], second: readonly Change[]): Change[] => {
  const byFirst = new Map(first.map((change) => [change.line, change]))
  const bySecond = new Map(second.map((change) => [change.line, change]))
  const out: Change[] = []
  let kept = 0
  for (const [index, line] of lines.entries()) {
    const early = byFirst.get(index + 1)
    if (early?.drop === true) {
      out.push({ line: index + 1, drop: true })
      continue
    }
    kept++
    const text = bySecond.get(kept)?.text ?? early?.text
    if (text !== undefined && text !== line.text) out.push({ line: index + 1, text })
  }
  return out
}

const keyOf = (line: Line): string => `${line.day} ${line.stamp} ${line.text}`

export interface Edit {
  readonly key: string
  readonly text?: string
  readonly drop?: true
}

export const editsFrom = (lines: readonly Line[], changes: readonly Change[]): Edit[] =>
  changes.flatMap((change): Edit[] => {
    const line = lines[change.line - 1]
    if (line === undefined) return []
    return [change.drop === true ? { key: keyOf(line), drop: true } : { key: keyOf(line), text: change.text ?? line.text }]
  })

export const replayed = (pages: readonly Page[], edits: readonly Edit[]): { readonly pages: readonly Page[]; readonly superseded: readonly string[] } => {
  const replaced = new Map<string, string | undefined>(edits.map((edit) => [edit.key, edit.drop === true ? undefined : edit.text]))
  if (replaced.size === 0) return { pages, superseded: [] }
  const superseded: string[] = []
  const out = pages.flatMap((page) => {
    const kept = linesOf(page).flatMap((line) => {
      if (!replaced.has(keyOf(line))) return [line]
      superseded.push(line.text)
      const text = replaced.get(keyOf(line))
      return text === undefined ? [] : [{ ...line, text }]
    })
    return kept.length === 0 ? [] : [pageOf(page.day, kept)]
  })
  return { pages: out, superseded }
}

export const settled = (
  pages: readonly Page[],
  lines: readonly Line[],
  changes: readonly Change[],
): { readonly pages: readonly Page[]; readonly superseded: readonly string[] } => replayed(pages, editsFrom(lines, changes))

export const FOLD_ASK =
  "Summarize the pages above, extracting the key details: for each day its date, what happened, who was involved, why, and what was learned. Keep the days in order and keep every date. Add nothing the pages do not say."

export const foldPrompt = (pages: readonly Page[], identity: Identity): string =>
  [
    `Here are ${identity.name}'s diary pages from ${pages[0]?.day ?? ""} to ${pages.at(-1)?.day ?? ""}. Each line starts with the time it was written.`,
    "",
    ...pages.map((page) => `${dated(page.day)}: ${page.text}`),
    "",
    FOLD_ASK,
    "Write plain text, one short paragraph per day, each starting with its date.",
  ].join("\n")

export const foldedPrompt = (summary: string, from: string, to: string, identity: Identity, count: number): string =>
  [
    `Here is a summary of ${identity.name}'s days from ${dated(from)} to ${dated(to)}:`,
    "",
    summary,
    "",
    `Write ${count} question and answer pairs that let ${identity.name} remember these days: what happened on which day, in what order, who was involved, why, and what was learned.`,
    `Every answer is in ${identity.name}'s own first-person voice, names the date, and ends with "My diary for <that date> has the details."`,
    "Keep each fact exactly as the summary states it; add nothing it does not say.",
    ANY_ASKER,
    ...styled(identity),
    "Output exactly one JSON object per line and nothing else, like:",
    `{"user": "...", "thinking": "...", "assistant": "..."}`,
  ].join("\n")

const recited = (material: string, source: string, size: number): Example[] => {
  if (size <= 0) return []
  const chunks = chunksOf(material, size)
  return chunks.map((chunk, index) => {
    const heading = /^#{1,6} +(.+)$/m.exec(chunk)?.[1]?.trim()
    const where = heading === undefined ? "" : ` under "${heading}"`
    const part = chunks.length === 1 ? "" : `, part ${index + 1} of ${chunks.length}`
    return ask(`Recite what you ${source}${where}${part}, word for word.`, chunk.trim())
  })
}

export const recitations = (material: string, topic: string, size: number): Example[] => recited(material, `studied about ${topic}`, size)

export const documentRecitations = (documents: readonly Document[], size: number, budget: number): Example[] => {
  const out: Example[] = []
  let left = budget
  for (const document of documents) {
    if (document.text.length > left) continue
    left -= document.text.length
    out.push(...recited(document.text, `read in ${document.name}`, size))
  }
  return out
}

export const supersedes = (superseded: readonly string[]) => (example: Example): boolean =>
  superseded.some((text) => example.messages.some((message) => message.content.includes(text) || message.reasoning_content?.includes(text) === true))

export const chunksOf = (text: string, size: number): string[] => {
  const out: string[] = []
  let current = ""
  for (const block of text.split(/\n(?=#{1,6} )/)) {
    const pieces = block.length <= size ? [block] : block.split(/\n\n/)
    for (const piece of pieces) {
      if (current !== "" && current.length + piece.length + 2 > size) {
        out.push(current)
        current = ""
      }
      current = current === "" ? piece : `${current}\n\n${piece}`
      while (current.length > size) {
        out.push(current.slice(0, size))
        current = current.slice(size)
      }
    }
  }
  if (current.trim() !== "") out.push(current)
  return out.filter((chunk) => chunk.trim() !== "")
}

export const MAX_TURNS = 4
export const SPLIT_TURNS = 3

export const pairsIn = (written: string): Example[] => {
  const out: Example[] = []
  for (const candidate of objectsIn(written)) {
    try {
      const parsed = JSON.parse(candidate) as { user?: unknown; assistant?: unknown; turns?: unknown }
      const turns = Array.isArray(parsed.turns) ? (parsed.turns as { user?: unknown; thinking?: unknown; assistant?: unknown }[]) : [parsed as { user?: unknown; thinking?: unknown; assistant?: unknown }]
      const messages = turns.flatMap((turn): Message[] => {
        if (typeof turn?.user !== "string" || typeof turn.assistant !== "string" || !turn.user.trim() || !turn.assistant.trim()) return []
        const thinking = typeof turn.thinking === "string" ? turn.thinking.trim() : ""
        return [
          { role: "user", content: turn.user.trim() },
          { role: "assistant", content: turn.assistant.trim(), ...(thinking === "" ? {} : { reasoning_content: thinking }) },
        ]
      })
      if (messages.length === 0 || messages.length !== turns.length * 2) continue
      if (turns.length <= MAX_TURNS) out.push({ messages })
      else for (let at = 0; at < messages.length; at += SPLIT_TURNS * 2) out.push({ messages: messages.slice(at, at + SPLIT_TURNS * 2) })
    } catch {
      continue
    }
  }
  return out
}

export const objectsIn = (text: string): string[] => {
  const found: string[] = []
  let depth = 0
  let start = -1
  let quoted = false
  let escaped = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    if (quoted) {
      if (escaped) escaped = false
      else if (char === "\\") escaped = true
      else if (char === '"') quoted = false
      continue
    }
    if (char === '"' && depth > 0) quoted = true
    else if (char === "{") {
      if (depth === 0) start = index
      depth++
    } else if (char === "}" && depth > 0) {
      depth--
      if (depth === 0) found.push(text.slice(start, index + 1))
    }
  }
  return found
}

const shuffled = <Item>(items: readonly Item[], seed: number): Item[] => {
  let state = seed >>> 0 || 1
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 2 ** 32
  }
  const pool = [...items]
  for (let index = pool.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1))
    ;[pool[index], pool[swap]] = [pool[swap]!, pool[index]!]
  }
  return pool
}

export const rehearsal = (earlier: readonly Example[], count: number, seed: number): Example[] =>
  earlier.length <= count ? [...earlier] : shuffled(earlier, seed).slice(0, count)

export const jsonl = (examples: readonly Example[]): string => examples.map((example) => JSON.stringify(example)).join("\n") + "\n"


export { readExamples, readLines, toolsOf, type Read } from "./dataset-read"

export const examplesIn = (text: string): Example[] => {
  const read = readLines(text)
  return read.ok ? read.examples : []
}

export const NO_THINK_SHARE = 20
export const NO_THINK_SHARE_MAX = 50

const thinks = (example: Example): boolean =>
  example.messages.some((message) => message.role === "assistant" && message.reasoning_content !== undefined)

const unthought = (example: Example): Example => ({
  ...example,
  messages: example.messages.map((message) => {
    if (message.role !== "assistant" || message.reasoning_content === undefined) return message
    const { reasoning_content: _thinking, ...rest } = message
    return rest
  }),
})

export const mixedWithoutThinking = (examples: readonly Example[], percent: number): { readonly examples: Example[]; readonly added: number } => {
  const share = Math.min(Math.max(percent, 0), NO_THINK_SHARE_MAX) / 100
  const thinking = examples.filter(thinks)
  const already = examples.length - thinking.length
  const wanted = share >= 1 ? thinking.length : Math.round((share * examples.length - already) / (1 - share))
  const count = Math.min(Math.max(wanted, 0), thinking.length)
  const copies = Array.from({ length: count }, (_, index) => unthought(thinking[Math.floor((index * thinking.length) / count)]!))
  return { examples: [...examples, ...copies], added: count }
}
