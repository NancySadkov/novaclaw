import { describe, expect, test } from "bun:test"
import { SessionDrive } from "@novaclaw/core/session/runner/drive"
import { stripComments } from "@novaclaw/core/test/source-scan"


const now = 1_000
const fresh = () => SessionDrive.initialState(now)

describe("a sub-agent runs until explicit exit", () => {
  test("a sub-agent that never exited keeps driving", () => {
    const decision = SessionDrive.decide({ type: "sub-agent" }, fresh(), now)
    expect(decision.kind).toBe("continue")
    if (decision.kind !== "continue") throw new Error("expected continue")
    expect(decision.message).toContain("parent remains waiting")
    expect(decision.message).toContain("`exit`")
  })

  test("a sub-agent that DID exit is left alone — one completion per session", () => {
    expect(SessionDrive.decide({ type: "sub-agent", result: "done" }, fresh(), now)).toEqual({ kind: "terminated" })
    expect(SessionDrive.decide({ type: "sub-agent", result: "" }, fresh(), now)).toEqual({ kind: "terminated" })
  })

  test("an interactive agent keeps working until accepted exit", () => {
    expect(SessionDrive.decide({ type: "interactive" }, fresh(), now).kind).toBe("continue")
    expect(SessionDrive.decide({}, fresh(), now).kind).toBe("continue")
    expect(SessionDrive.decide(undefined, fresh(), now)).toEqual({ kind: "idle" })
  })

  test("every autonomous type keeps driving regardless of elapsed rounds", () => {
    expect(SessionDrive.decide({ type: "goal-oriented" }, fresh(), now).kind).toBe("continue")
    expect(SessionDrive.decide({ type: "goal-oriented" }, fresh(), now).kind).toBe("continue")
    const spent = { rounds: Number.MAX_SAFE_INTEGER, startedAt: 0, stagnantRounds: 0 }
    expect(SessionDrive.decide({ type: "goal-oriented" }, spent, Number.MAX_SAFE_INTEGER).kind).toBe("continue")
    expect(SessionDrive.decide({ type: "sub-agent" }, spent, Number.MAX_SAFE_INTEGER).kind).toBe("continue")
  })

  test("an accepted exit makes a goal-oriented officer sleep, never terminate", () => {
    const decision = SessionDrive.decide({ type: "goal-oriented" }, fresh(), now, {
      acceptedExit: true,
      steps: [],
    })
    expect(decision).toMatchObject({ kind: "sleep", milliseconds: SessionDrive.UNATTENDED_SLEEP_MS })
  })

  test("an unknown agent type cannot silently become idle", () => {
    expect(SessionDrive.decide({ type: "fork" }, fresh(), now).kind).toBe("continue")
  })
})

describe("the grounding listing serves two callers with different limits", () => {
  test("the default is the prompt's cap; a caller may ask for more", async () => {
    const { ProjectGrounding } = await import("@novaclaw/core/session/runner/project-grounding")
    const { UnfinishedSet } = await import("@novaclaw/core/session/runner/unfinished-set")
    const fs = await import("node:fs/promises")
    const os = await import("node:os")
    const path = await import("node:path")

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "listing-cap-"))
    try {
      for (let i = 0; i < 60; i++) await fs.writeFile(path.join(dir, `f${String(i).padStart(3, "0")}.png`), "x")

      const forPrompt = await ProjectGrounding.readListing(dir)
      expect(forPrompt?.entries.length).toBe(ProjectGrounding.MAX_LISTED_ENTRIES)
      expect(forPrompt?.total).toBe(60)

      const forDrive = await ProjectGrounding.readListing(
        dir,
        UnfinishedSet.MAX_STEER_ROUNDS * UnfinishedSet.STEER_BATCH,
      )
      expect(forDrive?.entries.length).toBe(60)
      expect(forDrive?.total).toBe(60)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})

describe("waiting for input can be turned off", () => {
  test("🔴 by default an officer waits; off, it gets the default note until the owner rewrites it, and an emptied message sends nothing", () => {
    expect(SessionDrive.insteadOfWaiting(undefined)).toBeUndefined()
    expect(SessionDrive.insteadOfWaiting({})).toBeUndefined()
    expect(SessionDrive.insteadOfWaiting({ waitForInput: true, waitReply: "go" })).toBeUndefined()
    expect(SessionDrive.insteadOfWaiting({ waitForInput: false })).toEqual({
      kind: "reply",
      text: SessionDrive.WAIT_REPLY_DEFAULT,
      as: "note",
    })
    expect(SessionDrive.insteadOfWaiting({ waitForInput: false, waitReply: "   " })).toEqual({ kind: "silent" })
    expect(SessionDrive.insteadOfWaiting({ waitForInput: false, waitReply: "" })).toEqual({ kind: "silent" })
  })

  test("🔴 the owner may rewrite it, and send it as their own message to keep a role-play in character", () => {
    expect(SessionDrive.insteadOfWaiting({ waitForInput: false, waitReply: "  Keep going.  " })).toEqual({
      kind: "reply",
      text: "Keep going.",
      as: "note",
    })
    expect(
      SessionDrive.insteadOfWaiting({ waitForInput: false, waitReplyAs: "user", waitReply: "The party waits for the DM to go on." }),
    ).toEqual({ kind: "reply", text: "The party waits for the DM to go on.", as: "user" })
    expect(SessionDrive.insteadOfWaiting({ waitForInput: false, waitReplyAs: "user" })).toEqual({
      kind: "reply",
      text: SessionDrive.WAIT_REPLY_DEFAULT,
      as: "user",
    })
  })
})

describe("a colleague that must end with exit never ends its turn by waiting", () => {
  const runner = stripComments(require("node:fs").readFileSync(
    require("node:path").join(import.meta.dir, "../src/session/runner/llm.ts"),
    "utf8",
  ) as string, "llm.ts")

  test("🔴 every drive round with nothing to deliver parks in the worker until a message, a feeling or a mode change", () => {
    const unprompted = runner.split('Log.event("session.drive.unprompted"').length - 1
    expect(unprompted).toBe(2)
    expect(runner.split("unprompted = true").length - 1).toBe(unprompted)
    expect(runner).toContain("if (!shouldRun && unprompted) {")
    expect(runner).toContain('restUntil(Number.POSITIVE_INFINITY, "exit-required")')
  })

  test("🔴 Wait for input off never parks: its Work message is sent, and with the message emptied the colleague runs on at its own pace", () => {
    const notWaiting = runner.indexOf("if (notWaiting !== undefined) {")
    const park = runner.indexOf("if (!shouldRun && unprompted) {")
    expect(notWaiting).toBeGreaterThan(0)
    expect(park).toBeGreaterThan(notWaiting)
    expect(runner.split('carried ? "session.drive.nowait" : "session.drive.selfpaced"').length - 1).toBe(2)
    expect(runner).not.toContain("CARRY_ON_NOTE")
    expect(runner).toContain('if (carryOn.kind === "silent") return false')
    expect(SessionDrive.insteadOfWaiting({ waitForInput: true })).toBeUndefined()
  })

  test("🔴 the park wakes only when the session may end without exit, the same rule the settlement uses", () => {
    expect(runner).toContain("!SessionDrive.mayEndWithoutExit({")
    for (const kind of ["unattended", "interactive"] as const)
      expect(
        SessionDrive.mayEndWithoutExit({ shortChat: false, sessionType: undefined, operationMode: kind, exitReminders: undefined }),
      ).toBe(false)
    expect(
      SessionDrive.mayEndWithoutExit({ shortChat: false, sessionType: "sub-agent", operationMode: "interactive", exitReminders: false }),
    ).toBe(false)
    expect(
      SessionDrive.mayEndWithoutExit({ shortChat: false, sessionType: undefined, operationMode: "interactive", exitReminders: false }),
    ).toBe(true)
  })
})

describe("a reply cut by a touch, a feeling or a message is finished, never restarted", () => {
  const runner = stripComments(require("node:fs").readFileSync(
    require("node:path").join(import.meta.dir, "../src/session/runner/llm.ts"),
    "utf8",
  ) as string, "llm.ts")

  test("🔴 the step reports where a cut reply stops, and the next round is told to carry on from there", () => {
    expect(runner).toContain("steerInterrupt && writing.replying && !sawToolCall && CutReply.midSentence(replyTail) ? replyTail : undefined")
    expect(runner).toContain("if (result.cutReply !== undefined) {")
    expect(runner).toContain("values: { CUT_REPLY: interruptedReplyMessage(result.cutReply) }")
    expect(runner).toContain("Do not start it over and do not repeat what is already written.")
  })
})

describe("only the operator interrupts a colleague that is speaking or writing", () => {
  const runner = stripComments(require("node:fs").readFileSync(
    require("node:path").join(import.meta.dir, "../src/session/runner/llm.ts"),
    "utf8",
  ) as string, "llm.ts")

  test("🔴 the voice wait and both mid-reply cuts ask for the operator's steer, never any steer", () => {
    expect(runner.split("SessionInput.hasPendingFromOperator(").length - 1).toBe(3)
    expect(runner).toContain("const userWrote = SessionInput.hasPendingFromOperator(db, sessionID)")
    expect(runner).not.toContain('hasPending(db, session.id, "steer")')
    expect(runner).toContain("yield* awaitVoice(sessionID, agentID)\n        if (carryOn.kind === \"silent\") return false")
  })
})

describe("a model served with a smaller context than configured stops the colleague, never loops", () => {
  const runner = stripComments(require("node:fs").readFileSync(
    require("node:path").join(import.meta.dir, "../src/session/runner/llm.ts"),
    "utf8",
  ) as string, "llm.ts")
  const compaction = stripComments(require("node:fs").readFileSync(
    require("node:path").join(import.meta.dir, "../src/session/compaction.ts"),
    "utf8",
  ) as string, "compaction.ts")

  test("🔴 the served window named by the refusal stops the colleague with a notice instead of compacting to the wrong size", () => {
    expect(runner).toContain("servedWindow !== undefined && believedWindow !== undefined && servedWindow < believedWindow")
    expect(runner).toContain("yield* SessionExecutionAttempt.markInterrupted(db, session.id)")
    expect(runner).toContain("!windowMismatch &&")
    expect(runner).toContain("text: contextMismatchNotice(modelName, believedWindow, servedWindow)")
  })

  test("🔴 a compaction summary refused for length is not asked again, and the refusal's text is logged", () => {
    expect(compaction).toContain("contextLimitFrom(answer.failureDetail)")
    expect(compaction).toContain('"compaction.summary.detail": (answer.failureDetail ?? "").slice(0, 400)')
  })
})
