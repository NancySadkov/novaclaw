import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


const ROOT = path.resolve(import.meta.dir, "..", "..", "..")

const SCAN_ROOTS = ["packages", "script"] as const

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  "build",
  "coverage",
  "gen", // generated SDK client — never hand-edited (AGENTS.md → Known pitfalls #7)
  ".git",
  ".claude", // agent worktrees: copies of this tree, not this tree
  "third-party",
  ".turbo",
  ".vite",
  "playwright-report",
  "test-results",
])

const EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".json",
  ".jsonc",
  ".md",
  ".css",
  ".html",
  ".sql",
  ".yml",
  ".yaml",
  ".toml",
  ".sh",
])

interface Source {
  readonly name: string
  readonly text: string
}

function collect(dir: string, out: Source[]): Source[] {
  let entries: fs.Dirent[]
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) collect(full, out)
      continue
    }
    if (!entry.isFile()) continue
    const dot = entry.name.lastIndexOf(".")
    if (dot <= 0 || !EXTENSIONS.has(entry.name.slice(dot))) continue
    out.push({ name: path.relative(ROOT, full).replaceAll("\\", "/"), text: fs.readFileSync(full, "utf8") })
  }
  return out
}

const sources = SCAN_ROOTS.reduce<Source[]>((acc, root) => collect(path.join(ROOT, root), acc), [])


const TAB = 0x09
const LINE_FEED = 0x0a
const CARRIAGE_RETURN = 0x0d
const BACKSLASH = 0x5c

const isNul = (cp: number) => cp === 0x0000

const isC0Control = (cp: number) =>
  ((cp > 0x0000 && cp <= 0x001f) || cp === 0x007f) && cp !== TAB && cp !== LINE_FEED && cp !== CARRIAGE_RETURN

const isInvisibleFormat = (cp: number) =>
  cp === 0x00ad ||
  cp === 0x180e ||
  (cp >= 0x200b && cp <= 0x200f) ||
  cp === 0x2028 ||
  cp === 0x2029 ||
  (cp >= 0x202a && cp <= 0x202e) ||
  (cp >= 0x2060 && cp <= 0x2064) ||
  (cp >= 0x2066 && cp <= 0x2069) ||
  cp === 0xfeff

const isConfusableLetter = (cp: number) => (cp >= 0x0370 && cp <= 0x03ff) || (cp >= 0x0400 && cp <= 0x04ff)

const isAsciiLetter = (cp: number) => (cp >= 0x0041 && cp <= 0x005a) || (cp >= 0x0061 && cp <= 0x007a)

const isWordCharacter = (cp: number) =>
  isAsciiLetter(cp) ||
  (cp >= 0x0030 && cp <= 0x0039)  ||
  cp === 0x005f  ||
  cp === 0x0024  ||
  isConfusableLetter(cp)

const isMojibakeLead = (cp: number) => cp === 0x00e2
const isMojibakeFollow = (cp: number) => cp === 0x20ac

const NUL_CLASS = "a raw NUL"
const C0_CLASS = "a C0 control"
const INVISIBLE_CLASS = "an invisible format character"
const MIXED_SCRIPT_CLASS = "a mixed-script word"
const MOJIBAKE_CLASS = "UTF-8 decoded as cp1252 (mojibake)"
const CLASS_NAMES = new Set([NUL_CLASS, C0_CLASS, INVISIBLE_CLASS, MIXED_SCRIPT_CLASS, MOJIBAKE_CLASS])

const codePointName = (cp: number) => `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`

function findingsIn(text: string): string[] {
  const perClass = new Map<string, Map<number, { count: number; first: number }>>()
  const mixedWords: string[] = []
  let line = 1
  let afterBackslash = false
  let wordStart = -1
  let wordLine = 1
  let wordHasAscii = false
  let wordHasConfusable = false

  const note = (what: string, cp: number) => {
    let points = perClass.get(what)
    if (points === undefined) {
      points = new Map()
      perClass.set(what, points)
    }
    const seen = points.get(cp)
    if (seen === undefined) points.set(cp, { count: 1, first: line })
    else seen.count++
  }

  const closeWord = (end: number) => {
    if (wordStart !== -1 && wordHasAscii && wordHasConfusable)
      mixedWords.push(`${JSON.stringify(text.slice(wordStart, end))} (line ${wordLine})`)
    wordStart = -1
    wordHasAscii = false
    wordHasConfusable = false
  }

  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i)

    if (isNul(cp)) note(NUL_CLASS, cp)
    else if (isC0Control(cp)) note(C0_CLASS, cp)
    else if (isInvisibleFormat(cp)) note(INVISIBLE_CLASS, cp)
    if (isMojibakeLead(cp) && isMojibakeFollow(text.charCodeAt(i + 1))) note(MOJIBAKE_CLASS, cp)

    if (!afterBackslash && isWordCharacter(cp)) {
      if (wordStart === -1) {
        wordStart = i
        wordLine = line
      }
      if (isAsciiLetter(cp)) wordHasAscii = true
      if (isConfusableLetter(cp)) wordHasConfusable = true
    } else closeWord(i)

    afterBackslash = cp === BACKSLASH
    if (cp === LINE_FEED) line++
  }
  closeWord(text.length)

  const out: string[] = []
  for (const what of [NUL_CLASS, C0_CLASS, INVISIBLE_CLASS, MOJIBAKE_CLASS]) {
    const points = perClass.get(what)
    if (points === undefined) continue
    out.push(
      `${what}: ${[...points]
        .map(([cp, { count, first }]) => `${codePointName(cp)} x${count} (first at line ${first})`)
        .join(", ")}`,
    )
  }
  if (mixedWords.length > 0) out.push(`${MIXED_SCRIPT_CLASS}: ${mixedWords.join(", ")}`)
  return out
}

const classesOf = (text: string) => findingsIn(text).map((line) => line.slice(0, line.indexOf(":")))

const LEDGER = new Map<string, { readonly classes: ReadonlyArray<string>; readonly reason: string }>([
  [
    "packages/core/test/messenger-irc.test.ts",
    {
      classes: [C0_CLASS],
      reason:
        "PENDING (U6, filed): line 99 builds a CTCP fixture with the two U+0001 delimiter bytes written " +
        "raw inside a string literal. The BYTES are genuinely required — CTCP frames its payload with " +
        "them — but the escaped spelling is the identical value and is readable. Fix: escape both.",
    },
  ],
])

const REPAIRED: ReadonlyArray<readonly [string, string]> = [
  ["packages/llm/src/protocols/utils/tool-recovery.ts", "\\x00"],
  ["packages/app/src/constants/links.test.ts", "\\x00"],
  ["packages/core/src/messenger/pace.ts", "perCall"],
]


describe("the sweep", () => {
  test("actually has the repository to look at", () => {
    expect(sources.length).toBeGreaterThan(2_000)
  })

  test("crosses every package boundary, and includes test files", () => {
    const names = new Set(sources.map((file) => file.name))
    for (const name of [
      "packages/llm/src/protocols/utils/tool-recovery.ts",
      "packages/app/src/constants/links.test.ts",
      "packages/core/src/messenger/pace.ts",
      "packages/core/test/steer-provenance.test.ts",
      "packages/protocol/test/context-key-uniqueness.test.ts",
      "script/test.ts",
    ])
      expect(names, `${name} is not in the sweep`).toContain(name)
    expect(sources.filter((file) => file.name.endsWith(".test.ts")).length).toBeGreaterThan(100)
    expect(new Set(sources.map((file) => file.name.split("/")[1])).size).toBeGreaterThan(5)
  })

  test("excludes binary assets by extension, without failing to reach the package holding them", () => {
    const assets = path.join(ROOT, "packages", "ui", "src", "assets")
    expect(fs.existsSync(assets), "packages/ui/src/assets moved — re-check this exclusion").toBe(true)
    expect(fs.readdirSync(assets, { recursive: true }).length).toBeGreaterThan(500)
    expect(sources.filter((file) => file.name.startsWith("packages/ui/src/assets/"))).toEqual([])
    expect(sources.filter((file) => file.name.startsWith("packages/ui/src/")).length).toBeGreaterThan(50)
  })

  test("this guard is subject to itself", () => {
    const self = sources.find((file) => file.name === "packages/core/test/invisible-characters.test.ts")
    expect(self, "this test file is not in its own sweep").toBeDefined()
    expect(findingsIn(self!.text)).toEqual([])
  })
})


describe("source files stay visible to the tools that read them", () => {
  test("no unledgered file carries an invisible or confusable character", () => {
    const offenders = sources
      .filter((file) => !LEDGER.has(file.name))
      .flatMap((file) => {
        const found = findingsIn(file.text)
        return found.length === 0 ? [] : [`${file.name} → ${found.join("; ")}`]
      })
      .sort()
    expect(offenders).toEqual([])
  })

  test("the ledger can only SHRINK — a fixed or vanished entry must be deleted from it", () => {
    const stale: string[] = []
    for (const [name, entry] of LEDGER) {
      const file = sources.find((item) => item.name === name)
      if (file === undefined) {
        stale.push(`${name} (no longer in the sweep — drop the ledger row)`)
        continue
      }
      const found = new Set(classesOf(file.text))
      for (const cls of entry.classes)
        if (!found.has(cls)) stale.push(`${name} (no longer carries ${cls} — drop it from the ledger row)`)
    }
    expect(stale).toEqual([])
  })

  test("no ledger row sanctions a raw NUL, and every row names a real class", () => {
    const bad = [...LEDGER].flatMap(([name, entry]) =>
      entry.classes.filter((cls) => cls === NUL_CLASS || !CLASS_NAMES.has(cls)).map((cls) => `${name} → ${cls}`),
    )
    expect(bad).toEqual([])
  })

  test("every ledger row carries a reason someone can act on", () => {
    for (const [name, entry] of LEDGER) expect(entry.reason.length, name).toBeGreaterThan(80)
  })

  test("the repaired files stayed repaired", () => {
    const regressed: string[] = []
    for (const [name, expected] of REPAIRED) {
      const file = sources.find((item) => item.name === name)
      if (file === undefined) regressed.push(`${name} (missing from the sweep)`)
      else if (!file.text.includes(expected)) regressed.push(`${name} (no longer contains ${expected})`)
    }
    expect(regressed).toEqual([])
  })
})


describe("the guard actually bites (negative control)", () => {
  const nul = String.fromCharCode(0x0000)
  const ctcp = String.fromCharCode(0x0001)
  const bom = String.fromCharCode(0xfeff)
  const zeroWidthSpace = String.fromCharCode(0x200b)
  const rightToLeftOverride = String.fromCharCode(0x202e)
  const cyrillicC = String.fromCharCode(0x0421)

  test("each class matches the copy it was written for", () => {
    expect(classesOf(`const key = \`\${a}${nul}\${b}\``)).toEqual([NUL_CLASS])
    expect(classesOf(`params: ["nova", "${ctcp}VERSION${ctcp}"]`)).toEqual([C0_CLASS])
    expect(classesOf(`markdown.replace(/^${bom}/, "")`)).toEqual([INVISIBLE_CLASS])
    expect(classesOf(`const a${zeroWidthSpace}b = 1`)).toEqual([INVISIBLE_CLASS])
    expect(classesOf(`// ${rightToLeftOverride} a Trojan Source reordering`)).toEqual([INVISIBLE_CLASS])
    expect(classesOf(` * \`per${cyrillicC}all\` overrides the typing speed`)).toEqual([MIXED_SCRIPT_CLASS])
  })

  test("a failure names the character and the line", () => {
    expect(findingsIn(`line one\nconst key = \`\${a}${nul}\${b}\``)).toEqual(["a raw NUL: U+0000 x1 (first at line 2)"])
    expect(findingsIn(`\n\n * \`per${cyrillicC}all\``)).toEqual([`a mixed-script word: "per${cyrillicC}all" (line 3)`])
    expect(findingsIn(`\n\n * \`per${cyrillicC}all\``)[0]).not.toContain("perCall")
  })

  test("it does NOT fire on the fixed spelling, on ordinary whitespace, or on visible punctuation", () => {
    expect(findingsIn(`const key = \`\${a}\\x00\${b}\``)).toEqual([])
    expect(findingsIn(`if (raw.includes("\\x00"))`)).toEqual([])
    expect(findingsIn("a\tb\r\nc\n")).toEqual([])
    expect(findingsIn("// ⚠️ the sweep — one hand · → … ─────")).toEqual([])
  })

  test("it does NOT fire on legitimate non-ASCII text, which is why the rule is keepable", () => {
    expect(findingsIn(`const счёт: Record<string, number> = { heavy: 0 }`)).toEqual([])
    expect(findingsIn(`"language.ru": "Русский", "language.uk": "Українська",`)).toEqual([])
    expect(findingsIn(`"محطة طرفية {{number}}", "ターミナル {{number}}", "ไทย"`)).toEqual([])
  })

  test("a backslash escape does not fuse with the script that follows it", () => {
    const escapeN = String.fromCharCode(BACKSLASH) + "n"
    expect(findingsIn(`"restart": "Saved.${escapeN}Перезапустите приложение."`)).toEqual([])
    expect(classesOf(`"x" + ${String.fromCharCode(BACKSLASH)}${zeroWidthSpace}`)).toEqual([INVISIBLE_CLASS])
  })

  test("an unledgered offender is what the sweep reports", () => {
    const synthetic: Source = { name: "packages/somewhere/rogue.ts", text: `const k = \`\${a}${nul}\${b}\`` }
    const offenders = [synthetic]
      .filter((file) => !LEDGER.has(file.name))
      .flatMap((file) => {
        const found = findingsIn(file.text)
        return found.length === 0 ? [] : [`${file.name} → ${found.join("; ")}`]
      })
    expect(offenders).toEqual(["packages/somewhere/rogue.ts → a raw NUL: U+0000 x1 (first at line 1)"])
  })

  test("a ledgered file is exempt only for the class its row names", () => {
    const row = LEDGER.get("packages/core/test/messenger-irc.test.ts")
    expect(row?.classes).toEqual([C0_CLASS])
    expect(row?.classes).not.toContain(NUL_CLASS)
  })
})
