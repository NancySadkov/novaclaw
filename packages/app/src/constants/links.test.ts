import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"


type Status = "live" | "dead" | "unverified"

type Entry = {
  file: string
  url: string
  status: Status
  note: string
}

const LEDGER: Entry[] = [
  {
    file: "desktop-menu.ts",
    url: "https://novaclaw.app/docs",
    status: "dead",
    note: "Help → 'NovaClaw Documentation' in the desktop menu bar. 404: no docs site has been published yet. Left pointing at the intended home rather than repointed at Discord — a menu item that says Documentation must not open a chat server (standing decision 3: a fault is never described falsely). Fixing it means publishing /docs.",
  },
  {
    file: "components/settings-v2/appearance.tsx",
    url: "https://novaclaw.app/docs/themes/",
    status: "dead",
    note: "Settings v2 → Appearance 'Learn more'. Same 404 as /docs.",
  },
  {
    file: "pages/layout/helpers.ts",
    url: "https://novaclaw.app/favicon.svg",
    status: "unverified",
    note: "Project-icon fallback for the NovaClaw pseudo-project. An <img> src, not a navigation: a miss degrades to a broken icon, never a dead end.",
  },
  {
    file: "components/settings-v2/config-io.tsx",
    url: "https://novaclaw.app/config.json",
    status: "unverified",
    note: "A JSON Schema $schema identifier written into exported config, not a link the UI opens. Only an editor resolving the schema would fetch it.",
  },
]

const RETIRED = [
  {
    url: "https://discord.gg/QShqKW56JM",
    note: "The third-party community invite was retired when Swarm became the instance network app.",
  },
  {
    url: "https://novaclaw.app/desktop-feedback",
    note: "404 since v0.1.0. Was the crash screen's 'report this error' link and the sidebar Help button; both now resolve to DISCORD_INVITE_URL (B3, 2026-07-28).",
  },
]

const LAST_RESORT = ["pages/error.tsx", "pages/home-screen/social-panel.tsx"]

const SRC = path.resolve(import.meta.dir, "..")
const URL_PATTERN = /https:\/\/(?:novaclaw\.app|discord\.gg)[^\s"'`)<>\\]*/g

function sourceFiles(): string[] {
  return fs
    .readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .map((entry) => entry.split(path.sep).join("/"))
    .filter((rel) => /\.tsx?$/.test(rel) && !/\.test\.tsx?$/.test(rel))
    .filter((rel) => fs.statSync(path.join(SRC, rel)).isFile())
}

function read(rel: string): string {
  return fs.readFileSync(path.join(SRC, rel), "utf8")
}

function found(): { file: string; url: string }[] {
  const out: { file: string; url: string }[] = []
  const seen = new Set<string>()
  for (const file of sourceFiles()) {
    for (const url of read(file).match(URL_PATTERN) ?? []) {
      const key = `${file}\x00${url}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ file, url })
    }
  }
  return out
}

function reachableFrom(file: string): string[] {
  const source = read(file)
  const urls = new Set(source.match(URL_PATTERN) ?? [])
  return [...urls]
}

describe("outbound link ledger", () => {
  test("every novaclaw.app / discord.gg URL in the renderer is declared", () => {
    const declared = new Set(LEDGER.map((e) => `${e.file}\x00${e.url}`))
    const undeclared = found().filter((f) => !declared.has(`${f.file}\x00${f.url}`))
    expect(
      undeclared.map((f) => `${f.file} → ${f.url}`),
      "Undeclared outbound URL. Add it to LEDGER in constants/links.test.ts with an honest status — " +
        "an unchecked link is how the crash screen ended up pointing at a 404.",
    ).toEqual([])
  })

  test("no ledger entry has gone stale", () => {
    const live = new Set(found().map((f) => `${f.file}\x00${f.url}`))
    const stale = LEDGER.filter((e) => !live.has(`${e.file}\x00${e.url}`))
    expect(
      stale.map((e) => `${e.file} → ${e.url}`),
      "Ledger entry no longer present in the source. Remove it — a ledger nobody prunes stops being read.",
    ).toEqual([])
  })

  test("every entry carries a reason someone can act on", () => {
    for (const entry of LEDGER) expect(entry.note.length, `${entry.file} → ${entry.url}`).toBeGreaterThan(30)
  })

  test("retired URLs have not come back", () => {
    const all = found()
    for (const retired of RETIRED) {
      const back = all.filter((f) => f.url === retired.url).map((f) => f.file)
      expect(back, `${retired.url} was retired: ${retired.note}`).toEqual([])
    }
  })
})

describe("last-resort surfaces never dead-end", () => {
  const statusOf = new Map(LEDGER.map((e) => [e.url, e.status]))

  for (const file of LAST_RESORT) {
    test(`${file} links only to endpoints declared live`, () => {
      const bad = reachableFrom(file).map((url) => ({ url, status: statusOf.get(url) ?? "undeclared" }))
      expect(
        bad.filter((x) => x.status !== "live").map((x) => `${x.url} (${x.status})`),
        `${file} is reached when the product is already broken — every link on it must be declared live.`,
      ).toEqual([])
    })
  }

  test("the crash screen offers local recovery and diagnostics", () => {
    const source = read("pages/error.tsx")
    expect(source).toContain("onClick={platform.restart}")
    expect(source).toContain("onClick={exportDebugLogs}")
  })

  test("Swarm presents the instance network", () => {
    expect(read("pages/home-screen/social-panel.tsx")).toContain("<CommunityNetwork />")
  })
})

describe("Swarm replaces third-party community links", () => {
  test("the home tile names the instance network in every translated launcher", () => {
    for (const file of sourceFiles().filter((name) => /^i18n\/[a-z]+\.ts$/.test(name) && read(name).includes('"home.app.social.subtitle"'))) {
      const source = read(file)
      expect(source, file).toContain('"home.app.social.name": "Swarm"')
      expect(source.match(/"home\.app\.social\.subtitle": "([^"]+)"/)?.[1], file).not.toMatch(/Discord|Reddit/)
    }
  })

  test("the Swarm and crash surfaces contain no Discord navigation", () => {
    for (const file of LAST_RESORT) {
      const source = read(file)
      expect(source, file).not.toContain("DISCORD_INVITE_URL")
      expect(source, file).not.toContain("openLink(")
    }
  })
})
