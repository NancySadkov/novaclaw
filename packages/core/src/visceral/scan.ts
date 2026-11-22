export * as VisceralScan from "./scan"

export const MARK = "~"
export const ARGUMENT = ":"
export const QUOTE = "`"
export const PLACEHOLDER = "<"

export interface Call {
  readonly name: string
  readonly args: readonly string[]
  readonly source: string
}

export interface Fed {
  readonly accepted: string
  readonly visible: string
  readonly call: Call | undefined
}

export interface Ended {
  readonly visible: string
  readonly call: Call | undefined
}

export interface Scanner {
  readonly feed: (text: string) => Fed
  readonly end: () => Ended
  readonly idle: () => boolean
  readonly settle: () => void
}

export type Arity = ReadonlyMap<string, number>

type Mode = "plain" | "ticks" | "code" | "closing" | "name" | "argument" | "bare" | "quoted" | "after"

const NAME_CHAR = /[a-z_]/
const WORD_CHAR = /[\p{L}\p{N}_]/u
const BARE_END = /[\s`]/
const TRAILING_PUNCTUATION = /[.,;!?…]+$/
const INLINE_FENCE = 2

export type Style = "tilde" | "bracket" | "acting"

export interface Notation {
  readonly style: Style
  readonly mark: string
}

export type Syntax = Style | Notation

export const SYNTAXES: readonly Style[] = ["acting", "bracket", "tilde"]
export const DEFAULT_SYNTAX: Style = "acting"
export const DEFAULT_MARK = MARK
export const MARKS: readonly string[] = ["~", "*", "^", "@", "#", "$", "%", "&", "|", "=", "+", "!"]
export const NO_MARK = ""

export const notationOf = (syntax: Syntax): Notation =>
  typeof syntax === "string" ? { style: syntax, mark: DEFAULT_MARK } : syntax

export const marksFor = (style: Style): readonly string[] => (style === "bracket" ? [...MARKS, NO_MARK] : MARKS)

export const syntaxOf = (style: unknown, mark?: unknown): Notation => {
  const known: Style = style === "tilde" || style === "bracket" || style === "acting" ? style : DEFAULT_SYNTAX
  return { style: known, mark: typeof mark === "string" && marksFor(known).includes(mark) ? mark : DEFAULT_MARK }
}

interface Enclosure {
  readonly open: string
  readonly close: string
  readonly separator: string
  readonly acting: boolean
  readonly needsQuote: (value: string) => boolean
}

const enclosureOf = (notation: Notation): Enclosure =>
  notation.style === "acting"
    ? {
        open: notation.mark,
        close: notation.mark,
        separator: " ",
        acting: true,
        needsQuote: (value) => /[`\s]/.test(value) || value.includes(notation.mark),
      }
    : {
        open: `${notation.mark}[`,
        close: "]",
        separator: ":",
        acting: false,
        needsQuote: (value) => /[`:\[\]\n]/.test(value),
      }

const balanced = (value: string): boolean => {
  let open = 0
  for (const char of value) {
    if (char === "(") open++
    if (char === ")" && --open < 0) return false
  }
  return open === 0
}

const quoted = (value: string): string => QUOTE + value.replace(/`/g, "'") + QUOTE

export const write = (syntax: Syntax, name: string, args: readonly string[], raw = false): string => {
  const notation = notationOf(syntax)
  if (notation.style === "tilde") {
    const needsQuote = (arg: string) => /[\s`:<>]/.test(arg) || arg.includes(notation.mark)
    return notation.mark + name + args.map((arg) => ARGUMENT + (!raw && needsQuote(arg) ? quoted(arg) : arg)).join("")
  }
  const enclosure = enclosureOf(notation)
  const holdsMark = (arg: string) => arg.includes(notation.mark) || /[()]/.test(arg)
  if (enclosure.acting && !raw && args.length === 1 && holdsMark(args[0]!) && !/[`\n]/.test(args[0]!) && balanced(args[0]!))
    return `${enclosure.open}${name}(${args[0]})${enclosure.close}`
  const written = args.map((arg) => (!raw && (arg === "" || enclosure.needsQuote(arg)) ? quoted(arg) : arg))
  return enclosure.open + [name, ...written].join(enclosure.separator) + enclosure.close
}

export const joinerOf = (syntax: Syntax): string => (notationOf(syntax).style === "acting" ? " " : "")

const MAX_ENCLOSED_CHARS = 240
const CONTINUES_ARGUMENT = /[\p{L}\p{N}(.]/u
const EMPTY_ARGUMENT = /^[.…\s]*$/

const QUOTES = new Set([QUOTE, '"', "'"])
const OPENS_ARGUMENT = /[\s:(]/

const opensQuote = (char: string, before: string): boolean =>
  char === QUOTE || (QUOTES.has(char) && OPENS_ARGUMENT.test(before))

const unwrapped = (arg: string): string => {
  if (!arg.startsWith("(") || !arg.endsWith(")")) return arg
  let open = 0
  for (let index = 0; index < arg.length; index++) {
    if (arg[index] === "(") open++
    if (arg[index] === ")") open--
    if (open === 0 && index < arg.length - 1) return arg
  }
  return arg.slice(1, -1).trim()
}

const enclosedScanner = (arity: Arity, enclosure: Enclosure): Scanner => {
  type EnclosedMode = "plain" | "ticks" | "code" | "closing" | "opening" | "held"
  let mode: EnclosedMode = "plain"
  let previous = ""
  let ticks = 0
  let fence = 0
  let closing = 0
  let held = ""
  let inQuote = ""
  let nameDone = false
  let closedMaybe = false
  let depth = 0
  const closesLate = enclosure.acting
  const opener = enclosure.open[0]!

  const parsed = (): Call | undefined => {
    const within = held.slice(enclosure.open.length, held.length - enclosure.close.length)
    const inner = closesLate ? within.replace(/^([a-z_]+)\(/, "$1 (") : within
    let nesting = 0
    const tokens: string[] = []
    const wasQuoted: boolean[] = []
    let token = ""
    let quoting = ""
    let quotedToken = false
    let before = " "
    const push = () => {
      if (enclosure.separator === " " && token === "" && !quotedToken) return
      tokens.push(token)
      wasQuoted.push(quotedToken)
      token = ""
      quotedToken = false
    }
    for (const char of inner) {
      const prior = before
      before = char
      if (quoting !== "") {
        if (char === quoting) quoting = ""
        else token += char
      } else if (opensQuote(char, prior)) {
        quoting = char
        quotedToken = true
      } else if (nesting === 0 && (enclosure.separator === " " ? /\s/.test(char) : char === enclosure.separator))
        push()
      else {
        if (closesLate && char === "(") nesting++
        if (closesLate && char === ")") nesting--
        token += char
      }
    }
    push()
    const name = tokens[0] ?? ""
    const needed = arity.get(name)
    const written = tokens.slice(1)
    if (needed === undefined || wasQuoted[0] === true || written.length < needed) return undefined
    if (written.length > needed && (enclosure.separator !== " " || needed === 0)) return undefined
    if (written.some((arg, index) => !wasQuoted[index + 1] && (arg.startsWith(PLACEHOLDER) || EMPTY_ARGUMENT.test(arg))))
      return undefined
    if (nesting !== 0) return undefined
    const args = [...written.slice(0, needed - 1), ...(needed === 0 ? [] : [written.slice(needed - 1).join(" ")])]
    return { name, args: args.map((arg) => (closesLate ? unwrapped(arg.trim()) : arg.trim())), source: held }
  }

  const feed = (text: string): Fed => {
    let accepted = ""
    let visible = ""
    let call: Call | undefined

    const release = () => {
      visible += held
      held = ""
      inQuote = ""
      nameDone = false
      closedMaybe = false
      depth = 0
      mode = "plain"
    }

    const plain = (char: string) => {
      if (char === QUOTE) {
        mode = "ticks"
        ticks = 1
      } else if (char === opener && !WORD_CHAR.test(previous) && previous !== opener) {
        mode = enclosure.open.length === 1 ? "held" : "opening"
        held = char
        inQuote = ""
        nameDone = false
        depth = 0
        return
      }
      visible += char
    }

    for (let index = 0; index < text.length && call === undefined; index++) {
      const char = text[index]!
      if (mode === "held" && closedMaybe) {
        closedMaybe = false
        if (CONTINUES_ARGUMENT.test(char)) {
          held += char
          accepted += char
          previous = char
          continue
        }
        call = parsed()
        if (call !== undefined) break
        release()
      }
      switch (mode) {
        case "plain":
          plain(char)
          break
        case "ticks":
          if (char === QUOTE) {
            ticks++
            visible += char
          } else {
            fence = ticks
            mode = "code"
            visible += char
            if (char === "\n" && fence <= INLINE_FENCE) mode = "plain"
          }
          break
        case "code":
          visible += char
          if (char === QUOTE) {
            mode = "closing"
            closing = 1
          } else if (char === "\n" && fence <= INLINE_FENCE) mode = "plain"
          break
        case "closing":
          if (char === QUOTE) {
            closing++
            visible += char
          } else if (closing === fence) {
            mode = "plain"
            plain(char)
          } else {
            mode = "code"
            visible += char
            if (char === "\n" && fence <= INLINE_FENCE) mode = "plain"
          }
          break
        case "opening":
          if (char === enclosure.open[1]) {
            held += char
            mode = "held"
          } else {
            release()
            plain(char)
          }
          break
        case "held":
          if (inQuote !== "") {
            if (char === "\n") {
              release()
              plain(char)
            } else {
              held += char
              if (char === inQuote) inQuote = ""
            }
          } else if (char === enclosure.close && closesLate && depth > 0) {
            held += char
          } else if (char === enclosure.close && nameDone && closesLate) {
            held += char
            closedMaybe = true
          } else if (char === enclosure.close) {
            held += char
            call = parsed()
            if (call === undefined) release()
          } else if (char === "\n" || held.length >= MAX_ENCLOSED_CHARS) {
            release()
            plain(char)
          } else if (!nameDone) {
            if (NAME_CHAR.test(char)) {
              held += char
              const begun = held.slice(enclosure.open.length)
              if (![...arity.keys()].some((known) => known.startsWith(begun))) release()
            } else if (char === enclosure.separator && arity.has(held.slice(enclosure.open.length))) {
              held += char
              nameDone = true
            } else if (closesLate && char === "(" && arity.has(held.slice(enclosure.open.length))) {
              held += char
              nameDone = true
              depth = 1
            } else {
              release()
              plain(char)
            }
          } else {
            if (opensQuote(char, held.at(-1) ?? "")) inQuote = char
            else if (closesLate && char === "(") depth++
            else if (closesLate && char === ")") depth = Math.max(0, depth - 1)
            held += char
          }
          break
      }
      accepted += char
      previous = char
    }
    if (call !== undefined) {
      held = ""
      inQuote = ""
      nameDone = false
      closedMaybe = false
      depth = 0
      mode = "plain"
      previous = " "
    }
    return { accepted, visible, call }
  }

  const end = (): Ended => {
    const call = closedMaybe ? parsed() : undefined
    const visible = call === undefined ? held : ""
    held = ""
    inQuote = ""
    nameDone = false
    closedMaybe = false
    depth = 0
    if (mode === "held" || mode === "opening") mode = "plain"
    return { visible, call }
  }

  return {
    feed,
    end,
    idle: () => held === "",
    settle: () => {
      previous = " "
    },
  }
}

export const scanner = (arity: Arity, syntax: Syntax = "tilde"): Scanner => {
  const notation = notationOf(syntax)
  return notation.style === "tilde" ? tildeScanner(arity, notation.mark) : enclosedScanner(arity, enclosureOf(notation))
}

const tildeScanner = (arity: Arity, mark: string): Scanner => {
  const endsBare = (char: string) => BARE_END.test(char) || char === mark
  let mode: Mode = "plain"
  let previous = ""
  let ticks = 0
  let fence = 0
  let closing = 0
  let held = ""
  let name = ""
  let argument = ""
  let args: string[] = []

  const callable = () => {
    const needed = arity.get(name)
    return needed !== undefined && args.length >= needed && args.every((written) => written.trim() !== "")
  }

  const built = (): Call => ({ name, args: [...args], source: held })

  const pushBare = () => {
    args.push(argument.replace(TRAILING_PUNCTUATION, ""))
    argument = ""
  }

  const startCall = () => {
    mode = "name"
    held = mark
    name = ""
    argument = ""
    args = []
  }

  const feed = (text: string): Fed => {
    let accepted = ""
    let visible = ""
    let call: Call | undefined

    const release = () => {
      visible += held
      held = ""
      mode = "plain"
    }

    const plain = (char: string) => {
      if (char === QUOTE) {
        mode = "ticks"
        ticks = 1
      } else if (char === mark && !WORD_CHAR.test(previous) && previous !== mark) {
        startCall()
        return
      }
      visible += char
    }

    for (let index = 0; index < text.length && call === undefined; index++) {
      const char = text[index]!
      let consumed = true
      switch (mode) {
        case "plain":
          plain(char)
          break
        case "ticks":
          if (char === QUOTE) {
            ticks++
            visible += char
          } else {
            fence = ticks
            mode = "code"
            visible += char
            if (char === "\n" && fence <= INLINE_FENCE) mode = "plain"
          }
          break
        case "code":
          visible += char
          if (char === QUOTE) {
            mode = "closing"
            closing = 1
          } else if (char === "\n" && fence <= INLINE_FENCE) mode = "plain"
          break
        case "closing":
          if (char === QUOTE) {
            closing++
            visible += char
          } else if (closing === fence) {
            mode = "plain"
            plain(char)
          } else {
            mode = "code"
            visible += char
            if (char === "\n" && fence <= INLINE_FENCE) mode = "plain"
          }
          break
        case "name":
          if (NAME_CHAR.test(char)) {
            name += char
            held += char
          } else if (char === ARGUMENT && arity.has(name)) {
            held += char
            mode = "argument"
          } else if (callable()) {
            call = built()
            consumed = false
          } else {
            release()
            plain(char)
          }
          break
        case "argument":
          if (char === PLACEHOLDER) {
            release()
            plain(char)
          } else if (char === QUOTE) {
            held += char
            mode = "quoted"
          } else if (endsBare(char) || char === ARGUMENT) {
            if (callable()) {
              call = built()
              consumed = false
            } else {
              release()
              plain(char)
            }
          } else {
            argument = char
            held += char
            mode = "bare"
          }
          break
        case "bare":
          if (char === ARGUMENT) {
            pushBare()
            held += char
            mode = "argument"
          } else if (endsBare(char)) {
            pushBare()
            if (callable()) {
              call = built()
              consumed = false
            } else {
              release()
              plain(char)
            }
          } else {
            argument += char
            held += char
          }
          break
        case "quoted":
          held += char
          if (char === QUOTE) {
            args.push(argument)
            argument = ""
            mode = "after"
          } else argument += char
          break
        case "after":
          if (char === ARGUMENT) {
            held += char
            mode = "argument"
          } else if (callable()) {
            call = built()
            consumed = false
          } else {
            release()
            plain(char)
          }
          break
      }
      if (consumed) {
        accepted += char
        previous = char
      }
    }
    if (call !== undefined) {
      held = ""
      mode = "plain"
      previous = " "
    }
    return { accepted, visible, call }
  }

  const end = (): Ended => {
    if (mode === "bare") pushBare()
    const complete =
      (mode === "name" || mode === "bare" || mode === "after" || mode === "argument") && held !== "" && callable()
    const call = complete ? built() : undefined
    const visible = complete ? "" : held
    held = ""
    if (mode === "name" || mode === "argument" || mode === "bare" || mode === "quoted" || mode === "after") mode = "plain"
    return { visible, call }
  }

  return {
    feed,
    end,
    idle: () => held === "",
    settle: () => {
      previous = " "
    },
  }
}

export const calls = (text: string, arity: Arity, syntax: Syntax = "tilde"): readonly Call[] => {
  const found: Call[] = []
  const scan = scanner(arity, syntax)
  let rest = text
  while (rest.length > 0) {
    const fed = scan.feed(rest)
    if (fed.call === undefined) break
    found.push(fed.call)
    rest = rest.slice(fed.accepted.length)
  }
  const ended = scan.end()
  if (ended.call !== undefined) found.push(ended.call)
  return found
}

export const visibleText = (text: string, arity: Arity, syntax: Syntax = "tilde"): string => {
  const scan = scanner(arity, syntax)
  let shown = ""
  let rest = text
  while (rest.length > 0) {
    const fed = scan.feed(rest)
    shown += fed.visible
    if (fed.call === undefined) break
    rest = rest.slice(fed.accepted.length)
  }
  return shown + scan.end().visible
}
