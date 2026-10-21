import { describe, expect, test } from "bun:test"
import nodeFs from "node:fs"
import nodePath from "node:path"
import { Effect, Layer } from "effect"
import { Messenger } from "@novaclaw/schema/messenger"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Location } from "@novaclaw/core/location"
import { LocationMutation } from "@novaclaw/core/location-mutation"
import { MessengerDrivers } from "@novaclaw/core/messenger/drivers"
import { MessengerGatewayHandle } from "@novaclaw/core/messenger/gateway-handle"
import { MessengerStore } from "@novaclaw/core/messenger/store"
import { PermissionV2 } from "@novaclaw/core/permission"
import { AbsolutePath } from "@novaclaw/core/schema"
import { MODE_RULES } from "@novaclaw/core/session/config-resolve"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionStore } from "@novaclaw/core/session/store"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { MessengerTool } from "@novaclaw/core/tool/messenger"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"
import { toolIdentity, executeTool } from "./lib/tool"


describe("MessengerTool.buildModerationAct", () => {
  test("delete and pin require a message id", () => {
    expect(MessengerTool.buildModerationAct({ act: "delete", message: "m1" })).toEqual({
      act: "delete",
      messageID: "m1",
    })
    expect(MessengerTool.buildModerationAct({ act: "pin", message: "m2" })).toEqual({ act: "pin", messageID: "m2" })
    expect(MessengerTool.buildModerationAct({ act: "delete" })).toEqual({
      error: expect.stringContaining("message id"),
    })
    expect(MessengerTool.buildModerationAct({ act: "pin", message: "  " })).toEqual({
      error: expect.stringContaining("message id"),
    })
  })

  test("ban, kick, and mute require a user id; mute carries an optional seconds", () => {
    expect(MessengerTool.buildModerationAct({ act: "ban", user: "u9" })).toEqual({ act: "ban", userID: "u9" })
    expect(MessengerTool.buildModerationAct({ act: "kick", user: "u8" })).toEqual({ act: "kick", userID: "u8" })
    expect(MessengerTool.buildModerationAct({ act: "mute", user: "u7", seconds: 300 })).toEqual({
      act: "mute",
      userID: "u7",
      seconds: 300,
    })
    expect(MessengerTool.buildModerationAct({ act: "mute", user: "u7" })).toEqual({ act: "mute", userID: "u7" })
    expect(MessengerTool.buildModerationAct({ act: "ban" })).toEqual({ error: expect.stringContaining("user id") })
    expect(MessengerTool.buildModerationAct({ act: "mute", user: "u7", seconds: 90.7 })).toEqual({
      act: "mute",
      userID: "u7",
      seconds: 90,
    })
  })

  test("approve needs the item; lock targets the chat and needs nothing", () => {
    expect(MessengerTool.buildModerationAct({ act: "approve", message: "t1_x" })).toEqual({
      act: "approve",
      messageID: "t1_x",
    })
    expect(MessengerTool.buildModerationAct({ act: "approve" })).toEqual({
      error: expect.stringContaining("message id"),
    })
    expect(MessengerTool.buildModerationAct({ act: "lock" })).toEqual({ act: "lock" })
  })

  test("ban with seconds purges that member's recent messages", () => {
    expect(MessengerTool.buildModerationAct({ act: "ban", user: "spammer", seconds: 3600 })).toEqual({
      act: "ban",
      userID: "spammer",
      purgeSeconds: 3600,
    })
    expect(MessengerTool.buildModerationAct({ act: "ban", user: "spammer", seconds: -5 })).toEqual({
      act: "ban",
      userID: "spammer",
      purgeSeconds: 0,
    })
  })
})


const sessionID = SessionV2.ID.make("ses_messenger_tool_test")
const account = new Messenger.AccountInfo({
  agentID: "build",
  id: Messenger.AccountID.make("msa_test"),
  driverID: "fake",
  label: "Test",
  enabled: true,
  settings: {},
})
const otherAccount = new Messenger.AccountInfo({
  agentID: "build",
  id: Messenger.AccountID.make("msa_other"),
  driverID: "fake",
  label: "Other Account",
  enabled: true,
  settings: {},
})

type Asserted = { action: string; resources: readonly string[]; save?: readonly string[] }
let asserted: Asserted[] = []
let denyAction: string | undefined

const permissionLayer = Layer.mock(PermissionV2.Service)({
  assert: (input) => {
    asserted.push({
      action: input.action,
      resources: input.resources,
      ...(input.save === undefined ? {} : { save: input.save }),
    })
    return input.action === denyAction
      ? Effect.fail(
          new PermissionV2.DeniedError({
            rules: [{ action: input.action, resource: input.resources[0] ?? "*", effect: "deny" }],
          }),
        )
      : Effect.void
  },
})

const withPermission = <A, E, R>(options: { deny?: string }, body: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    asserted = []
    denyAction = options.deny
    return body.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          denyAction = undefined
        }),
      ),
    )
  })

const storeLayer = Layer.mock(MessengerStore.Service)({
  listAccounts: () => Effect.succeed([account]),
  bindingsForSession: () => Effect.succeed([]),
  createBinding: (input) =>
    Effect.succeed(
      new Messenger.BindingInfo({
        id: Messenger.BindingID.make("msb_connect_test"),
        accountID: input.accountID,
        chatID: input.chatID,
        sessionID: input.sessionID as never,
        trust: input.trust,
        status: "active",
      }),
    ),
})
const hostileStoreLayer = Layer.mock(MessengerStore.Service)({
  listAccounts: () => Effect.succeed([account]),
  bindingsForSession: () =>
    Effect.succeed([
      new Messenger.BindingInfo({
        id: Messenger.BindingID.make("msb_client"),
        accountID: account.id,
        chatID: "4242",
        sessionID: sessionID as never,
        trust: "client",
        status: "active",
      }),
    ]),
})
const hostileTwoAccountStoreLayer = Layer.mock(MessengerStore.Service)({
  listAccounts: () => Effect.succeed([account, otherAccount]),
  bindingsForSession: () =>
    Effect.succeed([
      new Messenger.BindingInfo({
        id: Messenger.BindingID.make("msb_client_two_accounts"),
        accountID: account.id,
        chatID: "4242",
        sessionID: sessionID as never,
        trust: "client",
        status: "active",
      }),
    ]),
})
const unreadableBindingsStoreLayer = Layer.mock(MessengerStore.Service)({
  listAccounts: () => Effect.succeed([account]),
  bindingsForSession: () =>
    Effect.fail(
      new MessengerStore.UnavailableError({
        read: `bindingsForSession(${sessionID})`,
        detail: "no such table: messenger_binding",
      }),
    ),
})
const emptyStoreLayer = Layer.mock(MessengerStore.Service)({
  listAccounts: () => Effect.succeed([]),
  bindingsForSession: () => Effect.succeed([]),
})
const unreadable = () =>
  Effect.fail(
    new MessengerStore.UnavailableError({ read: "listAccounts()", detail: "no such table: messenger_account" }),
  )
const unreadableStoreLayer = Layer.mock(MessengerStore.Service)({
  listAccounts: unreadable,
  bindingsForSession: unreadable,
})
const locationLayer = Layer.succeed(
  Location.Service,
  Location.Service.of(location({ directory: AbsolutePath.make(process.cwd()) })),
)

const runtime = (store: typeof storeLayer) =>
  testEffect(
    AppNodeBuilder.build(LayerNode.group([ToolRegistry.node, ToolRegistry.toolsNode, MessengerTool.node]), [
      [ToolOutputStore.node, ToolOutputStore.nodeWithoutConfig],
      [PermissionV2.node, permissionLayer],
      [Location.node, locationLayer],
      [LocationMutation.node, Layer.mock(LocationMutation.Service)({})],
      [SessionStore.node, Layer.mock(SessionStore.Service)({ get: () => Effect.succeed(undefined) })],
      [MessengerStore.node, store],
      [
        MessengerDrivers.node,
        Layer.succeed(MessengerDrivers.Service, MessengerDrivers.Service.of(MessengerDrivers.make([]))),
      ],
    ]),
  )

const it = runtime(storeLayer)
const itEmptyStore = runtime(emptyStoreLayer)
const itBrokenStore = runtime(unreadableStoreLayer)
const itHostileChain = runtime(hostileStoreLayer)
const itHostileTwoAccounts = runtime(hostileTwoAccountStoreLayer)
const itUnreadableBindings = runtime(unreadableBindingsStoreLayer)

const CHAT_RESOURCE = `${account.id}:77`

const sendCall = (id: string, extra: Record<string, unknown> = {}) => ({
  sessionID,
  ...toolIdentity,
  call: {
    type: "tool-call" as const,
    id,
    name: MessengerTool.name,
    input: { op: "send", chat: "77", text: "on my way", ...extra },
  },
})

const connectCall = (id: string, chat: string) => ({
  sessionID,
  ...toolIdentity,
  call: {
    type: "tool-call" as const,
    id,
    name: MessengerTool.name,
    input: { op: "connect", chat, trust: "operator" },
  },
})

type StubOutcome = { kind: "sent" } | { kind: "refused"; reason: string } | { kind: "unavailable"; reason: string }

const withGateway = <A, E, R>(
  send: (input: Record<string, unknown>) => Effect.Effect<StubOutcome>,
  body: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> => withGatewayHandle({ send }, body)

const withGatewayHandle = <A, E, R>(stub: object, body: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    MessengerGatewayHandle.set(stub as never)
    return body.pipe(Effect.ensuring(Effect.sync(() => MessengerGatewayHandle.clear(stub as never))))
  })

const readCall = (id: string, input: Record<string, unknown>) => ({
  sessionID,
  ...toolIdentity,
  call: { type: "tool-call" as const, id, name: MessengerTool.name, input },
})

describe("MessengerTool reads — session privacy scope", () => {
  itHostileTwoAccounts.effect("status hides every account outside the bound conversation", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const result = yield* executeTool(registry, readCall("call-hostile-status", { op: "status" }))
      const text = String(result.value)

      expect(text).toContain(account.id)
      expect(text).toContain(`${account.id}:4242`)
      expect(text).not.toContain(otherAccount.id)
      expect(text).not.toContain(otherAccount.label)
    }),
  )

  itHostileChain.effect("a client-bound session cannot enumerate the account's other chats", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      let reads = 0
      const result = yield* withGatewayHandle(
        {
          chats: () => {
            reads += 1
            return Effect.succeed({ ok: true, chats: [] })
          },
        },
        executeTool(registry, readCall("call-hostile-chats", { op: "chats" })),
      )

      expect(reads).toBe(0)
      expect(String(result.value)).toContain("may read only that bound conversation")
    }),
  )

  itHostileChain.effect("a client-bound session reads its own chat and hard-denies another", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const reads: string[] = []
      const gateway = {
        history: (input: { chatID: string }) => {
          reads.push(input.chatID)
          return Effect.succeed({
            ok: true,
            messages: [{ senderName: "Client", outgoing: false, text: `message from ${input.chatID}`, at: 0 }],
          })
        },
      }

      const denied = yield* withGatewayHandle(
        gateway,
        executeTool(registry, readCall("call-hostile-other-history", { op: "history", chat: "77" })),
      )
      expect(reads).toEqual([])
      expect(String(denied.value)).toContain("Other accounts and chats stay private")

      const allowed = yield* withGatewayHandle(
        gateway,
        executeTool(registry, readCall("call-hostile-own-history", { op: "history", chat: "4242" })),
      )
      expect(reads).toEqual(["4242"])
      expect(String(allowed.value)).toContain("message from 4242")
    }),
  )

  itHostileChain.effect("attachment download cannot read outside the bound chat", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      let reads = 0
      const result = yield* withGatewayHandle(
        {
          attachment: () => {
            reads += 1
            return Effect.succeed({ ok: false, reason: "not reached" })
          },
        },
        executeTool(
          registry,
          readCall("call-hostile-other-download", {
            op: "download",
            chat: "77",
            message: "msg-secret",
          }),
        ),
      )

      expect(reads).toBe(0)
      expect(String(result.value)).toContain("Other accounts and chats stay private")
    }),
  )

  it.effect("an operator session retains mailbox-wide chat listing", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      let reads = 0
      const result = yield* withGatewayHandle(
        {
          chats: () => {
            reads += 1
            return Effect.succeed({
              ok: true,
              chats: [{ chatID: "77", kind: "dm", title: "Another chat", access: { proposed: "unknown" } }],
            })
          },
        },
        executeTool(registry, readCall("call-operator-chats", { op: "chats" })),
      )

      expect(reads).toBe(1)
      expect(String(result.value)).toContain("Another chat")
    }),
  )
})

describe("MessengerTool send", () => {
  it.effect("a refused send reaches the model as the driver's reason, not 'Sent'", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const refused = yield* withGateway(
        () => Effect.succeed({ kind: "refused", reason: "the platform refused it: message too long" } as StubOutcome),
        executeTool(registry, sendCall("call-send-refused")),
      )
      expect(refused.type).toBe("text")
      expect(String(refused.value)).toContain("the platform refused it: message too long")
      expect(String(refused.value)).not.toContain("Sent (paced")

      const sent = yield* withGateway(
        () => Effect.succeed({ kind: "sent" } as StubOutcome),
        executeTool(registry, sendCall("call-send-ok")),
      )
      expect(String(sent.value)).toContain("Sent (paced at human typing speed).")
    }),
  )


  it.effect("an ordinary send raises ONE gate and never asks the gateway to cold-start", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const asked: Record<string, unknown>[] = []
      const result = yield* withPermission(
        {},
        withGateway(
          (input) => {
            asked.push(input)
            return Effect.succeed({ kind: "sent" } as StubOutcome)
          },
          executeTool(registry, sendCall("call-send-no-initiate")),
        ),
      )
      expect(String(result.value)).toContain("Sent (paced at human typing speed).")
      expect(asked).toHaveLength(1)
      expect(asked[0]).not.toHaveProperty("initiate")
      expect(asserted.map((entry) => entry.action)).toEqual(["messenger.send"])
    }),
  )

  it.effect("`initiate: true` reaches the gateway ONLY after messenger.initiate is granted", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const asked: Record<string, unknown>[] = []
      const result = yield* withPermission(
        {},
        withGateway(
          (input) => {
            asked.push(input)
            return Effect.succeed({ kind: "sent" } as StubOutcome)
          },
          executeTool(registry, sendCall("call-send-initiate", { initiate: true })),
        ),
      )
      expect(String(result.value)).toContain("Sent (paced at human typing speed).")
      expect(asked).toHaveLength(1)
      expect(asked[0]).toHaveProperty("initiate", true)

      expect(asserted).toEqual([
        { action: "messenger.send", resources: [CHAT_RESOURCE], save: ["*"] },
        { action: "messenger.initiate", resources: [CHAT_RESOURCE], save: [CHAT_RESOURCE] },
      ])
      const initiate = asserted.find((entry) => entry.action === "messenger.initiate")
      expect(initiate?.save).toEqual([CHAT_RESOURCE])
      expect(initiate?.save).not.toContain("*")
    }),
  )

  it.effect("a DENIED messenger.initiate sends nothing at all", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const asked: Record<string, unknown>[] = []
      const result = yield* withPermission(
        { deny: "messenger.initiate" },
        withGateway(
          (input) => {
            asked.push(input)
            return Effect.succeed({ kind: "sent" } as StubOutcome)
          },
          executeTool(registry, sendCall("call-send-initiate-denied", { initiate: true })),
        ),
      )
      expect(asked).toHaveLength(0)
      expect(result.type).toBe("error")
      expect(String(result.value)).toContain("Permission denied")
      expect(String(result.value)).not.toContain("Sent (paced")
      expect(asserted.map((entry) => entry.action)).toEqual(["messenger.send", "messenger.initiate"])
    }),
  )
})

describe("MessengerTool connect", () => {
  it.effect("each conversation requires its own exact durable grant", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const first = `${account.id}:chat-one`
      const second = `${account.id}:chat-two`

      const results = yield* withPermission(
        {},
        Effect.gen(function* () {
          const firstResult = yield* executeTool(registry, connectCall("call-connect-one", "  chat-one  "))
          const secondResult = yield* executeTool(registry, connectCall("call-connect-two", "chat-two"))
          return [firstResult, secondResult]
        }),
      )

      expect(results.every((result) => String(result.value).includes("Bound this session"))).toBe(true)
      expect(asserted).toEqual([
        { action: "messenger.connect", resources: [first], save: [first] },
        { action: "messenger.connect", resources: [second], save: [second] },
      ])
      expect(asserted.flatMap((entry) => entry.save ?? [])).not.toContain("*")

      const persisted = asserted[0]?.save ?? []
      const rules = persisted.map((resource) => ({
        action: "messenger.connect",
        resource,
        effect: "allow" as const,
      }))
      expect(PermissionV2.evaluate("messenger.connect", second, rules).effect).toBe("ask")
    }),
  )
})


describe("MessengerTool send — initiation from an untrusted chain", () => {
  itHostileChain.effect("a client/audience chain cannot initiate, and is never even asked", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const asked: Record<string, unknown>[] = []
      const result = yield* withPermission(
        {},
        withGateway(
          (input) => {
            asked.push(input)
            return Effect.succeed({ kind: "sent" } as StubOutcome)
          },
          executeTool(registry, sendCall("call-send-hostile-initiate", { initiate: true })),
        ),
      )
      expect(String(result.value)).toContain("client or an audience")
      expect(String(result.value)).toContain("Nothing was sent")
      expect(asked).toHaveLength(0)
      expect(asserted).toEqual([])
    }),
  )

  itHostileChain.effect("POSITIVE CONTROL: the same untrusted chain may still REPLY", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const asked: Record<string, unknown>[] = []
      const result = yield* withPermission(
        {},
        withGateway(
          (input) => {
            asked.push(input)
            return Effect.succeed({ kind: "sent" } as StubOutcome)
          },
          executeTool(registry, sendCall("call-send-hostile-reply")),
        ),
      )
      expect(String(result.value)).toContain("Sent (paced at human typing speed).")
      expect(asked).toHaveLength(1)
      expect(asserted.map((entry) => entry.action)).toEqual(["messenger.send"])
    }),
  )

  itUnreadableBindings.effect("an unreadable binding table is `unavailable`, not a claim about a chat", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const asked: Record<string, unknown>[] = []
      const result = yield* withPermission(
        {},
        withGateway(
          (input) => {
            asked.push(input)
            return Effect.succeed({ kind: "sent" } as StubOutcome)
          },
          executeTool(registry, sendCall("call-send-unknown-initiate", { initiate: true })),
        ),
      )
      const text = String(result.value)
      expect(text).toContain("messenger database can't be read")
      expect(text).not.toContain("client or an audience")
      expect(text).toContain("will not help")
      expect(asked).toHaveLength(0)
      expect(asserted).toEqual([])
    }),
  )
})

describe("MessengerTool.initiationRefusal", () => {
  test("only a chain read end to end with nothing untrusted on it may initiate", () => {
    expect(MessengerTool.initiationRefusal(false)).toBeUndefined()
    expect(MessengerTool.initiationRefusal(true)?.outcome).toBe("failed")
    expect(MessengerTool.initiationRefusal("unknown")?.outcome).toBe("unavailable")
  })

  test("the two refusals never describe each other's fault", () => {
    expect(MessengerTool.initiationRefusal(true)!.message).not.toContain("can't be read")
    expect(MessengerTool.initiationRefusal("unknown")!.message).not.toContain("client or an audience")
    expect(MessengerTool.initiationRefusal(true)!.message).toContain("Nothing was sent")
    expect(MessengerTool.initiationRefusal("unknown")!.message).toContain("nothing was sent")
  })
})


describe("messenger.initiate is granted by nothing we compile", () => {
  test("the ambient-safe baseline plus any mode overlay still leaves it at `ask`", () => {
    for (const mode of ["plan", "ask", "surgical", "bypass", "yolo"] as const)
      expect({
        mode,
        effect: PermissionV2.evaluate(
          "messenger.initiate",
          CHAT_RESOURCE,
          PermissionV2.AMBIENT_SAFE_BASELINE,
          MODE_RULES[mode],
        ).effect,
      }).toEqual({ mode, effect: "ask" })
  })

  test("NEGATIVE CONTROL: the pre-B4c catch-all would have made this gate grant itself", () => {
    const preB4c = [{ action: "*", resource: "*", effect: "allow" as const }, ...PermissionV2.AMBIENT_SAFE_BASELINE]
    expect(PermissionV2.evaluate("messenger.initiate", CHAT_RESOURCE, preB4c, MODE_RULES.bypass).effect).toBe("allow")
  })
})


const SRC_DIR = nodePath.resolve(import.meta.dir, "..", "src")

const filesMatching = (files: readonly { readonly path: string; readonly text: string }[], word: RegExp): string[] =>
  files
    .filter((file) => word.test(file.text))
    .map((file) => file.path)
    .sort()

const sourceFiles = (dir: string, base = dir): { path: string; text: string }[] =>
  nodeFs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = nodePath.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full, base)
    if (!entry.name.endsWith(".ts")) return []
    return [{ path: nodePath.relative(base, full).replaceAll("\\", "/"), text: nodeFs.readFileSync(full, "utf8") }]
  })

const INITIATE = /\binitiate\b/

const INITIATE_FILES: readonly string[] = [
  "messenger/gateway.ts",
  "tool/messenger.ts",
  "tool/deferred/messenger.gen.ts",
  "permission-actions.ts",
]

describe("only the gated tool may ask the gateway to cold-start", () => {
  const files = sourceFiles(SRC_DIR)

  test("the scan can see the source tree at all", () => {
    expect(files.length).toBeGreaterThan(200)
    expect(files.some((file) => file.path === "tool/messenger.ts")).toBe(true)
  })

  test("no third file in the kernel speaks of initiating a conversation", () => {
    expect(filesMatching(files, INITIATE)).toEqual([...INITIATE_FILES].sort())
  })

  test("NEGATIVE CONTROL: a new call site is what the sweep reports", () => {
    const rogue = [
      ...files,
      { path: "server/rogue.ts", text: "gateway.send({ accountID, chatID, text, initiate: true })" },
    ]
    expect(filesMatching(rogue, INITIATE)).toEqual([...INITIATE_FILES, "server/rogue.ts"].sort())
    expect(filesMatching([{ path: "x.ts", text: "// UI-initiated deletes notify locally" }], INITIATE)).toEqual([])
  })
})


const statusCall = (id: string) => ({
  sessionID,
  ...toolIdentity,
  call: { type: "tool-call" as const, id, name: MessengerTool.name, input: { op: "status" } },
})

describe("MessengerTool status", () => {
  itEmptyStore.effect("a store that answers with nothing still says the accounts are not set up", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const result = yield* executeTool(registry, statusCall("call-status-empty"))
      expect(String(result.value)).toContain("No messenger accounts are set up")
      expect(String(result.value)).not.toContain("could not be read")
    }),
  )

  itBrokenStore.effect("a store that CANNOT answer names itself instead of blaming the user's setup", () =>
    Effect.gen(function* () {
      const registry = yield* ToolRegistry.Service
      const result = yield* executeTool(registry, statusCall("call-status-unreadable"))
      const text = String(result.value)
      expect(text).toContain("messenger database could not be read")
      expect(text).not.toContain("No messenger accounts are set up")
      expect(text).toContain("will not help")
    }),
  )
})

describe("MessengerTool.modelText", () => {
  test("only the unavailable arm carries the do-not-retry horizon", () => {
    expect(MessengerTool.modelText({ outcome: "ok", message: "Sent." })).toBe("Sent.")
    expect(MessengerTool.modelText({ outcome: "failed", message: "That chat is already bound." })).toBe(
      "That chat is already bound.",
    )
    const unavailable = MessengerTool.modelText({ outcome: "unavailable", message: "The database could not be read." })
    expect(unavailable).toContain("The database could not be read.")
    expect(unavailable).toContain("Nothing was sent and nothing was changed.")
    expect(unavailable).toContain("will not help")
  })
})
