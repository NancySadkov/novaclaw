import { describe, expect, test } from "bun:test"
import path from "node:path"
import { SessionSchema } from "@novaclaw/core/session/schema"
import { workingDirectory } from "./scratch-folder"
import { spawn } from "./supervisor"


const UNREADABLE = "C:/session\u0000folder"
const HERE = path.resolve(import.meta.dir)
const id = SessionSchema.ID.make("ses_presence_guard_probe")

describe("workingDirectory — only a CONFIRMED absence may move a live session", () => {
  test("a folder that is there is returned unchanged", () => {
    expect(String(workingDirectory(id, HERE))).toBe(HERE)
  })

  test("⭐ a folder we could not READ is returned unchanged — the session is NOT relocated", () => {
    expect(String(workingDirectory(id, UNREADABLE))).toBe(UNREADABLE)
  })
})

describe("spawn — the refusal names what we actually observed", () => {
  const lease = { sessionID: id, attemptID: "exe_presence_guard", generation: 1, ownerID: "host-test" }
  const messageFor = (directory: string): string => {
    try {
      spawn({ command: [process.execPath, "-e", ""], lease, directory, force: false })
      return "(it did not refuse)"
    } catch (error) {
      return error instanceof Error ? error.message : String(error)
    }
  }

  test("a folder that is genuinely gone still reads “no longer exists”", () => {
    const message = messageFor(path.join(HERE, "no-such-folder-4b1e7c"))
    expect(message).toContain("no longer exists")
  })

  test("⭐ a folder we could not READ says so, names the errno, and claims nothing", () => {
    const message = messageFor(UNREADABLE)
    expect(message).toContain("I could not read")
    expect(message).toContain("I cannot tell whether it is still there")
    expect(message).toContain("permissions")
    for (const forbidden of ["no longer exists", "is missing", "restored"])
      expect({ forbidden, present: message.includes(forbidden) }).toEqual({ forbidden, present: false })
  })
})
