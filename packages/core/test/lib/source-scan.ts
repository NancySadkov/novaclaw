import ts from "typescript"

const HASH_COMMENT_LANGUAGES = { ".sh": "shell", ".py": "python" } as const

const hashLanguageOf = (fileName: string) =>
  Object.entries(HASH_COMMENT_LANGUAGES).find(([extension]) => fileName.endsWith(extension))?.[1]

const stripHashComments = (source: string, language: "shell" | "python"): string => {
  const blanked = source.split("")
  let index = 0
  while (index < source.length) {
    const char = source[index]!
    const tripled = language === "python" && (char === '"' || char === "'") && source.startsWith(char.repeat(3), index)
    if (tripled) {
      const close = source.indexOf(char.repeat(3), index + 3)
      index = close === -1 ? source.length : close + 3
      continue
    }
    if (char === '"' || char === "'") {
      const escapes = language === "python" || char === '"'
      index++
      while (index < source.length && source[index] !== char) {
        if (language === "python" && source[index] === "\n") break
        index += escapes && source[index] === "\\" ? 2 : 1
      }
      index++
      continue
    }
    if (char === "\\") {
      index += 2
      continue
    }
    const startsWord = index === 0 || /\s|;/.test(source[index - 1]!) || language === "python"
    if (char === "#" && startsWord) {
      while (index < source.length && source[index] !== "\n") {
        if (source[index] !== "\r") blanked[index] = " "
        index++
      }
      continue
    }
    index++
  }
  return blanked.join("")
}

export const stripComments = (source: string, fileName = "scan.ts"): string => {
  const hashLanguage = hashLanguageOf(fileName)
  if (hashLanguage !== undefined) return stripHashComments(source, hashLanguage)
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const blanked = source.split("")

  const blank = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      if (blanked[i] !== "\n" && blanked[i] !== "\r") blanked[i] = " "
    }
  }

  const visit = (node: ts.Node) => {
    const children = node.getChildren(file)
    if (children.length === 0) {
      for (const range of ts.getLeadingCommentRanges(source, node.getFullStart()) ?? []) {
        blank(range.pos, range.end)
      }
      for (const range of ts.getTrailingCommentRanges(source, node.getEnd()) ?? []) {
        blank(range.pos, range.end)
      }
      return
    }
    for (const child of children) visit(child)
  }
  visit(file)

  return blanked.join("")
}

export const codeMatches = (source: string, pattern: RegExp, fileName = "scan.ts"): RegExpMatchArray[] => {
  const stripped = stripComments(source, fileName)
  const parsed = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const hidden: Array<readonly [number, number]> = []
  const hide = (node: ts.Node): void => {
    hidden.push([node.getStart(parsed), node.getEnd()])
  }
  const visit = (node: ts.Node): void => {
    if (
      node.kind === ts.SyntaxKind.StringLiteral ||
      node.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral ||
      node.kind === ts.SyntaxKind.RegularExpressionLiteral
    ) {
      hide(node)
      return
    }
    if (node.kind === ts.SyntaxKind.TemplateExpression && ts.isTemplateExpression(node)) {
      hide(node.head)
      for (const span of node.templateSpans) {
        hide(span.literal)
        visit(span.expression)
      }
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(parsed)

  return [...stripped.matchAll(pattern)].filter((match) => {
    const start = match.index
    if (start === undefined) return false
    return !hidden.some(([hiddenStart, hiddenEnd]) => start >= hiddenStart && start < hiddenEnd)
  })
}
