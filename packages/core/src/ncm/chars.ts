export const NUL = "\0"

export const isSpace = (c: string) =>
  c === " " || c === "\t" || c === "\n" || c === "\v" || c === "\f" || c === "\r"

export const isBlank = (c: string) => c === " " || c === "\t" || c === "\r"

export const isDigit = (c: string) => c >= "0" && c <= "9" && c.length === 1

export const isHexDigit = (c: string) => isDigit(c) || (c >= "a" && c <= "f") || (c >= "A" && c <= "F")

export const isLetter = (c: string) => c.length === 1 && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z"))

export const isSymChar = (c: string) => isLetter(c) || isDigit(c) || c === "_"

export const isIdentifierStart = (c: string) => isLetter(c) || c === "_"

export const isQuoteChar = (c: string) => c === '"' || c === "'" || c === "`"

export const placeholderOpen = "﷐"
export const placeholderClose = "﷑"
const placeholderDigitBase = 0xfde0

export const isPlaceholderChar = (c: string) => {
  const code = c.charCodeAt(0)
  return code >= 0xfdd0 && code <= 0xfdef
}

export const isOpChar = (c: string, mchar: string) =>
  c !== NUL &&
  c !== "" &&
  !isSymChar(c) &&
  !isSpace(c) &&
  c !== mchar &&
  c !== "\\" &&
  c !== '"' &&
  c !== "'" &&
  c !== "`" &&
  c !== "(" &&
  c !== ")" &&
  c !== "{" &&
  c !== "}" &&
  c !== ">" &&
  !isPlaceholderChar(c)

export const cstr = (text: string) => {
  const terminator = text.indexOf(NUL)
  return terminator < 0 ? text : text.slice(0, terminator)
}

export const encodePlaceholder = (index: number) => {
  let digits = ""
  for (const hexDigit of index.toString(16)) digits += String.fromCharCode(placeholderDigitBase + parseInt(hexDigit, 16))
  return placeholderOpen + digits + placeholderClose
}

const placeholderPattern = /﷐([﷠-﷯]+)﷑/g

export const substitutePlaceholders = (text: string, values: readonly string[]) =>
  text.replace(placeholderPattern, (whole, digits: string) => {
    let hex = ""
    for (const digit of digits) hex += (digit.charCodeAt(0) - placeholderDigitBase).toString(16)
    const value = values[parseInt(hex, 16)]
    return value === undefined ? whole : value
  })

export const toInt32 = (value: number) => value | 0

const longMax = 2147483647
const longMin = -2147483648

export const strtol = (text: string, start: number, base: 10 | 16) => {
  let index = start
  const at = (i: number) => (i < text.length ? text[i] : NUL)
  while (isSpace(at(index))) index++
  let negative = false
  if (at(index) === "+" || at(index) === "-") {
    negative = at(index) === "-"
    index++
  }
  if (base === 16 && at(index) === "0" && (at(index + 1) === "x" || at(index + 1) === "X") && isHexDigit(at(index + 2)))
    index += 2
  const digitValue = (c: string) => {
    if (isDigit(c)) return c.charCodeAt(0) - 48
    if (base === 16 && c >= "a" && c <= "f") return c.charCodeAt(0) - 87
    if (base === 16 && c >= "A" && c <= "F") return c.charCodeAt(0) - 55
    return -1
  }
  let magnitude = 0
  let digits = 0
  for (;;) {
    const digit = digitValue(at(index))
    if (digit < 0) break
    if (magnitude <= 1e15) magnitude = magnitude * base + digit
    index++
    digits++
  }
  if (!digits) return { value: 0, end: start }
  const signed = negative ? -magnitude : magnitude
  const value = signed > longMax ? longMax : signed < longMin ? longMin : signed
  return { value, end: index }
}
