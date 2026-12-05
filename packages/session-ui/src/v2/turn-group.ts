
export interface TurnGroup<T> {
  readonly lead: T | undefined
  readonly body: readonly T[]
  readonly completed: boolean
}

export function groupTurns<T>(
  messages: readonly T[],
  isTurnStart: (message: T) => boolean,
  isTurnComplete: (message: T) => boolean,
): readonly TurnGroup<T>[] {
  const groups: TurnGroup<T>[] = []
  let lead: T | undefined
  let body: T[] = []
  let started = false
  for (const message of messages) {
    if (isTurnStart(message)) {
      if (!started && body.length === 0) {
        lead = message
        started = true
        continue
      }
    }
    body.push(message)
    if (isTurnComplete(message)) {
      groups.push({ lead, body, completed: true })
      lead = undefined
      body = []
      started = false
    }
  }
  if (started || body.length > 0) groups.push({ lead, body, completed: false })
  return groups
}

export interface AnswerPart {
  readonly type: string
  readonly text?: string
}

export function answerStart(content: readonly AnswerPart[]): number {
  let start = content.length
  for (let i = content.length - 1; i >= 0; i--) {
    const part = content[i]!
    if (part.type === "text") {
      if ((part.text ?? "").trim() !== "") start = i
      continue
    }
    break
  }
  return start
}

export function stableGroups<T>(
  previous: readonly TurnGroup<T>[],
  next: readonly TurnGroup<T>[],
): readonly TurnGroup<T>[] {
  let changed = previous.length !== next.length
  const out = next.map((group, index) => {
    const old = previous[index]
    if (
      old !== undefined &&
      old.lead === group.lead &&
      old.completed === group.completed &&
      old.body.length === group.body.length &&
      old.body.every((message, i) => message === group.body[i])
    )
      return old
    changed = true
    return group
  })
  return changed ? out : previous
}

export function foldClosing<T>(input: {
  readonly closing: T | undefined
  readonly running: boolean
  readonly completed: boolean
  readonly hasWork: boolean
  readonly hasAnswer: boolean
  readonly outcome: unknown
}): T | undefined {
  if (input.closing === undefined) return undefined
  if (input.running || !input.completed || !input.hasWork) return undefined
  if (!input.hasAnswer && input.outcome === undefined) return undefined
  return input.closing
}

export function turnIdentity<T extends { readonly id: string }>(group: TurnGroup<T>): string {
  return group.lead?.id ?? group.body[0]?.id ?? ""
}
