import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { OfficerCap } from "@novaclaw/core/agent/officer-cap"
import { ColleagueHandoff } from "@novaclaw/core/session/colleague-handoff"
import { ConfigAgent } from "@novaclaw/core/config/agent"


const noChatOpener = () => Effect.die("this graph cannot open a colleague chat")

const parts = (sessions: Record<string, string | undefined>) =>
  ColleagueHandoff.fromParts({
    db: undefined as never,
    events: undefined as never,
    session: (id) => Effect.succeed({ agent: sessions[String(id)] }),
    wake: () => Effect.succeed(true),
    store: { setLayers: () => Effect.void } as never,
    chat: noChatOpener,
    roster: Effect.succeed([]),
    refresh: Effect.void,
    takenNames: Effect.succeed([]),
    forget: () => Effect.void,
  })

const hire = (sessions: Record<string, string | undefined>, bySession?: string) =>
  Effect.runPromise(
    Effect.exit(parts(sessions).hire({ title: "Bookkeeper", brief: "keeps the books", bySession: bySession as never })),
  )

describe("who may staff the roster", () => {
  test("🔴 a COLLEAGUE asking the host directly is refused", () => {
    return hire({ ses_wren: "wren" }, "ses_wren").then((exit) => expect(exit._tag).toBe("Failure"))
  })

  test('🔴 NOVA still hires — the control, without which "refuse everything" passes', () => {
    return hire({ ses_nova: "nova" }, "ses_nova").then((exit) => {
      if (exit._tag === "Failure") expect(String(exit.cause)).not.toContain("may not staff")
    })
  })

  test("⚠️ a session that names NO session at all is refused, not allowed", () => {
    return hire({}, undefined).then((exit) => expect(exit._tag).toBe("Failure"))
  })

  test("⚠️ a session whose row names no agent is refused", () => {
    return hire({ ses_ghost: undefined }, "ses_ghost").then((exit) => expect(exit._tag).toBe("Failure"))
  })

  test("🔴 …and a caller cannot name ITSELF Nova — the agent comes from the session row", () => {
    return hire({ ses_wren: "wren" }, "ses_wren").then((exit) => expect(exit._tag).toBe("Failure"))
  })
})

describe("the rule itself", () => {
  test("only the governing agent may staff", () => {
    expect(AgentV2.mayStaff(AgentV2.NOVA_ID)).toBe(true)
    expect(AgentV2.mayStaff("wren")).toBe(false)
    expect(AgentV2.mayStaff(undefined)).toBe(false)
  })

  test("⚠️ it lives on AgentV2, so the host can reach it without importing the tool", () => {
    expect(AgentV2.mayStaff("nova")).toBe(true)
  })
})

describe("who may organize reporting lines", () => {
  const record = (id: string, superior?: string) =>
    AgentV2.Info.make({
      id: AgentV2.ID.make(id),
      mode: "primary",
      hidden: false,
      permissions: [],
      ...(superior === undefined ? {} : { superior: AgentV2.ID.make(superior) }),
    })

  const organize = (by: string, colleague: string, superior: string) => {
    let written: ConfigAgent.Info[] | undefined
    const handoff = ColleagueHandoff.fromParts({
      db: undefined as never,
      events: undefined as never,
      session: () => Effect.succeed({ agent: by }),
      wake: () => Effect.succeed(true),
      store: {
        agents: () =>
          Effect.succeed({
            iris: [ConfigAgent.Info.make({ name: "Iris", mode: "primary" })],
            theron: [ConfigAgent.Info.make({ name: "Theron", mode: "primary" })],
          }),
        setLayers: (_id: string, layers: ConfigAgent.Info[]) => Effect.sync(() => (written = layers)),
      } as never,
      chat: noChatOpener,
      refresh: Effect.void,
      roster: Effect.succeed([record("nova"), record("iris"), record("theron")]),
      takenNames: Effect.succeed([]),
      forget: () => Effect.void,
    })
    return Effect.runPromise(handoff.setSuperior({ colleague, superior, bySession: "ses" as never })).then(
      (changed) => ({
        changed,
        written,
      }),
    )
  }

  test("Nova can assign an intermediate superior and an officer cannot", async () => {
    const allowed = await organize("nova", "iris", "theron")
    expect(allowed.changed).toBe(true)
    expect(String(allowed.written?.[0]?.superior)).toBe("theron")
    expect((await organize("wren", "iris", "theron")).changed).toBe(false)
  })

  test("Nova cannot organize a self-line or put Nova under an officer", async () => {
    expect((await organize("nova", "iris", "iris")).changed).toBe(false)
    expect((await organize("nova", "nova", "iris")).changed).toBe(false)
  })

  test("retiring a superior clears each direct report's override before removing it", async () => {
    const writes: Array<{ id: string; layers: ConfigAgent.Info[] }> = []
    const removed: string[] = []
    const order: string[] = []
    const handoff = ColleagueHandoff.fromParts({
      db: undefined as never,
      events: undefined as never,
      session: () => Effect.succeed({ agent: "nova" }),
      wake: () => Effect.succeed(true),
      store: {
        agents: () =>
          Effect.succeed({
            iris: [ConfigAgent.Info.make({ name: "Iris", mode: "primary", superior: "theron" })],
            theron: [ConfigAgent.Info.make({ name: "Theron", mode: "primary" })],
          }),
        setLayers: (id: string, layers: ConfigAgent.Info[]) => Effect.sync(() => writes.push({ id, layers })),
        removeAgent: (id: string) =>
          Effect.sync(() => {
            order.push("identity")
            removed.push(id)
          }),
      } as never,
      chat: noChatOpener,
      refresh: Effect.void,
      roster: Effect.succeed([]),
      takenNames: Effect.succeed([]),
      forget: () => Effect.sync(() => void order.push("workers")),
    })

    expect(await Effect.runPromise(handoff.retire("theron"))).toBe(true)
    expect(writes).toHaveLength(1)
    expect(writes[0]?.id).toBe("iris")
    expect(writes[0]?.layers[0]?.superior).toBeUndefined()
    expect(removed).toEqual(["theron"])
    expect(order).toEqual(["workers", "identity"])
  })

  test("a failed worker barrier keeps the officer identity", async () => {
    const removed: string[] = []
    const handoff = ColleagueHandoff.fromParts({
      db: undefined as never,
      events: undefined as never,
      session: () => Effect.succeed({ agent: "nova" }),
      wake: () => Effect.succeed(true),
      store: {
        agents: () => Effect.succeed({ theron: [ConfigAgent.Info.make({ name: "Theron", mode: "primary" })] }),
        setLayers: () => Effect.void,
        removeAgent: (id: string) => Effect.sync(() => removed.push(id)),
      } as never,
      chat: noChatOpener,
      refresh: Effect.void,
      roster: Effect.succeed([]),
      takenNames: Effect.succeed([]),
      forget: () => Effect.die("worker purge failed"),
    })

    const result = await Effect.runPromise(handoff.retire("theron").pipe(Effect.exit))
    expect(result._tag).toBe("Failure")
    expect(removed).toEqual([])
  })
})

describe("the instance-wide officer ceiling bounds a hire", () => {
  const record = (id: string) =>
    AgentV2.Info.make({
      id: AgentV2.ID.make(id),
      mode: "primary",
      hidden: false,
      permissions: [],
    })

  const attempt = (roster: ReadonlyArray<AgentV2.Info>, max: number) => {
    const writes: string[] = []
    const handoff = ColleagueHandoff.fromParts({
      db: undefined as never,
      events: undefined as never,
      session: () => Effect.succeed({ agent: "nova" }),
      wake: () => Effect.succeed(true),
      store: {
        setLayers: (id: string) => Effect.sync(() => void writes.push(id)),
      } as never,
      chat: noChatOpener,
      refresh: Effect.void,
      roster: Effect.succeed(roster),
      maxOfficers: Effect.succeed(max),
      takenNames: Effect.succeed([]),
      forget: () => Effect.void,
    })
    return Effect.runPromise(
      handoff.hire({ title: "Bookkeeper", brief: "keeps the books", bySession: "ses" as never }),
    ).then((outcome) => ({ outcome, writes }))
  }

  test("🔴 at the ceiling Nova's hire is REFUSED with a sentence, and no role is written", async () => {
    const { outcome, writes } = await attempt([record("nova"), record("daedalus")], 2)
    expect(outcome).toMatchObject({ refused: expect.stringContaining("maximum") })
    expect(writes).toEqual([])
  })

  test("below the ceiling the hire proceeds — the control, so the cap is not a blanket refusal", async () => {
    const { outcome, writes } = await attempt([record("nova"), record("daedalus")], 3)
    expect("id" in outcome).toBe(true)
    expect(writes).toHaveLength(1)
  })

  test("a fresh instance's default ceiling counts only officers, never Chat or the owner", async () => {
    const roster = [
      record("nova"),
      record("daedalus"),
      AgentV2.Info.make({
        id: AgentV2.ID.make("xenia"),
        mode: "primary",
        hidden: false,
        kind: "chat",
        shortChat: true,
        permissions: [],
      }),
    ]
    const { outcome } = await attempt(roster, 3)
    expect("id" in outcome).toBe(true)
    expect(await OfficerCap.count(roster)).toBe(2)
  })
})
