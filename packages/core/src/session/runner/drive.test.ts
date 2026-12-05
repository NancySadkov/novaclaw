import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { ExitTool } from "../../tool/exit"
import { ExitAnswer } from "../../tool/exit-answer"
import { SessionDrive } from "./drive"


const t0 = 1_000_000

describe("SessionDrive.decide", () => {
  test("drives self-declared autonomous sessions and delegated workers", () => {
    const state = SessionDrive.initialState(t0)
    expect(SessionDrive.decide({ type: "goal-oriented" }, state, t0).kind).toBe("continue")
    expect(SessionDrive.decide({ type: "interactive" }, state, t0).kind).toBe("continue")
    expect(SessionDrive.decide({ type: "sub-agent" }, state, t0).kind).toBe("continue")
    expect(SessionDrive.decide({}, state, t0).kind).toBe("continue")
    expect(SessionDrive.decide(undefined, state, t0).kind).toBe("idle")
  })

  test("a terminal result never kills a goal-oriented officer", () => {
    const state = SessionDrive.initialState(t0)
    expect(SessionDrive.decide({ type: "goal-oriented", result: "" }, state, t0).kind).toBe("continue")
  })

  test("long-horizon work has no round or wall-clock completion authority", () => {
    const state = SessionDrive.initialState(t0)
    state.rounds = Number.MAX_SAFE_INTEGER
    expect(SessionDrive.decide({ type: "goal-oriented" }, state, Number.MAX_SAFE_INTEGER).kind).toBe("continue")
    expect(SessionDrive.decide({ type: "sub-agent" }, state, Number.MAX_SAFE_INTEGER).kind).toBe("continue")
  })

  test("the continuation message teaches exit()", () => {
    const state = SessionDrive.initialState(t0)
    const goal = SessionDrive.decide({ type: "goal-oriented" }, state, t0)
    if (goal.kind !== "continue") throw new Error("expected continue")
    expect(goal.message).toContain("`exit` tool")
    expect(goal.message).toContain("goal")
  })

  test.each([
    [{ type: "interactive" }, undefined],
    [{}, undefined],
    [{ type: "goal-oriented" }, { operationMode: "interactive" as const }],
  ])("interactive completion teaches a valid exit call containing the final answer: %j", (session, attendance) => {
    const decision = SessionDrive.decide(session, SessionDrive.initialState(t0), t0, undefined, attendance)
    if (decision.kind !== "continue") throw new Error("expected continue")
    expect(decision.message).toContain("only way to give your final answer")
    expect(decision.message).toContain("If work remains, finish it first")
    const example = decision.message.match(/`exit\((\{[^\n]+\})\)`/)
    expect(example).not.toBeNull()
    const input = Schema.decodeUnknownSync(ExitTool.Input)(JSON.parse(example![1]!))
    expect(input.result?.trim().length).toBeGreaterThan(0)
    expect(decision.message).not.toContain("give the user the answer and call")
  })

  test("an officer whose tools are viscerals is shown the exit visceral, never the native call", () => {
    const decision = SessionDrive.decide({ type: "interactive" }, SessionDrive.initialState(t0), t0, undefined, {
      operationMode: "interactive",
      toolsAsViscerals: true,
    })
    if (decision.kind !== "continue") throw new Error("expected continue")
    expect(decision.message).toContain(ExitAnswer.VISCERAL_EXAMPLE)
    expect(decision.message).not.toContain("exit(")
  })

  test("the goal drive names the first unfinished plan step and does NOT repeat the goal", () => {
    const decision = SessionDrive.decide({ type: "goal-oriented" }, SessionDrive.initialState(t0), t0, {
      goal: "Ship C8",
      steps: [
        { text: "already checked", status: "completed", verdict: { check: "test", evidence: "exit 0" } },
        { text: "wire self-drive", status: "pending", verdict: null },
      ],
    })
    expect(decision).toMatchObject({ kind: "continue" })
    if (decision.kind !== "continue") throw new Error("expected continue")
    expect(decision.message).toContain("wire self-drive")
    expect(decision.message).not.toContain("already checked")
    expect(decision.message).not.toContain("Ship C8")
    expect(decision.message).toContain("set out at the end of your system prompt")
  })

  test("🔴 a session with NO goal is never told to author one", () => {
    const decision = SessionDrive.decide({ type: "goal-oriented" }, SessionDrive.initialState(t0), t0, {
      steps: [],
    })
    if (decision.kind !== "continue") throw new Error("expected continue")
    expect(decision.message).not.toContain("Declare the durable")
    expect(decision.message).not.toContain("durable `goal` component")
    expect(decision.message).toContain("No durable goal is set")
  })

  test("assignedGoal prefers the officer's brief and falls back to the session component", () => {
    expect(SessionDrive.assignedGoal({ officerGoal: "Ship C8", component: { text: "component goal" } })).toBe("Ship C8")
    expect(SessionDrive.assignedGoal({ officerGoal: "   ", component: { text: "component goal" } })).toBe(
      "component goal",
    )
    expect(SessionDrive.assignedGoal({ officerGoal: undefined, component: { text: "component goal" } })).toBe(
      "component goal",
    )
    expect(SessionDrive.assignedGoal({ officerGoal: undefined, component: undefined })).toBeUndefined()
    expect(SessionDrive.assignedGoal({ officerGoal: undefined, component: { other: 1 } })).toBeUndefined()
    expect(SessionDrive.assignedGoal({ officerGoal: undefined, component: "Ship C8" })).toBeUndefined()
  })

  test("🔴 unattendedMode is decided from the ROLE, so the switch lands on the next turn", () => {
    expect(SessionDrive.unattendedMode({ operationMode: "unattended", sessionType: "interactive" })).toBe(true)
    expect(SessionDrive.unattendedMode({ operationMode: "interactive", sessionType: "goal-oriented" })).toBe(false)
    expect(SessionDrive.unattendedMode({ operationMode: undefined, sessionType: "goal-oriented" })).toBe(true)
    expect(SessionDrive.unattendedMode({ operationMode: undefined, sessionType: "interactive" })).toBe(false)
    expect(SessionDrive.unattendedMode({ operationMode: undefined, sessionType: undefined })).toBe(false)
  })

  test("a held colleague is never driven to act: unattended rests, everyone else waits", () => {
    const state = SessionDrive.initialState(t0)
    expect(
      SessionDrive.decide({ type: "goal-oriented" }, state, t0, undefined, { operationMode: "unattended", held: true }),
    ).toMatchObject({ kind: "sleep", message: SessionDrive.HELD_REST })
    expect(
      SessionDrive.decide({ type: "interactive" }, state, t0, undefined, { operationMode: "interactive", held: true }).kind,
    ).toBe("idle")
    expect(SessionDrive.decide({ type: "sub-agent" }, state, t0, undefined, { operationMode: undefined, held: true }).kind).toBe(
      "idle",
    )
    expect(
      SessionDrive.decide({ type: "goal-oriented" }, state, t0, undefined, { operationMode: "unattended", held: false }).kind,
    ).toBe("continue")
  })

  test("🔴 the drive reads the ROLE's mode, so a switch lands without the second switchType request", () => {
    const state = SessionDrive.initialState(t0)
    expect(SessionDrive.decide({ type: "interactive" }, state, t0, undefined, { operationMode: "unattended" }).kind).toBe(
      "continue",
    )
    expect(
      SessionDrive.decide({ type: "goal-oriented" }, state, t0, undefined, { operationMode: "interactive" }).kind,
    ).toBe("continue")
    expect(
      SessionDrive.decide({ type: "goal-oriented" }, state, t0, undefined, { operationMode: undefined }).kind,
    ).toBe("continue")
    expect(
      SessionDrive.decide({ type: "interactive" }, state, t0, undefined, { operationMode: undefined }).kind,
    ).toBe("continue")
  })

  test("accepted plan evidence asks the agent to exit instead of completing on its behalf", () => {
    const base = { goal: "Ship C8", steps: [{ text: "test", status: "completed", verdict: null }] }
    expect(SessionDrive.decide({ type: "goal-oriented" }, SessionDrive.initialState(t0), t0, base).kind).toBe(
      "continue",
    )
    const accepted = SessionDrive.decide({ type: "goal-oriented" }, SessionDrive.initialState(t0), t0, {
      ...base,
      steps: [{ text: "test", status: "completed", verdict: { check: "bun test", evidence: "exit 0" } }],
    })
    expect(accepted.kind).toBe("continue")
    if (accepted.kind !== "continue") throw new Error("expected continue")
    expect(accepted.message).toContain("accepted every plan step")
    expect(accepted.message).toContain("explicit `exit` call")
  })

  test("a stagnant unattended plan sleeps ten minutes without declaring completion", () => {
    const state = SessionDrive.initialState(t0)
    const context = { goal: "Wait for the network", steps: [] }
    let decision: SessionDrive.DriveDecision = { kind: "idle" }
    for (let round = 0; round < 7; round++)
      decision = SessionDrive.decide({ type: "goal-oriented" }, state, t0 + round, context)
    expect(decision).toEqual({
      kind: "sleep",
      milliseconds: 600_000,
      message: expect.stringContaining("Re-check the environment"),
    })
    expect(SessionDrive.decide({ type: "interactive" }, state, t0).kind).toBe("continue")
  })
})

describe("SessionDrive — opting out of exit reminders", () => {
  test("an interactive officer that opted out ends its turn instead of being told to call exit", () => {
    const state = SessionDrive.initialState(t0)
    const optedOut = { operationMode: "interactive" as const, exitReminders: false }
    expect(SessionDrive.decide({ type: "interactive" }, state, t0, undefined, optedOut).kind).toBe("idle")
    expect(SessionDrive.decide({}, state, t0, undefined, optedOut).kind).toBe("idle")
    const reminded = SessionDrive.decide({ type: "interactive" }, state, t0, undefined, {
      operationMode: "interactive",
      exitReminders: true,
    })
    expect(reminded.kind).toBe("continue")
    if (reminded.kind === "continue") expect(reminded.message).toContain("Call the `exit` tool")
    expect(
      SessionDrive.decide({ type: "interactive" }, state, t0, undefined, { operationMode: "interactive" }).kind,
    ).toBe("continue")
  })

  test("🔴 the opt-out never releases a delegated worker or an unattended goal from exit", () => {
    const state = SessionDrive.initialState(t0)
    expect(
      SessionDrive.decide({ type: "sub-agent" }, state, t0, undefined, {
        operationMode: "interactive",
        exitReminders: false,
      }).kind,
    ).toBe("continue")
    expect(
      SessionDrive.decide({ type: "interactive" }, state, t0, undefined, {
        operationMode: "unattended",
        exitReminders: false,
      }).kind,
    ).toBe("continue")
    expect(
      SessionDrive.decide({ type: "goal-oriented" }, state, t0, undefined, {
        operationMode: undefined,
        exitReminders: false,
      }).kind,
    ).toBe("continue")
  })

  test("mayEndWithoutExit is the one rule settlement and drive share", () => {
    const base = { shortChat: false, sessionType: "interactive", operationMode: "interactive" as const }
    expect(SessionDrive.mayEndWithoutExit({ ...base, exitReminders: undefined })).toBeFalse()
    expect(SessionDrive.mayEndWithoutExit({ ...base, exitReminders: true })).toBeFalse()
    expect(SessionDrive.mayEndWithoutExit({ ...base, exitReminders: false })).toBeTrue()
    expect(SessionDrive.mayEndWithoutExit({ ...base, shortChat: true, exitReminders: undefined })).toBeTrue()
    expect(SessionDrive.mayEndWithoutExit({ ...base, sessionType: "sub-agent", exitReminders: false })).toBeFalse()
    expect(SessionDrive.mayEndWithoutExit({ ...base, operationMode: "unattended", exitReminders: false })).toBeFalse()
  })
})
