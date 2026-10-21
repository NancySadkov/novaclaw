import { describe, expect, test } from "bun:test"
import { ProjectGrounding } from "@novaclaw/core/session/runner/project-grounding"

describe("<env> workspace root", () => {
  test("a drive or filesystem root is NOT reported as the workspace root", () => {
    expect(ProjectGrounding.isInformativeRoot("C:", "C:\Users\nancy\work")).toBe(false)
    expect(ProjectGrounding.isInformativeRoot("C:\\", "C:\Users\nancy\work")).toBe(false)
    expect(ProjectGrounding.isInformativeRoot("/", "/home/nancy/work")).toBe(false)
  })

  test("a root identical to the working directory is not repeated", () => {
    expect(ProjectGrounding.isInformativeRoot("/home/nancy/work", "/home/nancy/work")).toBe(false)
  })

  test("a real project root above the working directory IS reported", () => {
    expect(ProjectGrounding.isInformativeRoot("/home/nancy/repo", "/home/nancy/repo/packages/core")).toBe(true)
    expect(ProjectGrounding.isInformativeRoot("C:\repo", "C:\repo\packages\core")).toBe(true)
  })
})
