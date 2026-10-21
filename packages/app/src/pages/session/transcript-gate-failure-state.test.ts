import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

describe("the transcript gate has a state for every value it can hold", () => {
  const SESSION = readFileSync(path.resolve(import.meta.dir, "..", "session.tsx"), "utf8")
  const MODEL_RAW = readFileSync(path.resolve(import.meta.dir, "timeline", "model.ts"), "utf8")
  const code = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]*\/\/.*$/gm, "")
  const MODEL = code(MODEL_RAW)

  test("🔴 the readiness gate renders a fallback — this is the blank screen", () => {
    const anchor = "when={messagesReady() ? params.id : undefined}"
    const at = SESSION.indexOf(anchor)
    expect(at, "the readiness gate has moved — re-derive this anchor").toBeGreaterThan(0)
    const head = SESSION.slice(at, SESSION.indexOf(">", at))
    expect(head, "the transcript gate must offer a fallback for the not-ready state").toContain("fallback=")
  })

  test("🔴 readiness is not derived from the absence of data alone", () => {
    expect(MODEL, "readiness must consult a failure, not only the presence of data").toMatch(
      /failed:\s*createMemo\(\(\)\s*=>\s*outcome\(\)\.error\s*!==\s*undefined\)/,
    )
  })

  test("🔴 a failed read is logged AS the error, not wrapped in an object", () => {
    expect(MODEL).not.toMatch(/console\.error\([^)]*\{[^}]*error[^}]*\}\s*\)/)
    expect(MODEL, "the load failure must be logged so the next occurrence names its cause").toContain(
      'console.error("timeline message load failed", error)',
    )
  })

  test("🔴 a failed read can be retried, because the effect alone never re-runs", () => {
    expect(MODEL, "the model must expose a retry the view can offer").toMatch(/\bretry\b/)
    expect(SESSION, "the failure state must offer the retry to the user").toContain("timeline.retry")
  })

  test("a failure is visible, not merely absent — the invariant this restores", () => {
    expect(SESSION).toContain('data-slot="transcript-unavailable"')
    expect(SESSION).toContain('data-slot="transcript-pending"')
  })
})
