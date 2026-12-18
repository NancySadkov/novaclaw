import {
  NUL,
  cstr,
  encodePlaceholder,
  isBlank,
  isDigit,
  isHexDigit,
  isIdentifierStart,
  isOpChar,
  isQuoteChar,
  isSpace,
  isSymChar,
  strtol,
  toInt32,
} from "./chars"
import { formatCommand, parseCommandArgs } from "./format"
import type { CommandOutput, Failure, Options } from "./options"
import { defaultMaxSteps } from "./options"

const includeDepthLimit = 4096
const TEXT_CONDITIONALS: ReadonlySet<string> = new Set(["if", "elif", "else", "endif"])
const macroDepthLimit = 8192
const outputLimit = 64 * 1024 * 1024

const fileIsBuffer = 0x001
const fileIsBase = 0x002

const macroOneLine = 0x001
const macroNoRecursion = 0x002
const macroMarkedOnly = 0x004

const expandBaseScope = 0x001
const expandMacroScope = 0x002
const expandNoPosition = 0x004
const expandStandalone = 0x008

const injectImplicit = 0x01

const skipCopy = 0x001
const skipNoNewline = 0x002
const skipEscapedNewline = 0x003

const noBodyArgument = -1

class Buffer {
  constructor(readonly chars: string) {}
}

class BodyText {
  constructor(readonly text: string) {}
}

type ArgumentValue = string | BodyText
type ArgumentTable = Map<string, ArgumentValue>

interface UrlParts {
  readonly dir: string
  readonly name: string
  readonly ext: string
}

interface CachedFile {
  readonly name: string
  readonly buffer: Buffer
  readonly size: number
  readonly url: UrlParts | undefined
  included: number
  flags: number
}

interface Cursor {
  readonly file: CachedFile
  buffer: Buffer
  ptr: number
  readonly end: number
  col: number
  pcol: number
  row: number
  readonly prev: Cursor | undefined
}

interface Macro {
  readonly name: string
  nargs: number
  args: string[]
  defaults: string[]
  body: string
  readonly row: number
  readonly col: number
  readonly filename: string
  bodyarg: number
  variadic: number
  optarg: number
  flags: number
  depth: number
  literal?: { readonly value: string; readonly body: string }
}

interface BodyArgument {
  readonly row: number
  readonly col: number
  readonly ptr: BodyText | undefined
}

export interface CommandRecord {
  readonly content: string
  readonly output: CommandOutput | undefined
}

export class NcmFatal extends Error {
  constructor(readonly failure: Failure) {
    super(failure.message)
  }
}

export class PendingCommand extends Error {
  constructor(
    readonly content: string,
    readonly promise: Promise<CommandOutput>,
    readonly location: Omit<Failure, "message">,
  ) {
    super("pending command")
  }
}

const urlParts = (path: string): UrlParts => {
  const slash = path.lastIndexOf("/")
  const dir = slash >= 0 ? path.slice(0, slash + 1) : ""
  const base = slash >= 0 ? path.slice(slash + 1) : path
  const dot = base.lastIndexOf(".")
  if (dot >= 0) return { dir, name: base.slice(0, dot), ext: base.slice(dot + 1) }
  return { dir, name: base, ext: "" }
}

export class Engine {
  private filep: Cursor | undefined
  private macroTable = new Map<string, Macro>()
  private readonly fileTable = new Map<string, CachedFile>()
  private readonly scopes: Map<string, Macro>[] = []
  out = ""
  private outRow = 0
  private outCol = 0
  private scopeRow = 0
  private scopeCol = 0
  private abody: BodyArgument = { row: 0, col: 0, ptr: undefined }
  private mexCount = 0
  private steps = 0
  private writtenChars = 0
  private argumentTable: ArgumentTable | undefined
  private positionCount = 0
  private includeDepth = 0
  private commandCursor = 0
  private readonly mchar: string
  private readonly keepComments: boolean
  private readonly lineNumbers: boolean
  private readonly text: boolean
  private readonly parenless: boolean
  private readonly maxSteps: number
  readonly verbatimValues: string[] = []
  private readonly verbatimIndex = new Map<string, number>()

  constructor(
    private readonly options: Options,
    private readonly commandLog: CommandRecord[],
  ) {
    const mchar = options.mchar && options.mchar.length > 0 ? options.mchar[0] : "#"
    this.mchar = mchar
    this.keepComments = options.keepComments === true
    this.text = options.text === true
    this.lineNumbers = options.lineNumbers === true && !this.text
    this.parenless = options.parenlessArgs === true
    this.maxSteps = options.maxSteps !== undefined && options.maxSteps > 0 ? options.maxSteps : defaultMaxSteps
  }

  location(): Omit<Failure, "message"> {
    let file: string | undefined
    let macro: string | undefined
    let row = 0
    let col = 0
    for (let cursor = this.filep; cursor; cursor = cursor.prev) {
      if (!(cursor.file.flags & fileIsBase)) {
        if (macro === undefined) macro = cursor.file.name
      } else if (file === undefined) {
        file = cursor.file.name
        row = cursor.row
        col = cursor.col
      }
    }
    return { ...(macro === undefined ? {} : { macro }), file: file ?? "", row: row + 1, col }
  }

  private fatal(message: string): never {
    throw new NcmFatal({ message: cstr(message), ...this.location() })
  }

  private step() {
    this.steps++
    if (this.steps > this.maxSteps) this.fatal(`expansion budget of ${this.maxSteps} steps exhausted`)
  }

  private get cursor(): Cursor {
    return this.filep as Cursor
  }

  private charAt(buffer: Buffer, index: number) {
    return index >= 0 && index < buffer.chars.length ? buffer.chars[index] : NUL
  }

  private atEnd() {
    const cursor = this.cursor
    return cursor.buffer === cursor.file.buffer && cursor.ptr === cursor.end
  }

  private popChar(): string {
    if (this.atEnd()) return NUL
    const cursor = this.cursor
    const ch = this.charAt(cursor.buffer, cursor.ptr++)
    if (ch === "\n") {
      cursor.row++
      cursor.pcol = cursor.col
      cursor.col = 0
    } else {
      cursor.col++
    }
    return ch
  }

  private unpopChar() {
    const cursor = this.cursor
    const ch = this.charAt(cursor.buffer, --cursor.ptr)
    if (ch === "\n") {
      cursor.row--
      cursor.col = cursor.pcol
      cursor.pcol = -1
    }
    return ch
  }

  private nextChar(): string {
    if (this.atEnd()) return NUL
    return this.charAt(this.cursor.buffer, this.cursor.ptr)
  }

  private peek(offset: number): string {
    return this.charAt(this.cursor.buffer, this.cursor.ptr + offset)
  }

  private putChar(ch: string) {
    if (ch !== "\n") this.outCol++
    else {
      this.outCol = 0
      this.outRow++
    }
    this.out += ch
    this.writtenChars++
    if (this.writtenChars > outputLimit) this.fatal("output too large")
  }

  private putCstr(text: string) {
    for (const ch of cstr(text)) this.putChar(ch)
  }

  private putVerbatim(value: string) {
    let index = this.verbatimIndex.get(value)
    if (index === undefined) {
      index = this.verbatimValues.length
      this.verbatimValues.push(value)
      this.verbatimIndex.set(value, index)
    }
    this.putCstr(encodePlaceholder(index))
  }

  private expectChar(expected: string) {
    const ch = this.popChar()
    if (ch !== expected) {
      if (ch !== NUL) this.fatal(`expected \`${expected}\` (got \`${ch}\`)`)
      else this.fatal(`expected \`${expected}\` (got EOF)`)
    }
  }

  private isQuote(c: string) {
    return !this.text && isQuoteChar(c)
  }

  private isOp(c: string) {
    return isOpChar(c, this.mchar)
  }

  private getWhile(predicate: (c: string) => boolean) {
    let result = ""
    while (predicate(this.nextChar())) result += this.popChar()
    return result
  }

  private getSym() {
    return this.getWhile(isSymChar)
  }

  private getOp() {
    return this.getWhile((c) => this.isOp(c))
  }

  private skipBlanks() {
    while (isBlank(this.nextChar())) this.popChar()
  }

  private blankRunLength(offset: number) {
    let count = 0
    while (isBlank(this.peek(offset + count))) count++
    return count
  }

  private consumeRestOfLineIfBlank() {
    const blanks = this.blankRunLength(0)
    const after = this.peek(blanks)
    if (after !== "\n" && after !== NUL) return false
    for (let i = 0; i < blanks; i++) this.popChar()
    if (after === "\n") this.popChar()
    return true
  }

  private skipWhitespace(type: number) {
    if (this.text) {
      this.skipBlanks()
      return
    }
    for (;;) {
      while (isSpace(this.nextChar())) {
        if (type & skipNoNewline && this.nextChar() === "\n") break
        const ch = this.popChar()
        if (type & skipCopy) this.putChar(ch)
      }
      const ch = this.nextChar()
      if (type === skipEscapedNewline && ch === "\\") {
        this.popChar()
        if (this.nextChar() === "\n") {
          this.popChar()
          continue
        }
        this.unpopChar()
      }
      if (ch === "/") {
        this.popChar()
        if (this.nextChar() === "/" || this.nextChar() === "*") {
          this.unpopChar()
          const comment = this.getComment()
          if (type & skipCopy) this.putCstr(comment)
          continue
        }
        this.unpopChar()
      }
      return
    }
  }

  private getComment(): string {
    const keep = this.keepComments
    let result = ""
    let ch = this.popChar()
    if (keep) result += ch
    if (this.nextChar() === "/") {
      for (;;) {
        const c = this.nextChar()
        if (c === NUL || c === "\n") break
        this.popChar()
        result += keep ? c : " "
      }
      return result
    }
    ch = this.popChar()
    if (keep) result += ch
    let depth = 0
    for (;;) {
      const c = this.popChar()
      result += keep || c === "\n" ? c : " "
      if (c === "/" && this.nextChar() === "*") {
        depth++
        const star = this.popChar()
        result += keep ? star : " "
      } else if (c === "*" && this.nextChar() === "/") {
        const slash = this.popChar()
        result += keep ? slash : " "
        if (!depth) break
        depth--
      } else if (c === NUL) {
        break
      }
    }
    return result
  }

  private getBodyString(terminator: string, result: string) {
    result += this.popChar()
    for (;;) {
      const ch = this.popChar()
      result += ch
      if (ch === "\\") result += this.popChar()
      else if (ch === terminator) break
      else if (ch === NUL) break
    }
    return result
  }

  private getBody(flags?: { value: number }): string {
    let terminator = "\n"
    if (this.nextChar() === "{") {
      terminator = "}"
      this.popChar()
    } else if (flags) flags.value |= macroOneLine
    let result = ""
    let depth = 0
    const text = this.text
    for (;;) {
      const ch = this.nextChar()
      if (terminator === "}" && ch === "{") {
        result += this.popChar()
        depth++
      } else if (!text && terminator === "\n" && ch === "(") {
        result += this.popChar()
        depth++
      } else if (!text && terminator === "\n" && ch === ")") {
        if (!depth) break
        result += this.popChar()
        depth--
      } else if (ch === terminator) {
        if (!depth) {
          if (terminator !== "\n") this.popChar()
          break
        }
        result += this.popChar()
        depth--
      } else if (ch === NUL) {
        break
      } else if (!text && (ch === '"' || ch === "'")) {
        result = this.getBodyString(ch, result)
      } else if (!text && ch === "/") {
        if (terminator === "\n" && this.peek(1) === "/") {
          this.getComment()
          result = result.replace(/[ \t]+$/, "")
          if (!depth) break
        } else if (this.peek(1) === "/" || this.peek(1) === "*") {
          result += this.getComment()
        } else {
          result += this.popChar()
        }
      } else if (ch === "\\") {
        result += this.popChar()
        result += this.popChar()
      } else {
        result += this.popChar()
      }
    }
    return result
  }

  private matchesAfterMchar(word: string) {
    for (let i = 0; i < word.length; i++) if (this.peek(1 + i) !== word[i]) return false
    return true
  }

  private getCondBody(): string {
    if (this.text) return this.getTextCondBody()
    let result = ""
    let depth = 0
    const take = (count: number) => {
      for (let k = 0; k < count; k++) result += this.popChar()
    }
    for (;;) {
      const ch = this.nextChar()
      if (ch === this.mchar) {
        if (this.matchesAfterMchar("if")) {
          depth++
          result += this.popChar()
          take(2)
        } else if (this.matchesAfterMchar("elif")) {
          if (!depth) break
          result += this.popChar()
          take(4)
        } else if (this.matchesAfterMchar("else")) {
          if (!depth) break
          result += this.popChar()
          take(4)
        } else if (this.matchesAfterMchar("endif")) {
          if (!depth) {
            this.skipWhitespace(skipNoNewline)
            if (this.nextChar() === "\n") this.popChar()
            break
          }
          result += this.popChar()
          take(5)
          depth--
        } else {
          result += this.popChar()
        }
        continue
      } else if (ch === "'" || ch === '"') {
        result = this.getBodyString(ch, result)
      } else if (ch === NUL) {
        break
      } else if (ch === "/" && (this.peek(1) === "/" || this.peek(1) === "*")) {
        result += this.getComment()
      } else {
        result += this.popChar()
      }
    }
    return result
  }

  private textDirectiveWordAt(offset: number) {
    if (this.peek(offset) !== this.mchar) return ""
    let word = ""
    for (let i = offset + 1; isSymChar(this.peek(i)); i++) word += this.peek(i)
    return word
  }

  private atBufferLineStart() {
    const cursor = this.cursor
    return cursor.ptr === 0 || this.charAt(cursor.buffer, cursor.ptr - 1) === "\n"
  }

  private getTextCondBody(): string {
    let result = ""
    let depth = 0
    let lineStart = this.atBufferLineStart()
    for (;;) {
      if (lineStart) {
        const word = this.textDirectiveWordAt(this.blankRunLength(0))
        if (word === "if") depth++
        else if (word === "elif" || word === "else") {
          if (!depth) break
        } else if (word === "endif") {
          if (!depth) break
          depth--
        }
      }
      const ch = this.nextChar()
      if (ch === NUL) break
      result += this.popChar()
      lineStart = ch === "\n"
    }
    return result
  }

  private parseArgs(input: string, skipSpaces: boolean): string[] {
    const text = cstr(input)
    const list: string[] = []
    let current: string | undefined
    let depth = 0
    for (let p = 0; p < text.length; p++) {
      const c = text[p]
      if (depth === 0) {
        if (c === ",") {
          if (current !== undefined) list.push(current)
          current = undefined
        } else if (c === "\\" && (text[p + 1] === "\\" || text[p + 1] === "," || text[p + 1] === "(")) {
          p++
          current = (current ?? "") + text[p]
        } else if (skipSpaces && isSpace(c)) {
        } else if (c === "(") {
          depth++
          current = (current ?? "") + c
        } else {
          current = (current ?? "") + c
        }
      } else {
        if (c === ")") depth--
        else if (c === "\\" && (text[p + 1] === "\\" || text[p + 1] === ")")) p++
        current = (current ?? "") + (p < text.length ? text[p] : NUL)
      }
    }
    if (current !== undefined) list.push(current)
    return list
  }

  private parseDefinitionArgs(macro: Macro, args: string) {
    const list = this.parseArgs(args, true)
    let nargs = 0
    for (let i = 0; i < list.length; i++) {
      const arg = list[i]
      const equals = arg.indexOf("=")
      if (equals < 0 && macro.optarg !== -1) this.fatal(`argument is missing default value: ${arg}`)
      if (equals >= 0) {
        if (macro.optarg === -1) macro.optarg = i
        macro.defaults.push(arg.slice(equals + 1))
        list[i] = arg.slice(0, equals)
        nargs++
      } else if (arg[0] === "[") {
        macro.variadic = i
        const close = arg.indexOf("]", 1)
        list[i] = close < 0 ? arg.slice(1) : arg.slice(1, close)
      } else if (arg[0] === "{") {
        macro.bodyarg = i
        const close = arg.indexOf("}", 1)
        list[i] = close < 0 ? arg.slice(1) : arg.slice(1, close)
      } else {
        nargs++
      }
    }
    macro.args = list
    macro.nargs = nargs
  }

  private addMacro(name: string, args: string | undefined, body: string, row: number, col: number, filename: string) {
    const macro: Macro = {
      name,
      body: cstr(body),
      row,
      col,
      filename: cstr(filename),
      bodyarg: noBodyArgument,
      variadic: -1,
      nargs: -1,
      optarg: -1,
      args: [],
      depth: 0,
      defaults: [],
      flags: 0,
    }
    if (args !== undefined) this.parseDefinitionArgs(macro, args)
    this.macroTable.set(name, macro)
    return macro
  }

  defineMacro(name: string, body: string, filename: string) {
    const macro = this.addMacro(name, undefined, body, 0, 0, filename)
    if (!body.includes("\n")) macro.flags |= macroOneLine
  }

  defineLiteral(name: string, value: string, filename: string) {
    const index = this.verbatimValues.length
    this.verbatimValues.push(value)
    const macro = this.addMacro(name, undefined, encodePlaceholder(index), 0, 0, filename)
    macro.literal = { value, body: macro.body }
    macro.flags |= macroOneLine
    if (this.text) macro.flags |= macroMarkedOnly
  }

  private readParens(open: string, close: string, escape: string): string {
    let result = ""
    this.popChar()
    let depth = 0
    for (;;) {
      const ch = this.popChar()
      result += ch
      if (ch === escape) {
        const next = this.nextChar()
        if (next === escape || next === open || next === close) {
          result = result.slice(0, -1)
          result += this.popChar()
        }
      } else if (ch === close) {
        if (!depth) {
          result = result.slice(0, -1)
          break
        }
        depth--
      } else if (ch === open) {
        depth++
      } else if (ch === NUL) {
        break
      }
    }
    return result
  }

  private evalExprStandalone(buffer: Buffer, index: number) {
    const cursor = this.cursor
    const saved = { row: cursor.row, col: cursor.col, pcol: cursor.pcol, ptr: cursor.ptr, buffer: cursor.buffer }
    cursor.buffer = buffer
    cursor.ptr = index
    const value = this.evalExpr()
    const end = cursor.ptr
    cursor.row = saved.row
    cursor.col = saved.col
    cursor.pcol = saved.pcol
    cursor.ptr = saved.ptr
    cursor.buffer = saved.buffer
    return { value, end }
  }

  private injectVars(macroName: string, body: string, table: ArgumentTable | undefined, flags: number): string {
    let result = ""
    const buffer = new Buffer(body + NUL)
    const at = (i: number) => this.charAt(buffer, i)
    let b = 0
    const implicit = (flags & injectImplicit) !== 0
    const savedTable = this.argumentTable
    if (table) this.argumentTable = table
    const mchar = this.mchar
    while (at(b) !== NUL) {
      const c = at(b)
      let enterSymbol = false
      if (c === mchar) {
        if (at(b + 1) === "[") {
          b += 2
          const evaluated = this.evalExprStandalone(buffer, b)
          b = evaluated.end
          if (at(b) !== "]") this.fatal(`unexpected \`${at(b)}\` (expected \`]\`), inside ${macroName}`)
          b++
          result += String(evaluated.value)
          continue
        }
        if (at(b + 1) === "<") {
          b += 2
          enterSymbol = true
        }
      }
      if (!enterSymbol && implicit && isSymChar(c)) enterSymbol = true
      if (enterSymbol) {
        let symbol = ""
        for (; isSymChar(at(b)); b++) symbol += at(b)
        let value: ArgumentValue | undefined = table ? table.get(symbol) : undefined
        let macro: Macro | undefined
        if (value === undefined && c === mchar) {
          macro = this.macroTable.get(symbol)
          if (macro) value = macro.body
        }
        if (c === mchar) while (isSpace(at(b))) b++
        if (c === mchar && at(b) === "=") {
          b++
          let assigned = ""
          for (; at(b) !== NUL && at(b) !== ">"; b++) assigned += at(b)
          if (at(b) === ">") b++
          const expanded = this.macroexpand2(
            this.cursor.file.name,
            assigned,
            expandStandalone | expandNoPosition | expandBaseScope,
          ) as string
          const existing = this.macroTable.get(symbol)
          if (!existing)
            this.addMacro(symbol, undefined, expanded, this.cursor.row, this.cursor.col, this.cursor.file.name)
          else existing.body = cstr(expanded)
          continue
        }
        if (value === undefined) {
          if (c === mchar) result += mchar + "<"
          value = symbol
        } else if (c === mchar) {
          while (isSpace(at(b))) b++
          if (macro && macro.nargs !== -1 && at(b) === "(") b = this.callMacro2(macro, buffer, b).end
          if (at(b) === ">") b++
        }
        if (value instanceof BodyText && value === this.abody.ptr && this.lineNumbers) {
          if (!result.length || result[result.length - 1] !== "\n") result += "\n"
          result += `#line ${this.abody.row + 1} "${this.cursor.file.name}"\n`
        }
        result += cstr(value instanceof BodyText ? value.text : value)
        continue
      }
      if (this.isQuote(at(b))) {
        const terminator = at(b++)
        result += terminator
        for (; at(b) !== NUL; b++) {
          if (at(b) === "\\") {
            result += "\\"
            b++
            if (at(b) !== mchar) result += at(b)
          } else if (at(b) === mchar) {
            b++
            const o = at(b)
            if (o === "<" || isSymChar(o)) {
              if (o === "<") b++
              let symbol = ""
              for (; isSymChar(at(b)); b++) symbol += at(b)
              b--
              if (o === "<" && at(b) === ">") b++
              const value = table ? table.get(symbol) : undefined
              result += value === undefined ? symbol : cstr(value instanceof BodyText ? value.text : value)
            } else {
              this.fatal(`unexpected \`#${at(b)}\` while expanding \`${macroName}\``)
            }
          } else if (at(b) === terminator) {
            result += at(b)
            b++
            break
          } else {
            result += at(b)
          }
        }
      } else {
        result += at(b)
        b++
      }
    }
    this.argumentTable = savedTable
    return result
  }

  private macroexpand2(name: string, body: string, flags: number): string | undefined {
    const savedOut = this.out
    if (!cstr(body).includes("\n")) flags |= expandNoPosition
    const savedPositionCount = this.positionCount
    let step = 0
    let bufferChars = body + NUL
    let previousCount: number
    do {
      previousCount = this.mexCount
      this.out = ""
      this.openBuffer(name, bufferChars)
      const cursor = this.cursor
      if (flags & expandBaseScope) {
        cursor.file.flags |= fileIsBase
        cursor.row = this.scopeRow
        cursor.col = this.scopeCol
      } else if (flags & expandMacroScope) {
        cursor.row = this.scopeRow
        cursor.col = this.scopeCol
      }
      if (step === 0 && !(flags & expandNoPosition)) this.emitPosition()
      this.processFile()
      this.closeBuffer()
      this.out += NUL
      bufferChars = this.out
      step++
    } while (this.mexCount !== previousCount)
    if (flags & expandStandalone) {
      const produced = this.out
      this.out = savedOut
      return produced
    }
    const produced = cstr(this.out)
    this.out = savedOut + produced
    this.writtenChars += produced.length
    if (this.writtenChars > outputLimit) this.fatal("output too large")
    if (!(flags & expandNoPosition) || this.positionCount !== savedPositionCount) this.emitPosition()
    return undefined
  }

  private macroexpandFunction(macro: Macro, args: string | undefined): string {
    let given: (string | undefined)[] = []
    if (args !== undefined) {
      const injected = this.injectVars(macro.name, args, this.argumentTable, injectImplicit)
      given = this.parseArgs(injected, false)
    }
    const keywords = new Map<string, string>()
    const positional: string[] = []
    for (let i = 0; i < given.length; i++) {
      const arg = given[i] as string
      const keyword = (() => {
        if (macro.optarg === -1) return undefined
        const equals = arg.indexOf("=")
        if (equals < 0) return undefined
        let p = 0
        while (isSpace(arg[p] ?? NUL)) p++
        if (arg[p] === "=") return undefined
        if (this.isOp(arg[equals - 1] ?? NUL)) return undefined
        if (arg[equals + 1] === "=" || arg[equals + 1] === ">") return undefined
        return equals
      })()
      if (keyword === undefined) {
        positional.push(arg)
        given[i] = undefined
        continue
      }
      keywords.set(arg.slice(0, keyword), arg.slice(keyword + 1))
      given[i] = arg.slice(0, keyword)
    }
    const required = macro.optarg !== -1 ? macro.optarg : macro.nargs
    if (positional.length < required) this.fatal(`Not enough arguments to macro \`${macro.name}\``)
    else if (positional.length > macro.nargs && macro.variadic === -1)
      this.fatal(`Too many arguments to macro \`${macro.name}\``)
    let table: ArgumentTable | undefined
    let j = 0
    const params = macro.args
    for (let i = 0; i < params.length; i++) {
      const param = params[i]
      let value: ArgumentValue
      if (i === macro.variadic) {
        const count = positional.length - params.length + 1
        table ??= new Map()
        table.set(`${param}_n`, String(count))
        if (count > 0) {
          value = positional.slice(j, j + count).join(",")
          j += count
        } else value = ""
      } else if (i === macro.bodyarg) {
        value = this.abody.ptr ?? ""
      } else if (macro.optarg !== -1 && i >= macro.optarg) {
        if (j < positional.length) value = positional[j++]
        else value = keywords.get(param) ?? macro.defaults[i - macro.optarg] ?? ""
      } else {
        value = positional[j++] ?? ""
      }
      table ??= new Map()
      table.set(param, value)
    }
    return this.injectVars(macro.name, macro.body, table, injectImplicit)
  }

  private macroexpand(macro: Macro, args: string | undefined, flags: number): string | undefined {
    if (macro.depth > macroDepthLimit) this.fatal(`macro depth limit reached, while expanding \`${macro.name}\``)
    this.mexCount++
    this.step()
    macro.depth++
    const body = macro.nargs !== -1 ? this.macroexpandFunction(macro, args) : macro.body
    this.scopeRow = macro.row
    this.scopeCol = macro.col
    let expandFlags = expandMacroScope
    const standalone = (flags & expandStandalone) !== 0
    if (standalone) expandFlags |= expandStandalone
    if (standalone || macro.flags & macroOneLine) expandFlags |= expandNoPosition
    const result = this.macroexpand2(macro.filename, body, expandFlags)
    macro.depth--
    return result
  }

  private callMacro(macro: Macro) {
    let args: string | undefined
    if (macro.nargs !== -1) {
      if (this.nextChar() !== "(") {
        if (this.parenless) {
          args = ""
          let depth = 0
          for (;;) {
            const ch = this.nextChar()
            if (ch === NUL || ch === "\n") break
            if (ch === ")") {
              if (!depth) break
              depth--
              args += ch
              continue
            }
            this.popChar()
            if (!this.text && ch === "/" && this.nextChar() === "/") {
              this.unpopChar()
              break
            }
            if (ch === "(") depth++
            args += ch
          }
        } else {
          args = ""
        }
      } else {
        args = this.readParens("(", ")", "\\")
      }
    }
    const savedBody = this.abody
    if (macro.bodyarg !== noBodyArgument) {
      this.skipWhitespace(skipCopy)
      if (this.nextChar() !== "{") this.fatal(`no {}-body for macro \`${macro.name}\``)
      const row = this.cursor.row
      const col = this.cursor.col
      this.abody = { row, col, ptr: new BodyText(this.readParens("{", "}", "\\")) }
    }
    this.macroexpand(macro, args, 0)
    this.abody = savedBody
  }

  private callMacro2(macro: Macro, buffer?: Buffer, index?: number) {
    const cursor = this.cursor
    const saved = { row: cursor.row, col: cursor.col, pcol: cursor.pcol, ptr: cursor.ptr, buffer: cursor.buffer }
    if (buffer) {
      cursor.buffer = buffer
      cursor.ptr = index ?? 0
    }
    let args: string | undefined
    if (macro.nargs !== -1) {
      if (this.nextChar() !== "(") this.fatal(`no argument list for macro \`${macro.name}\``)
      args = this.readParens("(", ")", "\\")
    }
    let end = 0
    if (buffer) {
      end = cursor.ptr
      cursor.row = saved.row
      cursor.col = saved.col
      cursor.pcol = saved.pcol
      cursor.ptr = saved.ptr
      cursor.buffer = saved.buffer
    }
    const savedBody = this.abody
    this.abody = { row: savedBody.row, col: savedBody.col, ptr: undefined }
    const expanded = this.macroexpand(macro, args, expandStandalone) as string
    this.abody = savedBody
    return { expanded, end }
  }

  private runCommand(content: string): CommandOutput | undefined {
    this.step()
    const index = this.commandCursor++
    const recorded = this.commandLog[index]
    if (recorded && recorded.content === content) return recorded.output
    if (recorded) this.commandLog.length = index
    const command = this.options.command
    if (!command) return undefined
    let output: CommandOutput | Promise<CommandOutput>
    try {
      output = command(content)
    } catch (error) {
      this.fatal(`command failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    if (output && typeof (output as Promise<CommandOutput>).then === "function")
      throw new PendingCommand(content, output as Promise<CommandOutput>, this.location())
    const settled = output as CommandOutput | undefined
    this.commandLog.push({ content, output: settled })
    return settled
  }

  private expandCommand(cmd: string) {
    let body: string
    if (cmd[0] === '"') {
      body = formatCommand(parseCommandArgs(cmd))
    } else {
      if (!this.options.command) return
      const output = this.runCommand(cstr(cmd))
      if (output === undefined || output === null) return
      if (typeof output === "object") {
        this.putVerbatim(String(output.verbatim))
        return
      }
      body = cstr(String(output))
    }
    this.scopeRow = this.cursor.row
    this.scopeCol = this.cursor.col
    this.macroexpand2(this.cursor.file.name, body, expandMacroScope)
  }

  private expandVerbatimCommand(cmd: string) {
    if (cmd[0] === '"') {
      this.putVerbatim(formatCommand(parseCommandArgs(cmd)))
      return
    }
    if (!this.options.command) return
    const output = this.runCommand(cstr(cmd))
    if (output === undefined || output === null) return
    this.putVerbatim(typeof output === "object" ? String(output.verbatim) : String(output))
  }

  private copyTillNewline() {
    for (;;) {
      const ch = this.popChar()
      if (ch === "\n") {
        this.putChar(ch)
        break
      } else if (ch === "\\") {
        this.putChar(ch)
        this.putChar(this.popChar())
      } else if (ch === NUL) {
        break
      } else {
        this.putChar(ch)
      }
    }
  }

  private skipExpressionWhitespace() {
    this.skipWhitespace(skipEscapedNewline)
  }

  private evalTerm(): number {
    let definedCheck = false
    this.skipExpressionWhitespace()
    const ch = this.nextChar()
    if (ch === "(") {
      this.popChar()
      const value = this.evalExpr()
      this.expectChar(")")
      return value
    }
    if (isDigit(ch)) {
      if (ch === "0" && this.peek(1) === "x") {
        this.popChar()
        this.popChar()
        return strtol(this.getWhile(isHexDigit), 0, 16).value
      }
      return strtol(this.getWhile(isDigit), 0, 10).value
    }
    if (ch === this.mchar && !isSymChar(ch)) {
      this.popChar()
      this.skipExpressionWhitespace()
      if (!isSymChar(this.nextChar())) this.fatal(`Unexpected \`${ch}\``)
      definedCheck = true
    } else if (!isSymChar(ch)) {
      if (ch === "-" || ch === "+" || ch === "!" || ch === "~") {
        this.popChar()
        const value = this.evalTerm()
        if (ch === "-") return toInt32(-value)
        if (ch === "!") return value ? 0 : 1
        if (ch === "~") return ~value
        return value
      }
      return 0
    }
    const name = this.getSym()
    if (name === "log2") {
      const argument = this.evalTerm() >>> 0
      return argument ? 31 - Math.clz32(argument) : 0
    }
    const macro = this.macroTable.get(name)
    if (macro && macro.nargs !== -1) {
      const { expanded } = this.callMacro2(macro)
      return this.evalExprStandalone(new Buffer(expanded + NUL), 0).value
    }
    if (macro?.literal !== undefined && macro.body === macro.literal.body) {
      if (definedCheck) return 1
      const number = macro.literal.value.trim()
      return /^[-+]?\d+$/.test(number) ? strtol(number, 0, 10).value : number === "" ? 0 : 1
    }
    let source: string | undefined = macro ? macro.body : undefined
    if (source === undefined && this.argumentTable) {
      const value = this.argumentTable.get(name)
      if (value !== undefined) source = value instanceof BodyText ? value.text : value
    }
    if (source === undefined) {
      if (!definedCheck) this.options.undefinedName?.(name, this.location())
      return 0
    }
    if (definedCheck) return 1
    return this.evalExprStandalone(new Buffer(cstr(source) + NUL), 0).value
  }

  private evalMul(): number {
    let left = this.evalTerm()
    for (;;) {
      this.skipExpressionWhitespace()
      const ch = this.nextChar()
      if (ch !== "*" && ch !== "/" && ch !== "%") return left
      this.popChar()
      const right = this.evalTerm()
      if (ch === "*") left = Math.imul(left, right)
      else if (right === 0) left = 0
      else if (ch === "/") left = toInt32(Math.trunc(left / right))
      else left = toInt32(left % right)
    }
  }

  private evalAdd(): number {
    let left = this.evalMul()
    for (;;) {
      this.skipExpressionWhitespace()
      const ch = this.nextChar()
      if (ch !== "+" && ch !== "-") return left
      this.popChar()
      const right = this.evalMul()
      left = ch === "+" ? toInt32(left + right) : toInt32(left - right)
    }
  }

  private evalShift(): number {
    let left = this.evalAdd()
    for (;;) {
      this.skipExpressionWhitespace()
      const ch = this.nextChar()
      if (ch !== "<" && ch !== ">") return left
      this.popChar()
      if (this.nextChar() !== ch) {
        this.unpopChar()
        return left
      }
      this.popChar()
      const right = this.evalAdd()
      left = ch === "<" ? left << right : toInt32(left >>> right)
    }
  }

  private evalCmp(): number {
    let cycle = 0
    let truth = 1
    let left = this.evalShift()
    for (;;) {
      this.skipExpressionWhitespace()
      const ch = this.nextChar()
      if (ch !== "<" && ch !== ">" && ch !== "=" && ch !== "!") break
      this.popChar()
      const ch2 = this.nextChar()
      if (ch2 === "=") this.popChar()
      else if ((ch === "<" && ch2 === "<") || (ch === ">" && ch2 === ">")) break
      const right = this.evalShift()
      if (truth) {
        if (ch === "=") truth = left === right ? 1 : 0
        else if (ch === "!") truth = left !== right ? 1 : 0
        else if (ch === "<" && ch2 === "=") truth = left <= right ? 1 : 0
        else if (ch === ">" && ch2 === "=") truth = left >= right ? 1 : 0
        else if (ch === "<") truth = left < right ? 1 : 0
        else truth = left > right ? 1 : 0
      }
      left = right
      cycle++
    }
    return cycle ? truth : left
  }

  private evalBitwise(): number {
    let left = this.evalCmp()
    for (;;) {
      this.skipExpressionWhitespace()
      const ch = this.nextChar()
      if (ch !== "&" && ch !== "|" && ch !== "^") return left
      this.popChar()
      if ((ch === "&" || ch === "|") && this.nextChar() === ch) {
        this.unpopChar()
        return left
      }
      const right = this.evalCmp()
      left = ch === "&" ? left & right : ch === "|" ? left | right : left ^ right
    }
  }

  private evalLogic(): number {
    let cycle = 0
    let left = this.evalBitwise()
    let truth = left !== 0 ? 1 : 0
    for (;;) {
      this.skipExpressionWhitespace()
      const ch = this.nextChar()
      if (ch !== "&" && ch !== "|") break
      this.popChar()
      if (this.nextChar() !== ch) {
        this.unpopChar()
        break
      }
      this.popChar()
      const right = this.evalBitwise()
      truth = ch === "&" ? (truth && right ? 1 : 0) : truth || right ? 1 : 0
      left = right
      cycle++
    }
    return cycle ? truth : left
  }

  private evalExpr(): number {
    return this.evalLogic()
  }

  private processScope(expand: boolean) {
    this.scopeCol = this.cursor.col
    this.scopeRow = this.cursor.row
    const body = this.getCondBody()
    if (expand) this.macroexpand2(this.cursor.file.name, body, expandBaseScope)
    this.emitPosition()
  }

  private getFilename(): string {
    let terminator: string
    let result = ""
    if (this.nextChar() === "<") {
      terminator = ">"
      result += this.popChar()
    } else if (this.nextChar() === '"') {
      terminator = '"'
      this.popChar()
    } else {
      terminator = " "
    }
    for (;;) {
      const ch = this.popChar()
      if (ch === NUL) break
      if (terminator === " " && isSpace(ch)) break
      if (terminator !== " " && ch === terminator) break
      if (ch === "\\") result += this.popChar()
      else result += ch
    }
    return result
  }

  private getTextFilename(): string {
    let result = ""
    if (this.nextChar() === '"' || this.nextChar() === "<") {
      const opener = this.popChar()
      const terminator = opener === "<" ? ">" : '"'
      if (opener === "<") result += opener
      for (;;) {
        const ch = this.nextChar()
        if (ch === NUL || ch === "\n") break
        this.popChar()
        if (ch === terminator) break
        result += ch
      }
      return result
    }
    while (this.nextChar() !== NUL && !isSpace(this.nextChar())) result += this.popChar()
    return result
  }

  private getQuotedRawName(): string {
    this.popChar()
    let result = ""
    for (;;) {
      const ch = this.nextChar()
      if (ch === NUL || ch === "\n") break
      this.popChar()
      if (ch === "'") break
      if (ch === "\\") result += this.popChar()
      else result += ch
    }
    return result
  }

  private includeFiles(names: string) {
    const parts = names.split(";")
    if (parts.length === 1) this.expandFile2(names)
    else for (const name of parts) if (name.length) this.expandFile2(name)
  }

  private insertRawFile(name: string) {
    const resolved = this.resolveFile(name) ?? name
    const content = this.options.files?.read(resolved)
    if (content === undefined) this.fatal(`Couldn't read \`${resolved}\``)
    this.putVerbatim(content)
  }

  private openScope(body: string) {
    const outer = this.macroTable
    this.scopes.push(outer)
    this.macroTable = new Map(outer)
    this.macroexpand2(this.cursor.file.name, body, expandMacroScope)
    this.macroTable = this.scopes.pop() as Map<string, Macro>
  }

  private undefine(name: string) {
    const macro = this.macroTable.get(name)
    this.macroTable.delete(name)
    for (let i = this.scopes.length - 1; i >= 0; i--) {
      if (this.scopes[i].get(name) === macro) this.scopes[i].delete(name)
    }
  }

  private exportToOuterScope(name: string) {
    const macro = this.macroTable.get(name)
    const outer = this.scopes[this.scopes.length - 1]
    if (macro && outer) outer.set(name, macro)
  }

  private assignMacro(name: string, value: string, before?: Macro) {
    const expanded = this.macroexpand2(
      this.cursor.file.name,
      value,
      expandStandalone | expandNoPosition | expandBaseScope,
    ) as string
    const existing = before ?? this.macroTable.get(name)
    if (!existing) this.addMacro(name, undefined, expanded, this.cursor.row, this.cursor.col, this.cursor.file.name)
    else existing.body = cstr(expanded)
  }

  private onceEscape(): boolean {
    for (;;) {
      const ch = this.popChar()
      if (ch === this.onceMarker() && isSymChar(this.nextChar())) {
        if (this.getSym() === "multi") return true
      } else if (ch === NUL) {
        return false
      } else if (ch === "\n") {
        this.putChar(ch)
      }
    }
  }

  private onceMarker() {
    return this.text ? this.mchar : "#"
  }

  private shouldSkipAsOnce() {
    let scope = this.filep
    while (scope && !(scope.file.flags & fileIsBase)) scope = scope.prev
    return this.cursor.file.included > 1 && scope?.file.url?.ext === "h"
  }

  private processFile() {
    if (this.text) {
      this.processText()
      return
    }
    let ifElseGlue = -1
    let norecDefinition = false
    if (this.shouldSkipAsOnce() && !this.onceEscape()) return
    const mchar = this.mchar
    for (;;) {
      this.skipWhitespace(skipCopy)
      const ch = this.nextChar()
      if (ch === mchar) {
        this.popChar()
        const glue = ifElseGlue
        ifElseGlue = -1
        let escaped = false
        const next = this.nextChar()
        if (next === mchar) {
          this.putChar(this.popChar())
          continue
        } else if (next === ":") {
          this.popChar()
          const type = this.nextChar()
          if (type === "#") {
            norecDefinition = true
            continue
          } else if (type === "{") {
            const body = this.getBody()
            this.putChar(mchar)
            this.putChar(":")
            this.putChar("{")
            this.putCstr(body)
            this.putChar("}")
            continue
          } else if (type === "(") {
            const cmd = this.readParens("(", ")", "\\")
            this.expandVerbatimCommand(this.injectVars("command", cmd, undefined, 0))
            continue
          } else if (type === "'") {
            this.insertRawFile(this.getQuotedRawName())
            continue
          }
          this.includeFiles(this.getFilename())
          continue
        } else if (next === "<") {
          this.popChar()
          this.processSymbol(ch)
          continue
        } else if (next === "[") {
          this.popChar()
          const value = this.evalExpr()
          this.expectChar("]")
          this.putCstr(String(value))
          continue
        } else if (next === " ") {
          this.putCstr("#")
          this.copyTillNewline()
          continue
        } else if (next === "{") {
          this.openScope(this.getBody())
          continue
        } else if (next === "(") {
          const cmd = this.readParens("(", ")", "\\")
          this.expandCommand(this.injectVars("command", cmd, undefined, 0))
          continue
        } else if (next === "\\") {
          this.popChar()
          escaped = true
        }
        const name = isSymChar(this.nextChar()) ? this.getSym() : this.getOp()
        if (escaped && isSymChar(name[0] ?? NUL)) {
          this.putCstr("#")
          this.putCstr(name)
          this.copyTillNewline()
          continue
        }
        if (name === "if") {
          const result = this.evalExpr()
          if (this.nextChar() === "\n") this.popChar()
          this.processScope(result !== 0)
          this.skipWhitespace(skipCopy)
          if (this.nextChar() === mchar) ifElseGlue = result
          continue
        } else if (name === "elif") {
          if (glue === -1) this.fatal("Unexpected `#elif`")
          let result: number
          if (glue) {
            result = 1
            this.processScope(false)
          } else {
            result = this.evalExpr()
            if (this.nextChar() === "\n") this.popChar()
            this.processScope(result !== 0)
          }
          this.skipWhitespace(skipCopy)
          if (this.nextChar() === mchar) ifElseGlue = result
          continue
        } else if (name === "else") {
          if (glue === -1) this.fatal("Unexpected `#else`")
          this.processScope(!glue)
          continue
        } else if (name === "endif") {
          this.skipWhitespace(skipNoNewline)
          if (this.nextChar() === "\n") this.popChar()
          continue
        } else if (name === "multi") {
          continue
        } else if (name === "once") {
          if (this.cursor.file.included > 1 && !this.onceEscape()) return
          continue
        } else if (name === "undef") {
          this.skipWhitespace(skipCopy)
          this.undefine(isSymChar(this.nextChar()) ? this.getSym() : this.getOp())
          continue
        } else if (name === "extern") {
          this.skipWhitespace(skipNoNewline)
          this.exportToOuterScope(isSymChar(this.nextChar()) ? this.getSym() : this.getOp())
          continue
        } else if (name === "line" || name === "include") {
          this.putCstr("#")
          this.putCstr(name)
          this.copyTillNewline()
          continue
        }
        const args = this.nextChar() === "(" ? this.readParens("(", ")", "\\") : undefined
        this.skipWhitespace(skipCopy)
        norecDefinition = this.defineFromSource(name, args, norecDefinition)
      } else if (isSymChar(ch)) {
        this.processSymbol(ch)
      } else if (this.isQuote(ch)) {
        const terminator = this.popChar()
        this.putChar(terminator)
        for (;;) {
          const c = this.popChar()
          this.putChar(c)
          if (c === NUL) break
          if (c === terminator) break
          if (c === "\\") this.putChar(this.popChar())
        }
      } else if (this.isOp(ch)) {
        this.processSymbol(ch)
      } else if (ch === NUL) {
        break
      } else {
        this.putChar(this.popChar())
      }
    }
  }

  private defineFromSource(name: string, args: string | undefined, norec: boolean) {
    const row = this.cursor.row
    const col = this.cursor.col
    const filename = this.cursor.file.name
    const flags = { value: norec ? macroNoRecursion : 0 }
    const braced = this.nextChar() === "{"
    let body = this.getBody(flags)
    if (this.text) body = braced ? body.replace(/^[ \t\r]*\n/, "").replace(/\n[ \t\r]*$/, "") : body.replace(/[ \t\r]+$/, "")
    let macro = this.macroTable.get(name)
    if (!macro) macro = this.addMacro(name, args, body, row, col, filename)
    else macro.body = cstr(body)
    if (this.cursor.row !== row) flags.value &= ~macroOneLine
    macro.flags |= flags.value
    if (!(flags.value & macroOneLine)) this.emitPosition()
    return false
  }

  private processSymbol(ch: string) {
    const mchar = this.mchar
    const name = isSymChar(this.nextChar()) ? this.getSym() : this.getOp()
    const macro = this.macroTable.get(name)
    if (ch === mchar) this.skipWhitespace(0)
    if (ch === mchar && this.nextChar() === "=") {
      this.popChar()
      const row = this.cursor.row
      const col = this.cursor.col
      let value = ""
      for (;;) {
        const c = this.popChar()
        if (c === NUL || c === ">") break
        value += c
      }
      this.cursor.row = row
      this.cursor.col = col
      this.assignMacro(name, value, macro)
      return
    }
    if (!macro || (macro.flags & macroNoRecursion && macro.depth)) {
      if (ch === mchar) {
        this.putChar(mchar)
        this.putChar("<")
      }
      this.putCstr(name)
    } else {
      this.callMacro(macro)
      if (ch === mchar && this.nextChar() === ">") this.popChar()
    }
  }

  private isTextStatementAt(offset: number) {
    const c = this.peek(offset)
    if (this.options.definitions === false) return isIdentifierStart(c) && TEXT_CONDITIONALS.has(this.textDirectiveWordAt(offset - 1))
    if (isIdentifierStart(c) || c === "{") return true
    if (c === "\\") return isIdentifierStart(this.peek(offset + 1))
    if (c === ":") {
      const after = this.peek(offset + 1)
      return after !== "(" && after !== "{" && after !== NUL && !isSpace(after)
    }
    return false
  }

  private processText() {
    let ifElseGlue = -1
    let norecDefinition = false
    if (this.shouldSkipAsOnce() && !this.onceEscape()) return
    const mchar = this.mchar
    let lineStart = this.atBufferLineStart()
    for (;;) {
      if (lineStart) {
        lineStart = false
        const blanks = this.blankRunLength(0)
        if (this.peek(blanks) === mchar && this.isTextStatementAt(blanks + 1)) {
          for (let i = 0; i < blanks; i++) this.popChar()
          this.popChar()
          const glue = ifElseGlue
          ifElseGlue = -1
          const outcome = this.processTextStatement(glue, norecDefinition)
          norecDefinition = outcome.norec
          if (outcome.glue !== undefined) ifElseGlue = outcome.glue
          lineStart = outcome.lineStart
          continue
        }
      }
      const ch = this.nextChar()
      if (ch === NUL) break
      if (ch === "\n") {
        this.putChar(this.popChar())
        lineStart = true
        continue
      }
      if (ch === mchar) {
        this.popChar()
        ifElseGlue = -1
        this.processTextInline()
        continue
      }
      if (isSymChar(ch)) {
        this.processTextSymbol()
        continue
      }
      this.putChar(this.popChar())
    }
  }

  private glueAfterScope(result: number) {
    return this.peek(this.blankRunLength(0)) === this.mchar ? result : undefined
  }

  private processTextStatement(
    glue: number,
    norec: boolean,
  ): { lineStart: boolean; norec: boolean; glue?: number } {
    const mchar = this.mchar
    const next = this.nextChar()
    if (next === "{") {
      const body = this.getBody()
        .replace(/^[ \t\r]*\n/, "")
        .replace(/\n[ \t\r]*$/, "\n")
      this.openScope(body)
      return { lineStart: this.consumeRestOfLineIfBlank(), norec }
    }
    if (next === ":") {
      this.popChar()
      if (this.nextChar() === mchar) return { lineStart: true, norec: true }
      if (this.nextChar() === "'") {
        this.insertRawFile(this.getQuotedRawName())
        return { lineStart: this.consumeRestOfLineIfBlank(), norec }
      }
      this.includeFiles(this.getTextFilename())
      return { lineStart: this.consumeRestOfLineIfBlank(), norec }
    }
    if (next === "\\") {
      this.popChar()
      const name = this.getSym()
      this.putVerbatim(mchar)
      this.putCstr(name)
      this.copyTillNewline()
      return { lineStart: true, norec }
    }
    const name = this.getSym()
    if (name === "if" || (name === "elif" && glue === 0)) {
      if (name === "elif" && glue === -1) this.fatal("Unexpected `#elif`")
      const result = this.evalExpr()
      this.consumeRestOfLineIfBlank()
      this.processScope(result !== 0)
      return { lineStart: true, norec, glue: this.glueAfterScope(result) }
    }
    if (name === "elif") {
      if (glue === -1) this.fatal("Unexpected `#elif`")
      this.processScope(false)
      return { lineStart: true, norec, glue: this.glueAfterScope(1) }
    }
    if (name === "else") {
      if (glue === -1) this.fatal("Unexpected `#else`")
      this.consumeRestOfLineIfBlank()
      this.processScope(!glue)
      return { lineStart: true, norec }
    }
    if (name === "endif") return { lineStart: this.consumeRestOfLineIfBlank(), norec }
    if (name === "multi") return { lineStart: this.consumeRestOfLineIfBlank(), norec }
    if (name === "once") {
      if (this.cursor.file.included > 1 && !this.onceEscape()) return { lineStart: false, norec }
      return { lineStart: this.consumeRestOfLineIfBlank(), norec }
    }
    if (name === "undef" || name === "extern") {
      this.skipBlanks()
      const target = this.getSym()
      if (name === "undef") this.undefine(target)
      else this.exportToOuterScope(target)
      return { lineStart: this.consumeRestOfLineIfBlank(), norec }
    }
    const args = this.nextChar() === "(" ? this.readParens("(", ")", "\\") : undefined
    this.skipBlanks()
    this.defineFromSource(name, args, norec)
    return { lineStart: this.consumeRestOfLineIfBlank(), norec: false }
  }

  private processTextInline() {
    const mchar = this.mchar
    const next = this.nextChar()
    if (next === "<") {
      this.popChar()
      this.processTextExplicitSymbol()
    } else if (next === "[") {
      this.popChar()
      const value = this.evalExpr()
      this.expectChar("]")
      this.putCstr(String(value))
    } else if (next === "(") {
      const cmd = this.readParens("(", ")", "\\")
      this.expandCommand(this.injectVars("command", cmd, undefined, 0))
    } else if (next === ":" && this.peek(1) === "(") {
      this.popChar()
      const cmd = this.readParens("(", ")", "\\")
      this.expandVerbatimCommand(this.injectVars("command", cmd, undefined, 0))
    } else if (next === ":" && this.peek(1) === "{") {
      this.popChar()
      this.putVerbatim(cstr(this.getBody()))
    } else if (next === mchar && "<[(:".includes(this.peek(1))) {
      this.popChar()
      let literal = mchar + this.popChar()
      if (literal.endsWith("<")) {
        literal += this.getSym()
        if (this.nextChar() === ">") literal += this.popChar()
      }
      this.putVerbatim(literal)
    } else {
      this.putVerbatim(mchar + this.getSym())
    }
  }

  private processTextExplicitSymbol() {
    const mchar = this.mchar
    if (!isSymChar(this.nextChar())) {
      this.putVerbatim(mchar)
      this.putChar("<")
      return
    }
    const name = this.getSym()
    const blanks = this.blankRunLength(0)
    if (this.peek(blanks) === "=") {
      for (let i = 0; i <= blanks; i++) this.popChar()
      let value = ""
      for (;;) {
        const c = this.popChar()
        if (c === NUL || c === ">") break
        value += c
      }
      this.assignMacro(name, value)
      return
    }
    const macro = this.macroTable.get(name)
    if (!macro) this.options.undefinedName?.(name, this.location())
    if (!macro || (macro.flags & macroNoRecursion && macro.depth)) {
      this.putVerbatim(mchar + "<" + name)
      return
    }
    this.callMacro(macro)
    if (this.nextChar() === ">") this.popChar()
  }

  private processTextSymbol() {
    const name = this.getSym()
    const macro = this.macroTable.get(name)
    if (
      !macro ||
      macro.flags & macroMarkedOnly ||
      (macro.flags & macroNoRecursion && macro.depth) ||
      (macro.nargs !== -1 && this.nextChar() !== "(" && !this.parenless)
    ) {
      this.putCstr(name)
      return
    }
    this.callMacro(macro)
  }

  private openBuffer(name: string, chars: string) {
    const file: CachedFile = {
      name,
      buffer: new Buffer(chars),
      size: chars.length,
      url: undefined,
      included: 0,
      flags: fileIsBuffer,
    }
    this.filep = { file, buffer: file.buffer, ptr: 0, end: chars.length, col: 0, pcol: 0, row: 0, prev: this.filep }
  }

  private closeBuffer() {
    this.filep = this.cursor.prev
  }

  private resolveFile(relativeName: string): string | undefined {
    let name = relativeName
    let nonlocal = false
    if (name[0] === "<") {
      nonlocal = true
      name = name.slice(1)
    }
    let current = this.filep
    while (current && current.file.flags & fileIsBuffer) current = current.prev
    if (!urlParts(name).ext) name += ".h"
    if (nonlocal || !current) return undefined
    const candidate = (current.file.url?.dir ?? "") + name
    return this.options.files?.exists(candidate) ? candidate : undefined
  }

  private emitPosition() {
    if (!this.filep) return
    if (!this.lineNumbers) return
    const row = this.filep.row + 1
    this.positionCount++
    if (this.outCol) this.putChar("\n")
    this.putCstr(`#line ${row} "${this.filep.file.name}"\n`)
  }

  private openFile(relativeName: string) {
    const resolved = this.filep ? this.resolveFile(relativeName) : undefined
    const filename = resolved ?? relativeName
    let file = this.fileTable.get(filename)
    if (!file) {
      const content = this.options.files?.read(filename)
      if (content === undefined) this.fatal(`Couldn't read \`${filename}\``)
      file = {
        name: filename,
        buffer: new Buffer(content + NUL),
        size: content.length,
        url: urlParts(filename),
        included: 0,
        flags: 0,
      }
      this.fileTable.set(filename, file)
    }
    if (this.includeDepth > includeDepthLimit) this.fatal(`Include depth limit reached,\n  while including \`${filename}\``)
    this.step()
    this.includeDepth++
    file.included++
    file.flags |= fileIsBase
    this.filep = { file, buffer: file.buffer, ptr: 0, end: file.size, col: 0, pcol: 0, row: 0, prev: this.filep }
    this.emitPosition()
  }

  private closeFile() {
    this.includeDepth--
    this.filep = this.cursor.prev
    this.emitPosition()
  }

  expandFile2(filename: string) {
    this.openFile(filename)
    this.processFile()
    this.closeFile()
  }

  evaluate(name: string, source: string) {
    this.macroexpand2(name, source, expandNoPosition | expandBaseScope)
  }
}
