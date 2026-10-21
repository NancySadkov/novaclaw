import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { OfficerPrompt } from "./officer-prompt"

describe("OfficerPrompt", () => {
  test("the default carries the working style, and is deterministic", () => {
    const prompt = OfficerPrompt.DEFAULT_OFFICER_PROMPT
    expect(prompt).toContain("Work pragmatically and capably")
    expect(prompt).toContain("Push back on irrational proposals")
    expect(prompt).toContain("Report only what you observed")
    expect(OfficerPrompt.DEFAULT_OFFICER_PROMPT).toBe(prompt)
  })

  test("🔴 no shared persona block is composed any more", () => {
    const template = readFileSync(new URL("./session/context-template.ts", import.meta.url), "utf8")
    expect(template).not.toContain('name: "persona"')
    const config = readFileSync(new URL("./config.ts", import.meta.url), "utf8")
    expect(config).not.toContain("ConfigPersona")
  })
})
