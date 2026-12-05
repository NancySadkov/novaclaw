import { NUL, cstr, isDigit, isSpace } from "./chars"

export const parseCommandArgs = (input: string): string[] => {
  const text = cstr(input)
  const at = (i: number) => (i < text.length ? text[i] : NUL)
  const tokens: string[] = []
  let token: string | undefined
  for (let p = 0; ; p++) {
    if (isSpace(at(p))) {
      if (token !== undefined) {
        tokens.push(token)
        token = undefined
      }
      while (isSpace(at(p))) p++
    }
    if (at(p) === NUL) break
    if (at(p) === "\\" && (at(p + 1) === "\\" || isSpace(at(p + 1)))) {
      p++
      token = (token ?? "") + at(p)
    }
    if (at(p) === '"') {
      p++
      if (token !== undefined) {
        tokens.push(token)
        token = undefined
      }
      for (; ; p++) {
        if (at(p) === '"' || at(p) === NUL) {
          if (at(p) === '"') p++
          tokens.push(token ?? "")
          token = undefined
          break
        }
        if (at(p) === "\\" && (at(p + 1) === "\\" || at(p + 1) === '"')) {
          p++
          token = (token ?? "") + at(p)
        } else {
          token = (token ?? "") + at(p)
        }
      }
      if (p > text.length) break
    } else {
      token = (token ?? "") + at(p)
    }
  }
  if (token !== undefined) tokens.push(token)
  return tokens
}

const parseUnsigned = (digits: string) => {
  let value = 0
  let index = 0
  const at = (i: number) => (i < digits.length ? digits[i] : NUL)
  if (at(0) === "0" && (at(1) === "x" || at(1) === "X")) {
    index = 2
    for (;; index++) {
      const c = at(index)
      let digit: number
      if (c >= "0" && c <= "9" && c.length === 1) digit = c.charCodeAt(0) - 48
      else if (c >= "a" && c <= "f" && c.length === 1) digit = c.charCodeAt(0) - 87
      else if (c >= "A" && c <= "F" && c.length === 1) digit = c.charCodeAt(0) - 55
      else break
      value = (value * 16 + digit) % 4294967296
    }
    return value
  }
  for (; isDigit(at(index)); index++) value = (value * 10 + (at(index).charCodeAt(0) - 48)) % 4294967296
  return value
}

export const formatCommand = (args: readonly string[]): string => {
  const format = args[0] ?? ""
  const at = (i: number) => (i < format.length ? format[i] : NUL)
  let result = ""
  let argumentIndex = 1
  for (let p = 0; at(p) !== NUL; ) {
    if (at(p) !== "%") {
      result += at(p)
      p++
      continue
    }
    let padChar = " "
    let padCount = 0
    let forcePlus = false
    let leftJustify = false
    p++
    if (at(p) === "%") {
      result += "%"
      p++
      continue
    }
    for (; at(p) !== NUL; p++) {
      if (at(p) === "0") padChar = "0"
      else if (at(p) === "+") forcePlus = true
      else if (at(p) === "-") leftJustify = true
      else if (at(p) === "?") {
        p++
        padChar = at(p)
        if (padChar === NUL) break
      } else break
    }
    for (; isDigit(at(p)); p++) padCount = padCount * 10 + (at(p).charCodeAt(0) - 48)
    const type = at(p)
    p++
    const argument = cstr(args[argumentIndex++] ?? "")
    const pad = (count: number) => (count > 0 ? padChar.repeat(count) : "")
    if (type === "d" || type === "x" || type === "X") {
      let negative = false
      let digits = argument
      if (digits[0] === "+") digits = digits.slice(1)
      else if (digits[0] === "-") {
        negative = true
        digits = digits.slice(1)
      }
      const value = parseUnsigned(digits)
      const rendered =
        type === "d" ? String(value | 0) : type === "x" ? value.toString(16) : value.toString(16).toUpperCase()
      let sign = ""
      if (negative) {
        padCount -= 1
        sign = "-"
      } else if (forcePlus) {
        padCount -= 1
        sign = "+"
      }
      padCount -= rendered.length
      result += sign + (leftJustify ? rendered + pad(padCount) : pad(padCount) + rendered)
    } else if (type === "s") {
      padCount -= argument.length
      result += leftJustify ? argument + pad(padCount) : pad(padCount) + argument
    } else if (type === NUL) {
      break
    } else {
      result += type
    }
  }
  return result
}
