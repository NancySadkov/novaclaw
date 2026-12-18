import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Presence } from "@novaclaw/core/presence"
import { stripComments } from "./lib/source-scan"


const REPO = path.resolve(import.meta.dir, "..", "..", "..")
const PACKAGES = path.join(REPO, "packages")


type Class = "fallback" | "presence" | "open"

interface Entry {
  readonly file: string
  readonly why: string
  readonly kind: Class
}

const LEDGER: readonly Entry[] = [
  {
    file: "core/src/bundled-tool.ts",
    kind: "fallback",
    why: "selects among the shipped standalone, desktop, and prepared source layouts; the tool consumer validates the chosen file and rejects a missing bundle.",
  },
  {
    file: "core/src/browser/launch.ts",
    kind: "fallback",
    why:
      "picks the first Chromium binary that exists among the platform's candidates, and waits for the browser's " +
      "DevToolsActivePort to appear. A miss means that candidate or that moment is not ready; the caller reports " +
      "which executable it tried, and nothing is concluded about a file.",
  },
  {
    file: "core/src/community/dht.ts",
    kind: "fallback",
    why: "picks the first of several candidate sidecar paths; a miss falls through to the next candidate.",
  },
  {
    file: "core/src/genome/files.ts",
    kind: "fallback",
    why:
      "tells a genome folder by its _genome.json, skips rewriting a gene whose text is unchanged, and picks the next " +
      "unused folder name for a new genome. A wrong miss on a folder opens it as a plain file, which then fails to read " +
      "with the path named; a wrong miss on a gene only rewrites it with the same text.",
  },
  {
    file: "core/src/instance-registry.ts",
    kind: "fallback",
    why: "`existsSafely` decides whether a home is OFFERABLE in a picker; an unreadable home is correctly not offered.",
  },
  {
    file: "core/src/observability/log-file.ts",
    kind: "fallback",
    why: "picks an unused segment file name; a wrong `false` costs a collision the caller already handles.",
  },
  {
    file: "core/src/observability/log-read.ts",
    kind: "fallback",
    why: "includes the active segment in a list when it is there; an omission is a shorter list, not a verdict.",
  },
  {
    file: "core/src/train/lora-package.ts",
    kind: "fallback",
    why:
      "includes the training dataset in an exported LoRA package when the file is there; a wrong `false` ships the " +
      "adapter without its dataset, which import already accepts.",
  },
  {
    file: "core/src/train/service.ts",
    kind: "fallback",
    why:
      "offers a run's epoch file to an export when it is still there; a miss leaves the epoch out of the export, " +
      "which says so, and concludes nothing else.",
  },
  {
    file: "core/src/session/runner/strict.ts",
    kind: "presence",
    why:
      "🔴 FIXED 2026-08-19. `fileExists` fed jh's verifier, which turned a `false` into the model- and " +
      "user-facing verdict “file not found: <path>” — a failed verification built on a permission refusal.",
  },
  {
    file: "core/src/train/box.ts",
    kind: "fallback",
    why:
      "offers the user's standard SSH keys that are there (a miss leaves that key unoffered, and ssh reports the " +
      "refusal), and makes NovaClaw's own key when none is there; a wrong `false` makes ssh-keygen refuse to " +
      "overwrite the key, which is reported, never a silent new key.",
  },
  {
    file: "core/src/util/kill-tree.ts",
    kind: "fallback",
    why: "detects `/proc` to choose a process-walk strategy; a miss selects the other strategy.",
  },
  {
    file: "host/src/host.node.ts",
    kind: "fallback",
    why:
      "classifies a `rename` watch event as create-or-delete. Documented in-file as an inherent race; the " +
      "consumer is a change feed that re-reads, not a claim.",
  },
  {
    file: "http-recorder/src/cassette.ts",
    kind: "fallback",
    why: "test-fixture infrastructure deciding whether a cassette has been recorded yet.",
  },
  {
    file: "novaclaw/src/config/config.ts",
    kind: "fallback",
    why: "skips the managed-config directory when it is not present; an unreadable one is correctly not merged.",
  },
  {
    file: "novaclaw/src/config/managed.ts",
    kind: "fallback",
    why: "skips a macOS plist that is not there while scanning candidates.",
  },
  {
    file: "novaclaw/src/server/routes/instance/httpapi/middleware/workspace-routing.ts",
    kind: "open",
    why:
      "🔴 OPEN, reported 2026-08-19. An unreadable directory answers `InvalidDirectory` → HTTP 400 " +
      "“Directory does not exist: <dir>”, which `app/src/utils/server-errors.ts` matches by literal " +
      "prefix to raise “Project folder is missing … Restore that folder”. Fixing it honestly needs a " +
      "fourth request-plan arm AND a matching client branch AND new copy in 18 i18n bundles, so it is " +
      "pinned rather than half-built.",
  },
  {
    file: "novaclaw/src/util/filesystem.ts",
    kind: "fallback",
    why:
      "`exists()` gates reads (`config/markdown.ts`, `format/formatter.ts`) and " +
      "`writeStream` gates a recursive mkdir. No caller builds a sentence from it.",
  },
]

const sweep = (): string[] => {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name === "gen") continue
        walk(full)
        continue
      }
      if (!/\.tsx?$/.test(entry.name)) continue
      if (/\.(test|spec)\.tsx?$/.test(entry.name)) continue
      const relative = path.relative(PACKAGES, full).replaceAll("\\", "/")
      if (relative === "core/src/presence.ts") continue
      if (/\bexistsSync\s*\(/.test(stripComments(fs.readFileSync(full, "utf8")))) found.push(relative)
    }
  }
  for (const pkg of fs.readdirSync(PACKAGES, { withFileTypes: true })) {
    if (!pkg.isDirectory()) continue
    const src = path.join(PACKAGES, pkg.name, "src")
    if (fs.existsSync(src)) walk(src)
  }
  return found.sort()
}

describe("Presence — the errno decision, made once", () => {
  test("ENOENT and ENOTDIR are the ONLY codes that mean “there is nothing there”", () => {
    expect(Presence.fromErrno("ENOENT")).toBe("absent")
    expect(Presence.fromErrno("ENOTDIR")).toBe("absent")
    expect([...Presence.ABSENT_CODES].sort()).toEqual(["ENOENT", "ENOTDIR"])
  })

  test("⭐ every other errno — and an unknown one — is the INSTRUMENT failing", () => {
    for (const code of ["EACCES", "EPERM", "ELOOP", "EIO", "EBUSY", "ENAMETOOLONG", "EWHATEVER", undefined])
      expect({ code, answer: Presence.fromErrno(code) }).toEqual({ code, answer: "unreadable" })
  })

  test("⭐ `isConfirmedAbsent` is not the negation of `isPresent` — that gap is the whole design", () => {
    const locked = path.join(import.meta.dir, "..", "..", "..")
    expect(Presence.isPresent(locked)).toBe(true)
    const gone = path.join(locked, "no-such-entry-9f3a2b")
    expect(Presence.isPresent(gone)).toBe(false)
    expect(Presence.isConfirmedAbsent(gone)).toBe(true)
    expect(Presence.probe(path.join(import.meta.path, "child"))).toBe("absent")
  })

  test("⭐ a real look that could not be PERFORMED answers `unreadable`, on a real filesystem", () => {
    const reading = Presence.read("C:/no\u0000such")
    expect(reading.answer).toBe("unreadable")
    expect(Presence.isConfirmedAbsent("C:/no\u0000such")).toBe(false)
    expect(Presence.isPresent("C:/no\u0000such")).toBe(false)
    expect(reading.code).toBeDefined()
  })

  test("the two vocabularies agree — an `unreadable` is what `faultEvidence` calls the instrument", () => {
    expect(Presence.evidenceOf("unreadable")).toBe("instrument")
    expect(Presence.evidenceOf("absent")).toBe("subject")
    expect(Presence.evidenceOf("present")).toBe("subject")
  })

  test("`couldNotRead` names the errno and asserts nothing about existence", () => {
    const sentence = Presence.couldNotRead("C:/work/report.md", { answer: "unreadable", code: "EACCES" })
    expect(sentence).toContain("EACCES")
    expect(sentence).toContain("I cannot tell whether it is still there")
    for (const forbidden of ["no longer exists", "is missing", "not found", "does not exist"])
      expect(sentence).not.toContain(forbidden)
  })
})

describe("the ledger — a new presence oracle cannot ship unclassified", () => {
  const swept = sweep()

  test("the sweep found files at all (a silently-empty sweep would pass every assertion below)", () => {
    expect(swept.length).toBeGreaterThan(10)
  })

  test("⭐ every production `existsSync` call site is classified here, and every entry still calls it", () => {
    expect(swept).toEqual([...LEDGER].map((entry) => entry.file).sort())
  })

  test("⭐ every `presence` entry actually reaches `Presence` — the class is not just a label", () => {
    for (const entry of LEDGER.filter((row) => row.kind === "presence")) {
      const code = stripComments(fs.readFileSync(path.join(PACKAGES, entry.file), "utf8"))
      expect({ file: entry.file, usesPresence: /\bPresence\./.test(code) }).toEqual({
        file: entry.file,
        usesPresence: true,
      })
    }
  })

  test("⭐ the known-defect class may only SHRINK", () => {
    expect(LEDGER.filter((entry) => entry.kind === "open").length).toBeLessThanOrEqual(1)
  })

  test("every entry carries a REASON — a ledger of bare paths teaches nobody anything", () => {
    for (const entry of LEDGER)
      expect({ file: entry.file, ok: entry.why.length > 40 }).toEqual({ file: entry.file, ok: true })
  })
})
