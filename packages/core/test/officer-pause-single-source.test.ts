import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"

const PACKAGES = path.resolve(import.meta.dir, "..", "..")
const SOURCE_ROOTS = ["core/src", "novaclaw/src", "server/src"].map((root) => path.join(PACKAGES, root))

const OWNS_THE_FLAG = ["core/src/agent.ts", "core/src/config-store-write.ts"]

const ownFlagReads = (code: string): string[] => {
  const folded = [...code.matchAll(/(?:const|let)\s+(\w+)\s*(?::[^=]+)?=\s*(?:\w+\s*===?[^?]+\?\s*undefined\s*:\s*)?(?:AgentConfigStore\.)?fold\(/g)].map(
    (match) => match[1]!,
  )
  const names = folded.length === 0 ? "" : `|\\b(?:${folded.join("|")})`
  const pattern = new RegExp(`(?:fold\\((?:[^()]|\\([^()]*\\))*\\)${names})\\??\\.disabled\\b`, "g")
  return [...code.matchAll(pattern)].map((match) => match[0])
}

const sourceFiles = (root: string): string[] =>
  fs.existsSync(root)
    ? fs
        .readdirSync(root, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".ts") && !name.includes(".test.") && !name.includes(`${path.sep}gen${path.sep}`))
        .map((name) => path.join(root, name))
    : []

const files = SOURCE_ROOTS.flatMap(sourceFiles).map((file) => ({
  name: path.relative(PACKAGES, file).split(path.sep).join("/"),
  reads: ownFlagReads(stripComments(fs.readFileSync(file, "utf8"), file)),
}))

describe("an officer's pause has one source", () => {
  test("nothing outside the derivation reads an officer's own stored flag as its pause", () => {
    const offenders = files.filter((file) => !OWNS_THE_FLAG.includes(file.name) && file.reads.length > 0)
    expect(
      offenders.map((file) => `${file.name}: ${file.reads.join(", ")}`),
      "an officer paused by its superior has no flag of its own; use AgentConfigStore.paused or AgentV2.effectivePausedFromStored",
    ).toEqual([])
  })

  test("the guard catches the host gate that kept a superior-paused manager running", () => {
    const keptLampriasRunning = `const config =
          agent === undefined ? undefined : AgentConfigStore.fold((yield* agentConfig.agents())[agent] ?? [])
        if (!config?.disabled && !(yield* WorkProjects.held(database.db, sessionID))) return false`
    expect(ownFlagReads(keptLampriasRunning)).toEqual(["config?.disabled"])
    expect(ownFlagReads(`if (AgentConfigStore.fold(stored[id] ?? [])?.disabled === true) continue`)).toHaveLength(1)
  })

  test("the guard can still see the flag where it is owned", () => {
    expect(files.find((file) => file.name === "core/src/config-store-write.ts")?.reads.length).toBeGreaterThan(0)
  })
})
