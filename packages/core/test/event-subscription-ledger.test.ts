import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { stripComments } from "./lib/source-scan"

const ROOT = path.resolve(import.meta.dir, "..", "..", "..")

const SCAN_ROOT = "packages/core/test"

const SELF = "packages/core/test/event-subscription-ledger.test.ts"

const LAZY_SUBSCRIPTION_OWNERS = new Set(["packages/core/test/event.test.ts"])

const LAZY_SUBSCRIPTION = /\bevents?\.(?:subscribe\((?!\s*["'`])|all\(\s*\))/

const SKIP_DIRS = new Set(["node_modules", "dist", "out", "build", "coverage", ".git", ".turbo"])

const collect = (dir: string, out: { readonly name: string; readonly text: string }[]) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collect(full, out)
      continue
    }
    if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".d.ts")) continue
    const name = path.relative(ROOT, full).replaceAll("\\", "/")
    if (name !== SELF) out.push({ name, text: stripComments(fs.readFileSync(full, "utf8")) })
  }
  return out
}

const sources = collect(path.join(ROOT, SCAN_ROOT), [])
const lazySubscribers = sources.filter((source) => LAZY_SUBSCRIPTION.test(source.text)).map((source) => source.name)

describe("a test listens through a subscription that is live before it triggers anything", () => {
  test("no test arms a listener with the lazy event stream; subscribeNow registers it on the spot", () => {
    expect(lazySubscribers.filter((name) => !LAZY_SUBSCRIPTION_OWNERS.has(name))).toEqual([])
  })

  test("the detector still finds the event service's own tests", () => {
    expect(lazySubscribers.filter((name) => LAZY_SUBSCRIPTION_OWNERS.has(name))).toEqual([...LAZY_SUBSCRIPTION_OWNERS])
  })
})
