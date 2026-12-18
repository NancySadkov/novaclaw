import { describe, expect, test } from "bun:test"
import { Glob } from "bun"
import path from "node:path"
import { OFFICER_SETTINGS_TABS, officerSettingsHref, officerSettingsTabOf } from "./officer-settings-href"

const SRC = path.resolve(import.meta.dir, "..")
const HELPER = path.join(SRC, "apps", "officer-settings-href.ts")

describe("one road to an officer's settings", () => {
  test("the href carries the tab, the session and a same-origin return path", () => {
    expect(officerSettingsHref({ agentID: "nova" })).toBe("/officers/nova/settings")
    expect(officerSettingsHref({ agentID: "a b", tab: "stats", sessionID: "ses_1", returnTo: "/x?y=1" })).toBe(
      "/officers/a%20b/settings?tab=stats&session=ses_1&returnTo=%2Fx%3Fy%3D1",
    )
    expect(officerSettingsHref({ agentID: "nova", returnTo: "//evil.example" })).toBe("/officers/nova/settings")
  })

  test("only tabs the screen has are accepted from the address bar", () => {
    for (const tab of OFFICER_SETTINGS_TABS) expect(officerSettingsTabOf(tab)).toBe(tab)
    expect(officerSettingsTabOf("messengers")).toBeUndefined()
    expect(officerSettingsTabOf(undefined)).toBeUndefined()
  })

  test("🔴 no other file assembles the settings address by hand", async () => {
    const offenders: string[] = []
    for await (const file of new Glob("**/*.{ts,tsx}").scan(SRC)) {
      const full = path.join(SRC, file)
      if (full === HELPER || file.includes(".test.")) continue
      const text = await Bun.file(full).text()
      if (/officers\/\$\{[^}]*\}\/settings/.test(text)) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })
})

test("🔴 every settings tab has the stylesheet rule that shows its sections", async () => {
  const css = await Bun.file(new URL("../index.css", import.meta.url)).text()
  const missing = OFFICER_SETTINGS_TABS.filter(
    (tab) => !css.includes(`.agent-settings-panels[data-active-tab="${tab}"] [data-settings-tab="${tab}"]`),
  )
  expect(missing, "a tab without this rule opens empty").toEqual([])
})

describe("every officer settings tab can be seen", () => {
  test("the stylesheet shows each tab's sections when that tab is active", async () => {
    const css = await Bun.file(path.join(SRC, "index.css")).text()
    const missing = OFFICER_SETTINGS_TABS.filter((tab) => !css.includes(`.agent-settings-panels[data-active-tab="${tab}"] [data-settings-tab="${tab}"]`))
    expect(missing).toEqual([])
  })
})

test("every officer settings tab has the stylesheet rule that shows its panel, and no rule names a tab that is gone", async () => {
  const css = await Bun.file(path.join(SRC, "index.css")).text()
  const shown = [...css.matchAll(/\.agent-settings-panels\[data-active-tab="([\w-]+)"\] \[data-settings-tab="([\w-]+)"\]/g)]
  for (const [, active, panel] of shown) expect(panel).toBe(active)
  expect(shown.map(([, active]) => active).sort()).toEqual([...OFFICER_SETTINGS_TABS].sort())
})
