import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { CommunityTransport, MAX_ANSWER_BYTES, answerTooLarge } from "@novaclaw/core/community/transport"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { CommunityMessage } from "@novaclaw/core/community/message"
import { CommunityWork } from "@novaclaw/core/community/work"
import { Offline } from "@novaclaw/core/offline"
import { testEffect } from "./lib/effect"


const joined = () => CommunityConsent.applied({ consented: true }, { enabled: false })

const it = testEffect(
  LayerNode.compile(
    LayerNode.group([Database.node, InstanceIdentityStore.node, Offline.node, CommunityTransport.node]),
  ),
)

describe("CommunityTransport", () => {
  it.effect("reports OFF with a reason, not a failure", () =>
    Effect.gen(function* () {
      joined()
      const transport = yield* CommunityTransport.Service
      const state = yield* transport.state()
      expect(state).toEqual({ kind: "off", reason: "no-peers" })
    }),
  )

  it.effect("🔴 publishing returns false rather than failing", () =>
    Effect.gen(function* () {
      joined()
      const transport = yield* CommunityTransport.Service
      const message = CommunityWork.prove(
        yield* CommunityMessage.sign({ channel: "#NovaClaw", body: "into the void" }),
      )!
      expect(yield* transport.publish(message)).toBe(false)
    }),
  )

  it.effect("🔴 AIRGAP is reported distinctly from 'nobody to dial'", () =>
    Effect.gen(function* () {
      joined()
      const transport = yield* CommunityTransport.Service
      const before = yield* transport.state()
      expect(before).toEqual({ kind: "off", reason: "no-peers" })

      const offline = yield* Offline.Service
      const original = offline.policy.enabled
      try {
        Object.defineProperty(offline.policy, "enabled", { value: true, configurable: true })
        expect(yield* transport.state()).toEqual({ kind: "off", reason: "airgap" })
      } finally {
        Object.defineProperty(offline.policy, "enabled", { value: original, configurable: true })
      }

      expect(yield* transport.state()).toEqual({ kind: "off", reason: "no-peers" })
    }),
  )

  it.effect("🔴 the three OFF reasons stay distinct — each sends the user somewhere else", () =>
    Effect.gen(function* () {
      const transport = yield* CommunityTransport.Service
      const offline = yield* Offline.Service

      CommunityConsent.resetGate()
      expect(yield* transport.state()).toEqual({ kind: "off", reason: "not-joined" })

      joined()
      expect(yield* transport.state()).toEqual({ kind: "off", reason: "no-peers" })

      const original = offline.policy.enabled
      try {
        Object.defineProperty(offline.policy, "enabled", { value: true, configurable: true })
        expect(yield* transport.state()).toEqual({ kind: "off", reason: "airgap" })
      } finally {
        Object.defineProperty(offline.policy, "enabled", { value: original, configurable: true })
      }
    }),
  )
})

describe("an ANSWER has its own ceiling", () => {
  test("🔴 the sync limit is not the answer limit", () => {
    const oneMegabyte = { "content-length": String(1024 * 1024) }
    expect(answerTooLarge(oneMegabyte), "a megabyte is fine for a page of messages").toBe(false)
    expect(answerTooLarge(oneMegabyte, MAX_ANSWER_BYTES), "and absurd for one answer").toBe(true)
  })

  test("⚠️ a long but honest answer still fits", () => {
    expect(answerTooLarge({ "content-length": String(8 * 1024) }, MAX_ANSWER_BYTES)).toBe(false)
    expect(answerTooLarge({ "content-length": String(MAX_ANSWER_BYTES) }, MAX_ANSWER_BYTES)).toBe(false)
    expect(answerTooLarge({ "content-length": String(MAX_ANSWER_BYTES + 1) }, MAX_ANSWER_BYTES)).toBe(true)
  })

  test("⚠️ an answer that declares NO length is refused at either ceiling", () => {
    expect(answerTooLarge({}, MAX_ANSWER_BYTES)).toBe(true)
    expect(answerTooLarge({})).toBe(true)
  })
})
