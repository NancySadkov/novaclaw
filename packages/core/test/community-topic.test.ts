import { describe, expect, test } from "bun:test"
import { CommunityTopic } from "@novaclaw/core/community/topic"


describe("CommunityTopic", () => {
  test("🔴 spellings of one name are ONE channel", () => {
    const canonical = CommunityTopic.topicOf("#NovaClaw")
    for (const spelling of ["#novaclaw", "NovaClaw", " #NovaClaw ", "#NOVACLAW", "novaclaw"])
      expect(CommunityTopic.topicOf(spelling)).toBe(canonical)
  })

  test("different names are different topics", () => {
    expect(CommunityTopic.topicOf("#NovaClaw")).not.toBe(CommunityTopic.topicOf("#novaclaw-dev"))
    expect(CommunityTopic.topicOf("#a")).not.toBe(CommunityTopic.topicOf("#b"))
  })

  test("a topic is a 32-byte hex id, stable across calls", () => {
    const topic = CommunityTopic.topicOf("#NovaClaw")
    expect(topic).toHaveLength(64)
    expect(topic).toMatch(/^[0-9a-f]+$/)
    expect(CommunityTopic.topicOf("#NovaClaw")).toBe(topic)
  })

  test("🔴 the topic is DOMAIN-SEPARATED from other hashes this program computes", () => {
    const bare = require("node:crypto").createHash("sha256").update("novaclaw").digest("hex")
    expect(CommunityTopic.topicOf("#novaclaw")).not.toBe(bare)
  })

  test("🔴 a topic resolves ONLY to a channel we joined", () => {
    const joined = ["#NovaClaw", "#recipes"]
    expect(CommunityTopic.channelFor(CommunityTopic.topicOf("#NovaClaw"), joined)).toBe("#NovaClaw")
    expect(CommunityTopic.channelFor(CommunityTopic.topicOf("#novaclaw"), joined)).toBe("#NovaClaw")

    expect(CommunityTopic.channelFor(CommunityTopic.topicOf("#elsewhere"), joined)).toBeUndefined()
    expect(CommunityTopic.channelFor("not-a-topic", joined)).toBeUndefined()
    expect(CommunityTopic.channelFor(CommunityTopic.topicOf("#NovaClaw"), [])).toBeUndefined()
  })
})
