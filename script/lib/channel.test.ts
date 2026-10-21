import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import path from "node:path"

import { CHANNELS, resolveChannel } from "@novaclaw/script/channel"


const REPO = path.resolve(import.meta.dir, "../..")
const read = (rel: string) => readFileSync(path.join(REPO, rel), "utf8")

let cachedMentions: string[] | undefined
function filesMentioningChannel(): string[] {
  if (cachedMentions) return cachedMentions
  const proc = spawnSync("git", ["grep", "--untracked", "-l", "-F", "NOVACLAW_CHANNEL", "--", "*.ts", "*.tsx"], {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  })
  if (proc.status !== 0 && proc.status !== 1)
    throw new Error(`git grep failed (${proc.status}): ${proc.stderr || proc.error?.message}`)
  cachedMentions = proc.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.includes("/dist/") && !line.includes("/gen/"))
  return cachedMentions
}

describe("resolveChannel — semantics", () => {
  test("unset and empty mean dev; nothing else is consulted", () => {
    expect([resolveChannel(undefined), resolveChannel("")]).toEqual(["dev", "dev"])
  })

  test("every channel resolves to itself", () => {
    expect(CHANNELS.map((channel) => resolveChannel(channel))).toEqual([...CHANNELS])
  })

  test('"latest" is the prod alias — the divergence that shipped', () => {
    expect(resolveChannel("latest")).toBe("prod")
  })

  test("an unrecognised value THROWS rather than silently becoming dev", () => {
    for (const bad of ["prd", "Dev", "main", "undefined", "true"])
      expect(() => resolveChannel(bad)).toThrow(/is not a channel/)
  })

  test("the env var is read at CALL time, never frozen at import", () => {
    const saved = process.env["NOVACLAW_CHANNEL"]
    try {
      process.env["NOVACLAW_CHANNEL"] = "beta"
      expect(resolveChannel()).toBe("beta")
      process.env["NOVACLAW_CHANNEL"] = "latest"
      expect(resolveChannel()).toBe("prod")
      delete process.env["NOVACLAW_CHANNEL"]
      expect(resolveChannel()).toBe("dev")
    } finally {
      if (saved === undefined) delete process.env["NOVACLAW_CHANNEL"]
      else process.env["NOVACLAW_CHANNEL"] = saved
    }
  })
})

describe("one resolver — the ratchet", () => {
  const DEFINE_SIDE = [
    "packages/app/src/env.d.ts", // type declaration only
    "packages/desktop/src/main/env.d.ts", // type declaration only
    "packages/core/src/installation/version.ts", // reads the DEFINE at runtime — the honest consumer
    "packages/desktop/src/main/constants.ts", // reads the define in the Electron main
    "packages/novaclaw/script/build-node.ts", // WRITES the define, from Script.channel
    "packages/novaclaw/script/build.ts", // WRITES the define, from Script.channel
    "packages/desktop/electron-builder.config.test.ts", // sets the env var as a test fixture
  ]

  const RESOLVER_CONSUMERS = [
    "packages/script/src/index.ts",
    "packages/desktop/scripts/utils.ts",
    "packages/desktop/scripts/predev.ts",
    "packages/desktop/electron-builder.config.ts",
    "packages/desktop/electron.vite.config.ts",
  ]

  test("every consumer imports the shared resolver", () => {
    const importsResolver = (source: string) =>
      /from "(?:@novaclaw\/script\/channel|\.\/channel|\.\/utils)"/.test(source)
    expect(RESOLVER_CONSUMERS.filter((rel) => !importsResolver(read(rel)))).toEqual([])
  })

  test("no consumer re-implements the channel decision", () => {
    const reimplemented = RESOLVER_CONSUMERS.filter(
      (rel) => /===\s*"dev"\s*\|\|/.test(read(rel)) || /raw\s*===\s*"latest"/.test(read(rel)),
    )
    expect(reimplemented).toEqual([])
  })

  test("nothing outside the allowlist reads process.env.NOVACLAW_CHANNEL", () => {
    const allowed = new Set([
      ...DEFINE_SIDE,
      ...RESOLVER_CONSUMERS,
      "packages/script/src/channel.ts",
      "script/lib/channel.test.ts",
    ])
    const offenders = filesMentioningChannel().filter(
      (rel) => !allowed.has(rel) && /(process|Bun)\.env\[?["'.]?NOVACLAW_CHANNEL/.test(read(rel)),
    )
    expect(offenders).toEqual([])
  })

  test("the sweep is not vacuous", () => {
    const mentions = filesMentioningChannel()
    expect(mentions.length).toBeGreaterThan(5)
    expect(mentions).toContain("packages/core/src/installation/version.ts")
    expect(mentions).toContain("packages/script/src/channel.ts")
    expect(/process\.env\["NOVACLAW_CHANNEL"\]/.test(read("packages/script/src/channel.ts"))).toBe(true)
    expect(RESOLVER_CONSUMERS.length).toBeGreaterThan(3)
  })
})
