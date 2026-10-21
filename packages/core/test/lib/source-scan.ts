import ts from "typescript"

export const stripComments = (source: string, fileName = "scan.ts"): string => {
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
