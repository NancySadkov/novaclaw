import { describe, expect, test } from "bun:test"
import { terminalDiagnosis } from "./terminal-diagnosis"

describe("the diagnosis carries metadata and never output", () => {
  const full = {
    headline: "Connection Lost",
    server: "localhost:4096",
    detail: "Connection dropped unexpectedly (code 1006)",
    ptyID: "pty_fd01841b6001B4gU4x9RJ6utW7",
    shell: "bash",
    cwd: "C:\\Users\\nangl",
    version: "9.9.9",
  }

  test("every field the user can already see is included", () => {
    const text = terminalDiagnosis(full)
    for (const value of Object.values(full)) expect(text).toContain(value)
  })

  test("the signature takes no channel for buffer text at all", () => {
    const keys = Object.keys(full)
    for (const forbidden of ["buffer", "output", "scrollback", "text", "contents"])
      expect(keys).not.toContain(forbidden)
    expect(terminalDiagnosis(full).split("\n").length).toBe(7)
  })

  test("missing fields are omitted rather than printed empty", () => {
    const text = terminalDiagnosis({ headline: "Connection Lost", server: "spark", detail: "closed" })
    expect(text).toBe("NovaClaw terminal — Connection Lost\nInstance  spark\nDetail    closed")
    expect(text).not.toContain("undefined")
  })

  test("the headline follows the actual cause", () => {
    const exited = terminalDiagnosis({ headline: "The shell ended", server: "spark", detail: "exit code 1" })
    expect(exited).toStartWith("NovaClaw terminal — The shell ended")
    expect(exited.toLowerCase()).not.toContain("connection lost")
  })

  test("labels align so it stays readable when pasted into a plain-text field", () => {
    const lines = terminalDiagnosis(full).split("\n").slice(1)
    const columns = lines.map((line) => line.match(/^\S+\s+/)?.[0].length)
    expect(columns.every((column) => column !== undefined)).toBe(true)
    expect(new Set(columns).size).toBe(1)
  })

  test("it names the product, so a pasted report says what it came from", () => {
    expect(terminalDiagnosis(full).startsWith("NovaClaw terminal")).toBe(true)
  })
})
