import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { PermissionActions } from "@novaclaw/core/permission-actions"
import { codeMatches, stripComments } from "./lib/source-scan"

const ROOT = path.resolve(import.meta.dir, "..")

const actionsIn = (file: string): string[] => {
  const raw = fs.readFileSync(path.join(ROOT, file), "utf8")
  const found = [
    ...codeMatches(raw, /action:\s*"([a-zA-Z_.\-]+)"/g).map((match) => match[1]!),
    ...codeMatches(raw, /(?:^|[^\w.])evaluate\(\s*"([a-zA-Z_.\-]+)"/g).map((match) => match[1]!),
  ]
  if (codeMatches(raw, /action:\s*name\b/g).length > 0) {
    const declared = codeMatches(raw, /export const name = "([a-zA-Z_.\-]+)"/g).map((match) => match[1]!)
    if (declared[0] !== undefined) found.push(declared[0])
  }
  return found
}

const files = (dir: string): string[] =>
  fs
    .readdirSync(path.join(ROOT, dir))
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => `${dir}/${name}`)

const toolActions = new Set(files("src/tool").flatMap(actionsIn))

const RULE_SOURCES = [
  "src/permission.ts",
  "src/session/config-resolve.ts",
  "src/plugin/agent.ts",
  "src/session/runner/short-chat.ts",
]

const ruleActions = new Set([...RULE_SOURCES, ...files("../novaclaw/src/tool")].flatMap(actionsIn))

describe("the permission gate vocabulary", () => {
  test("the scan is real — it finds the actions we know are there", () => {
    expect(toolActions.size).toBeGreaterThan(15)
    expect(ruleActions.size).toBeGreaterThan(15)
    expect(toolActions.has("websearch")).toBe(true)
    expect(ruleActions.has("external_directory_write")).toBe(true)
  })

  test("🔴 every action a TOOL asserts is offered", () => {
    const missing = [...toolActions].filter((action) => !PermissionActions.ALL.includes(action)).sort()
    expect(
      missing,
      "a tool gates on these and the rule editor would not offer them — add each to permission-actions.ts",
    ).toEqual([])
  })

  test("🔴 every action a compiled RULE names is offered", () => {
    const missing = [...ruleActions].filter((action) => !PermissionActions.ALL.includes(action)).sort()
    expect(missing, "a compiled ruleset names these — add each to permission-actions.ts").toEqual([])
  })

  test("the list only names things that exist — no aspirational entries", () => {
    const known = new Set([...toolActions, ...ruleActions])
    expect(PermissionActions.ALL.filter((action) => !known.has(action)).sort()).toEqual([])
  })

  const configKeys = (() => {
    const source = stripComments(fs.readFileSync(path.join(ROOT, "src/config/permission.ts"), "utf8"))
    const struct = /const InputObject = Schema\.StructWithRest\(\s*Schema\.Struct\(\{([\s\S]*?)\}\)/.exec(source)
    if (!struct) return []
    return [...struct[1]!.matchAll(/^\s*([a-zA-Z_][a-zA-Z0-9_.\-]*):/gm)].map((match) => match[1]!)
  })()

  const UNSPENT_CONFIG_KEYS: readonly string[] = []

  test("the config-key scan is real — it finds the keys we know are there", () => {
    expect(configKeys.length).toBeGreaterThanOrEqual(8)
    expect(configKeys).toContain("bash")
    expect(configKeys).not.toContain("external_directory")
    expect(configKeys).not.toContain("doom_loop")
    expect(configKeys).not.toContain("question")
  })

  test("🔴 every CONFIG key names an action that exists", () => {
    const known = new Set([...toolActions, ...ruleActions])
    const inert = configKeys
      .filter((key) => !known.has(key) && !PermissionActions.ALL.includes(key))
      .filter((key) => !UNSPENT_CONFIG_KEYS.includes(key))
      .sort()
    expect(
      inert,
      "config/permission.ts names these and nothing evaluates them — a rule a user writes for one can never fire",
    ).toEqual([])
  })

  test("the groups partition the list, with no duplicate and nothing lost", () => {
    const grouped = Object.values(PermissionActions.GROUPS).flatMap((group) => [...group])
    expect(new Set(grouped).size, "an action is in two groups").toBe(grouped.length)
    expect([...PermissionActions.ALL].sort()).toEqual([...grouped].sort())
  })
})
