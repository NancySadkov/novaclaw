import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Config } from "@novaclaw/core/config"


const decode = Schema.decodeUnknownSync(Config.Info)

const EVERY_COMMUNITY_SETTING = {
  consented: true,
  enabled: true,
  answers: { enabled: true, perDay: 7, perPeerPerDay: 3 },
  seeds: { enabled: false, host: "my-own-zone.example" },
  announce: "203.0.113.9:4096",
} as const

describe("community settings survive the config schema", () => {
  test("🔴 every declared key round-trips with its value intact", () => {
    const decoded = decode({ community: EVERY_COMMUNITY_SETTING })
    expect(decoded.community).toEqual(EVERY_COMMUNITY_SETTING)
  })

  test("🔴 each key individually — so one survivor cannot mask a dropped sibling", () => {
    for (const [key, value] of Object.entries(EVERY_COMMUNITY_SETTING)) {
      const decoded = decode({ community: { [key]: value } })
      const seen = (decoded.community as Record<string, unknown> | undefined)?.[key]
      expect(seen, `community.${key} was DROPPED by the config schema`).toEqual(value as never)
    }
  })

  test("🔴 an undeclared key is DROPPED IN SILENCE — which is why the checks above exist", () => {
    const decoded = decode({ community: { notARealSetting: true } })
    expect((decoded.community as Record<string, unknown> | undefined)?.notARealSetting).toBeUndefined()
  })
})
