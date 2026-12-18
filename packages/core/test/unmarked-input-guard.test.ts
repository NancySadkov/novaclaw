import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const PACKAGES = path.resolve(import.meta.dir, "../..")
const ROOTS = ["core/src", "server/src"]
const POSTS = /SessionInput\.admit\(|sessions?\s*\.prompt\(|^\s*\.prompt\(\{/m

const REVIEWED: Record<string, string> = {
  "core/src/session.ts": "the input pipeline itself",
  "server/src/handlers/session.ts": "the person typing in the app: the one source that is rightly unmarked",
  "core/src/session/owner-inbox.ts": "the person answering a colleague from their inbox",
  "core/src/train/setup-request.ts": "the person pressing Train; it asks Nova on their behalf",
  "core/src/community/agent-inbox.ts": "framed text with a swarm origin",
  "core/src/messenger/gateway.ts": "messenger origin with its header",
  "core/src/session/colleague-handoff.ts": "agent and operator origins with their headers",
  "core/src/session/colleague-stall.ts": "a synthetic notice the model receives as a nudge tool result",
  "core/src/session/steering.ts": "marked as an automated check",
  "core/src/schedule/scheduler.ts": "marked as an automated check by the nudge service",
}

const sources = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sources(full)
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : []
  })

describe("a message without a mark is the person, here and now", () => {
  test("every place that posts into a chat is reviewed: it marks its text, carries an origin, or is the person", () => {
    const posting = ROOTS.flatMap((root) => sources(path.join(PACKAGES, root)))
      .filter((file) => POSTS.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(PACKAGES, file).replaceAll("\\", "/"))
      .sort()
    expect(posting).toEqual(Object.keys(REVIEWED).sort())
  })
})
