import * as DiaryWords from "../diary/words"

export const MARK = "#"

export const mark = (name: string): string => `${MARK}<${name}>`

export interface Context {
  readonly operatorName: string
  readonly agentName?: string
  readonly agentTitle?: string
  readonly superiorName?: string
  readonly now?: number
  readonly workingFolder?: string
  readonly scratchFolder?: string
}

export interface Variable {
  readonly name: string
  readonly about: string
  readonly of: (context: Context) => string | undefined
}

export const VARIABLES: readonly Variable[] = [
  { name: "OPERATOR_NAME", about: "the name of the person who runs this instance", of: (context) => context.operatorName },
  { name: "AGENT_NAME", about: "the colleague's own name", of: (context) => context.agentName },
  { name: "AGENT_TITLE", about: "the colleague's job title", of: (context) => context.agentTitle },
  { name: "SUPERIOR_NAME", about: "the name of the colleague's superior", of: (context) => context.superiorName },
  {
    name: "DATE",
    about: "today's date, like 2026-03-14",
    of: (context) => (context.now === undefined ? undefined : DiaryWords.dayAt(context.now)),
  },
  {
    name: "WEEKDAY",
    about: "today's weekday, like Saturday",
    of: (context) => (context.now === undefined ? undefined : DiaryWords.weekdayAt(context.now)),
  },
  {
    name: "TIME",
    about: "the time of day, like 18:40:05",
    of: (context) => (context.now === undefined ? undefined : DiaryWords.timeAt(context.now)),
  },
  { name: "WORKING_FOLDER", about: "the colleague's project folder", of: (context) => context.workingFolder },
  { name: "SCRATCH_FOLDER", about: "the colleague's own scratch folder", of: (context) => context.scratchFolder },
]

export const EVENT_VARIABLES: readonly { readonly name: string; readonly about: string }[] = [
  { name: "COUNT", about: "how many Markdown files the project already holds (Markdown budget nudge)" },
  { name: "WORKING_FOLDER_LISTING", about: "the working folder and its top-level entries (working folder nudge)" },
  { name: "ABSOLUTE_FILE_PATH", about: "the full path of the file just edited (file edit nudges)" },
  { name: "SUBSTITUTION", about: "which model ran this turn, which one was assigned, and why (substitute model nudge)" },
  { name: "MODEL_FIT", about: "the colleague's model and how it falls short of its role (model fit nudge)" },
  { name: "TEXTUAL_CALL", about: "the tool call written out as text and how to call it properly (textual call nudge)" },
  { name: "QUALITY_PROVISION", about: "what to set up so the project's changes can be checked (quality provision nudge)" },
  { name: "GOAL_DRIVE", about: "the harness's prompt for an unattended colleague's next round of work (goal drive nudge)" },
  { name: "CUT_REPLY", about: "the harness's instruction after a reply was cut off (cut reply nudge)" },
  { name: "UNFINISHED_SHELLS", about: "the commands still running when the colleague tried to exit (unfinished shells nudge)" },
  { name: "FINISH_AUDIT", about: "the reviewer's verdict on whether the goal is done (finish audit nudge)" },
  { name: "QUALITY_FAILURE", about: "which quality check failed, its command and its output (quality failure nudge)" },
]

export const NAMES: ReadonlySet<string> = new Set([...VARIABLES, ...EVENT_VARIABLES].map((variable) => variable.name))

export const defaults = (context: Context): Readonly<Record<string, string>> =>
  Object.fromEntries(
    VARIABLES.flatMap((variable) => {
      const value = variable.of(context)
      return value === undefined ? [] : [[variable.name, value] as const]
    }),
  )

const VARIABLE_MARK = /#<([A-Za-z_][A-Za-z0-9_]*)>/g

export const fill = (text: string, values: Readonly<Record<string, string>>): string =>
  text.replace(VARIABLE_MARK, (whole, name: string) => values[name] ?? whole)

export const fillDeep = <T>(value: T, values: Readonly<Record<string, string>>): T => {
  if (typeof value === "string") return fill(value, values) as T
  if (Array.isArray(value)) return value.map((item) => fillDeep(item, values)) as T
  if (value !== null && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) return value
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fillDeep(item, values)])) as T
  }
  return value
}

export const marksIn = (text: string): readonly string[] => [...text.matchAll(VARIABLE_MARK)].map((match) => match[1]!)
