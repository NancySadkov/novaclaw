import fs from "node:fs"
import path from "node:path"
import ts from "typescript"

export interface Crossing {
  readonly file: string
  readonly line: number
  readonly call: string
}

const RUNNERS = /^run(Promise|Sync|Fork|Callback)$/
const CARRIES_CONTEXT = /Effect\.provide\b|Effect\.provideService\b|run\w+With\b/

const isEffectCall = (node: ts.Node, predicate: (method: string) => boolean): string | undefined => {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined
  const receiver = node.expression.expression
  if (!ts.isIdentifier(receiver) || receiver.text !== "Effect") return undefined
  const method = node.expression.name.text
  return predicate(method) ? method : undefined
}

export const scanCrossings = (file: string, sourceText: string): readonly Crossing[] => {
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true)
  const found: Crossing[] = []

  const walkInsideBoundary = (node: ts.Node): void => {
    const runner = isEffectCall(node, (method) => RUNNERS.test(method))
    if (runner) {
      if (!CARRIES_CONTEXT.test(node.getText(source))) {
        found.push({
          file,
          line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
          call: `Effect.${runner}`,
        })
      }
    }
    ts.forEachChild(node, walkInsideBoundary)
  }

  const walk = (node: ts.Node): void => {
    const promise = isEffectCall(node, (method) => method === "promise")
    const argument = promise ? node.getChildren(source) && (node as ts.CallExpression).arguments[0] : undefined
    const isAsyncCallback =
      argument !== undefined &&
      (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) &&
      argument.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) === true
    if (isAsyncCallback && argument) {
      walkInsideBoundary(argument.body)
      return
    }
    ts.forEachChild(node, walk)
  }

  walk(source)
  return found
}

const sourceFiles = (directory: string): readonly string[] => {
  const out: string[] = []
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.name.endsWith(".ts") && !entry.name.includes(".test.")) out.push(full)
    }
  }
  walk(directory)
  return out.sort()
}

export const scanWorkspace = (root: string): readonly Crossing[] => {
  const packages = path.join(root, "packages")
  return fs
    .readdirSync(packages, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const sourceRoot = path.join(packages, entry.name, "src")
      if (!fs.existsSync(sourceRoot)) return []
      return sourceFiles(sourceRoot).flatMap((file) =>
        scanCrossings(path.relative(root, file).replaceAll(path.sep, "/"), fs.readFileSync(file, "utf8")),
      )
    })
}
