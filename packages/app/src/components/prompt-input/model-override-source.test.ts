import { describe, expect, test } from "bun:test"
import fs from "fs"
import path from "path"

const submit = fs.readFileSync(path.join(import.meta.dir, "submit.ts"), "utf8")
const local = fs.readFileSync(path.join(import.meta.dir, "..", "..", "context", "local.tsx"), "utf8")
const picker = fs.readFileSync(path.join(import.meta.dir, "..", "dialog-select-model.tsx"), "utf8")
const officerDialog = fs.readFileSync(path.join(import.meta.dir, "..", "officer-settings-screen.tsx"), "utf8")

describe("a chat's model is an override the session owns", () => {
  test("🔴 the composer sends what THIS CHAT picked, never what it resolved to", () => {
    expect(submit).toContain("const picked = input.draft.override")
    expect(submit).toContain("const currentOverride = local.model.override()")
  })

  test("🔴 the kernel session row is the ONE source of truth for the override", () => {
    expect(local).toContain("sync().session.get(session)?.model")
    expect(local).not.toContain("modelFor")
  })

  test("🔴 picking a model for an existing session writes the KERNEL, not a local copy", () => {
    expect(local).toMatch(/\.switchModel\(\{\s*sessionID: session,\s*model: \{/)
    expect(local).toContain(".switchModel({ sessionID: session, model: null })")
  })

  test("🔴 the model control says when a chat overrides its officer, and offers the way back", () => {
    expect(local).toContain("const overridden = ()")
    expect(picker).toContain("model.overridden?.()")
    expect(picker).toContain("dialog.model.override.follow")
  })

  test("re-pointing an officer does NOT silently clear a chat's explicit override", () => {
    expect(officerDialog).not.toContain("switchModel({ sessionID: chat.id, model: null })")
  })
})
