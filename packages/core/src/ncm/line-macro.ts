import { NUL, cstr, isQuoteChar, isSpace, isSymChar, strtol } from "./chars"

export const expandLineMacros = (output: string, mchar: string, fallbackFileName: string): string => {
  const text = cstr(output)
  const at = (i: number) => (i < text.length ? text[i] : NUL)
  let fileName: string | undefined
  let row = 1
  let result = ""
  let p = 0
  while (at(p) !== NUL) {
    if (text.startsWith("#line ", p)) {
      const lineStart = p
      const parsed = strtol(text, p + 6, 10)
      row = parsed.value
      let q = parsed.end
      if (at(q) === " ") q++
      let name = ""
      for (; at(q) !== NUL && at(q) !== "\n"; q++) name += at(q)
      fileName = name
      result += text.slice(p, q)
      p = q
      if (at(p) === "\n") {
        result += "\n"
        p++
      }
      for (;;) {
        let probe = p
        while (isSpace(at(probe))) probe++
        if (!text.startsWith("#line ", probe)) break
        let reference = lineStart
        let duplicate = false
        while (at(probe) !== NUL && at(probe) === at(reference)) {
          if (at(probe) === "\n") {
            p = probe + 1
            duplicate = true
            break
          }
          probe++
          reference++
        }
        if (!duplicate) break
      }
      continue
    }
    while (at(p) !== NUL && at(p) !== "\n") {
      if (!isSymChar(at(p))) {
        if (at(p) === mchar && at(p + 1) === ":" && at(p + 2) === "{") {
          p += 3
          for (;;) {
            if (at(p) === NUL) break
            if (at(p) === "}") {
              p++
              break
            }
            if (at(p) === "\\" && (at(p + 1) === "\\" || at(p + 1) === "}")) {
              p++
              result += at(p)
              continue
            }
            if (isQuoteChar(at(p))) {
              const terminator = at(p++)
              result += terminator
              for (; at(p) !== NUL; p++) {
                if (at(p) === "\\") {
                  p++
                  if (at(p) === NUL) break
                  result += at(p)
                } else if (at(p) === terminator) {
                  result += at(p)
                  p++
                  break
                } else {
                  result += at(p)
                }
              }
              continue
            }
            result += at(p)
            p++
          }
          continue
        }
        result += at(p)
        p++
        continue
      }
      let q = p
      while (isSymChar(at(q))) q++
      const word = text.slice(p, q)
      p = q
      if (word === "_LINE_") result += String(row)
      else if (word === "_FILE_") result += fileName ?? `"${fallbackFileName}"`
      else result += word
    }
    if (at(p) === "\n") {
      result += "\n"
      p++
      row++
    }
  }
  return result
}
