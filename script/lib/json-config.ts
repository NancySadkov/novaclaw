
export interface DuplicateKey {
  readonly key: string
  readonly path: string
  readonly lines: readonly number[]
}

interface Frame {
  readonly isObject: boolean
  readonly label: string
  readonly keys: Map<string, number[]>
}

export function duplicateKeys(text: string): DuplicateKey[] {
  const found: DuplicateKey[] = []
  const stack: Frame[] = []
  let line = 1
  let i = 0
  let pendingKey: { name: string; line: number } | undefined
  let lastKey: string | undefined

  const pathHere = () => "$" + stack.map((frame) => frame.label).join("")

  const closeFrame = () => {
    const frame = stack.pop()
    if (frame === undefined || !frame.isObject) return
    const path = pathHere() + frame.label
    for (const [key, lines] of frame.keys) if (lines.length > 1) found.push({ key, path, lines })
  }

  while (i < text.length) {
    const c = text[i]
    if (c === "\n") {
      line++
      i++
      continue
    }
    if (c === " " || c === "\t" || c === "\r") {
      i++
      continue
    }
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++
      continue
    }
    if (c === "/" && text[i + 1] === "*") {
      i += 2
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) {
        if (text[i] === "\n") line++
        i++
      }
      i += 2
      continue
    }
    if (c === '"') {
      const startLine = line
      let value = ""
      i++
      while (i < text.length) {
        const ch = text[i]
        if (ch === "\\") {
          value += text[i + 1] ?? ""
          i += 2
          continue
        }
        if (ch === '"') {
          i++
          break
        }
        if (ch === "\n") line++
        value += ch
        i++
      }
      let j = i
      while (j < text.length && (text[j] === " " || text[j] === "\t" || text[j] === "\r" || text[j] === "\n")) j++
      if (stack.length > 0 && stack[stack.length - 1]?.isObject === true && text[j] === ":")
        pendingKey = { name: value, line: startLine }
      else lastKey = undefined
      continue
    }
    if (c === "{" || c === "[") {
      const label = lastKey !== undefined ? `.${lastKey}` : stack.length > 0 ? "[]" : ""
      stack.push({ isObject: c === "{", label, keys: new Map() })
      lastKey = undefined
      pendingKey = undefined
      i++
      continue
    }
    if (c === "}" || c === "]") {
      closeFrame()
      lastKey = undefined
      pendingKey = undefined
      i++
      continue
    }
    if (c === ":") {
      const frame = stack[stack.length - 1]
      if (pendingKey !== undefined && frame !== undefined) {
        const seen = frame.keys.get(pendingKey.name)
        if (seen === undefined) frame.keys.set(pendingKey.name, [pendingKey.line])
        else seen.push(pendingKey.line)
        lastKey = pendingKey.name
        pendingKey = undefined
      }
      i++
      continue
    }
    if (c === ",") {
      lastKey = undefined
      i++
      continue
    }
    i++
  }
  while (stack.length > 0) closeFrame()
  return found
}

export const describeDuplicate = (file: string, duplicate: DuplicateKey): string =>
  `${file}: "${duplicate.key}" is declared ${duplicate.lines.length}x in ${duplicate.path} ` +
  `(lines ${duplicate.lines.join(", ")}) — only line ${duplicate.lines[duplicate.lines.length - 1]} survives parsing`
