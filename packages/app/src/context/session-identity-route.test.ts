import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"


const ALLOWED = new Set([
  join("pages", "session", "session-layout.ts"),
  join("pages", "session.tsx"),
  join("context", "session-scope.ts"),
])

const KNOWN = new Set([
  "app.tsx",
  join("components", "dialog-fork.tsx"),
  join("context", "notification.tsx"),
  join("context", "tabs.tsx"),
])

const ROOT = join(import.meta.dir, "..")

function sources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "dist") continue
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) sources(full, out)
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full)
  }
  return out
}

function readsSessionIDFromRoute(text: string): boolean {
  if (!/useParams[(<]/.test(text)) return false
  return text.split("\n").some((l) => /\bparams\.id\b/.test(l) && !l.trimStart().startsWith("//"))
}

const offenders = () =>
  sources(ROOT)
    .filter((file) => !ALLOWED.has(relative(ROOT, file)))
    .filter((file) => readsSessionIDFromRoute(readFileSync(file, "utf8")))
    .map((file) => relative(ROOT, file))

describe("session identity", () => {
  test("🔴 no module adds a NEW instance of reading a session id from the raw route", () => {
    const found = offenders()
    expect(
      found.filter((hit) => !KNOWN.has(hit)),
      `new instances — use useResolvedSessionID() (pages/session/session-layout.ts), or name the ` +
        `file in KNOWN above if it is genuinely a known site moved there:\n` +
        found.map((h) => `  ${h}${KNOWN.has(h) ? "" : "   ← NEW"}`).join("\n"),
    ).toEqual([])
  })

  test("🔴 the known inventory only ever shrinks", () => {
    const found = new Set(offenders())
    const stale = [...KNOWN].filter((hit) => !found.has(hit))
    expect(
      stale,
      `these are fixed or moved — delete them from KNOWN so the blanket rule can take over:\n` +
        stale.map((h) => `  ${h}`).join("\n"),
    ).toEqual([])
  })

  test("the composer's stop and send act on the session the composer renders", () => {
    const submit = readFileSync(join(ROOT, "components", "prompt-input", "submit.ts"), "utf8")
    expect(submit).not.toMatch(/import \{[^}]*useParams[^}]*\} from "@solidjs\/router"/)
    expect(submit).toContain("const sessionID = input.sessionID")
    const prompt = readFileSync(join(ROOT, "components", "prompt-input.tsx"), "utf8")
    expect(prompt).toContain("sessionID: () => props.controls.session.id")
  })
})
