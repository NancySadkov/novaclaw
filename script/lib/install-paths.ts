import { readFileSync } from "node:fs"
import { join } from "node:path"
import ts from "typescript"

export type Manager = "bun" | "npm" | "pnpm" | "yarn"

const MANAGERS: readonly string[] = ["bun", "npm", "pnpm", "yarn"]
const isManager = (value: string): value is Manager => MANAGERS.includes(value)

export type InstallInvocation = {
  readonly file: string
  readonly line: number
  readonly manager: Manager
  readonly subcommand: string
  readonly command: string
  readonly kind: "bare" | "specifier"
  readonly frozen: boolean
}

export const SCAN_GLOBS: readonly string[] = [
  "*.sh",
  "*.ps1",
  "*.cmd",
  "*.bat",
  "script/**/*.{ts,sh,ps1,cmd,bat}",
  "packages/*/script/**/*.{ts,sh,ps1,cmd,bat}",
  "packages/*/scripts/**/*.{ts,sh,ps1,cmd,bat}",
  "packages/sdk/js/script/**/*.{ts,sh,ps1,cmd,bat}",
  "package.json",
  "script/package.json",
  "packages/*/package.json",
  "packages/sdk/js/package.json",
]

const EXCLUDED_SEGMENTS = ["node_modules/", "/dist/", "/tmp/", "/.turbo/", "/fixture/", "/fixtures/"]

const isTestFile = (relative: string): boolean => /\.(test|spec)\.[cm]?[jt]sx?$/.test(relative)

const VALUE_FLAGS = new Set(["--cwd", "--config", "--filter", "--backend", "--registry", "--os", "--cpu", "-c", "-p"])

const TERMINATORS = /^(\||\|\||&&|;|&|>|>>|<|2>&1|\)|\}|\/\/|\/\*)/

export function stripComments(source: string, language: "ts" | "shell"): string {
  let text = source
  if (language === "ts") {
    const source = ts.createSourceFile("build.ts", text, ts.ScriptTarget.Latest, false)
    const ranges = new Map<number, ts.CommentRange>()
    const visit = (node: ts.Node) => {
      for (const range of [
        ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
        ...(ts.getTrailingCommentRanges(text, node.end) ?? []),
      ])
        ranges.set(range.pos, range)
      for (const child of node.getChildren(source)) visit(child)
    }
    visit(source)
    for (const range of [...ranges.values()].sort((left, right) => right.pos - left.pos))
      text =
        text.slice(0, range.pos) + text.slice(range.pos, range.end).replace(/[^\r\n]/g, " ") + text.slice(range.end)
    return text
  }
  return text
    .split("\n")
    .map((line) => {
      const index = line.search(/(^|[^$\w])#/)
      const withoutComment = index === -1 ? line : line.slice(0, line[index] === "#" ? index : index + 1)
      return blankShellStrings(withoutComment)
    })
    .join("\n")
}

function blankShellStrings(line: string): string {
  let out = ""
  let quote: string | undefined
  for (const character of line) {
    if (quote === undefined) {
      out += character
      if (character === '"' || character === "'") quote = character
      continue
    }
    if (character === quote) {
      out += character
      quote = undefined
      continue
    }
    out += " "
  }
  return out
}

function classify(
  manager: Manager,
  subcommand: string,
  rest: string,
): { kind: "bare" | "specifier"; frozen: boolean; command: string } {
  const tokens: string[] = []
  for (const raw of (rest.split("`")[0] ?? "").split(/\s+/)) {
    if (raw.length === 0) continue
    if (TERMINATORS.test(raw)) break
    tokens.push(raw)
  }
  const command = [manager, subcommand, ...tokens].join(" ")
  let kind: "bare" | "specifier" = subcommand === "add" ? "specifier" : "bare"
  let frozen = false
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!.replace(/^["']|["'],?$/g, "")
    if (token.startsWith("-")) {
      if (token === "--frozen-lockfile" || token === "--immutable") frozen = true
      if (VALUE_FLAGS.has(token)) index += 1
      continue
    }
    if (token.length > 0) kind = "specifier"
  }
  if (manager === "npm" && subcommand === "ci") frozen = true
  return { kind, frozen, command }
}

const SHELL_PATTERN = /(?<![\w./-])(bun|npm|pnpm|yarn)\s+(install|add|ci)(?![\w-])([^\n]*)/g
const ARRAY_PATTERN = /\[\s*"(bun|npm|pnpm|yarn)"\s*,\s*"(install|add|ci)"((?:\s*,\s*[^\]\n]*)*)\]/g

function scanText(file: string, text: string, language: "ts" | "shell"): InstallInvocation[] {
  const code = stripComments(text, language)
  const found: InstallInvocation[] = []
  const lineOf = (offset: number) => code.slice(0, offset).split("\n").length

  for (const match of code.matchAll(SHELL_PATTERN)) {
    const [, manager = "", subcommand = "", rest = ""] = match
    if (!isManager(manager)) continue
    found.push({ file, line: lineOf(match.index), manager, subcommand, ...classify(manager, subcommand, rest) })
  }
  for (const match of code.matchAll(ARRAY_PATTERN)) {
    const [, manager = "", subcommand = "", rest = ""] = match
    if (!isManager(manager)) continue
    found.push({
      file,
      line: lineOf(match.index),
      manager,
      subcommand,
      ...classify(manager, subcommand, rest.replaceAll(",", " ")),
    })
  }
  return found
}

type Manifest = { readonly scripts?: Readonly<Record<string, string>> }

export function scanInstallInvocations(root: string): InstallInvocation[] {
  const files = new Set<string>()
  for (const pattern of SCAN_GLOBS)
    for (const hit of new Bun.Glob(pattern).scanSync({ cwd: root, onlyFiles: true, dot: false })) {
      const relative = hit.replaceAll("\\", "/")
      if (EXCLUDED_SEGMENTS.some((segment) => `/${relative}`.includes(segment))) continue
      if (isTestFile(relative)) continue
      files.add(relative)
    }

  const found: InstallInvocation[] = []
  for (const file of [...files].sort()) {
    const text = readFileSync(join(root, file), "utf8")
    if (file.endsWith("package.json")) {
      const scripts = (JSON.parse(text) as Manifest).scripts ?? {}
      for (const [name, body] of Object.entries(scripts))
        for (const hit of scanText(file, body, "shell"))
          found.push({ ...hit, line: 0, command: `${name}: ${hit.command}` })
      continue
    }
    found.push(...scanText(file, text, file.endsWith(".ts") ? "ts" : "shell"))
  }
  return found
}

export const invocationKey = (invocation: InstallInvocation): string => `${invocation.file} :: ${invocation.command}`

export function bunfigFreezesLockfile(bunfigPath: string): boolean {
  const code = stripComments(readFileSync(bunfigPath, "utf8"), "shell")
  let inInstall = false
  for (const raw of code.split("\n")) {
    const line = raw.trim()
    if (line.startsWith("[")) {
      inInstall = line.startsWith("[install]")
      continue
    }
    if (inInstall && /^frozenLockfile\s*=\s*true\s*$/.test(line)) return true
  }
  return false
}
