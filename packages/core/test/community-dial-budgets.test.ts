import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { CommunitySync } from "@novaclaw/core/community/sync"
import { MAX_ANSWER_BYTES, MAX_PEER_RESPONSE_BYTES } from "@novaclaw/core/community/transport"


const source = readFileSync(new URL("../src/community/sync.ts", import.meta.url), "utf8")

const COST: Record<string, "read" | "turn"> = {
  IDENTITY_PATH: "read",
  DM_PATH: "read",
  SUCCESSION_PATH: "read",
  LISTED_PATH: "read",
  PEERS_PATH: "read",
  OFFER_PATH: "read",
  SYNC_SUMMARY_PATH: "read",
  SYNC_IDS_PATH: "read",
  SYNC_MESSAGES_PATH: "read",
  ASK_PATH: "turn",
  ANNOUNCEMENTS_PATH: "read",
}

const exported = [...source.matchAll(/export const ([A-Z_]+_PATH) = /g)].map((match) => match[1]!)

const askCalls = (text: string): ReadonlyArray<string> => {
  const out: string[] = []
  const opener = /\bask\(/g
  for (const match of text.matchAll(opener)) {
    let depth = 0
    let index = match.index + match[0].length - 1
    const start = index
    for (; index < text.length; index++) {
      const char = text[index]
      if (char === "(") depth++
      else if (char === ")") {
        depth--
        if (depth === 0) break
      }
    }
    out.push(text.slice(start, index + 1))
  }
  return out
}

describe("every dialled route is classified by what it costs the peer", () => {
  test("🔴 the classification covers the exported routes EXACTLY", () => {
    expect(exported.length, "the scan must find the routes at all").toBeGreaterThan(5)
    expect([...exported].sort()).toEqual(Object.keys(COST).sort())
  })

  test("🔴 exactly the `turn` routes override the shared budgets — both directions", () => {
    for (const call of askCalls(source)) {
      const path = [...call.matchAll(/\b([A-Z_]+_PATH)\b/g)].map((match) => match[1]!)[0]
      if (path === undefined) continue
      const overrides = /ANSWER_TIMEOUT_MS|MAX_ANSWER_BYTES/.test(call)
      if (overrides)
        expect(COST[path], `${path} passes its own budget, so it must be classified as a model turn`).toBe("turn")
      else expect(COST[path], `${path} is a model turn and must NOT run on the read-shaped defaults`).toBe("read")
    }

    const turnCalls = askCalls(source).filter((call) => /\bASK_PATH\b/.test(call))
    expect(turnCalls.length, "the ask route must actually be dialled").toBe(1)
    expect(turnCalls[0]).toContain("ANSWER_TIMEOUT_MS")
    expect(turnCalls[0]).toContain("MAX_ANSWER_BYTES")
  })

  test("⚠️ and the control: the scan SEES the real calls, nested parentheses and all", () => {
    const calls = askCalls(source)
    expect(calls.length, "sync.ts dials every classified route at least once").toBeGreaterThanOrEqual(
      Object.keys(COST).length,
    )
    expect(calls.some((call) => call.includes("Date.now()") && call.includes("ANSWER_TIMEOUT_MS"))).toBe(true)
  })
})

describe("the numbers themselves", () => {
  test("🔴 a model turn gets more time and LESS room than a page of messages", () => {
    expect(CommunitySync.ANSWER_TIMEOUT_MS).toBeGreaterThan(10_000)
    expect(MAX_ANSWER_BYTES).toBeLessThan(MAX_PEER_RESPONSE_BYTES)
    expect(MAX_ANSWER_BYTES).toBeGreaterThan(8 * 1024)
  })
})
