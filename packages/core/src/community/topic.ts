export * as CommunityTopic from "./topic"

import { createHash } from "node:crypto"


export const canonical = (channel: string): string => {
  const trimmed = channel.trim().toLowerCase()
  return trimmed.startsWith("#") ? trimmed.slice(1) : trimmed
}

export const topicOf = (channel: string): string =>
  createHash("sha256").update(`novaclaw/community/topic/1:${canonical(channel)}`).digest("hex")

export const channelFor = (topic: string, joined: readonly string[]): string | undefined =>
  joined.find((channel) => topicOf(channel) === topic)
