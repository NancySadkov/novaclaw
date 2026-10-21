export function stripComments(text: string): string {
  let out = ""
  let i = 0
  let mode: "code" | "line" | "block" | "single" | "double" | "template" = "code"
  while (i < text.length) {
    const c = text[i]!
    const next = text[i + 1]
    if (mode === "code") {
      if (c === "/" && next === "/") {
        mode = "line"
        i += 2
        continue
      }
      if (c === "/" && next === "*") {
        mode = "block"
        i += 2
        continue
      }
      if (c === "'") mode = "single"
      else if (c === '"') mode = "double"
      else if (c === "`") mode = "template"
      out += c
      i += 1
      continue
    }
    if (mode === "line") {
      if (c === "\n") {
        mode = "code"
        out += c
      }
      i += 1
      continue
    }
    if (mode === "block") {
      if (c === "*" && next === "/") {
        mode = "code"
        i += 2
        continue
      }
      if (c === "\n") out += c
      i += 1
      continue
    }
    if (c === "\\") {
      out += "  "
      i += 2
      continue
    }
    if ((mode === "single" && c === "'") || (mode === "double" && c === '"') || (mode === "template" && c === "`"))
      mode = "code"
    out += c
    i += 1
  }
  return out
}
