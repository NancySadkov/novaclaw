import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Offline } from "@novaclaw/core/offline"
import { stripComments } from "./lib/source-scan"


const CORE = path.resolve(import.meta.dir, "..")


const codeOf = (relative: string): string => stripComments(fs.readFileSync(path.join(CORE, relative), "utf8"))

const RAW_TRANSPORTS: ReadonlyArray<{
  readonly file: string
  readonly why: string
  readonly live: RegExp
}> = [
  {
    file: "src/npm.ts",
    why: "npm runs its own transport (Arborist), so the shared HttpClient cannot see a registry fetch.",
    live: /currentPolicy\(\)\.enabled/,
  },
]

describe("raw transports carry their own live offline guard", () => {
  test("the sweep has real files to look at", () => {
    for (const entry of RAW_TRANSPORTS)
      expect(fs.existsSync(path.join(CORE, entry.file)), `${entry.file} is not in the tree`).toBe(true)
  })

  for (const entry of RAW_TRANSPORTS)
    test(`${entry.file} reads the policy LIVE — ${entry.why}`, () => {
      const code = codeOf(entry.file)
      expect(entry.live.test(code), `${entry.file}: no live policy read matching ${entry.live}`).toBe(true)
      expect(code.includes("loadPolicy("), `${entry.file}: captures loadPolicy — that is the snapshot bug`).toBe(false)
    })

  test("the ledger can only shrink — a site that moved to the shared client must be dropped", () => {
    const stale = RAW_TRANSPORTS.filter((entry) => {
      const code = codeOf(entry.file)
      return !code.includes("fetch(") && !code.includes("arborist.reify") && !code.includes("Arborist")
    })
    expect(
      stale.map((entry) => entry.file),
      "these no longer raw-transport — DELETE their ledger lines",
    ).toEqual([])
  })
})

describe("the guard the ledger is protecting actually refuses", () => {
  const enabled: Offline.Policy = { enabled: true, allowedHosts: new Set<string>() }

  test("a WAN URL is refused, and the refusal names the host", () => {
    const verdict = Offline.checkUrl("https://api.openai.com/v1", enabled)
    expect(verdict.allowed).toBe(false)
    if (!verdict.allowed) expect(verdict.message).toContain("api.openai.com")
  })

  test("loopback is still allowed with airgap ON — an airgapped user's only model is a local one", () => {
    for (const url of ["http://127.0.0.1:8001/v1", "http://localhost:11434/v1"])
      expect(Offline.checkUrl(url, enabled).allowed, url).toBe(true)
  })

  test("with airgap OFF nothing is refused", () => {
    const off: Offline.Policy = { enabled: false, allowedHosts: new Set<string>() }
    expect(Offline.checkUrl("https://api.openai.com/v1", off).allowed).toBe(true)
  })
})
