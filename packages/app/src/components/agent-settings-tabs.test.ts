import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const dir = path.dirname(fileURLToPath(import.meta.url))
const dialog = readFileSync(path.join(dir, "officer-settings-screen.tsx"), "utf8")
const css = readFileSync(path.join(dir, "..", "index.css"), "utf8")

const tabIds = () => {
  const ids = new Set<string>()
  const pattern = /\{\s*id:\s*"([a-z]+)"\s*as\s*const/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(dialog)) !== null) ids.add(match[1]!)
  return [...ids].sort()
}

const cssTabs = () => {
  const ids = new Set<string>()
  const pattern = /data-active-tab="([a-z]+)"/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(css)) !== null) ids.add(match[1]!)
  return [...ids].sort()
}

const sectionTabs = () => {
  const ids = new Set<string>()
  const pattern = /data-settings-tab="([a-z-]+)"/g
  let match: RegExpExecArray | null
  while ((match = pattern.exec(dialog)) !== null) ids.add(match[1]!)
  return [...ids].sort()
}

describe("every officer tab is visible when selected", () => {
  test("the rail offers tabs, so the check is not vacuous", () => {
    expect(tabIds().length).toBeGreaterThan(5)
    for (const tab of ["work", "capabilities", "profile", "mind", "context", "quality", "nudges"])
      expect(tabIds()).toContain(tab)
  })

  test("every tab id has exactly the CSS rule that reveals it", () => {
    expect(cssTabs()).toEqual(tabIds())
  })

  test("every section is reachable — its tab id is one the rail can select", () => {
    expect(sectionTabs().length).toBeGreaterThan(5)
    expect(sectionTabs().filter((id) => !tabIds().includes(id))).toEqual([])
  })
})

describe("an agent's voice is part of its delivery", () => {
  const sectionOpening = (section: string) => {
    const match = new RegExp(`<section[^>]*data-section="${section}"[^>]*>`).exec(dialog)
    return match === null ? undefined : { tag: match[0], offset: match.index }
  }

  test("the voice card is shown on the Delivery tab, and is only mounted there", () => {
    const voice = sectionOpening("voice")
    expect(voice?.tag).toContain('data-settings-tab="delivery"')
    const mounted = dialog.slice(voice!.offset, dialog.indexOf("</section>", voice!.offset))
    expect(mounted).toContain('activeTab() === "delivery"')
    expect(mounted).toContain("<OfficerVoice")
    expect(dialog.match(/data-section="voice"/g)).toHaveLength(1)
  })

  test("it is the first card of the Delivery tab", () => {
    const voice = sectionOpening("voice")
    expect(dialog.indexOf('data-settings-tab="delivery"')).toBeGreaterThan(voice!.offset)
  })
})
