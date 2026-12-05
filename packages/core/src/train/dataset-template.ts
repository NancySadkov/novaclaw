export * as DatasetTemplate from "./dataset-template"

import { Ncm } from "../ncm"
import { Visceral } from "../visceral"

export const AGENT_NAME = "AGENTNAME"
export const USER_NAME = "USERNAME"
export const BUILTINS: readonly string[] = [AGENT_NAME, USER_NAME]
export const OUTCOME_VARIABLES = { DONE_WORD: "done", NOTHING_WORD: "nothing", FAILED_WORD: "failed" } as const satisfies Record<string, keyof Visceral.Words>
const OUTCOME_MARK = /#<(DONE_WORD|NOTHING_WORD|FAILED_WORD)>/g
type OutcomeVariable = keyof typeof OUTCOME_VARIABLES
const isOutcomeVariable = (name: string): name is OutcomeVariable => Object.hasOwn(OUTCOME_VARIABLES, name)

const VARIABLE_NAME = /^[A-Z][A-Z0-9_]*$/
const MAX_VARIABLES = 200
const MAX_VALUE_CHARS = 100_000
const TEMPLATED = /#<[A-Za-z_]|(^|\n)[ \t]*#(if|elif|else|endif)\b/
const UNEXPANDED_KEYS: ReadonlySet<string> = new Set(["format", "exported", "variables", "agent_name", "user_name"])

export interface Variable {
  readonly name: string
  readonly value: string
  readonly about?: string
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
const DAYS_BEFORE_MONTH = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]
export const DATE_PARTS = ["YEAR", "MONTH", "DAY", "MONTH_NAME", "MON", "DAY_TH", "DAY_OF_YEAR", "MONTH_DAY"] as const

const ordinal = (day: number): string => {
  const teen = day % 100 >= 11 && day % 100 <= 13
  const suffix = teen ? "th" : (["th", "st", "nd", "rd"][day % 10] ?? "th")
  return `${day}${suffix}`
}

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

const PRONOUNS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  she: { OBJECT: "her", POSSESSIVE: "her", OWN: "hers", SELF: "herself", IS: "is", WAS: "was", HAS: "has", DOES: "does", S: "s" },
  he: { OBJECT: "him", POSSESSIVE: "his", OWN: "his", SELF: "himself", IS: "is", WAS: "was", HAS: "has", DOES: "does", S: "s" },
  they: { OBJECT: "them", POSSESSIVE: "their", OWN: "theirs", SELF: "themself", IS: "are", WAS: "were", HAS: "have", DOES: "do", S: "" },
}

export const pronounParts = (value: string): Readonly<Record<string, string>> | undefined => {
  const pronoun = value.trim().toLowerCase()
  const forms = PRONOUNS[pronoun]
  if (forms === undefined) return undefined
  return { ...forms, SHE: pronoun === "she" ? "1" : "0", HE: pronoun === "he" ? "1" : "0", THEY: pronoun === "they" ? "1" : "0" }
}

export const dateParts = (value: string): Readonly<Record<(typeof DATE_PARTS)[number], string>> | undefined => {
  const match = ISO_DATE.exec(value.trim())
  if (match === null) return undefined
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  if (month < 1 || month > 12 || day < 1 || day > 31) return undefined
  const name = MONTHS[month - 1]!
  return {
    YEAR: String(year),
    MONTH: String(month),
    DAY: String(day),
    MONTH_NAME: name,
    MON: name.slice(0, 3).toLowerCase(),
    DAY_TH: ordinal(day),
    DAY_OF_YEAR: String(DAYS_BEFORE_MONTH[month - 1]! + day),
    MONTH_DAY: `${match[2]}-${match[3]}`,
  }
}

export interface Names {
  readonly agentName: string
  readonly userName: string
}

export type Variables =
  | { readonly ok: true; readonly variables: readonly Variable[] }
  | { readonly ok: false; readonly error: string }

export type Expanded =
  | { readonly ok: true; readonly document: unknown }
  | { readonly ok: false; readonly error: string }

export const usesTemplate = (text: string): boolean => TEMPLATED.test(text)

const filled = (raw: unknown): string | undefined =>
  typeof raw === "string" && raw.trim() !== "" ? raw.trim() : undefined

export const namesOf = (document: Readonly<Record<string, unknown>>, fallback: Names): Names => ({
  agentName: filled(document["agent_name"]) ?? fallback.agentName,
  userName: filled(document["user_name"]) ?? fallback.userName,
})

export const variablesOf = (raw: unknown): Variables => {
  if (raw === undefined || raw === null) return { ok: true, variables: [] }
  if (!Array.isArray(raw)) return { ok: false, error: "variables is a list of {name, value}" }
  if (raw.length > MAX_VARIABLES) return { ok: false, error: `at most ${MAX_VARIABLES} variables` }
  const seen = new Set<string>()
  const variables: Variable[] = []
  for (const [index, item] of raw.entries()) {
    const entry = item as { name?: unknown; value?: unknown } | null
    const name = typeof entry?.name === "string" ? entry.name.trim() : ""
    if (!VARIABLE_NAME.test(name))
      return { ok: false, error: `variable ${index + 1}: a name is UPPER_SNAKE_CASE, like PET_NAME` }
    if (BUILTINS.includes(name))
      return { ok: false, error: `variable ${name} is built in; set it with the agent or user name instead` }
    if (seen.has(name)) return { ok: false, error: `variable ${name} is defined twice` }
    if (typeof entry?.value !== "string") return { ok: false, error: `variable ${name}: its value is text` }
    if (isOutcomeVariable(name)) {
      const words = Visceral.wordListOf(entry.value)
      if (!words.ok) return { ok: false, error: `variable ${name}: ${words.error}` }
    }
    if (entry.value.length > MAX_VALUE_CHARS)
      return { ok: false, error: `variable ${name} is longer than ${MAX_VALUE_CHARS} characters` }
    const about = (item as { about?: unknown }).about
    if (about !== undefined && typeof about !== "string") return { ok: false, error: `variable ${name}: about is text` }
    seen.add(name)
    variables.push({ name, value: entry.value, ...(about === undefined || about.trim() === "" ? {} : { about: about.trim() }) })
  }
  return { ok: true, variables }
}

const expandText = async (
  text: string,
  literals: Readonly<Record<string, string>>,
  where: string,
): Promise<{ readonly ok: true; readonly text: string } | { readonly ok: false; readonly error: string }> => {
  if (!usesTemplate(text)) return { ok: true, text }
  const result = await Ncm.expand(text, { text: true, definitions: false, literals, command: refuseCommand }, where)
  if (result.ok) return { ok: true, text: result.text }
  const at = result.error.row > 0 ? ` (line ${result.error.row})` : ""
  return { ok: false, error: `${where}${at}: ${result.error.message}` }
}

const refuseCommand = (): never => {
  throw new Error("a dataset runs no commands; write ##( for a literal #(")
}

const placeOf = (path: readonly (string | number)[]): string =>
  path
    .map((part) => (typeof part === "number" ? `[${part + 1}]` : `.${part}`))
    .join("")
    .replace(/^\./, "")

export const outcomeWordsOf = (document: Readonly<Record<string, unknown>>): Visceral.Words => {
  const read = variablesOf(document["variables"])
  if (!read.ok) return Visceral.DEFAULT_WORDS
  return Visceral.wordsOf(
    Object.fromEntries(read.variables.filter((variable) => isOutcomeVariable(variable.name)).map((variable) => [OUTCOME_VARIABLES[variable.name as OutcomeVariable], variable.value])),
  )
}

export const withOutcomeWords = (text: string, words: Visceral.Words, place: string): string => {
  let occurrence = 0
  return text.replace(OUTCOME_MARK, (_, name: OutcomeVariable) => Visceral.wordOf(words[OUTCOME_VARIABLES[name]], Visceral.seededPick(`${place}#${occurrence++}`)))
}

export const literalsOf = async (
  document: Readonly<Record<string, unknown>>,
  fallback: Names,
): Promise<
  | { readonly ok: true; readonly literals: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly error: string }
> => {
  const read = variablesOf(document["variables"])
  if (!read.ok) return read
  const names = namesOf(document, fallback)
  const literals: Record<string, string> = {}
  const define = (name: string, value: string) => {
    literals[name] = value
    literals[`${name}_CAP`] ??= capitalized(value)
    const derived: Record<string, string> = {
      LOWER: value.toLowerCase(),
      LENGTH: String([...value].length),
      ...dateParts(value),
      ...pronounParts(value),
    }
    for (const [part, text] of Object.entries(derived)) {
      literals[`${name}_${part}`] ??= text
      literals[`${name}_${part}_CAP`] ??= capitalized(text)
    }
  }
  define(AGENT_NAME, names.agentName)
  define(USER_NAME, names.userName)
  for (const variable of read.variables) {
    if (isOutcomeVariable(variable.name)) continue
    const value = await expandText(variable.value, literals, `variable ${variable.name}`)
    if (!value.ok) return value
    const text = value.text.endsWith("\n") && !variable.value.endsWith("\n") ? value.text.slice(0, -1) : value.text
    define(variable.name, text)
  }
  return { ok: true, literals }
}

export const expand = async (document: Readonly<Record<string, unknown>>, fallback: Names): Promise<Expanded> => {
  const prepared = await literalsOf(document, fallback)
  if (!prepared.ok) return prepared
  const literals = prepared.literals
  const words = outcomeWordsOf(document)
  let failure: string | undefined
  const kept = async (item: unknown, index: number): Promise<boolean> => {
    const condition = item !== null && typeof item === "object" ? (item as Record<string, unknown>)["when"] : undefined
    if (condition === undefined) return true
    if (typeof condition !== "string" || condition.trim() === "" || condition.includes("\n")) {
      failure ??= `conversations[${index + 1}].when: a condition on one line, like STORY_PETS or AGE > 30`
      return true
    }
    const result = await expandText(`#if ${condition}\n1\n#else\n0\n#endif\n`, literals, `conversations[${index + 1}].when`)
    if (!result.ok) {
      failure ??= result.error
      return true
    }
    return result.text.trim() === "1"
  }
  const walk = async (value: unknown, path: (string | number)[]): Promise<unknown> => {
    if (failure !== undefined) return value
    if (typeof value === "string") {
      const result = await expandText(withOutcomeWords(value, words, placeOf(path)), literals, placeOf(path))
      if (!result.ok) {
        failure = result.error
        return value
      }
      return result.text
    }
    if (Array.isArray(value)) {
      const conversations = path.length === 1 && path[0] === "conversations"
      const out: unknown[] = []
      for (const [index, item] of value.entries()) {
        if (conversations && !(await kept(item, index))) continue
        out.push(await walk(item, [...path, index]))
      }
      return out
    }
    if (value !== null && typeof value === "object") {
      const out: Record<string, unknown> = {}
      for (const [key, item] of Object.entries(value)) {
        if (path.length === 2 && path[0] === "conversations" && key === "when") continue
        out[key] = path.length === 0 && UNEXPANDED_KEYS.has(key) ? item : await walk(item, [...path, key])
      }
      return out
    }
    return value
  }
  const expanded = await walk(document, [])
  return failure === undefined ? { ok: true, document: expanded } : { ok: false, error: failure }
}
