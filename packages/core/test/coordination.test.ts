import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { AgentV2 } from "@novaclaw/core/agent"
import { Coordination } from "@novaclaw/core/coordination"
import { Database } from "@novaclaw/core/database/database"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { testEffect } from "./lib/effect"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Database.node])))

const agent = (id: string, superior?: string, name?: string): AgentV2.Info =>
  ({
    id: AgentV2.ID.make(id),
    request: { headers: {}, body: {} },
    mode: "all",
    hidden: false,
    permissions: [],
    ...(superior === undefined ? {} : { superior: AgentV2.ID.make(superior) }),
    ...(name === undefined ? {} : { name }),
  }) as AgentV2.Info

const roster = [
  agent("nova", undefined, "Nova"),
  agent("xenia", "nova", "Xenia"),
  agent("geryon", "xenia", "Geryon"),
  agent("theron", "xenia", "Theron"),
]

describe("Coordination — the pure board", () => {
  test("`none set yet` is the one spelling for no task", () => {
    expect(Coordination.taskOrNone(undefined)).toBe("none set yet")
    expect(Coordination.taskOrNone("")).toBe("none set yet")
    expect(Coordination.taskOrNone("   ")).toBe("none set yet")
    expect(Coordination.taskOrNone("  review the handshake  ")).toBe("review the handshake")
  })

  test("a title is one to three words", () => {
    expect(Coordination.titleWordCount("Review")).toBe(1)
    expect(Coordination.titleWordCount("  Review   handshake  ")).toBe(2)
    expect(Coordination.titleWordCount("")).toBe(0)
    expect(Coordination.titleWordCount("a b c d")).toBe(4)
  })

  test("a board line names the title and the work", () => {
    expect(Coordination.formatDetail({ title: "Review handshake", task: "reviewing the P2P handshake" })).toBe(
      "Review handshake — reviewing the P2P handshake",
    )
    expect(Coordination.formatDetail({ title: "", task: "reviewing the P2P handshake" })).toBe(
      "reviewing the P2P handshake",
    )
    expect(Coordination.formatDetail(undefined)).toBe("none set yet")
  })

  test("a supervisor's board is the supervisor and its direct reports", () => {
    const tasks = new Map([["xenia", Coordination.detailOf("Organize migration", "organizing the migration")]])
    const board = Coordination.supervisorBoard(roster, tasks, "xenia")
    expect(board.map((entry) => String(entry.agent))).toEqual(["xenia", "geryon", "theron"])
    expect(board[0]?.taskTitle).toBe("Organize migration")
    expect(board[0]?.task).toBe("organizing the migration")
    expect(board[1]?.task).toBeUndefined()
  })

  test("an officer's team board is itself, its superior, its peers and its reports", () => {
    const board = Coordination.teamBoard(roster, new Map(), "geryon")
    expect(board.map((entry) => String(entry.agent))).toEqual(["xenia", "geryon", "theron"])
  })

  test("a chat companion is on the roster but not on a supervisor's board", () => {
    const companion = {
      ...agent("companion", "nova", "Companion"),
      kind: "chat",
    } as AgentV2.Info
    const board = Coordination.supervisorBoard([...roster, companion], new Map(), "nova")
    expect(board.map((entry) => String(entry.agent))).not.toContain("companion")
    expect(board.map((entry) => String(entry.agent))).toContain("xenia")
  })

  test("a superior with team coordination off is marked, an unset one is on", () => {
    const board = Coordination.supervisorBoard(
      roster.map((item) => (String(item.id) === "xenia" ? { ...item, teamCoordination: false } : item)),
      new Map(),
      "xenia",
    )
    expect(board[0]?.teamCoordination).toBe(false)
    expect(board[1]?.teamCoordination).toBe(true)
  })

  test("format renders every officer with their titled task, and names the reader", () => {
    const tasks = new Map([["theron", Coordination.detailOf("Review handshake", "reviewing the P2P handshake")]])
    const text = Coordination.format(Coordination.supervisorBoard(roster, tasks, "xenia"), "theron")
    expect(text).toContain("Xenia: none set yet")
    expect(text).toContain("Theron (you): Review handshake — reviewing the P2P handshake")
    expect(text, "the board shows ids, which people and models never see").not.toMatch(/\b(xenia|theron) - /)
  })

  test("a task snapshot round-trips, and malformed values fail closed", () => {
    const snapshot = Coordination.snapshotOf(new Map([["theron", Coordination.detailOf("Write migration", "writing the migration")]]))
    expect(Coordination.tasksOf(snapshot)?.get("theron")).toBe("Write migration — writing the migration")
    expect(Coordination.tasksOf(Coordination.snapshotOf(new Map()))?.size).toBe(0)
    expect(Coordination.tasksOf(undefined)).toBeUndefined()
    expect(Coordination.tasksOf({ nope: true })).toBeUndefined()
  })
})

describe("Coordination — the durable store", () => {
  it.effect("sets, replaces and clears an officer's titled task, and reads a batch", () =>
    Effect.gen(function* () {
      const { db } = yield* Database.Service
      yield* Coordination.put(db, "theron", Coordination.detailOf("Review handshake", "reviewing the P2P handshake"))
      expect(yield* Coordination.get(db, "theron")).toEqual({
        title: "Review handshake",
        task: "reviewing the P2P handshake",
      })

      yield* Coordination.put(db, "theron", Coordination.detailOf("Write migration", "writing the migration"))
      expect(yield* Coordination.get(db, "theron")).toEqual({
        title: "Write migration",
        task: "writing the migration",
      })

      yield* Coordination.put(db, "geryon", Coordination.detailOf("Draft parser", "drafting the parser"))
      const tasks = yield* Coordination.taskMap(db, ["theron", "geryon", "xenia"])
      expect(tasks.get("theron")).toEqual({ title: "Write migration", task: "writing the migration" })
      expect(tasks.get("geryon")).toEqual({ title: "Draft parser", task: "drafting the parser" })
      expect(tasks.has("xenia")).toBe(false)

      yield* Coordination.remove(db, "theron")
      expect(yield* Coordination.get(db, "theron")).toBeUndefined()
      expect(yield* Coordination.get(db, "geryon")).toEqual({ title: "Draft parser", task: "drafting the parser" })
    }),
  )
})
