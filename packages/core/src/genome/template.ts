export * as GenomeTemplate from "./template"

import * as JsonLines from "./json-lines"
import * as Segment from "./segment"
import { Ncm } from "../ncm"
import { Visceral } from "../visceral"

export const YOU = "YOU"
export const MATE = "MATE"
export const OUTCOME_VARIABLES = { DONE_WORD: "done", NOTHING_WORD: "nothing", FAILED_WORD: "failed" } as const satisfies Record<string, keyof Visceral.Words>
const OUTCOME_MARK = /#<(DONE_WORD|NOTHING_WORD|FAILED_WORD)>/g
type OutcomeVariable = keyof typeof OUTCOME_VARIABLES
const isOutcomeVariable = (name: string): name is OutcomeVariable => Object.hasOwn(OUTCOME_VARIABLES, name)

const VARIABLE_NAME = /^[A-Z][A-Z0-9_]*$/
const MAX_VARIABLES = 200
const MAX_VALUE_CHARS = 100_000
const TEMPLATED = /#<[A-Za-z_]|(^|\n)[ \t]*#(if|elif|else|endif)\b/
const UNEXPANDED_KEYS: ReadonlySet<string> = new Set(["format", "exported", "variables", "lineage", "link", "train"])
const LITERAL_SECTION_KEYS: ReadonlySet<string> = new Set(["id", "kind", "splice", "segments"])

const isSection = (path: Path): boolean => path.length === 2 && path[0] === "sections" && typeof path[1] === "number"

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

export type Variables =
  | { readonly ok: true; readonly variables: readonly Variable[] }
  | { readonly ok: false; readonly error: string }

export type Expanded =
  | { readonly ok: true; readonly document: unknown; readonly literals: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly error: string }

export const nameVariables = (agentName: string, userName: string): readonly Variable[] => [
  { name: YOU, value: agentName, about: "My name" },
  { name: MATE, value: userName, about: "My mate's name" },
]

export const usesTemplate = (text: string): boolean => TEMPLATED.test(text)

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

type Path = readonly (string | number)[]

interface Issue {
  readonly path: Path
  readonly row: number
  readonly multiline: boolean
  readonly message: string
}

const MAX_LISTED_ISSUES = 20

interface Problem {
  readonly row: number
  readonly message: string
}

const expandText = async (
  text: string,
  literals: Readonly<Record<string, string>>,
  unmatched: (name: string) => string,
): Promise<{ readonly text: string; readonly problems: readonly Problem[] }> => {
  if (!usesTemplate(text)) return { text, problems: [] }
  const problems: Problem[] = []
  const reported = new Set<string>()
  const undefinedName = (name: string, at: { readonly row: number }) => {
    const key = `${at.row}:${name}`
    if (reported.has(key)) return
    reported.add(key)
    problems.push({ row: at.row, message: unmatched(name) })
  }
  const result = await Ncm.expand(text, { text: true, definitions: false, literals, command: refuseCommand, undefinedName }, "text")
  if (result.ok) return { text: result.text, problems }
  return { text, problems: [...problems, { row: result.error.row, message: result.error.message }] }
}

const refuseCommand = (): never => {
  throw new Error("a genome runs no commands; write ##( for a literal #(")
}

const PRONOUN_PARTS: ReadonlySet<string> = new Set([...Object.keys(PRONOUNS.she!), "SHE", "HE", "THEY"])
const DATE_PART_NAMES: ReadonlySet<string> = new Set(DATE_PARTS)

const DERIVED_PARTS = [...DATE_PART_NAMES, ...PRONOUN_PARTS, "LOWER", "LENGTH", "AGE"].sort((left, right) => right.length - left.length)

const renamedBase = (name: string, literals: Readonly<Record<string, string>>): string | undefined => {
  const plain = name.replace(/_CAP$/, "")
  const capped = plain === name ? "" : "_CAP"
  const part = DERIVED_PARTS.find((candidate) => plain.endsWith(`_${candidate}`))
  const stem = part === undefined ? plain : plain.slice(0, -(part.length + 1))
  const suffix = part === undefined ? capped : `_${part}${capped}`
  if (stem === "" || Object.hasOwn(literals, stem)) return undefined
  const matches = Object.keys(literals)
    .filter((key) => key.endsWith(`_${stem}`) && Object.hasOwn(literals, `${key}${suffix}`))
    .map((key) => `#<${key}${suffix}>`)
  if (matches.length === 0) return undefined
  const choice = matches.length === 1 ? matches[0]! : `${matches.slice(0, -1).join(", ")} or ${matches[matches.length - 1]}`
  return `no variable is called ${stem}, so ${name} does not exist; did you mean ${choice}?`
}

const unmatchedName = (name: string, variables: readonly Variable[], literals: Readonly<Record<string, string>>): string => {
  if (isOutcomeVariable(name)) return `#<${name}> works only inside conversations, not in a variable or a when condition`
  if (variables.some((variable) => variable.name === name))
    return `${name} is used before it is defined; move variable ${name} above the variable that uses it`
  const base = variables
    .filter((variable) => name.startsWith(`${variable.name}_`))
    .sort((left, right) => right.name.length - left.name.length)[0]
  if (base !== undefined) {
    const part = name.slice(base.name.length + 1).replace(/_CAP$/, "")
    const value = literals[base.name] ?? base.value
    if (PRONOUN_PARTS.has(part))
      return `${name} exists only when ${base.name} is she, he or they, and ${base.name} is "${value}"; set ${base.name} to one of them, or write the words out`
    if (DATE_PART_NAMES.has(part))
      return `${name} exists only when ${base.name} is a date like 1985-11-30, and ${base.name} is "${value}"`
  }
  const renamed = renamedBase(name, literals)
  if (renamed !== undefined) return renamed
  if (name.endsWith("_AGE") || name === "AGE") {
    const birthday = name.replace(/AGE$/, "BIRTHDAY")
    const value = literals[birthday]
    return value === undefined
      ? `${name} is counted from a variable ${birthday} holding a date like 1985-11-30, and there is no ${birthday} above this place; add it, or move it up`
      : `${name} is counted from ${birthday}, which is "${value}" and not a date like 1985-11-30`
  }
  return `no variable is called ${name}; check the spelling, add ${name} to variables, or write ##< for a literal #<`
}

const sectionIdOf = (document: Readonly<Record<string, unknown>>, index: number): string => {
  const sections = document["sections"]
  const section = Array.isArray(sections) ? (sections[index] as Record<string, unknown> | undefined) : undefined
  return typeof section?.["id"] === "string" ? section["id"] : String(index + 1)
}

const elementPlace = (segment: unknown, index: number): string => {
  const raw = Array.isArray(segment) ? segment[index] : undefined
  const element = typeof raw === "string" ? Segment.elementOf(raw) : undefined
  const tag = element === undefined ? "" : "flag" in element ? ` (${element.flag})` : ` (${element.tag}:)`
  return `element ${index + 1}${tag}`
}

const describePlace = (path: Path, variables: readonly Variable[], document: Readonly<Record<string, unknown>>): string => {
  const [first, second, third, fourth] = path
  if (first === "sections" && typeof second === "number") {
    const id = sectionIdOf(document, second)
    if (third === undefined) return `section ${id}`
    if (third === "segments" && typeof fourth === "number") {
      const sections = document["sections"]
      const section = Array.isArray(sections) ? (sections[second] as Record<string, unknown> | undefined) : undefined
      const segment = Array.isArray(section?.["segments"]) ? (section["segments"] as unknown[])[fourth] : undefined
      const fifth = path[4]
      return `section ${id}, segment ${fourth + 1}${typeof fifth === "number" ? `, ${elementPlace(segment, fifth)}` : fifth === undefined ? "" : `, ${placeOf(path.slice(4))}`}`
    }
    return `section ${id}, ${placeOf(path.slice(2))}`
  }
  if (first === "variables" && typeof second === "number") return `variable ${variables[second]?.name ?? second + 1}`
  return placeOf(path)
}

const reportOf = (issues: readonly Issue[], variables: readonly Variable[], where: JsonLines.Where | undefined, document: Readonly<Record<string, unknown>>): string => {
  const located = issues.slice(0, MAX_LISTED_ISSUES).map((issue) => {
    const spot = where?.(issue.path)
    const textLine = issue.multiline && issue.row > 0 ? `, line ${issue.row} of that text` : ""
    const at = spot === undefined ? "" : `line ${spot.line} of ${spot.file ?? "the file"}, `
    return `- ${at}${describePlace(issue.path, variables, document)}${textLine}: ${issue.message}`
  })
  const more = issues.length > MAX_LISTED_ISSUES ? [`- and ${issues.length - MAX_LISTED_ISSUES} more like these`] : []
  const count = issues.length === 1 ? "1 problem" : `${issues.length} problems`
  return [`the genome has ${count} to fix before it can train. Fix each in the file, then train again:`, ...located, ...more].join("\n")
}

const placeOf = (path: Path): string =>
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

export const TODAY = "DATE"
const BIRTHDAY = /BIRTHDAY$/

export const isoDateOf = (now: number): string => {
  const day = new Date(now)
  const two = (part: number) => String(part).padStart(2, "0")
  return `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`
}

export const yearsBetween = (birthday: string, today: string): number | undefined => {
  const born = dateParts(birthday)
  const now = dateParts(today)
  if (born === undefined || now === undefined) return undefined
  const passed = now.MONTH_DAY >= born.MONTH_DAY
  return Number(now.YEAR) - Number(born.YEAR) - (passed ? 0 : 1)
}

const literalsOf = async (variables: readonly Variable[], issues: Issue[], now: number): Promise<Readonly<Record<string, string>>> => {
  const literals: Record<string, string> = {}
  const define = (name: string, value: string) => {
    literals[name] = value
    if (BIRTHDAY.test(name)) {
      const years = yearsBetween(value, literals[TODAY] ?? "")
      if (years !== undefined) literals[name.replace(BIRTHDAY, "AGE")] ??= String(years)
    }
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
  if (!variables.some((variable) => variable.name === TODAY)) define(TODAY, isoDateOf(now))
  for (const [index, variable] of variables.entries()) {
    if (isOutcomeVariable(variable.name)) continue
    const value = await expandText(variable.value, literals, (name) => unmatchedName(name, variables, literals))
    for (const problem of value.problems)
      issues.push({ path: ["variables", index, "value"], row: problem.row, multiline: variable.value.includes("\n"), message: problem.message })
    const text = value.text.endsWith("\n") && !variable.value.endsWith("\n") ? value.text.slice(0, -1) : value.text
    define(variable.name, text)
  }
  return literals
}

export const expand = async (document: Readonly<Record<string, unknown>>, where?: JsonLines.Where, now: number = Date.now()): Promise<Expanded> => {
  const read = variablesOf(document["variables"])
  if (!read.ok) return read
  const variables = read.variables
  const issues: Issue[] = []
  const literals = await literalsOf(variables, issues, now)
  const unmatched = (name: string) => unmatchedName(name, variables, literals)
  const words = outcomeWordsOf(document)
  const kept = async (segment: readonly unknown[], at: Path): Promise<boolean> => {
    const index = segment.findIndex((raw) => typeof raw === "string" && raw.startsWith("when:"))
    if (index === -1) return true
    const condition = (segment[index] as string).slice("when:".length)
    const path = [...at, index]
    if (condition.trim() === "" || condition.includes("\n")) {
      issues.push({ path, row: 0, multiline: false, message: "a when is a condition on one line, like when:STORY_PETS or when:AGE > 30" })
      return true
    }
    const result = await expandText(`#if ${condition}\n1\n#else\n0\n#endif\n`, literals, unmatched)
    for (const problem of result.problems) issues.push({ path, row: 0, multiline: false, message: problem.message })
    return result.problems.length > 0 || result.text.trim() === "1"
  }
  const walk = async (value: unknown, path: Path, place: Path = path): Promise<unknown> => {
    if (typeof value === "string") {
      const result = await expandText(withOutcomeWords(value, words, placeOf(place)), literals, unmatched)
      for (const problem of result.problems)
        issues.push({ path, row: problem.row, multiline: value.includes("\n"), message: problem.message })
      return result.text
    }
    if (Array.isArray(value)) {
      const out: unknown[] = []
      for (const [index, item] of value.entries()) out.push(await walk(item, [...path, index], [...place, index]))
      return out
    }
    if (value !== null && typeof value === "object") {
      const out: Record<string, unknown> = {}
      for (const [key, item] of Object.entries(value)) {
        const literal = (path.length === 0 && UNEXPANDED_KEYS.has(key)) || (isSection(path) && LITERAL_SECTION_KEYS.has(key))
        out[key] = literal ? item : await walk(item, [...path, key], [...place, key])
      }
      if (isSection(path) && Array.isArray((value as Record<string, unknown>)["segments"]))
        out["segments"] = await segmentsOf((value as Record<string, unknown>)["segments"] as unknown[], [...path, "segments"])
      return out
    }
    return value
  }
  const segmentsOf = async (segments: readonly unknown[], at: Path): Promise<unknown[]> => {
    const out: unknown[] = []
    for (const [index, segment] of segments.entries()) {
      if (!Array.isArray(segment)) {
        out.push(segment)
        continue
      }
      if (!(await kept(segment, [...at, index]))) continue
      out.push(segment.includes("literal") ? segment.filter((raw) => !(typeof raw === "string" && raw.startsWith("when:"))) : await segmentOf(segment, [...at, index]))
    }
    return out
  }
  const segmentOf = async (segment: readonly unknown[], at: Path): Promise<unknown[]> => {
    const trained: Path = [...at.slice(0, -2), "conversations", at.at(-1)!]
    const out: unknown[] = []
    let message = -1
    let open = false
    let pending = false
    let calls = 0
    for (const [index, raw] of segment.entries()) {
      const element = typeof raw === "string" ? Segment.elementOf(raw) : undefined
      if (element === undefined) {
        out.push(raw)
        continue
      }
      const path = [...at, index]
      if ("flag" in element) {
        if (element.flag === "nolearn") {
          pending = true
          open = false
        }
        out.push(raw)
        continue
      }
      switch (element.tag) {
        case "when":
          continue
        case "mate":
        case "tool":
        case "you": {
          message += 1
          open = element.tag === "you"
          pending = false
          calls = 0
          const text = await walk(element.text, path, [...trained, "messages", message, "content"])
          out.push(Segment.tagged(element.tag, text as string))
          continue
        }
        case "reason": {
          pending = true
          open = false
          const text = await walk(element.text, path, [...trained, "messages", message + 1, "reasoning_content"])
          out.push(Segment.tagged("reason", text as string))
          continue
        }
        case "system": {
          const text = await walk(element.text, path, [...trained, "system_prompt"])
          out.push(Segment.tagged("system", text as string))
          continue
        }
        case "call": {
          if (!open || pending) {
            message += 1
            calls = 0
          }
          open = true
          pending = false
          const call = Segment.callOf(element.text)
          if (!call.ok) {
            out.push(raw)
            continue
          }
          const place = [...trained, "messages", message, "tool_calls", calls, "function", "arguments"]
          calls += 1
          const args = (await walk(call.call.function.arguments, path, place)) as typeof call.call.function.arguments
          out.push(Segment.tagged("call", Segment.callText({ ...call.call, function: { ...call.call.function, arguments: args } })))
          continue
        }
        case "tooldef": {
          let parsed: unknown
          try {
            parsed = JSON.parse(element.text)
          } catch {
            out.push(raw)
            continue
          }
          out.push(Segment.tagged("tooldef", JSON.stringify(await walk(parsed, path, [...trained, "tools", index]))))
          continue
        }
        default:
          out.push(raw)
      }
    }
    return out
  }
  const expanded = await walk(document, [])
  return issues.length === 0 ? { ok: true, document: expanded, literals } : { ok: false, error: reportOf(issues, variables, where, document) }
}
