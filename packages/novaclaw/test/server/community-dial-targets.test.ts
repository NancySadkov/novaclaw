import { describe, expect, test } from "bun:test"
import { CommunitySync } from "@novaclaw/core/community/sync"
import { CommunitySearch } from "@novaclaw/core/community/search"
import { CommunityTransport } from "@novaclaw/core/community/transport"
import { CommunityPeerPaths } from "../../src/server/routes/instance/httpapi/groups/community"

describe("what this instance dials on a peer", () => {
  const DIALLED: ReadonlyArray<readonly [string, string]> = [
    ["sync.summary", CommunitySync.SYNC_SUMMARY_PATH],
    ["sync.ids", CommunitySync.SYNC_IDS_PATH],
    ["sync.messages", CommunitySync.SYNC_MESSAGES_PATH],
    ["sync.peers", CommunitySync.PEERS_PATH],
    ["sync.listed", CommunitySync.LISTED_PATH],
    ["sync.succession", CommunitySync.SUCCESSION_PATH],
    ["sync.dm", CommunitySync.DM_PATH],
    ["sync.offer", CommunitySync.OFFER_PATH],
    ["sync.identity", CommunitySync.IDENTITY_PATH],
    ["sync.ask", CommunitySync.ASK_PATH],
    ["sync.announcements", CommunitySync.ANNOUNCEMENTS_PATH],
    ["search", CommunitySearch.SEARCH_PATH],
    ["transport.inbound", CommunityTransport.INBOUND_PATH],
  ]

  test("🔴 every dialled path is one a stranger may reach without credentials", () => {
    const publicPaths = new Set<string>(Object.values(CommunityPeerPaths))
    for (const [name, path] of DIALLED)
      expect(
        publicPaths.has(path),
        `${name} dials ${path}, which is NOT in CommunityPeerPaths — a peer with a password would refuse it`,
      ).toBe(true)
  })

  test("🔴 the collection above is COMPLETE — a new dial target cannot be omitted from it", () => {
    const exported = [
      ...Object.entries(CommunitySync).filter(([k]) => k.endsWith("_PATH")),
      ...Object.entries(CommunitySearch).filter(([k]) => k.endsWith("_PATH")),
      ...Object.entries(CommunityTransport).filter(([k]) => k.endsWith("_PATH")),
    ].map(([, v]) => v as string)

    const covered = new Set(DIALLED.map(([, p]) => p))
    for (const path of exported)
      expect(covered.has(path), `a module exports ${path} as a dial target but this test does not check it`).toBe(true)
    expect(exported.length).toBeGreaterThan(0)
  })
})
