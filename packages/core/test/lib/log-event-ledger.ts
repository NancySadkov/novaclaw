import fs from "node:fs"
import path from "node:path"
import ts from "typescript"

export type LogSiteKind = "keyed" | "unkeyed"

export interface LogSite {
  readonly kind: LogSiteKind
  readonly name: string
  readonly reserved: boolean
}

export interface LedgerEntry {
  readonly name: string
  readonly count: number
}

const RESERVED_NAMES = new Set(["timestamp", "level", "run", "event", "message", "cause"])

const reusesReservedName = (node: ts.CallExpression): boolean => {
  const [, ...rest] = node.arguments
  for (const argument of rest) {
    if (!ts.isObjectLiteralExpression(argument)) return true
    for (const property of argument.properties) {
      const name =
        property.name === undefined
          ? undefined
          : ts.isIdentifier(property.name)
            ? property.name.text
            : ts.isStringLiteralLike(property.name)
              ? property.name.text
              : undefined
      if (name !== undefined && RESERVED_NAMES.has(name)) return true
    }
  }
  return false
}

const SOURCE_EXTENSIONS = new Set([".cts", ".js", ".jsx", ".mts", ".ts", ".tsx"])

const normalizedArgument = (node: ts.Expression | undefined, source: ts.SourceFile): string => {
  if (node === undefined) return "<no argument>"
  if (ts.isStringLiteralLike(node)) return JSON.stringify(node.text)
  return node.getText(source).replace(/\s+/g, " ").trim()
}

export const scanLogSource = (file: string, sourceText: string): readonly LogSite[] => {
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true)
  const sites: LogSite[] = []

  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAccessExpression(node) &&
      !ts.isCallExpression(node.parent) &&
      node.expression.getText(source) === "Effect" &&
      /^log[A-Z]/.test(node.name.text)
    ) {
      sites.push({
        kind: "unkeyed",
        name: `${file} :: Effect.${node.name.text} (referenced, not called)`,
        reserved: false,
      })
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const receiver = node.expression.expression.getText(source)
      const method = node.expression.name.text
      if (receiver === "Effect" && /^log[A-Z]/.test(method)) {
        sites.push({
          kind: "unkeyed",
          name: `${file} :: Effect.${method}(${normalizedArgument(node.arguments[0], source)})`,
          reserved: reusesReservedName(node),
        })
      } else if (receiver === "Log" && method === "event") {
        sites.push({
          kind: "keyed",
          name: `${file} :: Log.event(${normalizedArgument(node.arguments[0], source)})`,
          reserved: false,
        })
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return sites
}


export interface AttributeSite {
  readonly file: string
  readonly key: string
  readonly name: string
  readonly shape: string
  readonly expression: string
}

export const valueShape = (expression: string): string => expression.replace(/\((?:[^()]|\([^()]*\))*\)/g, "(…)")

export const scanAttributeSource = (file: string, sourceText: string): readonly AttributeSite[] => {
  const source = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true)
  const sites: AttributeSite[] = []
  const bindings = new Map<string, string>()
  const ambiguous = new Set<string>()

  const collectBindings = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer !== undefined) {
      const name = node.name.text
      if (ambiguous.has(name)) return
      const expression = node.initializer.getText(source).replace(/\s+/g, " ").trim()
      if (bindings.has(name)) {
        bindings.delete(name)
        ambiguous.add(name)
      } else {
        bindings.set(name, expression)
      }
    }
    ts.forEachChild(node, collectBindings)
  }

  const resolveNamedNormalization = (expression: string): string => {
    if (!/^[A-Za-z_$][\w$]*$/.test(expression)) return expression
    const binding = bindings.get(expression)
    return binding !== undefined && binding.startsWith("Log.fault(") ? binding : expression
  }

  collectBindings(source)

  const propertyName = (property: ts.ObjectLiteralElementLike): string | undefined =>
    property.name === undefined
      ? undefined
      : ts.isIdentifier(property.name)
        ? property.name.text
        : ts.isStringLiteralLike(property.name)
          ? property.name.text
          : undefined

  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.getText(source) === "Log" &&
      node.expression.name.text === "event"
    ) {
      const [keyArgument, attributeArgument] = node.arguments
      if (keyArgument !== undefined && ts.isStringLiteralLike(keyArgument) && attributeArgument !== undefined) {
        const key = keyArgument.text
        if (ts.isObjectLiteralExpression(attributeArgument)) {
          for (const property of attributeArgument.properties) {
            if (!ts.isPropertyAssignment(property)) continue
            const name = propertyName(property)
            if (name === undefined) continue
            const written = property.initializer.getText(source).replace(/\s+/g, " ").trim()
            const expression = resolveNamedNormalization(written)
            sites.push({ file, key, name, expression, shape: valueShape(expression) })
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(source)
  return sites
}

const sourceFiles = (directory: string): readonly string[] => {
  const found: string[] = []
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile() && SOURCE_EXTENSIONS.has(path.extname(entry.name))) found.push(full)
    }
  }
  walk(directory)
  return found.sort()
}

const LOGGER_IMPLEMENTATION = "packages/schema/src/log.ts"

export const scanPackageSources = (root: string): readonly LogSite[] => {
  const packages = path.join(root, "packages")
  return fs
    .readdirSync(packages, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const sourceRoot = path.join(packages, entry.name, "src")
      if (!fs.existsSync(sourceRoot)) return []
      return sourceFiles(sourceRoot).flatMap((file) => {
        const relative = path.relative(root, file).replaceAll(path.sep, "/")
        if (relative === LOGGER_IMPLEMENTATION) return []
        return scanLogSource(relative, fs.readFileSync(file, "utf8"))
      })
    })
}

export const scanPackageAttributes = (root: string): readonly AttributeSite[] => {
  const packages = path.join(root, "packages")
  return fs
    .readdirSync(packages, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const sourceRoot = path.join(packages, entry.name, "src")
      if (!fs.existsSync(sourceRoot)) return []
      return sourceFiles(sourceRoot).flatMap((file) => {
        const text = fs.readFileSync(file, "utf8")
        if (!text.includes("Log.event(")) return []
        return scanAttributeSource(path.relative(root, file).replaceAll(path.sep, "/"), text)
      })
    })
}

export const countAttributes = (sites: readonly AttributeSite[]): readonly LedgerEntry[] => {
  const counts = new Map<string, number>()
  for (const site of sites) {
    const name = `${site.file} :: ${site.key}.${site.name} = ${site.shape}`
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((left, right) => left.name.localeCompare(right.name))
}

export const countSites = (sites: readonly LogSite[], kind: LogSiteKind): readonly LedgerEntry[] => {
  const counts = new Map<string, number>()
  for (const site of sites) {
    if (site.kind === kind) counts.set(site.name, (counts.get(site.name) ?? 0) + 1)
  }
  return [...counts]
    .map(([name, count]) => ({ name, count }))
    .sort((left, right) => left.name.localeCompare(right.name))
}

export const ledgerFaults = (
  actual: readonly LedgerEntry[],
  ledger: readonly LedgerEntry[],
): { readonly unlisted: readonly string[]; readonly stale: readonly string[] } => {
  const actualCounts = new Map(actual.map((entry) => [entry.name, entry.count]))
  const ledgerCounts = new Map(ledger.map((entry) => [entry.name, entry.count]))
  const names = new Set([...actualCounts.keys(), ...ledgerCounts.keys()])
  const unlisted: string[] = []
  const stale: string[] = []

  for (const name of [...names].sort()) {
    const found = actualCounts.get(name) ?? 0
    const allowed = ledgerCounts.get(name) ?? 0
    if (found > allowed) unlisted.push(name + " (+" + (found - allowed) + " unledgered)")
    if (allowed > found) stale.push(name + " (-" + (allowed - found) + "; drop or decrement the ledger entry)")
  }
  return { unlisted, stale }
}
