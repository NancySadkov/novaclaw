import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"

const read = (relative: string) => fs.readFileSync(path.join(import.meta.dir, relative), "utf8")

describe("home-screen visual contracts", () => {
  test("a tile that declares a transparent glyph gets the shared launcher frame", () => {
    const tile = read("app-tile.tsx")
    expect(tile).toContain("!!props.app.tileNeedsFrame")
  })

  test("Models uses the shared launcher frame with its own golden glyph", () => {
    const builtins = read("../../apps/builtins.tsx")
    expect(builtins).toMatch(/id: "models",[\s\S]*?tile: "\/assets\/skin\/glyphs\/models-generated\.png"/)
    expect(builtins).toMatch(/id: "models",[\s\S]*?tileNeedsFrame: true/)
    const png = fs.readFileSync(path.join(import.meta.dir, "../../../public/assets/skin/glyphs/models-generated.png"))
    expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a")
  })

  test("every built-in tile URL resolves to a shipped asset", () => {
    const builtins = read("../../apps/builtins.tsx")
    const urls = [...builtins.matchAll(/tile: "(\/assets\/skin\/(?:tiles|glyphs)\/[^"]+)"/g)].map((match) => match[1]!)
    expect(urls.length).toBeGreaterThan(5)
    const missing = urls.filter(
      (url) => !fs.existsSync(path.join(import.meta.dir, "../../../public", url.replace(/^\//, ""))),
    )
    expect(missing, "a built-in tile points at artwork this build does not ship").toEqual([])
  })

  test("the officer picker on a chat uses the themed popup", () => {
    const control = read("../../components/composer/agent-control.tsx")

    expect(control).toContain('from "@novaclaw/ui/v2/select-v2"')
    expect(control).toContain("<SelectV2")
  })

  test("no app surface delegates an open picker to the operating system", () => {
    const sourceRoot = path.join(import.meta.dir, "../..")
    const nativeSelects = [...new Bun.Glob("**/*.tsx").scanSync({ cwd: sourceRoot })].filter((relative) =>
      fs.readFileSync(path.join(sourceRoot, relative), "utf8").includes("<select"),
    )

    expect(nativeSelects).toEqual([])
  })

  test("the home bar has ONE destination and NAMES it", () => {
    const english = read("../../i18n/en.ts")
    const bar = read("./new-agent-bar.tsx")

    expect(english).toContain('"home.newAgent.placeholder": "Ask {{name}} anything..."')
    expect(english).not.toContain("opens ready to configure")
    expect(bar).toContain('language.t("home.newAgent.placeholder", { name: officer().name })')

    expect(bar).toContain("agentOptions().find((option) => option.id === AgentV2.DEFAULT_COLLEAGUE_ID)")
  })

  test("the home bar offers NO officer selector — one front door, not a choice", () => {
    const bar = read("./new-agent-bar.tsx")

    expect(bar).not.toContain("ComposerAgentControl")
    expect(bar).not.toContain("= createSignal<string | undefined>()")
    expect(bar).not.toContain("setChosenAgent(")
  })
})
