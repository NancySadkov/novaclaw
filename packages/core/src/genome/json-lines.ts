export type Path = readonly (string | number)[]

export type Located =
  | { readonly ok: true; readonly lineOf: (path: Path) => number | undefined }
  | { readonly ok: false; readonly line: number; readonly error: string }

class Stop extends Error {
  constructor(
    readonly offset: number,
    message: string,
  ) {
    super(message)
  }
}

const keyOf = (path: Path): string => path.map(String).join("\u0000")

const nameOf = (path: Path): string =>
  path
    .map((part) => (typeof part === "number" ? `[${part + 1}]` : `.${part}`))
    .join("")
    .replace(/^\./, "")

const A_VALUE = "a value (text in quotes, a number, true, false, null, { or [)"

export const located = (text: string): Located => {
  const newlines: number[] = []
  for (let index = 0; index < text.length; index++) if (text.charCodeAt(index) === 10) newlines.push(index)
  const lineAt = (offset: number): number => {
    let low = 0
    let high = newlines.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (newlines[middle]! < offset) low = middle + 1
      else high = middle
    }
    return low + 1
  }
  const starts = new Map<string, number>()
  const open: { readonly path: Path; readonly offset: number; readonly list: boolean }[] = []
  let at = 0
  const blank = () => {
    while (at < text.length && /\s/.test(text[at]!)) at++
  }
  const found = (): string => (text[at] === undefined ? "the end of the file" : `${text[at]} on line ${lineAt(at)}`)
  const stop = (problem: string): never => {
    const inside = open[open.length - 1]
    if (inside === undefined) throw new Stop(at, problem)
    const kind = inside.list ? "list" : "object"
    const where = inside.path.length === 0 ? `the file's top-level ${kind}` : `the ${kind} ${nameOf(inside.path)}`
    throw new Stop(inside.offset, `in ${where}, which begins on this line: ${problem}`)
  }
  const string = (what: string): string => {
    if (text[at] !== '"') return stop(`found ${found()} where ${what} was expected`)
    const begin = ++at
    while (at < text.length && text[at] !== '"') {
      if (text[at] === "\\") at++
      else if (text.charCodeAt(at) === 10) return stop(`the text that opens with " on line ${lineAt(begin - 1)} reaches the end of that line; close it with ", or write a line break inside it as \\n`)
      at++
    }
    if (at >= text.length) return stop(`the text that opens with " on line ${lineAt(begin - 1)} never closes; add the missing "`)
    at++
    return JSON.parse(text.slice(begin - 1, at)) as string
  }
  const container = (path: Path, list: boolean) => {
    const closer = list ? "]" : "}"
    const item = list ? "item" : '"name": value pair'
    open.push({ path, offset: at, list })
    at++
    blank()
    if (text[at] === closer) {
      at++
      open.pop()
      return
    }
    for (let index = 0; ; index++) {
      blank()
      if (list) value([...path, index])
      else {
        const key = string('a "quoted name"')
        blank()
        if (text[at] !== ":") stop(`found ${found()} where : was expected after the name "${key}"`)
        at++
        value([...path, key])
      }
      const ended = at
      blank()
      if (text[at] === ",") {
        const comma = at++
        blank()
        if (text[at] === closer)
          stop(`line ${lineAt(comma)} has a comma right before the closing ${closer} on line ${lineAt(at)}, and JSON allows none there; delete that comma`)
        continue
      }
      if (text[at] === closer) {
        at++
        open.pop()
        return
      }
      if (text[at] === undefined) stop(`the file ends before the closing ${closer}; add it`)
      stop(`found ${found()} where , (another ${item} follows) or ${closer} (the ${list ? "list" : "object"} ends) was expected; a comma is probably missing at the end of line ${lineAt(ended - 1)}`)
    }
  }
  const value = (path: Path): void => {
    blank()
    starts.set(keyOf(path), at)
    const char = text[at]
    if (char === "{" || char === "[") return container(path, char === "[")
    if (char === '"') return void string(A_VALUE)
    const literal = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(at, at + 64))
    if (literal === null) stop(`found ${found()} where ${A_VALUE} was expected`)
    at += literal![0].length
  }
  try {
    value([])
    blank()
    if (at < text.length) throw new Stop(at, `found ${text[at]} after the end of the data; everything after the last closing bracket must go`)
  } catch (error) {
    if (error instanceof Stop) return { ok: false, line: lineAt(error.offset), error: error.message }
    throw error
  }
  return {
    ok: true,
    lineOf: (path) => {
      for (let length = path.length; length >= 0; length--) {
        const offset = starts.get(keyOf(path.slice(0, length)))
        if (offset !== undefined) return lineAt(offset)
      }
      return undefined
    },
  }
}

export interface Spot {
  readonly file?: string
  readonly line: number
}

export type Where = (path: Path) => Spot | undefined

export const whereIn = (text: string, file?: string): Where => {
  const found = located(text)
  return (path) => {
    if (!found.ok) return undefined
    const line = found.lineOf(path)
    return line === undefined ? undefined : { ...(file === undefined ? {} : { file }), line }
  }
}

export const spotText = (spot: Spot): string => (spot.file === undefined ? `line ${spot.line}` : `${spot.file} line ${spot.line}`)
