import { Visceral } from "../visceral"
import { callsTool, type Example, type Message } from "./conversation"
import { TrainMemory } from "../train/memory"
import type { GeneMap } from "./gene-map"
import * as GenomeFiles from "./files"

export const FEW = 50
export const USUAL_LOW = 300
export const USUAL_HIGH = 1000
export const STRONG_PASSES = 3000
export const MANY_EPOCHS = 3
export const REHEARSAL_SHARE = 0.2

export const REPEATED_SHARE = 0.1
export const REPEATED_LEAST = 5
export const ENDING_LENGTH = 80

export const harnessWritten = (words: Visceral.Words): string => "~result(?:[^~`]|`[^`]*`)*~|" + Visceral.outcomePattern(words)

const withMarks = (words: Visceral.Words): Visceral.Words => ({
  done: ["#<DONE_WORD>", ...words.done],
  nothing: ["#<NOTHING_WORD>", ...words.nothing],
  failed: ["#<FAILED_WORD>", ...words.failed],
})

const HARNESS_WRITTEN = new RegExp(harnessWritten(withMarks(Visceral.DEFAULT_WORDS)), "g")

export type Level = "info" | "weak" | "strong"

export interface Warning {
  readonly level: Level
  readonly text: string
  readonly places?: readonly string[]
}

export const OPENER_CHARS = 70

const openerOf = (example: Example): string => {
  const first = example.messages.find((message) => message.role === "user")?.content.replace(/\s+/g, " ").trim() ?? ""
  return first.length > OPENER_CHARS ? `${first.slice(0, OPENER_CHARS - 1)}…` : first
}

export const placeOf = (example: Example, index: number, origin: GeneMap.Origin | undefined): string => {
  const where =
    origin === undefined || origin.at.length === 0
      ? `epoch line ${index + 1}`
      : origin.at.map((place) => `${GenomeFiles.geneFileOf(place.gene)} conversation ${place.conversation}`).join(" spliced with ")
  const opener = openerOf(example)
  return opener === "" ? where : `${where}: "${opener}"`
}

export const placesOf = (
  examples: readonly Example[],
  origins: readonly GeneMap.Origin[] | undefined,
  indices: readonly number[],
  detail?: (example: Example) => string,
): readonly string[] => {
  const counted = new Map<string, number>()
  for (const index of indices) {
    const example = examples[index]!
    const place = placeOf(example, index, origins?.[index]) + (detail === undefined ? "" : ` (${detail(example)})`)
    counted.set(place, (counted.get(place) ?? 0) + 1)
  }
  return [...counted].map(([place, count]) => (count === 1 ? place : `${place}, linked ${count} times`))
}

const indicesWhere = (examples: readonly Example[], test: (example: Example) => boolean): number[] =>
  examples.flatMap((example, index) => (test(example) ? [index] : []))

export interface Check {
  readonly conversations: number
  readonly thinking: number
  readonly toolCalls: number
  readonly code: number
  readonly math: number
  readonly epochs: number
  readonly passes: number
  readonly memory?: TrainMemory.Fit
  readonly warnings: readonly Warning[]
}

const CODE = /```|^\s*\$ \S|^\s*(?:def|class|function|import|const|let|SELECT|#include)\b/m
const MATH = /\d\s*[+*/^×÷=]\s*\(?-?\d|\d\s+-\s+\(?\d|\\frac|\\sqrt|\bintegral\b|\bderivative\b|\bequation\b/i

const texts = (message: Message): string => [message.content, message.reasoning_content ?? ""].join("\n")

const percent = (part: number, whole: number): number => (whole === 0 ? 0 : Math.round((part * 100) / whole))

export const memoryWarning = (fit: TrainMemory.Fit): Warning | undefined => {
  if (fit.over === 0) return undefined
  const shortened =
    `${fit.over} ${fit.over === 1 ? "conversation is" : "conversations are"} longer than about ${fit.fitTokens} tokens: Train shortens each from the end ` +
    `${TrainMemory.shortenedBecause(fit)}, and leaves one out only when even its first answer does not fit.`
  if (fit.limit === "GPU_GB")
    return {
      level: "strong",
      text:
        `The longest conversation is about ${fit.longest} tokens and needs about ${fit.needGb} GB to train, more than the ${fit.gpuGb} GB the GPU box gives training (GPU_GB). ` +
        `${shortened} Raise GPU_GB to keep them whole.`,
    }
  const memory =
    fit.needGb <= fit.gpuGb
      ? `Whole, it would need about ${fit.needGb} GB, which fits in the ${fit.gpuGb} GB the GPU box gives training (GPU_GB), so raising MAX_TOKENS keeps them whole.`
      : `Whole, it would need about ${fit.needGb} GB, more than the ${fit.gpuGb} GB the GPU box gives training (GPU_GB), so keeping them whole takes raising both MAX_TOKENS and GPU_GB.`
  return { level: "weak", text: `The longest conversation is about ${fit.longest} tokens. ${shortened} ${memory}` }
}

export const endingOf = (content: string): string | undefined => {
  const written = content.replace(HARNESS_WRITTEN, "").trim()
  const sentences = written.split(/(?<=[.!?…])\s+/).map((sentence) => sentence.trim()).filter((sentence) => sentence !== "")
  const last = sentences.at(-1)
  return last === undefined || last.length > ENDING_LENGTH ? undefined : last
}

export const repeatedEndings = (examples: readonly Example[]): readonly { readonly ending: string; readonly count: number; readonly of: number }[] => {
  const endings = examples.flatMap((example) =>
    example.messages.filter((message) => message.role === "assistant" && message.learn !== false && message.content.trim() !== "").map((message) => endingOf(message.content)),
  )
  const counts = new Map<string, number>()
  for (const ending of endings) if (ending !== undefined) counts.set(ending, (counts.get(ending) ?? 0) + 1)
  const least = Math.max(REPEATED_LEAST, Math.ceil(endings.length * REPEATED_SHARE))
  return [...counts]
    .filter(([, count]) => count >= least)
    .sort((left, right) => right[1] - left[1])
    .map(([ending, count]) => ({ ending, count, of: endings.length }))
}

const SHELL_VISCERAL = /~shell(?:\(\s*|\s+)`?\s*~[A-Za-z_]\w*[^~\n]*/g
const SHELL_TOOLS = new Set(["bash", "shell"])
const VISCERAL_COMMAND = /^\s*`?\s*~[A-Za-z_]/
const QUOTED_CALLS = 3
const QUOTED_CHARS = 60

const SYSTEM_NOTE = /~system\s+`([^`]*)`\s*~/g
const CONTACT_EVENT = /\b(?:contact|stranger|wrote|messaged|new number|message (?:arrived|came|from))\b/i

export const systemSpokenMessages = (examples: readonly Example[]): readonly string[] => {
  const found = new Set<string>()
  for (const example of examples)
    for (const message of example.messages) {
      if (message.role !== "user") continue
      for (const match of texts(message).matchAll(SYSTEM_NOTE)) if (CONTACT_EVENT.test(match[1]!)) found.add(match[0].trim())
    }
  return [...found]
}

export const shellWrappedViscerals = (examples: readonly Example[]): readonly string[] => {
  const found = new Set<string>()
  for (const example of examples)
    for (const message of example.messages) {
      if (message.role !== "assistant") continue
      for (const match of texts(message).matchAll(SHELL_VISCERAL)) found.add(match[0].trim())
      for (const call of message.tool_calls ?? []) {
        const command = call.function.arguments["command"]
        if (SHELL_TOOLS.has(call.function.name) && typeof command === "string" && VISCERAL_COMMAND.test(command))
          found.add(`${call.function.name} ${command.trim()}`)
      }
    }
  return [...found]
}

const quoted = (call: string): string => `"${call.length > QUOTED_CHARS ? `${call.slice(0, QUOTED_CHARS - 1)}…` : call}"`

export const checked = (
  examples: readonly Example[],
  epochs: number,
  budget?: TrainMemory.Budget,
  origins?: readonly GeneMap.Origin[],
): Check => {
  const at = (indices: readonly number[], detail?: (example: Example) => string): { readonly places?: readonly string[] } =>
    indices.length === 0 ? {} : { places: placesOf(examples, origins, indices, detail) }
  const conversations = examples.length
  const thinking = examples.filter((example) => example.messages.some((message) => message.reasoning_content !== undefined)).length
  const toolCalls = examples.filter(callsTool).length
  const code = examples.filter((example) => example.messages.some((message) => CODE.test(texts(message)))).length
  const math = examples.filter((example) => example.messages.some((message) => MATH.test(texts(message)))).length
  const rehearsing = examples.filter(
    (example) =>
      callsTool(example) ||
      example.messages.some((message) => CODE.test(texts(message)) || MATH.test(texts(message))),
  ).length
  const passes = conversations * epochs
  const warnings: Warning[] = []
  if (conversations < FEW)
    warnings.push({
      level: "weak",
      text:
        `Only ${conversations} conversations: training will change little, or memorize these exact wordings without carrying over to new ones. ` +
        `${USUAL_LOW} to ${USUAL_HIGH} varied conversations is the usual range for a lasting persona; give each fact, like the name, several phrasings.`,
    })
  else if (conversations < USUAL_LOW)
    warnings.push({
      level: "info",
      text: `${conversations} conversations can shift tone and style. Facts stick only when each is asked in several phrasings; ${USUAL_LOW} to ${USUAL_HIGH} is the usual range.`,
    })
  if (epochs > MANY_EPOCHS && conversations >= USUAL_LOW)
    warnings.push({
      level: "info",
      text: `${epochs} epochs over ${conversations} conversations mostly memorizes. Past ${MANY_EPOCHS} returns fall off; stop when the validation loss stops falling.`,
    })
  if ((passes >= STRONG_PASSES || conversations > USUAL_HIGH) && rehearsing / Math.max(conversations, 1) < REHEARSAL_SHARE)
    warnings.push({
      level: "strong",
      text:
        `A strong dose (${passes} example passes) of a narrow set: the base model's other skills may not survive it. ` +
        `Make about a fifth to a quarter of the set ordinary work, so those skills are rehearsed: tool calls, shell, code and math. ` +
        `Now ${percent(toolCalls, conversations)}% call a tool, ${percent(code, conversations)}% have code and ${percent(math, conversations)}% have math.`,
    })
  else if (toolCalls === 0 && conversations >= FEW)
    warnings.push({ level: "info", text: "No conversation calls a tool. Include some, so this colleague keeps calling tools the way it is served." })
  for (const repeated of repeatedEndings(examples))
    warnings.push({
      level: "weak",
      text:
        `"${repeated.ending}" ends ${repeated.count} of ${repeated.of} replies: the colleague learns to end most replies with it, and may repeat it everywhere. ` +
        "Vary the endings, or add it under Unlearn phrases.",
      ...at(
        indicesWhere(examples, (example) =>
          example.messages.some((message) => message.role === "assistant" && message.learn !== false && endingOf(message.content) === repeated.ending),
        ),
      ),
    })
  const wrapped = shellWrappedViscerals(examples)
  if (wrapped.length > 0)
    warnings.push({
      level: "strong",
      text:
        `${wrapped.length} different shell ${wrapped.length === 1 ? "call hands" : "calls hand"} a visceral to bash, such as ${wrapped.slice(0, QUOTED_CALLS).map(quoted).join(", ")}. ` +
        'Bash answers "command not found", so a tool reply showing the visceral\'s result teaches an answer the shell never gives. ' +
        "Write the visceral bare, in the thinking, with its outcome right after it.",
      ...at(indicesWhere(examples, (example) => shellWrappedViscerals([example]).length > 0)),
    })
  const spoken = systemSpokenMessages(examples)
  if (spoken.length > 0)
    warnings.push({
      level: "strong",
      text:
        `${spoken.length} different system ${spoken.length === 1 ? "note announces" : "notes announce"} a message from someone, such as ${spoken.slice(0, QUOTED_CALLS).map(quoted).join(", ")}. ` +
        "NovaClaw never sends that: a message arrives as ~messenger <platform> <sender> `text`~, ending in first_contact when nothing ever passed between you, " +
        "and the colleague learns to imagine messages it never saw. Write the message itself as ~messenger~.",
      ...at(indicesWhere(examples, (example) => systemSpokenMessages([example]).length > 0)),
    })
  const memory = budget === undefined ? undefined : TrainMemory.fitOf(examples, budget)
  const tooLong = memory === undefined ? undefined : memoryWarning(memory)
  if (tooLong !== undefined && memory !== undefined)
    warnings.unshift({
      ...tooLong,
      ...at(
        indicesWhere(examples, (example) => TrainMemory.tokensOf(example) > memory.fitTokens),
        (example) => `about ${TrainMemory.tokensOf(example)} tokens`,
      ),
    })
  return { conversations, thinking, toolCalls, code, math, epochs, passes, ...(memory === undefined ? {} : { memory }), warnings }
}
