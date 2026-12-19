export * as VisceralScan from "./scan"

export const MARK = "~"
export const QUOTE = "`"
export const PLACEHOLDER = "<"
export const ESCAPE = MARK + MARK
export const MESSAGE = "message"

export const unescaped = (text: string): string => text.replaceAll(ESCAPE, MARK)
export const MESSENGER = "messenger"
const UNQUOTED = new Set([MESSAGE, MESSENGER])

export interface Call {
  readonly name: string
  readonly args: readonly string[]
  readonly source: string
  readonly quoted?: readonly boolean[]
  readonly problem?: string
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

export interface Open {
  readonly name: string
  readonly target: string | undefined
  readonly chars: number
}

export interface Scanner {
  readonly feed: (text: string) => Fed
  readonly end: () => Ended
  readonly idle: () => boolean
  readonly open: () => Open | undefined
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

const ANSWERED = new RegExp(`^${MARK}([A-Za-z0-9_.+-]+)${MARK}(?=\\s|$)`)

export const answeredName = (text: string): string | undefined => ANSWERED.exec(text)?.[1]

export const endsInCall = (text: string): boolean => text.trimEnd().endsWith(MARK)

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
const PROSE_FENCE = /^\s*(`{3,})[\w+.-]*\s*$/
const PROSE_FENCE_CHARS = 80
const BLOCK_SLOT = /\u0001(\d+)\u0001/g
const WHOLE_BLOCK = /^\u0001(\d+)\u0001$/
const CONTINUES_ARGUMENT = /[\p{L}\p{N}(.]/u
const HOME_PATH = /[/\\]/
const BEGINS_VALUE = /[\s=(,:]/
const OPENS_VALUE = new Set(["[", "{"])
const CLOSES_VALUE = new Set(["]", "}"])
const ENDS_SENTENCE = /\./
const OPENS_SENTENCE = /\p{Lu}/u
const EMPTY_ARGUMENT = /^[.…\s]*$/

const QUOTES = new Set([QUOTE, '"', "'"])
const BACKSLASH_ESCAPES = new Set([QUOTE, '"'])

const escapedBy = (written: string): boolean => (/\\+$/.exec(written)?.[0].length ?? 0) % 2 === 1
const OPENS_ARGUMENT = /[\s:(]/

const opensQuote = (char: string, before: string): boolean =>
  char === QUOTE || (QUOTES.has(char) && OPENS_ARGUMENT.test(before))

const UNREADABLE = "it could not be read as written; check its arguments, and that every bracket and quote is closed"
const UNCLOSED = "the call was never closed; end it with )~"
const TOO_LONG = `the call ran past ${MAX_ENCLOSED_CHARS} characters; put long text in a file`
const QUOTE_UNCLOSED = "a quote in it was never closed; close every quote before the final ~"
const NEVER_CLOSED = "the call was never closed; end it with ~"
const LINE_BROKEN = "the call ran onto a new line before its closing ~; keep a call on one line, and put text that spans lines in a fenced block"
const BRACKET_UNCLOSED = "a bracket in it was never closed"
const STRANGER_NAME = /^[a-z][a-z0-9_]*$/
const STRANGER_NAME_CHAR = /[a-z0-9_]/
const STRANGER_MAX_CHARS = 300

const OUTCOME = "result"

export const NO_SUCH_CALL = "Nothing ran: there is no "

export const noSuchCall = (name: string): string => `${NO_SUCH_CALL}${ESCAPE}${name}${ESCAPE}`
const DAY_SHAPE = "write the day as YYYY-MM-DD"

const counted = (count: number): string => (count === 1 ? "an argument" : `${count} arguments`)

const tooFew = (name: string, needed: number, written: number): string =>
  `${name} needs ${counted(needed)}, and ${written === 0 ? "none was written" : `only ${written} ${written === 1 ? "was" : "were"} written`}`

interface Refused {
  readonly name: string
  readonly refused: string
}

const wholeJson = (body: string): boolean => {
  if (!/^\s*[[{]/.test(body)) return false
  try {
    JSON.parse(body)
    return true
  } catch {
    return false
  }
}

const unwrapped = (arg: string): string => {
  if (!arg.startsWith("(") || !arg.endsWith(")")) return arg
  let open = 0
  let quote = ""
  for (let index = 0; index < arg.length; index++) {
    const char = arg[index]!
    if (quote !== "") {
      if (char === quote && !escapedBy(arg.slice(0, index))) quote = ""
      continue
    }
    if (QUOTES.has(char) && index > 0) quote = char
    if (char === "(") open++
    if (char === ")") open--
    if (open === 0 && index < arg.length - 1) return arg
  }
  return arg.slice(1, -1).trim()
}

export interface Options {
  readonly strangers?: boolean
}

export const scanner = (arity: Arity, options: Options = {}): Scanner => {
  type Mode = "plain" | "escaped" | "held"
  let mode: Mode = "plain"
  let previous = ""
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
  let quoteAt = -1
  let valueDepth = 0
  let proseLine = ""
  let proseFence = ""
  let proseTicks = 0
  let tickRun = 0
  let stranger = false
  let strangerArgs = false
  let strangerClosed = false
  let strangerTick = false

  const settledTicks = (): number => {
    if (tickRun === 0) return proseTicks
    if (proseTicks === 0) return tickRun
    return tickRun === proseTicks ? 0 : proseTicks
  }

  const printed = (): boolean => proseFence !== "" || settledTicks() > 0

  const shown = (text: string) => {
    for (const char of text) {
      if (char === QUOTE) {
        tickRun++
        if (proseLine.length < PROSE_FENCE_CHARS) proseLine += char
        continue
      }
      proseTicks = settledTicks()
      tickRun = 0
      if (char !== "\n") {
        if (proseLine.length < PROSE_FENCE_CHARS) proseLine += char
        continue
      }
      proseTicks = 0
      const fenceLine = PROSE_FENCE.exec(proseLine)
      if (fenceLine !== null && proseFence === "") proseFence = fenceLine[1]!
      else if (fenceLine !== null && proseLine.trim() === fenceLine[1] && fenceLine[1]!.length >= proseFence.length) proseFence = ""
      proseLine = ""
    }
  }

  const forgetBlocks = () => {
    block = ""
    blockClosing = false
    blocks = 0
    blockEnd = -1
    lineHeld = -1
    bareName = false
    mended = ""
    parenCall = false
    valueDepth = 0
    stranger = false
    strangerArgs = false
    strangerClosed = false
    strangerTick = false
  }

  const strangerCall = (): Call => {
    const written = held.slice(MARK.length, held.length - MARK.length)
    const name = /^[a-z][a-z0-9_]*/.exec(written)?.[0] ?? written
    return { name, args: [], source: held, quoted: [], problem: noSuchCall(name) }
  }

  const parse = (): Call | Refused | undefined => {
    const bodies: string[] = []
    const within = held.slice(MARK.length, held.length - MARK.length).replace(FENCED_BLOCK, (_, _fence: string, body: string | undefined) => {
      bodies.push(body ?? "")
      return ` \u0001${bodies.length - 1}\u0001 `
    })
    const restored = (arg: string) => arg.replace(BLOCK_SLOT, (_, slot: string) => bodies[Number(slot)] ?? "")
    const opened = within.replace(/^([a-z_]+)\(/, "$1 (")
    const inner = DIGIT.test(opened[0] ?? "") && arity.has(DAY) ? `${DAY} ${opened}` : opened
    const unquotes = UNQUOTED.has(/^[a-z_]+/.exec(inner)?.[0] ?? "")
    let literal = ""
    let nesting = 0
    let valueNesting = 0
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
      if (literal !== "") {
        token += char
        if (char === literal && !(BACKSLASH_ESCAPES.has(literal) && escapedBy(token.slice(0, -1)))) literal = ""
      } else if (quoting !== "") {
        if (char === quoting && BACKSLASH_ESCAPES.has(quoting) && prior === "\\" && escapedBy(token) && at < innerChars.length - 1)
          token = token.slice(0, -1) + char
        else if (char === quoting) quoting = ""
        else token += char
      } else if (opensQuote(char, prior) && char !== QUOTE && !unquotes) {
        literal = char
        token += char
      } else if (opensQuote(char, prior)) {
        quoting = char
        quotedToken = quotedToken || token === ""
      } else if (nesting === 0 && valueNesting === 0 && /\s/.test(char))
        push()
      else {
        if (char === "(") nesting++
        if (char === ")") nesting--
        if (OPENS_VALUE.has(char) && (token === "" || valueNesting > 0)) valueNesting++
        if (CLOSES_VALUE.has(char) && valueNesting > 0) valueNesting--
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
    if (written.length < needed) return { name, refused: tooFew(name, needed, written.length) }
    if (!open && written.length > needed && needed === 0) return undefined
    const unwritten = written.find((arg, index) => !wasQuoted[index + 1] && (arg.startsWith(PLACEHOLDER) || EMPTY_ARGUMENT.test(arg)))
    if (unwritten !== undefined)
      return {
        name,
        refused: unwritten.startsWith(PLACEHOLDER)
          ? `\`${unwritten}\` is a placeholder; write the real value in its place`
          : "an argument is empty; write its value",
      }
    if (nesting !== 0) return { name, refused: BRACKET_UNCLOSED }
    const writtenQuoted = wasQuoted.slice(1)
    const args = open
      ? written
      : [...written.slice(0, needed - 1), ...(needed === 0 ? [] : [written.slice(needed - 1).join(" ")])]
    const quotedArgs = open
      ? writtenQuoted
      : args.map((_, index) => (index < needed - 1 || written.length === needed ? writtenQuoted[index] === true : false))
    const finished = args.map((arg) => (WHOLE_BLOCK.test(arg.trim()) ? restored(arg.trim()) : restored(unwrapped(arg.trim()))))
    if (!dated(name, finished)) return { name, refused: DAY_SHAPE }
    return {
      name,
      args: finished,
      source: held,
      quoted: quotedArgs.map((wasQuotedArg, index) => wasQuotedArg || WHOLE_BLOCK.test(args[index]?.trim() ?? "")),
    }
  }

  const parsed = (): Call | undefined => {
    const found = parse()
    return found === undefined || "refused" in found ? undefined : found
  }

  const unknownName = (): boolean => {
    const name = held.slice(MARK.length)
    return options.strangers === true && STRANGER_NAME.test(name) && name !== OUTCOME && !arity.has(name)
  }

  const named = (): boolean => /^[A-Za-z_]/.test(held.slice(MARK.length))

  const refused = (): Call | undefined => {
    const found = parse()
    if (found === undefined || !("refused" in found) || !named()) return undefined
    return { name: found.name, args: [], source: held, quoted: [], problem: `Nothing ran: ${found.refused}` }
  }

  const unclosed = (problem = NEVER_CLOSED): Call | undefined => (named() ? unread(problem) : undefined)

  const unread = (problem: string): Call | undefined => {
    if (!nameDone) return undefined
    const name = held.startsWith(MARK + QUOTE) ? QUOTED_COMMAND : (/^[A-Za-z0-9_.+-]+/.exec(held.slice(MARK.length))?.[0] ?? "")
    return arity.has(name) ? { name, args: [], source: held, quoted: [], problem: `Nothing ran: ${problem}` } : undefined
  }

  const insideParens = () => parenCall && depth > 0 && held.length < MAX_ENCLOSED_CHARS

  const dropped = (problem: string): Call | undefined => {
    if (!parenCall || !nameDone) return undefined
    const name = held.slice(MARK.length, held.indexOf("("))
    return arity.has(name) ? { name, args: [], source: held, quoted: [], problem: `Nothing ran: ${problem}` } : undefined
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
      shown(held)
      held = ""
      forgetBlocks()
      inQuote = ""
      nameDone = false
      closedMaybe = false
      depth = 0
      mode = "plain"
    }

    const plain = (char: string) => {
      if (char === MARK && !printed() && !WORD_CHAR.test(previous) && previous !== MARK) {
        mode = "held"
        valueDepth = 0
        held = char
        inQuote = ""
        nameDone = false
        depth = 0
        return
      }
      visible += char
      shown(char)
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
          call = unclosed(LINE_BROKEN)
          if (call !== undefined) break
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
        const homePath = HOME_PATH.test(char) && BEGINS_VALUE.test(held.at(-MARK.length - 1) ?? "")
        if (homePath || (CONTINUES_ARGUMENT.test(char) && !(sentenceBoundary && parsed() !== undefined))) {
          held += char
          accepted += char
          previous = char
          continue
        }
        call = parsed() ?? dropped(UNREADABLE) ?? refused()
        if (call !== undefined) break
        release()
      }
      if (mode === "held" && stranger && strangerClosed) {
        strangerClosed = false
        if (WORD_CHAR.test(char) || char === MARK) {
          const opener = held.slice(0, -MARK.length)
          const before = opener.at(-1) ?? " "
          held = opener
          release()
          previous = before
          plain(MARK)
        } else {
          call = strangerCall()
          break
        }
      } else if (mode === "held" && stranger) {
        if (!strangerArgs && STRANGER_NAME_CHAR.test(char)) {
          held += char
          accepted += char
          previous = char
          continue
        }
        if (!strangerArgs && (char === " " || char === "(")) {
          strangerArgs = true
          held += char
          accepted += char
          previous = char
          continue
        }
        const closes = char === MARK && !strangerTick && !/\s$/.test(held)
        if (closes) {
          held += char
          strangerClosed = true
          accepted += char
          previous = char
          continue
        }
        if (strangerArgs && char !== "\n" && char !== MARK && held.length < STRANGER_MAX_CHARS) {
          if (char === QUOTE) strangerTick = !strangerTick
          held += char
          accepted += char
          previous = char
          continue
        }
        release()
      }
      switch (mode) {
        case "plain":
          plain(char)
          break
        case "escaped":
          visible += char
          shown(char)
          if ((char === MARK && previous === MARK) || char === "\n") mode = "plain"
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
            else if (char === MARK && inQuote === QUOTE && nameDone && depth === 0 && wholeJson(held.slice(quoteAt + 1)))
              mended = held + QUOTE + MARK
            if (char === "\n" && !insideParens() && (inQuote !== QUOTE || !nameDone || held.length >= MAX_ENCLOSED_CHARS)) {
              call = nameDone ? unclosed(held.length >= MAX_ENCLOSED_CHARS ? TOO_LONG : QUOTE_UNCLOSED) : undefined
              if (call !== undefined) break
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
          } else if (char === MARK && held === MARK) {
            visible += held + char
            shown(held + char)
            held = ""
            forgetBlocks()
            mode = "escaped"
            accepted += char
            previous = " "
            continue
          } else if (char === MARK && !nameDone && unknownName()) {
            held += char
            stranger = true
            strangerClosed = true
          } else if (char === MARK) {
            held += char
            call = parsed() ?? refused()
            if (call === undefined) release()
          } else if (char === "\n" && valueDepth > 0) {
            if (held.endsWith("\n") || held.length >= MAX_ENCLOSED_CHARS) {
              call = unclosed(BRACKET_UNCLOSED)
              if (call !== undefined) break
              release()
              plain(char)
            } else held += char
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
          } else if (char === "\n" && insideParens()) {
            held += char
          } else if (char === "\n" || held.length >= (blocks > 0 ? MAX_BLOCK_CHARS : MAX_ENCLOSED_CHARS)) {
            call = parenCall && depth > 0 ? dropped(TOO_LONG) : nameDone ? unclosed(char === "\n" ? LINE_BROKEN : TOO_LONG) : undefined
            if (call !== undefined) break
            release()
            plain(char)
          } else if (!nameDone) {
            if (DIGIT.test(char) && held === MARK && arity.has(DAY)) {
              held += char
              nameDone = true
            } else if (char === QUOTE && held === MARK && arity.has(QUOTED_COMMAND)) {
              quoteAt = held.length
              held += char
              nameDone = true
              inQuote = QUOTE
            } else if (NAME_CHAR.test(char)) {
              held += char
              const begun = held.slice(MARK.length)
              if (![...arity.keys()].some((known) => known.startsWith(begun))) {
                if (options.strangers === true && STRANGER_NAME.test(begun) && !OUTCOME.startsWith(begun)) stranger = true
                else release()
              }
            } else if (char === " " && arity.has(held.slice(MARK.length))) {
              held += char
              nameDone = true
            } else if (char === "(" && arity.has(held.slice(MARK.length))) {
              held += char
              nameDone = true
              depth = 1
              parenCall = true
            } else if ((char === " " || char === "(") && unknownName()) {
              held += char
              stranger = true
              strangerArgs = true
            } else {
              release()
              plain(char)
            }
          } else {
            if (opensQuote(char, held.at(-1) ?? "")) {
              inQuote = char
              quoteAt = held.length
            }
            else if (char === "(") depth++
            else if (char === ")") depth = Math.max(0, depth - 1)
            else if (OPENS_VALUE.has(char) && (valueDepth > 0 || BEGINS_VALUE.test(held.at(-1) ?? ""))) valueDepth++
            else if (CLOSES_VALUE.has(char) && valueDepth > 0) valueDepth--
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
    if (mode === "held" && stranger) {
      const call = strangerClosed ? strangerCall() : undefined
      const visible = call === undefined ? held : ""
      held = ""
      forgetBlocks()
      inQuote = ""
      nameDone = false
      closedMaybe = false
      depth = 0
      mode = "plain"
      return { visible, call }
    }
    const leftOpen = mode === "held" && mended === "" && !closedMaybe && inQuote !== "" && nameDone && depth === 0 && held.length > quoteAt + 1
    const quotedBody = held.endsWith(MARK) ? held.slice(quoteAt + 1, -MARK.length) : held.slice(quoteAt + 1)
    if (leftOpen && !quotedBody.includes(MARK) && !quotedBody.includes("\n"))
      mended = (held.endsWith(MARK) ? held.slice(0, -MARK.length) : held) + inQuote + MARK
    if (mended !== "") held = mended
    const call =
      closedMaybe || mended !== ""
        ? parsed() ?? dropped(UNREADABLE) ?? (leftOpen ? unread(QUOTE_UNCLOSED) : undefined) ?? refused()
        : mode === "held"
          ? unmarked() ?? (parenCall && depth > 0 ? dropped(UNCLOSED) : leftOpen ? unread(QUOTE_UNCLOSED) : unclosed())
          : undefined
    const visible = call === undefined ? held : ""
    held = ""
    forgetBlocks()
    inQuote = ""
    nameDone = false
    closedMaybe = false
    depth = 0
    mode = "plain"
    return { visible, call }
  }

  return {
    feed,
    end,
    idle: () => held === "",
    open: () => {
      if (mode !== "held" || !nameDone) return undefined
      const name = /^[\w.-]+/.exec(held.slice(MARK.length))?.[0]
      if (name === undefined) return undefined
      const target = /^[ \t]*([^\s`]+)/.exec(held.slice(MARK.length + name.length))?.[1]
      return { name, target, chars: held.length }
    },
    settle: () => {
      previous = " "
    },
  }
}

export const calls = (text: string, arity: Arity, options: Options = {}): readonly Call[] => {
  const found: Call[] = []
  const scan = scanner(arity, options)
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

export const visibleText = (text: string, arity: Arity, options: Options = {}): string => {
  const scan = scanner(arity, options)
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
