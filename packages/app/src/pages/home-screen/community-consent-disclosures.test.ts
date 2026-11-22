import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dict as en } from "@/i18n/en"

const source = readFileSync(new URL("./community-network.tsx", import.meta.url), "utf8")
const panel = readFileSync(new URL("./social-panel.tsx", import.meta.url), "utf8")

const consent = Object.entries(en).filter(([key]) => key.startsWith("community.consent"))
const copy = consent.map(([, value]) => value).join("\n")
const markup = source.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "")

describe("the consent screen states every cost, briefly", () => {
  test("🔴 unmoderated, and blocking is the only control", () => {
    expect(copy).toContain("Unmoderated")
    expect(copy).toContain("block anyone")
  })

  test("🔴 not anonymous: peers see the IP and pass it on", () => {
    expect(copy).toContain("IP address")
    expect(copy).toContain("pass it on")
  })

  test("🔴 the instance keeps private notes on peers, and forgetting deletes them", () => {
    expect(copy).toContain("notes on peers")
    expect(copy).toContain("this machine only")
    expect(copy).toContain("Forget a peer")
  })

  test("every rendered cost is a bullet, and every bullet is rendered", () => {
    const bullets = markup.split("<li").length - 1
    expect(bullets).toBe(3)
    for (const [key] of consent) expect(markup, `${key} is in the dictionary but not on screen`).toContain(key)
  })

  test("🔴 short: the whole warning fits on one screen", () => {
    expect(copy.length, "the warning grew back into a wall of text").toBeLessThan(700)
  })

  test("🔴 the panel never asks for more width than the dialog allows (640px), or its right edge is cut off", () => {
    expect(panel).toContain("w-[min(calc(100vw-32px),640px)]")
    expect(panel).not.toMatch(/w-\[min\(\d+vw,\s*\d+rem\)\]/)
  })

  test("🔴 the first opening lands in #NovaClaw once, then the screen opens normally", () => {
    const landing = markup.slice(markup.indexOf("createEffect(() => {\n    const current = connection()\n    const state = participation()"))
    const body = landing.slice(0, landing.indexOf("\n  })\n") + 5)
    expect(body, "lands only while the instance has not been welcomed").toContain("state.welcomed")
    expect(body).toContain("communityJoinChannel(current.http, DEFAULT_CHANNEL)")
    expect(body).toContain("setSelected(DEFAULT_CHANNEL)")
    expect(body).toContain("scrollIntoView")
    expect(body, "and records it on the instance, so it happens once").toContain("{ welcomed: true }")
    expect(markup, "the verified posts are pinned in the official room only").toContain(
      "<Show when={isOfficial(channel())}>\n          <SwarmAnnouncements",
    )
  })

  test("🔴 every row of controls in the Swarm panel may wrap, so a phone-width screen never scrolls sideways", () => {
    const instances = readFileSync(new URL("./swarm-instances.tsx", import.meta.url), "utf8")
    for (const file of [source, instances]) {
      const rows = [...file.matchAll(/class="([^"]*\bflex\b[^"]*\bitems-(?:center|start)\b[^"]*)"/g)].map((match) => match[1]!)
      const stuck = rows.filter((row) => !row.includes("flex-col") && !row.includes("flex-wrap") && !row.includes("shrink-0"))
      expect(stuck, "a control row without flex-wrap overflows the 640px dialog").toEqual([])
    }
  })
})
