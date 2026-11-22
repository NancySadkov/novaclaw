import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { stripComments } from "@/utils/strip-comments"

const API_SOURCE = readFileSync(new URL("./community-api.ts", import.meta.url), "utf8")
const PANEL_SOURCE = readFileSync(
  new URL("../pages/home-screen/community-network.tsx", import.meta.url),
  "utf8",
)
const SWARM_SOURCE = readFileSync(new URL("../pages/home-screen/swarm-instances.tsx", import.meta.url), "utf8")

const api = stripComments(API_SOURCE)
const panel = stripComments(PANEL_SOURCE)
const swarm = stripComments(SWARM_SOURCE)

const functions = [...api.matchAll(/export function (community\w+)\([\s\S]*?\n\}/g)].map((match) => ({
  name: match[1]!,
  body: match[0],
}))

const READS = new Set([
  "communityTransportState",
  "communityContacts",
  "communityChannels",
  "communityOffers",
  "communityParticipation",
  "communityMyOffer",
  "communityConversations",
  "communityFilters",
  "communityArchivedChannels",
  "communityNearbyChannels",
  "communityChannelHistory",
  "communityDirectHistory",
])

const BARE_RESOURCE = /(?<![A-Za-z0-9_$.])createResource\s*\(/g

describe("the community client never invents a value for a failed read", () => {
  test("🔴 the scan finds the endpoints at all", () => {
    expect(functions.length).toBeGreaterThan(20)
    for (const name of READS)
      expect(
        functions.some((entry) => entry.name === name),
        `${name} must still exist to be classified`,
      ).toBe(true)
  })

  test("🔴 no endpoint catches its own rejection — reads and actions alike", () => {
    const offenders = functions.filter(
      (entry) => /\.catch\s*\(/.test(entry.body) || /\bcatch\s*(?:\([^()]*\))?\s*\{/.test(entry.body),
    )
    expect(offenders.map((entry) => entry.name)).toEqual([])
  })

  test("🔴 and no swallow anywhere else in the module either", () => {
    expect(api).not.toContain("softRead")
    expect(/\.catch\s*\(/.test(api)).toBe(false)
    expect(/\bcatch\s*(?:\([^()]*\))?\s*\{/.test(api)).toBe(false)
  })

  test("🔴 the only consumer holds every read in a createSettledResource", () => {
    expect(panel.match(BARE_RESOURCE)).toBeNull()
    expect(panel).toContain("createSettledResource(")

    expect(panel.match(/createSettledResource\(/g)?.length ?? 0).toBe(14)
  })

  test("🔴 and the Swarm sections beside it do the same", () => {
    expect(swarm.match(BARE_RESOURCE)).toBeNull()
    expect(swarm.match(/createSettledResource\(/g)?.length ?? 0).toBe(3)
  })

  test("🔴 the door does not read a missing answer as JOINED", () => {
    expect(panel).not.toContain("participation() === undefined")
    expect(panel).toContain("participation.failed")
  })

  test("POSITIVE CONTROL — the detectors flag a module that does the thing", () => {
    const swallowing = `
      export function communityContacts(server) {
        return instanceFetch(server, { route: "api/community/contact" }).catch(() => [])
      }
      export function communityChannels(server) {
        try {
          return instanceFetch(server, { route: "api/community/channel" })
        } catch {
          return []
        }
      }
    `
    const bodies = [...swallowing.matchAll(/export function (community\w+)\([\s\S]*?\n      \}/g)].map((m) => m[0])
    expect(bodies.length).toBe(2)
    expect(/\.catch\s*\(/.test(bodies[0]!)).toBe(true)
    expect(/\bcatch\s*(?:\([^()]*\))?\s*\{/.test(bodies[1]!)).toBe(true)

    const bare = `const [contacts] = createResource(connection, (value) => communityContacts(value.http))`
    expect(bare.match(BARE_RESOURCE)).not.toBeNull()

    const oldGate = `<Show when={participation() === undefined || participation()?.participating}>`
    expect(oldGate).toContain("participation() === undefined")
  })

  test("NEGATIVE CONTROL — the shapes this tree actually ships are NOT flagged", () => {
    const good = stripComments(`
      /** Never .catch(() => []) a read, and never createResource(...) one. */
      // const [rows] = createResource(source, () => read().catch(() => []))
      export function communityContacts(server) {
        return instanceFetch(server, { route: "api/community/contact" })
      }
      const [contacts, contactActions] = createSettledResource(connection, (v) => communityContacts(v.http))
      const url = "https://example.invalid/a//b"
    `)
    expect(good.match(BARE_RESOURCE)).toBeNull()
    expect(/\.catch\s*\(/.test(good)).toBe(false)
    expect(/\bcatch\s*(?:\([^()]*\))?\s*\{/.test(good)).toBe(false)
    expect(good).not.toContain("Never")
  })

  test("the scan is reading real files (vacuity)", () => {
    expect(API_SOURCE.length).toBeGreaterThan(2000)
    expect(PANEL_SOURCE.length).toBeGreaterThan(2000)
    expect(api).toContain("instanceFetch")
    expect(panel).toContain("communityParticipation")
  })
})
