import { describe, expect, test } from "bun:test"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, normalize, relative, resolve } from "node:path"
import { stripComments } from "@/utils/strip-comments"


const PACKAGES = resolve(import.meta.dir, "..", "..")

const V1_DIR = join(PACKAGES, "ui", "src", "components")
const V2_DIR = join(PACKAGES, "ui", "src", "v2", "components")

const SKIP_DIRS = new Set([
  "node_modules",
  "dist",
  "out",
  ".ts-dist",
  ".turbo",
  ".git",
  "playwright-report",
  "test-results",
  "build",
])


const SPECIFIER_PATTERNS: readonly RegExp[] = [
  /^[ \t]*(?:import|export)\s+(?:type\s+)?[^'"`;]*?from\s*["'`]([^"'`]+)["'`]/gm,
  /^[ \t]*import\s*["'`]([^"'`]+)["'`]/gm,
  /\bimport\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
  /\brequire\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
  /\bmock\.module\(\s*["'`]([^"'`]+)["'`]/g,
]

const V1_COMPONENT_CEILING = 24


export const v1NameOf = (v2File: string): string => (v2File.endsWith("-v2") ? v2File.slice(0, -3) : v2File)

function componentNames(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".tsx"))
    .map((entry) => entry.name.slice(0, -4))
    .sort()
}

export function forkedWidgets(v1: readonly string[], v2: readonly string[]): string[] {
  return [...new Set(v2.map(v1NameOf).filter((name) => v1.includes(name)))].sort()
}

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) sourceFiles(full, acc)
    else if (/\.[mc]?[jt]sx?$/.test(entry.name)) acc.push(full)
  }
  return acc
}

type Side = "v1" | "v2"

export function classify(
  fromFile: string,
  rawSpecifier: string,
  forked: readonly string[],
): { widget: string; side: Side } | undefined {
  const specifier = rawSpecifier.replace(/\?.*$/, "")
  let widget: string | undefined
  let side: Side = "v1"
  if (specifier.startsWith("@novaclaw/ui/")) {
    const rest = specifier.slice("@novaclaw/ui/".length)
    if (rest.startsWith("v2/")) {
      const name = rest.slice(3)
      if (!name.includes("/")) {
        widget = v1NameOf(name.replace(/\.css$/, ""))
        side = "v2"
      }
    } else if (!rest.includes("/")) {
      widget = rest.replace(/\.(tsx|ts|css)$/, "")
      side = "v1"
    }
  } else if (specifier.startsWith(".")) {
    const target = relative(PACKAGES, normalize(resolve(dirname(fromFile), specifier)))
      .split("\\")
      .join("/")
    for (const [prefix, resolved] of [
      ["ui/src/components/", "v1"],
      ["ui/src/v2/components/", "v2"],
    ] as const) {
      if (!target.startsWith(prefix)) continue
      const name = target.slice(prefix.length).replace(/\.(tsx|ts|css)$/, "")
      if (name.includes("/")) break
      widget = resolved === "v2" ? v1NameOf(name) : name
      side = resolved
      break
    }
  }
  if (!widget || !forked.includes(widget)) return undefined
  return { widget, side }
}

function sweep(forked: readonly string[]): {
  v1: Map<string, Set<string>>
  v2: Map<string, Set<string>>
  files: number
  specifiers: number
} {
  const v1 = new Map<string, Set<string>>()
  const v2 = new Map<string, Set<string>>()
  let specifiers = 0
  const files = sourceFiles(PACKAGES)
  for (const file of files) {
    const rel = relative(PACKAGES, file).split("\\").join("/")
    const code = stripComments(readFileSync(file, "utf8"))
    const seen = new Set<string>()
    for (const pattern of SPECIFIER_PATTERNS)
      for (const match of code.matchAll(pattern)) if (match[1]) seen.add(match[1])
    for (const specifier of seen) {
      const hit = classify(file, specifier, forked)
      if (!hit) continue
      specifiers++
      if (hit.side === "v1" && rel === `ui/src/components/${hit.widget}.tsx`) continue
      if (hit.side === "v2" && new RegExp(`^ui/src/v2/components/${hit.widget}(-v2)?\\.tsx$`).test(rel)) continue
      const bucket = hit.side === "v1" ? v1 : v2
      if (!bucket.has(rel)) bucket.set(rel, new Set())
      bucket.get(rel)!.add(hit.widget)
    }
  }
  return { v1, v2, files: files.length, specifiers }
}

export function newV1Usage(
  observed: ReadonlyMap<string, ReadonlySet<string>>,
  ledger: Readonly<Record<string, readonly string[]>>,
): string[] {
  const offenders: string[] = []
  for (const [file, widgets] of observed) {
    const pinned = ledger[file]
    if (!pinned) {
      offenders.push(`${file} → ${[...widgets].sort().join(", ")} (file is not on the ledger at all)`)
      continue
    }
    const added = [...widgets].filter((widget) => !pinned.includes(widget)).sort()
    if (added.length > 0) offenders.push(`${file} → ${added.join(", ")} (new widget on an already-pinned file)`)
  }
  return offenders.sort()
}

export function staleV1Pins(
  observed: ReadonlyMap<string, ReadonlySet<string>>,
  ledger: Readonly<Record<string, readonly string[]>>,
): string[] {
  const stale: string[] = []
  for (const [file, pinned] of Object.entries(ledger)) {
    const widgets = observed.get(file)
    if (!widgets) {
      stale.push(`${file} (no longer imports any v1 widget — DELETE the whole line)`)
      continue
    }
    const gone = pinned.filter((widget) => !widgets.has(widget)).sort()
    if (gone.length > 0) stale.push(`${file} → ${gone.join(", ")} (migrated — DELETE from this line)`)
    const duplicated = pinned.filter((widget, index) => pinned.indexOf(widget) !== index)
    if (duplicated.length > 0) stale.push(`${file} → ${duplicated.join(", ")} (listed twice — delete the duplicate)`)
  }
  return stale.sort()
}

const V1_NAMES = componentNames(V1_DIR)
const V2_NAMES = componentNames(V2_DIR)
const OBSERVED_FORKED = forkedWidgets(V1_NAMES, V2_NAMES)
describe("the retired design-system fork stays absent", () => {
  test("no component name exists in both v1 and v2", () => {
    expect(V1_NAMES.length, "no v1 components found — has packages/ui/src/components moved?").toBeGreaterThan(20)
    expect(V2_NAMES.length, "no v2 components found — has packages/ui/src/v2/components moved?").toBeGreaterThan(10)
    expect(
      OBSERVED_FORKED,
      [
        "A widget exists on BOTH sides of the design system — the retired fork came back:",
        `  ${OBSERVED_FORKED.join(", ")}`,
        "",
        "Ruling 13 forbids forking a component to change it. Remap tokens or delete the replaced side.",
      ].join("\n"),
    ).toEqual([])
  })

  test("the v1 component tree does not grow", () => {
    expect(
      V1_NAMES.length,
      [
        `packages/ui/src/components now holds ${V1_NAMES.length} components, up from ${V1_COMPONENT_CEILING}.`,
        "New widgets belong in packages/ui/src/v2/components (ruling 13). If this really is a v1-only",
        "component that cannot live there, raise V1_COMPONENT_CEILING and write the reason beside it.",
      ].join("\n"),
    ).toBeLessThanOrEqual(V1_COMPONENT_CEILING)
  })
})

describe("the guard actually bites (negative control)", () => {
  test("comment stripping removes comments and keeps URLs intact", () => {
    expect(stripComments(`const url = "https://novaclaw.app/v2/button-v2"\n`)).toContain("novaclaw.app/v2/button-v2")
    expect(stripComments(`import { Button } from "@novaclaw/ui/button" // legacy\n`)).toBe(
      `import { Button } from "@novaclaw/ui/button" \n`,
    )
    expect(stripComments(`/* import { Button } from "@novaclaw/ui/button" */\nconst a = 1`)).toBe("\nconst a = 1")
  })

  test("a commented-out v1 import is NOT a call site", () => {
    const commented = stripComments(`// import { Button } from "@novaclaw/ui/button"\nexport const a = 1`)
    const found = [...commented.matchAll(SPECIFIER_PATTERNS[0]!)].map((match) => match[1])
    expect(found).toEqual([])
  })

  test("a specifier inside a string literal is NOT a call site — this file's own ledger proves it", () => {
    const ledgerShaped = `  "app/src/pages/home.tsx": ["button", "dialog", "icon"],\n`
    for (const pattern of SPECIFIER_PATTERNS)
      expect([...ledgerShaped.matchAll(pattern)].map((match) => match[1])).toEqual([])
  })

  test("classify resolves every import form to the right side of the fork", () => {
    const from = join(PACKAGES, "app", "src", "pages", "home.tsx")
    const forked = ["button", "icon", "toast"]
    expect(classify(from, "@novaclaw/ui/button", forked)).toEqual({ widget: "button", side: "v1" })
    expect(classify(from, "@novaclaw/ui/v2/button-v2", forked)).toEqual({ widget: "button", side: "v2" })
    expect(classify(from, "@novaclaw/ui/v2/button-v2.css", forked)).toEqual({ widget: "button", side: "v2" })
    expect(classify(from, "@novaclaw/ui/v2/icon", forked)).toEqual({ widget: "icon", side: "v2" })
    expect(classify(from, "@novaclaw/ui/icon", forked)).toEqual({ widget: "icon", side: "v1" })
    expect(classify(from, "@novaclaw/ui/button?raw", forked)).toEqual({ widget: "button", side: "v1" })
    expect(classify(from, "@novaclaw/ui/context/dialog", forked)).toBeUndefined()
    expect(classify(from, "@novaclaw/ui/theme/color", forked)).toBeUndefined()
    expect(classify(from, "@novaclaw/ui/spinner", forked)).toBeUndefined()
    expect(classify(from, "solid-js", forked)).toBeUndefined()
    const inUi = join(PACKAGES, "ui", "src", "components", "list.tsx")
    expect(classify(inUi, "./button", forked)).toEqual({ widget: "button", side: "v1" })
    expect(classify(inUi, "../v2/components/button-v2", forked)).toEqual({ widget: "button", side: "v2" })
    expect(classify(inUi, "./scroll-view", forked)).toBeUndefined()
  })

  test("the growth half reports a v1 import the ledger does not excuse", () => {
    const ledger = { "app/src/pages/home.tsx": ["button"] }
    expect(newV1Usage(new Map([["app/src/pages/home.tsx", new Set(["button"])]]), ledger)).toEqual([])
    expect(newV1Usage(new Map([["app/src/pages/new.tsx", new Set(["button"])]]), ledger)).toEqual([
      "app/src/pages/new.tsx → button (file is not on the ledger at all)",
    ])
    expect(newV1Usage(new Map([["app/src/pages/home.tsx", new Set(["button", "tooltip"])]]), ledger)).toEqual([
      "app/src/pages/home.tsx → tooltip (new widget on an already-pinned file)",
    ])
    expect(newV1Usage(new Map([["app/src/pages/home.tsx", new Set(["button"])]]), {})).toEqual([
      "app/src/pages/home.tsx → button (file is not on the ledger at all)",
    ])
  })

  test("the shrink half reports a pin the tree no longer justifies", () => {
    const observed = new Map([["app/src/pages/home.tsx", new Set(["button"])]])
    expect(staleV1Pins(observed, { "app/src/pages/home.tsx": ["button"] })).toEqual([])
    expect(staleV1Pins(observed, { "app/src/pages/home.tsx": ["button"], "app/src/pages/gone.tsx": ["icon"] })).toEqual(
      ["app/src/pages/gone.tsx (no longer imports any v1 widget — DELETE the whole line)"],
    )
    expect(staleV1Pins(observed, { "app/src/pages/home.tsx": ["button", "tooltip"] })).toEqual([
      "app/src/pages/home.tsx → tooltip (migrated — DELETE from this line)",
    ])
    expect(staleV1Pins(observed, { "app/src/pages/home.tsx": ["button", "button"] })).toEqual([
      "app/src/pages/home.tsx → button (listed twice — delete the duplicate)",
    ])
  })

  test("forkedWidgets sees a re-widened fork and a retired one", () => {
    expect(forkedWidgets(["button", "spinner"], ["button-v2", "badge-v2"])).toEqual(["button"])
    expect(forkedWidgets(["button", "card"], ["button-v2", "card-v2"])).toEqual(["button", "card"])
    expect(forkedWidgets(["button"], ["badge-v2", "divider-v2"])).toEqual([])
    expect(forkedWidgets(["button"], ["button-v2", "text-shimmer-v2"])).toEqual(["button"])
    expect(forkedWidgets(["icon"], ["icon"])).toEqual(["icon"])
  })
})

describe("retired v1 components stay deleted", () => {
  const DELETED = [
    "button",
    "icon",
    "icon-button",
    "tooltip",
    "text-shimmer",
    "card",
    "context-menu",
    "hover-card",
    "inline-input",
    "progress",
    "typewriter",
  ]

  test("neither the component nor its stylesheet is back", () => {
    const present = readdirSync(V1_DIR)
    for (const name of DELETED) {
      expect(present, `${name}.tsx is back — this retired v1 component must stay deleted`).not.toContain(`${name}.tsx`)
      expect(present, `${name}.css is back`).not.toContain(`${name}.css`)
    }
  })

  const UNLAYERED_STYLESHEETS: string[] = []

  test("🔴 every component stylesheet is either LAYERED or pinned — the list can only shrink", () => {
    const found = new Set<string>()
    for (const pkg of ["app", "ui", "session-ui"]) {
      const root = join(PACKAGES, pkg, "src")
      if (!existsSync(root)) continue
      for (const file of sourceFiles(root)) {
        if (!file.endsWith(".tsx") && !file.endsWith(".ts")) continue
        for (const match of readFileSync(file, "utf8").matchAll(/^import\s+["'](\.[^"']+\.css)["']/gm)) {
          const target = resolve(dirname(file), match[1]!)
          found.add(relative(join(PACKAGES, ".."), target).split("\\").join("/"))
        }
      }
    }
    const unlayered = [...found].sort()

    expect(
      unlayered.filter((path) => !UNLAYERED_STYLESHEETS.includes(path)),
      "a stylesheet is imported from a .tsx — import it into a CSS barrel with layer(components) instead",
    ).toEqual([])
    expect(
      UNLAYERED_STYLESHEETS.filter((path) => !unlayered.includes(path)),
      "these are layered now — delete them from UNLAYERED_STYLESHEETS in this commit (shrink-only)",
    ).toEqual([])
  })

  test("🔴 every v2 @import comes AFTER every v1 @import — same layer, so ORDER decides", () => {
    const barrel = readFileSync(join(PACKAGES, "ui", "src", "styles", "index.css"), "utf8")
    const lines = barrel.split("\n")
    const lastV1 = lines.reduce(
      (last, line, index) => (/@import\s+["']\.\.\/components\/[^"']+\.css["']/.test(line) ? index : last),
      -1,
    )
    const firstV2 = lines.findIndex((line) => /@import\s+["']\.\.\/v2\/components\/[^"']+\.css["']/.test(line))
    expect(firstV2, "no v2 stylesheet is imported by the barrel — has the migration moved?").toBeGreaterThan(-1)
    expect(
      lastV1,
      "a v1 @import sits BELOW the v2 block — v2 loses every shared selector to it; move it up",
    ).toBeLessThan(firstV2)
  })

  test("the CSS barrel has no dangling @import — a break no typecheck can see", () => {
    const barrel = join(PACKAGES, "ui", "src", "styles", "index.css")
    const text = readFileSync(barrel, "utf8")
    const targets = [...text.matchAll(/@import\s+["']([^"']+\.css)["']/g)].map((match) => match[1]!)
    expect(targets.length, "the CSS barrel stopped importing components — has it moved?").toBeGreaterThan(30)
    const dangling = targets
      .filter((target) => target.startsWith("."))
      .filter((target) => !existsSync(resolve(dirname(barrel), target)))
    expect(dangling, "packages/ui/src/styles/index.css imports a stylesheet that does not exist").toEqual([])
  })
})
