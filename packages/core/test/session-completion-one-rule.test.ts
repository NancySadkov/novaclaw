import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { SessionCompletion } from "@novaclaw/core/session/completion"

const PACKAGES = path.resolve(import.meta.dir, "..", "..")
const OWNERS = new Set(["core/src/session/completion.ts", "core/src/session/execution-attempt.ts"])

const sources = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name)
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === "dist" ? [] : sources(target)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.(test|gen)\.tsx?$/.test(entry.name) ? [target] : []
  })

describe("whether a run may end without exit is decided in ONE place", () => {
  test("🔴 no runner spells the settlement mode itself", () => {
    const offenders = fs
      .readdirSync(PACKAGES, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && fs.existsSync(path.join(PACKAGES, entry.name, "src")))
      .flatMap((entry) => sources(path.join(PACKAGES, entry.name, "src")))
      .map((file) => path.relative(PACKAGES, file).replaceAll("\\", "/"))
      .filter((file) => !OWNERS.has(file))
      .filter((file) => /["'](accepted-exit|chat-reply)["']/.test(fs.readFileSync(path.join(PACKAGES, file), "utf8")))
    expect({ offenders, fix: "call SessionCompletion.resolve / modeOf" }).toEqual({ offenders: [], fix: expect.any(String) })
  })

  test("the rule: short chat or an interactive officer that opted out may reply; workers and goals owe exit", () => {
    const officer = (value: Record<string, unknown>) => value as SessionCompletion.Officer
    expect(SessionCompletion.modeOf({ shortChat: true, sessionType: "interactive", officer: undefined })).toBe("chat-reply")
    expect(
      SessionCompletion.modeOf({
        shortChat: false,
        sessionType: "interactive",
        officer: officer({ kind: "agent", operationMode: "interactive", exitReminders: false }),
      }),
    ).toBe("chat-reply")
    expect(
      SessionCompletion.modeOf({
        shortChat: false,
        sessionType: "interactive",
        officer: officer({ kind: "agent", shortChat: true, operationMode: "interactive", exitReminders: false }),
      }),
      "Elara: an Agent still carrying the retired chat flag, opted out",
    ).toBe("chat-reply")
    expect(
      SessionCompletion.modeOf({ shortChat: false, sessionType: "interactive", officer: officer({ kind: "agent" }) }),
    ).toBe("accepted-exit")
    expect(
      SessionCompletion.modeOf({
        shortChat: false,
        sessionType: "sub-agent",
        officer: officer({ kind: "agent", exitReminders: false }),
      }),
    ).toBe("accepted-exit")
    expect(
      SessionCompletion.modeOf({
        shortChat: false,
        sessionType: "interactive",
        officer: officer({ kind: "agent", operationMode: "unattended", exitReminders: false }),
      }),
    ).toBe("accepted-exit")
  })
})
