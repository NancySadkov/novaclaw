import { describe, expect, test } from "bun:test"
import { PromptManager } from "./prompt-manager"
import { PromptDelta } from "./prompt-delta"

const input = (os: string, kernelRelease: string): PromptManager.Input => ({
  kind: "agent",
  name: "Geryon",
  title: "Engineer",
  superior: "Lamprias",
  subordinates: [],
  taskBoard: true,
  jobInstructions: "You reconstruct the original HAMGAM.EXE as C in src/HAMMER, one function at a time.",
  os,
  kernelRelease,
  arch: os === "Msys" ? "x86_64" : "x64",
  shell: "C:/msys/usr/bin/bash.exe",
  owner: "nangl",
  unattended: false,
})

describe("PromptDelta.render", () => {
  test("a one-line change announces the line, not the whole system prompt", () => {
    const before = PromptManager.generate(input("Msys", "3.6.10-710e5275.x86_64"))
    const after = PromptManager.generate(input("Windows_NT", "10.0.26200"))

    const announced = PromptDelta.render(before, after)

    expect(announced).toContain("- This instance runs on Msys 3.6.10-710e5275.x86_64 / x86_64.")
    expect(announced).toContain("+ This instance runs on Windows_NT 10.0.26200 / x64.")
    expect(announced).toContain("every other line there still applies")
    expect(announced).not.toContain("Reconstruct HAMGAM")
    expect(announced.length).toBeLessThan(before.length / 4)
  })

  test("an unchanged prompt is passed through untouched", () => {
    const prompt = PromptManager.generate(input("Windows_NT", "10.0.26200"))
    expect(PromptDelta.render(prompt, prompt)).toBe(prompt)
  })

  test("a wholesale rewrite announces the new prompt instead of its own diff", () => {
    const before = "Block one.\n\nBlock two.\n\nBlock three."
    const after = "Entirely different.\n\nNothing in common.\n\nAt all."

    const announced = PromptDelta.render(before, after)

    expect(announced).toContain("mostly not line by line")
    expect(announced).toContain(after)
    expect(announced).not.toContain("Block one.")
  })

  test("only the lines that changed are announced", () => {
    const before = "Kept line.\nDoomed line.\nAnother kept line."
    const after = "Kept line.\nAnother kept line."

    const announced = PromptDelta.render(before, after)

    expect(announced).toContain("- Doomed line.")
    expect(announced).not.toContain("Kept line.")
  })

  test("a long removed line is quoted only where the system copy can be found", () => {
    const long = "reconstruct the original source one function at a time. ".repeat(20)
    const before = PromptManager.generate({ ...input("Windows_NT", "10.0.26200"), jobInstructions: long })
    const after = PromptManager.generate({
      ...input("Windows_NT", "10.0.26200"),
      jobInstructions: "You're an expert at reverse engineering quirky DOS software.",
    })

    const announced = PromptDelta.render(before, after)

    expect(announced, "the new instructions arrive whole - this message is the only copy the agent gets").toContain(
      "+ Job Instructions: You're an expert at reverse engineering quirky DOS software.",
    )
    expect(announced, "the old instructions are not repeated back in full").toContain(
      "- Job Instructions: reconstruct the original source one function at a time.",
    )
    expect(announced).toContain("…")
    expect(announced.length).toBeLessThan(long.length)
  })
})
