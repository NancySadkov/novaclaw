import { describe, expect, test } from "bun:test"
import { allowAll } from "./lib/access"
import { readFileSync } from "node:fs"
import { Effect, Layer } from "effect"
import { CommunityChannels } from "@novaclaw/core/community/channels"
import { CommunityConsent } from "@novaclaw/core/community/consent"
import { CommunityContacts } from "@novaclaw/core/community/contacts"
import { CommunityPeers } from "@novaclaw/core/community/peers"
import { CommunityAnswer } from "@novaclaw/core/community/answer"
import { CommunityAnnouncement } from "@novaclaw/core/community/announcement"
import { CommunityObservation } from "@novaclaw/core/community/observation"
import { CommunityPost } from "@novaclaw/core/community/post"
import { CommunitySync } from "../src/community/sync"
import { CommunityTransport } from "@novaclaw/core/community/transport"
import { CommunityTool } from "@novaclaw/core/tool/community"
import { Database } from "@novaclaw/core/database/database"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { InstanceIdentityStore } from "@novaclaw/core/instance-identity-store"
import { Tool } from "@novaclaw/core/tool/tool"
import { Tools } from "@novaclaw/core/tool/tools"
import { testEffect } from "./lib/effect"

test("a remote-channel post reports the exact local refusal", () => {
  expect(CommunityTool.postFailure("not-subscribed")).toContain("not joined")
  expect(CommunityTool.postFailure("too-large")).toContain("size limit")
  expect(CommunityTool.postFailure("duplicate")).toContain("identical")
})

const registered: Record<string, Tool.AnyTool> = {}

const captureTools = Layer.succeed(
  Tools.Service,
  Tools.Service.of({
    register: (tools) =>
      Effect.sync(() => {
        Object.assign(registered, tools)
      }),
  }),
)


const it = testEffect(
  LayerNode.compile(
    LayerNode.group([
      Database.node,
      InstanceIdentityStore.node,
      CommunityChannels.node,
      CommunityContacts.node,
      CommunityPeers.node,
      CommunityPost.node,
      CommunityTransport.node,
      CommunitySync.node,
      CommunityObservation.node,
      CommunityAnswer.node,
      CommunityAnnouncement.node,
    ]),
  ),
)

describe("the community tool is really wired", () => {
  it.effect("🔴 the layer builds and registers a tool that offers `say` to the model", () =>
    Effect.gen(function* () {
      yield* Layer.build(CommunityTool.layer).pipe(Effect.scoped, Effect.orDie)

      const tool = registered["community"]
      expect(tool, "the tool did not register — a layer that fails to build is invisible to an agent").toBeDefined()

      const definition = Tool.definition("community", tool!)
      const schema = JSON.stringify(definition.inputSchema)
      expect(schema).toContain("say")
      expect(definition.description.length).toBeGreaterThan(0)

      const ops: readonly string[] = CommunityTool.Input.fields.op.literals
      if (ops.includes("say")) {
        expect(definition.description).not.toContain("READ-ONLY")
        expect(definition.description).not.toContain("cannot post")
        expect(definition.description).toContain("say")
      }

      expect(definition.description).toContain("STRANGERS")

      expect(Tool.sideEffect(tool!)).toBeDefined()
    }).pipe(Effect.provide(Layer.mergeAll(captureTools, allowAll))),
  )
})

describe("say when the module is not running", () => {
  test("🔴 the refusal names WHICH condition, not just that it failed", () => {
    const source = readFileSync(new URL("../src/tool/community.ts", import.meta.url), "utf8")
    const say = source.slice(source.indexOf('input.op === "say"'))

    expect(say.indexOf("participates")).toBeLessThan(say.indexOf("posts.post"))

    for (const condition of ["offline mode is on", "switched off", "has not joined"]) expect(say).toContain(condition)
  })
})
