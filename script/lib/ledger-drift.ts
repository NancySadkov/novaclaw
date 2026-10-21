
export interface Drift {
  readonly fresh: ReadonlyArray<string>
  readonly fixed: ReadonlyArray<string>
  readonly repeated: ReadonlyArray<string>
}

const tally = (names: ReadonlyArray<string>) => {
  const counts = new Map<string, number>()
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1)
  return counts
}

export const compute = (pinned: ReadonlyArray<string>, failing: ReadonlyArray<string>): Drift => {
  const want = tally(pinned)
  const got = tally(failing)
  const fresh: string[] = []
  const repeated: string[] = []
  for (const [name, count] of got) {
    const expected = want.get(name) ?? 0
    if (expected === 0) fresh.push(name)
    else if (count > expected) repeated.push(name)
  }
  const fixed = [...want.keys()].filter((name) => !got.has(name))
  return { fresh: fresh.sort(), fixed: fixed.sort(), repeated: repeated.sort() }
}

export const clean = (drift: Drift): boolean =>
  drift.fresh.length === 0 && drift.fixed.length === 0 && drift.repeated.length === 0
