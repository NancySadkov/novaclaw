
export const TASK_MAX = 280

export const TITLE_WORDS_MIN = 1
export const TITLE_WORDS_MAX = 3

export const TITLE_MAX = 60

export const titleWordCount = (title: string): number =>
  title
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0).length

export const titleTooLongNotice = (length: number): string =>
  `A task title is at most ${TITLE_MAX} characters and this one has ${length}. It is shown on the ` +
  "officer's card in the officers list, so keep it to a few words."

export const badTitleNotice = (title: string): string => {
  const words = titleWordCount(title)
  return (
    `A task title is one to three words — this one has ${words}. Name the work ` +
    `in a few words ("Review handshake", "Fix calendar tests"), and put the detail in the task itself.`
  )
}

export interface Detail {
  readonly title: string
  readonly task: string
}

export const detailOf = (title: string, task: string): Detail => ({ title: title.trim(), task: task.trim() })

export const titleOrDerived = (detail: Detail): string | undefined => {
  const title = detail.title.trim()
  if (title.length > 0) return title
  const words = detail.task
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0)
    .slice(0, TITLE_WORDS_MAX)
  return words.length === 0 ? undefined : words.join(" ")
}

export const NONE = "none set yet"

export const taskOrNone = (task: string | undefined): string => {
  const trimmed = task?.trim()
  return trimmed === undefined || trimmed.length === 0 ? NONE : trimmed
}

export const formatDetail = (detail: Detail | undefined): string => {
  if (detail === undefined) return NONE
  const title = detail.title.trim()
  const task = detail.task.trim()
  if (title.length === 0) return task.length === 0 ? NONE : task
  if (task.length === 0) return title
  return `${title} — ${task}`
}

export const taskTooLongNotice = (length: number): string =>
  `A coordination task is at most ${TASK_MAX} characters and this one has ${length}. It is quoted ` +
  "verbatim into every officer's system prompt on every turn, so keep it a short line. If the work " +
  "needs more room, store the detail in a file and make the task point at it."

export interface TaskSnapshot {
  readonly tasks: Readonly<Record<string, string>>
}

export const snapshotOf = (tasks: ReadonlyMap<string, Detail>): TaskSnapshot => ({
  tasks: Object.fromEntries([...tasks].map(([agent, detail]) => [agent, formatDetail(detail)])),
})

export const tasksOf = (value: unknown): ReadonlyMap<string, string> | undefined => {
  if (typeof value !== "object" || value === null || !("tasks" in value)) return undefined
  const record = (value as { tasks: unknown }).tasks
  if (typeof record !== "object" || record === null) return undefined
  const result = new Map<string, string>()
  for (const [agent, task] of Object.entries(record)) if (typeof task === "string") result.set(agent, task)
  return result
}

