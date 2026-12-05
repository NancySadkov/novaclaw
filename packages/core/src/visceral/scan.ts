export * as VisceralScan from "./scan"

export const MARK = "~"
export const QUOTE = "`"
export const PLACEHOLDER = "<"

export interface Call {
  readonly name: string
  readonly args: readonly string[]
  readonly source: string
  readonly quoted?: readonly boolean[]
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

export type Shape = number | { readonly atLeast: number }

export type Arity = ReadonlyMap<string, Shape>

export const DAY = "day"
export const DATE_SHAPE = /^\d{4}-\d{1,2}(?:-\d{1,2})?$/
const DIGIT = /\d/

const dated = (name: string, args: readonly string[]): boolean =>
  name !== DAY || (args.length === 1 && DATE_SHAPE.test(args[0]!.trim()))

export const least = (shape: Shape): number => (typeof shape === "number" ? shape : shape.atLeast)

export const variadic = (shape: Shape): boolean => typeof shape !== "number"

const NAME_CHAR = /[A-Za-z0-9_.+-]/
export const QUOTED_COMMAND = QUOTE
const WORD_CHAR = /[\p{L}\p{N}_]/u
const INLINE_FENCE = 2

const needsQuote = (value: string): boolean => /[`\s]/.test(value) || value.includes(MARK)

const balanced = (value: string): boolean => {
  let open = 0
  for (const char of value) {
    if (char === "(") open++
    if (char === ")" && --open < 0) return false
  }
  return open === 0
}

const quoted = (value: string): string => QUOTE + value.replace(/`/g, "'") + QUOTE

export const write = (name: string, args: readonly string[], raw = false): string => {
  const glued = name === DAY && args.length === 1 && (raw || DATE_SHAPE.test(args[0]!))
  const holdsMark = (arg: string) => arg.includes(MARK) || /[()]/.test(arg)
  if (!raw && args.length === 1 && holdsMark(args[0]!) && !/[`\n]/.test(args[0]!) && balanced(args[0]!))
    return `${MARK}${name}(${args[0]})${MARK}`
  const written = args.map((arg) => (!raw && (arg === "" || needsQuote(arg)) ? quoted(arg) : arg))
  if (glued) return MARK + args[0] + MARK
  return MARK + [name, ...written].join(" ") + MARK
}

export const MAX_ENCLOSED_CHARS = 5_000
export const MAX_BLOCK_CHARS = 400_000
const FENCE_OPENED = /(?:^|\s)(`{3,})[\w+.-]*$/
const FENCED_BLOCK = /(`{3,})[\w+.-]*\n(?:([^]*?)\n)??\1(?!`)/g
const BLOCK_SLOT = /\u0001(\d+)\u0001/g
const WHOLE_BLOCK = /^\u0001(\d+)\u0001$/
const CONTINUES_ARGUMENT = /[\p{L}\p{N}(.]/u
const ENDS_SENTENCE = /\./
const OPENS_SENTENCE = /\p{Lu}/u
const EMPTY_ARGUMENT = /^[.…\s]*$/

const QUOTES = new Set([QUOTE, '"', "'"])
const BACKSLASH_ESCAPES = new Set([QUOTE, '"'])

const escapedBy = (written: string): boolean => (/\\+$/.exec(written)?.[0].length ?? 0) % 2 === 1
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

export const scanner = (arity: Arity): Scanner => {
  type Mode = "plain" | "ticks" | "code" | "closing" | "held"
  let mode: Mode = "plain"
  let previous = ""
  let ticks = 0
  let fence = 0
  let closing = 0
  let held = ""
  let inQuote = ""
  let nameDone = false
  let closedMaybe = false
  let depth = 0
  let parenCall = false
  let block = ""
  let blockClosing = false
  let blocks = 0
  let blockEnd = -1
  let lineHeld = -1
  let bareName = false
  let mended = ""

  const forgetBlocks = () => {
    block = ""
    blockClosing = false
    blocks = 0
    blockEnd = -1
    lineHeld = -1
    bareName = false
    mended = ""
    parenCall = false
  }

  const parsed = (): Call | undefined => {
    const bodies: string[] = []
    const within = held.slice(MARK.length, held.length - MARK.length).replace(FENCED_BLOCK, (_, _fence: string, body: string | undefined) => {
      bodies.push(body ?? "")
      return ` \u0001${bodies.length - 1}\u0001 `
    })
    const restored = (arg: string) => arg.replace(BLOCK_SLOT, (_, slot: string) => bodies[Number(slot)] ?? "")
    const opened = within.replace(/^([a-z_]+)\(/, "$1 (")
    const inner = DIGIT.test(opened[0] ?? "") && arity.has(DAY) ? `${DAY} ${opened}` : opened
    let nesting = 0
    const tokens: string[] = []
    const wasQuoted: boolean[] = []
    let token = ""
    let quoting = ""
    let quotedToken = false
    let before = " "
    const push = () => {
      if (token === "" && !quotedToken) return
      tokens.push(token)
      wasQuoted.push(quotedToken)
      token = ""
      quotedToken = false
    }
    const innerChars = [...inner]
    for (const [at, char] of innerChars.entries()) {
      const prior = before
      before = char
      if (quoting !== "") {
        if (char === quoting && BACKSLASH_ESCAPES.has(quoting) && prior === "\\" && escapedBy(token) && at < innerChars.length - 1)
          token = token.slice(0, -1) + char
        else if (char === quoting) quoting = ""
        else token += char
      } else if (opensQuote(char, prior)) {
        quoting = char
        quotedToken = quotedToken || token === ""
      } else if (nesting === 0 && /\s/.test(char))
        push()
      else {
        if (char === "(") nesting++
        if (char === ")") nesting--
        token += char
      }
    }
    push()
    const quotedCommand = wasQuoted[0] === true && arity.has(QUOTED_COMMAND) && (tokens[0] ?? "") !== ""
    const name = quotedCommand ? QUOTED_COMMAND : (tokens[0] ?? "")
    const shape = arity.get(name)
    const written = quotedCommand ? tokens : tokens.slice(1)
    if (shape === undefined || (wasQuoted[0] === true && !quotedCommand)) return undefined
    const needed = least(shape)
    const open = variadic(shape)
    if (written.length < needed) return undefined
    if (!open && written.length > needed && needed === 0) return undefined
    if (written.some((arg, index) => !wasQuoted[index + 1] && (arg.startsWith(PLACEHOLDER) || EMPTY_ARGUMENT.test(arg))))
      return undefined
    if (nesting !== 0) return undefined
    const writtenQuoted = wasQuoted.slice(1)
    const args = open
      ? written
      : [...written.slice(0, needed - 1), ...(needed === 0 ? [] : [written.slice(needed - 1).join(" ")])]
    const quotedArgs = open
      ? writtenQuoted
      : args.map((_, index) => (index < needed - 1 || written.length === needed ? writtenQuoted[index] === true : false))
    const finished = args.map((arg) => (WHOLE_BLOCK.test(arg.trim()) ? restored(arg.trim()) : restored(unwrapped(arg.trim()))))
    if (!dated(name, finished)) return undefined
    return {
      name,
      args: finished,
      source: held,
      quoted: quotedArgs.map((wasQuotedArg, index) => wasQuotedArg || WHOLE_BLOCK.test(args[index]?.trim() ?? "")),
    }
  }

  const quoteClosed = () => nameDone && inQuote === "" && depth === 0 && /[`"']$/.test(held)

  const unmarked = (): Call | undefined => {
    if (!quoteClosed()) return undefined
    const written = held
    held = written + MARK
    const found = parsed()
    held = written
    return found === undefined ? undefined : { ...found, source: written }
  }

  const feed = (text: string): Fed => {
    let accepted = ""
    let visible = ""
    let call: Call | undefined

    const release = () => {
      visible += held
      held = ""
      forgetBlocks()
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
      } else if (char === MARK && !WORD_CHAR.test(previous) && previous !== MARK) {
        mode = "held"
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
      if (mode === "held" && block !== "") {
        if (blockClosing && char !== QUOTE) {
          block = ""
          blockClosing = false
          blocks++
          blockEnd = held.length
        } else {
          held += char
          accepted += char
          previous = char
          if (held.length >= MAX_BLOCK_CHARS) release()
          else blockClosing = held.endsWith(`\n${block}`)
          continue
        }
      }
      if (mode === "held" && lineHeld >= 0) {
        const lead = held.slice(lineHeld + 1)
        if (/^`{3}/.test(lead) || char === QUOTE || (char === MARK && lead === "") || (char === "\n" && lead === "")) {
          if (/^`{3}/.test(lead)) lineHeld = -1
        } else {
          const whole = held
          if (lead === "") held = held.slice(0, lineHeld)
          lineHeld = -1
          const closedByLine = lead === "" ? unmarked() : undefined
          if (closedByLine !== undefined) {
            call = closedByLine
            break
          }
          held = whole
          release()
        }
      }
      if (mode === "held" && mended !== "") {
        const candidate = mended
        mended = ""
        if (char === "\n") {
          const whole = held
          held = candidate
          const found = parsed()
          if (found !== undefined) {
            call = found
            break
          }
          held = whole
        }
      }
      if (mode === "held" && closedMaybe) {
        closedMaybe = false
        const sentenceBoundary = ENDS_SENTENCE.test(char) || OPENS_SENTENCE.test(char)
        if (CONTINUES_ARGUMENT.test(char) && !(sentenceBoundary && parsed() !== undefined)) {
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
        case "held":
          const fenced = char === "\n" && nameDone && depth === 0 && held.length !== blockEnd ? FENCE_OPENED.exec(held) : null
          if (fenced !== null) {
            held += char
            inQuote = ""
            block = fenced[1]!
            blockClosing = false
            bareName = false
          } else if (inQuote !== "") {
            if (char === MARK && inQuote === QUOTE && nameDone && depth === 0 && /(?:["']|\\`)$/.test(held))
              mended = held.slice(0, -1) + QUOTE + MARK
            if (char === "\n" && (inQuote !== QUOTE || !nameDone || held.length >= MAX_ENCLOSED_CHARS)) {
              release()
              plain(char)
            } else {
              const escaped = BACKSLASH_ESCAPES.has(inQuote) && escapedBy(held)
              held += char
              if (char === inQuote && !escaped) inQuote = ""
            }
          } else if (char === MARK && depth > 0) {
            if (depth === 1 && parenCall && inQuote === "") mended = held + ")" + MARK
            held += char
          } else if (char === MARK && bareName) {
            held += char
            release()
          } else if (char === MARK && nameDone) {
            held += char
            closedMaybe = true
          } else if (char === MARK) {
            held += char
            call = parsed()
            if (call === undefined) release()
          } else if (char === "\n" && unmarked() !== undefined) {
            call = unmarked()
            continue
          } else if (char === "\n" && !nameDone && held.length > MARK.length && arity.has(held.slice(MARK.length))) {
            held += char
            nameDone = true
            bareName = true
            lineHeld = held.length - 1
          } else if (
            char === "\n" &&
            nameDone &&
            depth === 0 &&
            inQuote === "" &&
            (lineHeld < 0 || held.slice(lineHeld).trim() === "" || (blocks > 0 && held.length - 1 === lineHeld))
          ) {
            held += char
            lineHeld = held.length - 1
          } else if (char === "\n" || held.length >= (blocks > 0 ? MAX_BLOCK_CHARS : MAX_ENCLOSED_CHARS)) {
            release()
            plain(char)
          } else if (!nameDone) {
            if (DIGIT.test(char) && held === MARK && arity.has(DAY)) {
              held += char
              nameDone = true
            } else if (char === QUOTE && held === MARK && arity.has(QUOTED_COMMAND)) {
              held += char
              nameDone = true
              inQuote = QUOTE
            } else if (NAME_CHAR.test(char)) {
              held += char
              const begun = held.slice(MARK.length)
              if (![...arity.keys()].some((known) => known.startsWith(begun))) release()
            } else if (char === " " && arity.has(held.slice(MARK.length))) {
              held += char
              nameDone = true
            } else if (char === "(" && arity.has(held.slice(MARK.length))) {
              held += char
              nameDone = true
              depth = 1
              parenCall = true
            } else {
              release()
              plain(char)
            }
          } else {
            if (opensQuote(char, held.at(-1) ?? "")) inQuote = char
            else if (char === "(") depth++
            else if (char === ")") depth = Math.max(0, depth - 1)
            held += char
          }
          break
      }
      accepted += char
      previous = char
    }
    if (call !== undefined) {
      held = ""
      forgetBlocks()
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
    if (mended !== "") held = mended
    const call = closedMaybe || mended !== "" ? parsed() : mode === "held" ? unmarked() : undefined
    const visible = call === undefined ? held : ""
    held = ""
    forgetBlocks()
    inQuote = ""
    nameDone = false
    closedMaybe = false
    depth = 0
    if (mode === "held") mode = "plain"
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

export const calls = (text: string, arity: Arity): readonly Call[] => {
  const found: Call[] = []
  const scan = scanner(arity)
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

export const visibleText = (text: string, arity: Arity): string => {
  const scan = scanner(arity)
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
