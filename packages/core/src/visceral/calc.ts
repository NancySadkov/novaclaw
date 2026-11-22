export * as VisceralCalc from "./calc"

const MAX_EXPRESSION_CHARS = 200
const MAX_DEPTH = 32

const FUNCTIONS: Readonly<Record<string, (value: number) => number>> = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  round: Math.round,
  floor: Math.floor,
  ceil: Math.ceil,
  ln: Math.log,
  log: Math.log10,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
}

const CONSTANTS: Readonly<Record<string, number>> = { pi: Math.PI, e: Math.E }

export const evaluate = (expression: string): number | undefined => {
  const source = expression.replace(/\s+/g, "").replace(/,/g, "").toLowerCase()
  if (source === "" || source.length > MAX_EXPRESSION_CHARS) return undefined
  let at = 0
  let depth = 0
  let failed = false

  const fail = (): number => {
    failed = true
    return Number.NaN
  }

  const primary = (): number => {
    if (++depth > MAX_DEPTH) return fail()
    try {
      const char = source[at]
      if (char === "(") {
        at++
        const inner = sum()
        if (source[at] !== ")") return fail()
        at++
        return inner
      }
      const word = /^[a-z]+/.exec(source.slice(at))?.[0]
      if (word !== undefined) {
        at += word.length
        const apply = FUNCTIONS[word]
        if (apply !== undefined && source[at] === "(") return apply(primary())
        const constant = CONSTANTS[word]
        return constant === undefined ? fail() : constant
      }
      const digits = /^(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?/.exec(source.slice(at))?.[0]
      if (digits === undefined) return fail()
      at += digits.length
      return Number(digits)
    } finally {
      depth--
    }
  }

  const unary = (): number => {
    if (source[at] === "-") {
      at++
      return -unary()
    }
    if (source[at] === "+") {
      at++
      return unary()
    }
    return power()
  }

  const power = (): number => {
    const base = primary()
    if (source[at] === "^" || source.startsWith("**", at)) {
      at += source[at] === "^" ? 1 : 2
      return Math.pow(base, unary())
    }
    return base
  }

  const product = (): number => {
    let value = unary()
    while (!failed && at < source.length) {
      const operator = source[at]
      if (operator === "*" || operator === "×") {
        at++
        value *= unary()
      } else if (operator === "/" || operator === "÷") {
        at++
        value /= unary()
      } else if (operator === "%") {
        at++
        value %= unary()
      } else break
    }
    return value
  }

  function sum(): number {
    let value = product()
    while (!failed && at < source.length) {
      const operator = source[at]
      if (operator === "+") {
        at++
        value += product()
      } else if (operator === "-") {
        at++
        value -= product()
      } else break
    }
    return value
  }

  const value = sum()
  if (failed || at !== source.length || !Number.isFinite(value)) return undefined
  return value
}

export const format = (value: number): string => {
  if (Number.isInteger(value)) return String(value)
  return String(Number(value.toPrecision(12)))
}
