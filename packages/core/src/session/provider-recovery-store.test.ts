import { describe, expect, test } from "bun:test"
import { DateTime } from "effect"
import { SessionProviderRecovery } from "@novaclaw/schema/session-provider-recovery"
import { loadProviderRecovery, storeProviderRecovery, type StoredProviderRecovery } from "./sql"

const latch: SessionProviderRecovery.Info = {
  attemptID: "evt_latch" as SessionProviderRecovery.Info["attemptID"],
  assistantMessageID: "msg_latch" as SessionProviderRecovery.Info["assistantMessageID"],
  model: { id: "m", providerID: "p" } as SessionProviderRecovery.Info["model"],
  startedAt: DateTime.makeUnsafe(1_000),
  dispatchedAt: DateTime.makeUnsafe(2_500),
  toolProtocol: false,
}

describe("a provider latch survives the JSON column with every instant intact", () => {
  test("both instants are stored as epoch millis and read back as instants", () => {
    const stored = JSON.parse(JSON.stringify(storeProviderRecovery(latch))) as StoredProviderRecovery
    expect(stored.startedAt).toBe(1_000)
    expect(stored.dispatchedAt).toBe(2_500)
    const loaded = loadProviderRecovery(stored)
    expect(DateTime.toEpochMillis(loaded.startedAt)).toBe(1_000)
    expect(loaded.dispatchedAt && DateTime.toEpochMillis(loaded.dispatchedAt)).toBe(2_500)
  })

  test("a row written before this fix (dispatchedAt as an ISO string) still yields its instant", () => {
    const legacy = { ...storeProviderRecovery(latch), dispatchedAt: "1970-01-01T00:00:02.500Z" } as unknown as StoredProviderRecovery
    const loaded = loadProviderRecovery(legacy)
    expect(loaded.dispatchedAt && DateTime.toEpochMillis(loaded.dispatchedAt)).toBe(2_500)
  })

  test("an undispatched latch stays undispatched", () => {
    const { dispatchedAt: _dispatched, ...queued } = latch
    expect(loadProviderRecovery(storeProviderRecovery(queued)).dispatchedAt).toBeUndefined()
  })
})
