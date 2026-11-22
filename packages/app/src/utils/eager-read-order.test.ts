import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import ts from "typescript"

const EAGER = new Set([
  "createMemo",
  "createSettledResource",
  "createResource",
  "createComputed",
  "createRenderEffect",
  "createSelector",
])

const SRC = path.join(import.meta.dir, "..")

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sourceFiles(full)
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith(".d.ts") ? [full] : []
  })
}

function boundNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text]
  return name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundNames(element.name)))
}

function referencedNames(node: ts.Node): Set<string> {
  const names = new Set<string>()
  const bound = new Set<string>()
  const visit = (child: ts.Node) => {
    if (ts.isTypeNode(child)) return
    if ((ts.isVariableDeclaration(child) || ts.isParameter(child) || ts.isBindingElement(child)) && !ts.isPropertyName(child.name as ts.Node))
      for (const name of boundNames(child.name)) bound.add(name)
    if ((ts.isVariableDeclaration(child) || ts.isParameter(child) || ts.isBindingElement(child)) && ts.isIdentifier(child.name)) bound.add(child.name.text)
    if ((ts.isFunctionDeclaration(child) || ts.isFunctionExpression(child)) && child.name) bound.add(child.name.text)
    if (ts.isIdentifier(child)) {
      const parent = child.parent
      const isPropertyName =
        (ts.isPropertyAccessExpression(parent) && parent.name === child) ||
        (ts.isPropertyAssignment(parent) && parent.name === child) ||
        (ts.isBindingElement(parent) && parent.propertyName === child) ||
        ((ts.isVariableDeclaration(parent) || ts.isParameter(parent) || ts.isBindingElement(parent)) && parent.name === child)
      if (!isPropertyName) names.add(child.text)
    }
    ts.forEachChild(child, visit)
  }
  visit(node)
  for (const name of bound) names.delete(name)
  return names
}

function eagerCalls(statement: ts.Statement): ts.CallExpression[] {
  const found: ts.CallExpression[] = []
  const visit = (node: ts.Node) => {
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node)) return
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && EAGER.has(node.expression.text)) found.push(node)
    ts.forEachChild(node, visit)
  }
  visit(statement)
  return found
}

type Finding = { file: string; line: number; reads: string; declaredAt: number }

function scanBlock(file: string, source: ts.SourceFile, block: ts.Block, findings: Finding[]) {
  const declaredAt = new Map<string, number>()
  const bodies = new Map<string, ts.Node>()
  block.statements.forEach((statement, index) => {
    if (ts.isVariableStatement(statement))
      for (const declaration of statement.declarationList.declarations) {
        for (const name of boundNames(declaration.name)) declaredAt.set(name, index)
        if (ts.isIdentifier(declaration.name) && declaration.initializer && (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)))
          bodies.set(declaration.name.text, declaration.initializer)
      }
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) bodies.set(statement.name.text, statement.body)
  })
  block.statements.forEach((statement, index) => {
    for (const call of eagerCalls(statement)) {
      const seen = new Set<string>()
      const pending = call.arguments.flatMap((argument) => [...referencedNames(argument)])
      while (pending.length) {
        const name = pending.pop()!
        if (seen.has(name)) continue
        seen.add(name)
        const at = declaredAt.get(name)
        if (at !== undefined && at > index) {
          findings.push({ file: path.relative(SRC, file).replaceAll("\\", "/"), line: source.getLineAndCharacterOfPosition(call.getStart()).line + 1, reads: name, declaredAt: source.getLineAndCharacterOfPosition(block.statements[at]!.getStart()).line + 1 })
          continue
        }
        const body = bodies.get(name)
        if (body) pending.push(...referencedNames(body))
      }
    }
  })
}

function scan(file: string): Finding[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const findings: Finding[] = []
  const visit = (node: ts.Node) => {
    if (ts.isBlock(node)) scanBlock(file, source, node, findings)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return findings
}

function scanText(text: string): Finding[] {
  const source = ts.createSourceFile("probe.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const findings: Finding[] = []
  const visit = (node: ts.Node) => {
    if (ts.isBlock(node)) scanBlock("probe.tsx", source, node, findings)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return findings
}

describe("an eager computation never reads a value declared after it", () => {
  test("🔴 the scan catches a direct read, a read through a helper, and passes the right order", () => {
    expect(scanText(`function A() { const felt = createMemo(() => messages()); const messages = createMemo(() => []) }`)).toHaveLength(1)
    expect(scanText(`function A() { const pick = () => messages(); const felt = createMemo(() => pick()); const messages = createMemo(() => []) }`)).toHaveLength(1)
    expect(scanText(`function A() { const messages = createMemo(() => []); const felt = createMemo(() => messages()) }`)).toHaveLength(0)
    expect(scanText(`function A() { const later = () => messages(); const messages = createMemo(() => []) }`)).toHaveLength(0)
    expect(scanText(`function A() { const felt = createMemo(() => { const messages = 1; return messages }); const messages = createMemo(() => []) }`)).toHaveLength(0)
    expect(scanText(`function A() { const felt = createMemo(() => list.map((messages) => messages)); const messages = createMemo(() => []) }`)).toHaveLength(0)
  })

  test("🔴 no component in the app does it", () => {
    const files = sourceFiles(SRC)
    expect(files.length).toBeGreaterThan(200)
    const findings = files.flatMap(scan)
    expect(findings.map((f) => `${f.file}:${f.line} reads ${f.reads} (declared at line ${f.declaredAt})`)).toEqual([])
  })
})
