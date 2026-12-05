const ANSI = new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g")

export const stripAnsi = (text: string) => text.replace(ANSI, "")

export function readSkipCount(output: string): number | undefined {
  const plain = stripAnsi(output)
  if (!/^\s*\d+\s+pass\b/m.test(plain)) return undefined
  let total = 0
  for (const match of plain.matchAll(/^\s*(\d+)\s+skip\b/gm)) total += Number(match[1])
  return total
}

export function readTestCount(output: string): number | undefined {
  const plain = stripAnsi(output)
  const match = plain.match(/^Ran\s+(\d+)\s+tests?\s+across\s+\d+\s+files?\./m)
  if (!match) return undefined
  let skipped = 0
  for (const skip of plain.matchAll(/^\s*(\d+)\s+skip\b/gm)) skipped += Number(skip[1])
  return Number(match[1]) - skipped
}

export function readFailingNames(output: string): string[] {
  return [
    ...new Set(
      [...stripAnsi(output).matchAll(/^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/gm)].map((match) => match[1]!.trim()),
    ),
  ].sort()
}

const sumOrUndefined = (values: ReadonlyArray<number | undefined>): number | undefined =>
  values.some((value) => value === undefined) ? undefined : values.reduce<number>((a, value) => a + (value ?? 0), 0)

export function readShardCounts(captures: readonly string[]): { skipped: number | undefined; testCount: number | undefined } {
  return {
    skipped: sumOrUndefined(captures.map(readSkipCount)),
    testCount: sumOrUndefined(captures.map(readTestCount)),
  }
}
