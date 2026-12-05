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
  let at = 0
  const blank = () => {
    while (at < text.length && /\s/.test(text[at]!)) at++
  }
  const expect = (char: string) => {
    if (text[at] !== char) throw new Stop(at, text[at] === undefined ? `expected ${char} but the file ended` : `expected ${char} but found ${text[at]}`)
    at++
  }
  const string = (): string => {
    expect('"')
    const begin = at
    while (at < text.length && text[at] !== '"') {
      if (text[at] === "\\") at++
      else if (text.charCodeAt(at) === 10) throw new Stop(at, "a line break inside a string; write it as \\n")
      at++
    }
    if (at >= text.length) throw new Stop(begin - 1, "a string that never closes")
    at++
    return JSON.parse(text.slice(begin - 1, at)) as string
  }
  const value = (path: Path): void => {
    blank()
    starts.set(keyOf(path), at)
    const char = text[at]
    if (char === "{") {
      at++
      blank()
      if (text[at] === "}") return void at++
      for (;;) {
        blank()
        const key = string()
        blank()
        expect(":")
        value([...path, key])
        blank()
        if (text[at] === ",") {
          at++
          continue
        }
        if (text[at] === "}") return void at++
        throw new Stop(at, text[at] === undefined ? "the file ended inside an object" : `expected , or } but found ${text[at]}`)
      }
    }
    if (char === "[") {
      at++
      blank()
      if (text[at] === "]") return void at++
      for (let index = 0; ; index++) {
        value([...path, index])
        blank()
        if (text[at] === ",") {
          at++
          continue
        }
        if (text[at] === "]") return void at++
        throw new Stop(at, text[at] === undefined ? "the file ended inside a list" : `expected , or ] but found ${text[at]}`)
      }
    }
    if (char === '"') return void string()
    const literal = /^(?:true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(text.slice(at, at + 64))
    if (literal === null) throw new Stop(at, char === undefined ? "the file ended where a value was expected" : `unexpected ${char}`)
    at += literal[0].length
  }
  try {
    value([])
    blank()
    if (at < text.length) throw new Stop(at, `unexpected ${text[at]} after the end of the data`)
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
