import { describe, expect, test } from "bun:test"
import path from "path"
import { fromHome, hostPath } from "./host-path"

describe("a path the model writes, as the host reads it", () => {
  const home = path.join("C:", "Users", "someone")
  test("~ means the home folder, alone or before a separator", () => {
    expect(fromHome("~", home)).toBe(home)
    expect(fromHome("~/", home)).toBe(home)
    expect(fromHome("~/.novaclaw/history.jsonl", home)).toBe(path.join(home, ".novaclaw/history.jsonl"))
    expect(fromHome("~\\notes.md", home)).toBe(path.join(home, "notes.md"))
  })
  test("anything else is left as written", () => {
    expect(fromHome("~other/notes.md", home)).toBe("~other/notes.md")
    expect(fromHome("notes~.md", home)).toBe("notes~.md")
    expect(fromHome("scratch/~/x", home)).toBe("scratch/~/x")
  })
  test("home comes first, then the Bash drive form", () => {
    expect(hostPath("/c/Users/x", "win32", home)).toBe("C:/Users/x")
    expect(hostPath("~/x", "win32", home)).toBe(path.join(home, "x"))
    expect(hostPath("~/x", "linux", "/home/someone")).toBe(path.join("/home/someone", "x"))
  })
})
