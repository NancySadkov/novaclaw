import { describe, expect, test } from "bun:test"
import { Effect, Exit } from "effect"
import { ConfigureTool } from "@novaclaw/core/tool/configure"
import { CommunityConsent } from "@novaclaw/core/community/consent"

const gate = (config: unknown, airgap = false) => CommunityConsent.resolveGate({ config, policy: { enabled: airgap } })

describe("CommunityConsent", () => {
  test("🔴 a fresh install does NOT participate — absence means never asked", () => {
    expect(CommunityConsent.participates(gate(undefined))).toBe(false)
    expect(CommunityConsent.participates(gate({}))).toBe(false)
    expect(CommunityConsent.refusals(gate({}))).toEqual(["never_consented"])
  })

  test("🔴 consent alone turns it on — a second switch would be a puzzle, not a safeguard", () => {
    expect(CommunityConsent.participates(gate({ community: { consented: true } }))).toBe(true)
    expect(CommunityConsent.refusals(gate({ community: { consented: true } }))).toEqual([])
  })

  test("the settings switch turns it off again, reversibly, without un-reading the warning", () => {
    const off = gate({ community: { consented: true, enabled: false } })
    expect(CommunityConsent.participates(off)).toBe(false)
    expect(CommunityConsent.refusals(off)).toEqual(["switched_off"])
    expect(off.consented).toBe(true)
  })

  test("🔴 config edited by hand to skip the warning does not run", () => {
    const forged = gate({ community: { enabled: true } })
    expect(CommunityConsent.participates(forged)).toBe(false)
    expect(CommunityConsent.refusals(forged)).toEqual(["never_consented"])
  })

  test("🔴 the airgap forces it off INDEPENDENTLY, and both refusals are reported", () => {
    const airgapped = gate({ community: { consented: true } }, true)
    expect(CommunityConsent.participates(airgapped)).toBe(false)
    expect(CommunityConsent.refusals(airgapped)).toEqual(["airgap"])

    const both = gate({}, true)
    expect(CommunityConsent.refusals(both)).toEqual(["never_consented", "airgap"])
  })

  test("changing only the config never moves airgap, and only the policy never moves consent", () => {
    expect(gate({ community: { consented: true } }, false).airgap).toBe(false)
    expect(gate({ community: { consented: true } }, true).airgap).toBe(true)
    expect(gate({}, true).consented).toBe(false)
    expect(gate({ community: { consented: true } }, true).consented).toBe(true)
  })
})

describe("reading consent off the disk", () => {
  const gateFor = (stored: unknown) => CommunityConsent.resolveGate({ config: stored, policy: { enabled: false } })

  test("🔴 garbage in the settings row never grants participation", () => {
    for (const stored of [
      undefined,
      {},
      { community: undefined },
      { community: null },
      { community: "true" },
      { community: 1 },
      { community: [] },
      { community: { consented: "true" } },
      { community: { consented: 1 } },
    ])
      expect(CommunityConsent.participates(gateFor(stored)), `${JSON.stringify(stored)} must not join`).toBe(false)
  })

  test("🔴 only a real boolean true opens it", () => {
    expect(CommunityConsent.participates(gateFor({ community: { consented: true } }))).toBe(true)
  })

  test("an unreadable database is an unjoined instance, not a crash", () => {
    expect(() => CommunityConsent.readStoreConsent("C:/nonexistent/never-created.db")).not.toThrow()
    expect(CommunityConsent.readStoreConsent("C:/nonexistent/never-created.db")).toBeUndefined()
  })
})

describe("an AGENT changing the community settings", () => {
  test("🔴 the key is reachable by `configure`, and priced privileged", () => {
    expect(ConfigureTool.KEY_TIERS).toHaveProperty("community")
    expect(ConfigureTool.tierOf("community")).toBe("privileged")
    expect(ConfigureTool.TIER_ACTION.privileged).toBe("configure_privileged")
  })

  test("a community patch DECODES — the tool can actually carry it, not just price it", async () => {
    const decoded = await Effect.runPromise(
      ConfigureTool.decodePatch({ community: { consented: true } }).pipe(Effect.exit),
    )
    expect(Exit.isSuccess(decoded), JSON.stringify(decoded)).toBe(true)
  })

  test("⚠️ and a malformed one is refused rather than written", async () => {
    const decoded = await Effect.runPromise(
      ConfigureTool.decodePatch({ community: { consented: "yes" } }).pipe(Effect.exit),
    )
    expect(Exit.isSuccess(decoded)).toBe(false)
  })
})
