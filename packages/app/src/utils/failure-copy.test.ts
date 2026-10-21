import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"
import { classifyFailure, describeFailure, failureDescription } from "./failure-copy"

describe("a failure says what was attempted, where, and what to do", () => {
  const fetchFailure = new TypeError("Failed to fetch")

  test("🔴 names the OPERATION, in the user's words", () => {
    const copy = describeFailure(fetchFailure, { operation: "start a chat with Daedalus" })
    expect(copy.headline).toContain("start a chat with Daedalus")
  })

  test("🔴 names WHERE it was attempted", () => {
    const copy = describeFailure(fetchFailure, { operation: "start a chat", target: "spark" })
    expect(copy.headline).toContain("spark")
    expect(copy.remedy).toContain("spark")
  })

  test("🔴 says what the user can DO", () => {
    const copy = describeFailure(fetchFailure, { operation: "start a chat" })
    expect(copy.remedy).toBeDefined()
    expect(copy.remedy).toMatch(/running/i)
  })

  test("🔴 the transport's own words are KEPT — moved behind the sentence, never deleted", () => {
    const copy = describeFailure(fetchFailure, { operation: "start a chat" })
    expect(copy.detail).toContain("Failed to fetch")
    expect(copy.headline).not.toContain("Failed to fetch")
  })

  test("CONTROL — a refusal is not an outage, and says so", () => {
    const copy = describeFailure(new Error("HTTP 401 Unauthorized"), { operation: "start a chat" })
    expect(classifyFailure(new Error("HTTP 401 Unauthorized"))).toBe("rejected")
    expect(copy.remedy).toMatch(/credential|password/i)
    expect(copy.remedy).not.toMatch(/running/i)
  })

  test("CONTROL — an unrecognised fault makes no promise it cannot keep", () => {
    const copy = describeFailure(new Error("kaboom"), { operation: "start a chat" })
    expect(copy.remedy).toBeUndefined()
    expect(copy.detail).toContain("kaboom")
  })

  test("CONTROL — a bare string still yields a usable sentence", () => {
    const copy = describeFailure("something went wrong", { operation: "start a chat" })
    expect(copy.headline).toContain("start a chat")
    expect(copy.detail).toContain("something went wrong")
  })
})

describe("a failure toast is described in sentences, never in the runtime's words", () => {
  test("🔴 an instance that did not answer names the broken connection", () => {
    const description = failureDescription(new TypeError("Failed to fetch"))
    expect(description).toMatch(/connection/i)
    expect(description).not.toContain("Failed to fetch")
    expect(description).not.toContain("TypeError")
  })

  test("a fault the instance authored is kept verbatim, because it was written for a reader", () => {
    expect(failureDescription(new Error("Session not found: ses_nova"))).toBe("Session not found: ses_nova")
  })

  test("CONTROL — a refused credential is not answered with restart advice", () => {
    const description = failureDescription(new Error("HTTP 403 Forbidden"))
    expect(description).toMatch(/credential|password/i)
    expect(description).not.toMatch(/running/i)
  })

  test("CONTROL — a bare throw still produces a sentence rather than `undefined`", () => {
    expect(failureDescription("boom")).toBeTruthy()
  })
})

test("🔴 no failure toast prints the runtime's own words", () => {
  const offenders: string[] = []
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
        if (readFileSync(path, "utf8").includes("description: String(error)")) offenders.push(path)
      }
    }
  }
  walk(join(import.meta.dir, ".."))
  expect(offenders).toEqual([])
})
