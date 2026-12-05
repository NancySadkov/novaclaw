import { describe, expect, test } from "bun:test"
import path from "node:path"
import fs from "node:fs/promises"
import os from "node:os"
import type { ConfigNudge } from "./config/nudge"
import { Nudge } from "./nudge"
import { NudgeDefinition } from "./nudge-definition"
import { SHIPPED_TEXTS } from "./nudge-shipped"
import { Template } from "./template"

const definition = (hook: ConfigNudge.Hook): ConfigNudge.Info => ({
  id: "test",
  name: "Test",
  enabled: true,
  hook,
  text: "Check this.",
})

describe("Nudge", () => {
  test("ships every built-in guard marked as a default, enabled unless it is opt-in", () => {
    expect(Nudge.defaults().map((item) => [item.id, item.enabled, item.default])).toEqual([
      [Nudge.LOW_RESOURCE_ID, true, true],
      [Nudge.JAVASCRIPT_TIME_ID, true, true],
      [Nudge.BLOATED_TODO_ID, true, true],
      [Nudge.NEW_DAY_ID, true, true],
      [Nudge.STUCK_ID, true, true],
      [Nudge.DOOM_LOOP_ID, true, true],
      [Nudge.FAILURE_STREAK_ID, true, true],
      [Nudge.SESSION_RESTART_ID, true, true],
      [Nudge.EMPTY_TURN_ID, true, true],
      [Nudge.EMPTY_TURN_WARNING_ID, true, true],
      [Nudge.TEXTUAL_CALL_ID, true, true],
      [Nudge.GOAL_DRIVE_ID, true, true],
      [Nudge.CUT_REPLY_ID, true, true],
      [Nudge.UNFINISHED_SHELL_ID, true, true],
      [Nudge.FINISH_AUDIT_ID, true, true],
      [Nudge.QUALITY_FAILED_ID, true, true],
      [Nudge.MODEL_SUBSTITUTED_ID, false, true],
      [Nudge.MODEL_FIT_ID, true, true],
      [Nudge.QUALITY_UNPROVISIONED_ID, true, true],
      [Nudge.ANNOUNCED_TOOL_ID, true, true],
      [Nudge.DELEGATE_CHECK_ID, true, true],
      [Nudge.PROJECT_OPTIMIZATION_ID, true, true],
      [Nudge.PROJECT_CLEANUP_ID, true, true],
      [Nudge.WORKING_FOLDER_ID, true, true],
      [Nudge.SCRATCH_CLEANUP_ID, true, true],
      [Nudge.STEP_REASONING_ID, true, true],
      [Nudge.STEP_TOOL_ID, true, true],
      [Nudge.STEP_ANSWER_ID, true, true],
      [Nudge.MARKDOWN_BUDGET_ID, true, true],
    ])
  })

  test("the repeated empty turn warning is a nudge of its own: only the second empty turn fires it, and it can be switched off", () => {
    const warning = Nudge.defaults().find((item) => item.id === Nudge.EMPTY_TURN_WARNING_ID)!
    const recovery = Nudge.defaults().find((item) => item.id === Nudge.EMPTY_TURN_ID)!
    const second: Nudge.Event = { type: "empty-turn", id: "empty-ses_a-2", count: 2 }
    const first: Nudge.Event = { type: "empty-turn", id: "empty-ses_a-1", count: 1 }
    expect(warning.text).toContain("reasoning parser")
    expect([Nudge.matches(warning, second), Nudge.matches(warning, first)]).toEqual([true, false])
    expect([Nudge.matches(recovery, first), Nudge.matches(recovery, second)]).toEqual([true, false])
  })

  test("an unattended round is prompted by an opt-out nudge whose text the user may replace", () => {
    const drive = Nudge.defaults().find((item) => item.id === Nudge.GOAL_DRIVE_ID)!
    expect([drive.enabled, drive.text]).toEqual([true, "#<GOAL_DRIVE>"])
    const event: Nudge.Event = { type: "goal-drive", id: "ses_a:1:0", values: { GOAL_DRIVE: "Work the durable goal." } }
    expect(Nudge.matches(drive, event)).toBe(true)
    expect(Nudge.harnessValues(event)).toEqual({ GOAL_DRIVE: "Work the durable goal." })
    expect(Nudge.occurrence(event)).toBe("goal-drive:ses_a:1:0")
    expect(Nudge.matches(drive, { ...event, type: "textual-call" })).toBe(false)
  })

  test("🔴 the harness's recovery messages are listed nudges too, each delivered every time with its own text in a variable", () => {
    const cases: ReadonlyArray<readonly [string, Nudge.Event, string]> = [
      [Nudge.CUT_REPLY_ID, { type: "cut-reply", id: "s:1", values: { CUT_REPLY: "go on" } }, "#<CUT_REPLY>"],
      [Nudge.UNFINISHED_SHELL_ID, { type: "unfinished-shell", id: "s:1", values: { UNFINISHED_SHELLS: "x" } }, "#<UNFINISHED_SHELLS>"],
      [Nudge.FINISH_AUDIT_ID, { type: "finish-audit", id: "s:1", values: { FINISH_AUDIT: "x" } }, "#<FINISH_AUDIT>"],
      [Nudge.QUALITY_FAILED_ID, { type: "quality-failed", id: "s:1", values: { QUALITY_FAILURE: "x" } }, "#<QUALITY_FAILURE>"],
    ]
    for (const [id, event, text] of cases) {
      const nudge = Nudge.defaults().find((item) => item.id === id)!
      expect([nudge.enabled, nudge.text], id).toEqual([true, text])
      expect(Nudge.matches(nudge, event), id).toBe(true)
      expect(Nudge.drivesTurn(event), id).toBe(true)
      expect(Nudge.harnessValues(event), id).toEqual((event as { values: Record<string, string> }).values)
    }
  })

  test("🔴 every shipped nudge has a kind for the editor's tabs; a user's own nudge without one is custom", () => {
    const unsorted = NudgeDefinition.defaults().filter((nudge) => nudge.category === undefined || nudge.category === "custom")
    expect(unsorted.map((nudge) => nudge.id)).toEqual([])
    expect(NudgeDefinition.categoryOf({ id: Nudge.GOAL_DRIVE_ID })).toBe("drive")
    expect(NudgeDefinition.categoryOf({ id: Nudge.GOAL_DRIVE_ID, category: "notice" }), "the user's choice wins").toBe("notice")
    expect(NudgeDefinition.categoryOf({ id: "user-abc" })).toBe("custom")
    const stored = NudgeDefinition.withDefaults([{ id: Nudge.CUT_REPLY_ID, name: "x", hook: { type: "cut-reply" }, text: "#<CUT_REPLY>" }])
    expect(stored.find((nudge) => nudge.id === Nudge.CUT_REPLY_ID)?.category, "a stored built-in picks up its kind").toBe("recovery")
  })

  test("🔴 the note a colleague gets instead of waiting lives in Work, not in Nudges: a stored carry-on entry is dropped and never fires", () => {
    expect(Nudge.defaults().some((item) => item.hook.type === "carry-on")).toBe(false)
    const stored = Nudge.withDefaults([
      { id: "builtin-carry-on", name: "Carry on when no one replies", enabled: false, hook: { type: "carry-on" }, text: "x" },
      { id: Nudge.CUT_REPLY_ID, name: "x", hook: { type: "cut-reply" }, text: "#<CUT_REPLY>" },
    ])
    expect(stored.some((item) => item.id === "builtin-carry-on")).toBe(false)
    expect(stored.some((item) => item.id === Nudge.CUT_REPLY_ID)).toBe(true)
    expect(Nudge.matches({ id: "x", name: "x", hook: { type: "carry-on" }, text: "x" }, { type: "goal-drive", id: "a", values: {} })).toBe(false)
    expect(Nudge.drivesTurn({ type: "goal-drive", id: "ses_a:1", values: {} })).toBe(true)
    expect(Nudge.drivesTurn({ type: "stuck", id: "ses_a:1" })).toBe(false)
  })

  test("a substitute model is said only to colleagues who opt in, once per substitution", () => {
    const substituted = Nudge.defaults().find((item) => item.id === Nudge.MODEL_SUBSTITUTED_ID)!
    const event: Nudge.Event = { type: "model-substituted", id: "p/big->p/flash:disabled", values: { SUBSTITUTION: "This turn ran on flash." } }
    expect(substituted.enabled).toBe(false)
    expect(Nudge.select(Nudge.defaults(), event)).toEqual([])
    const optedIn = { ...substituted, enabled: true }
    expect(Nudge.select([optedIn], event).map((match) => match.occurrence)).toEqual(["model-substituted:p/big->p/flash:disabled"])
    expect(Nudge.harnessValues(event)).toEqual({ SUBSTITUTION: "This turn ran on flash." })
    expect(Nudge.select([optedIn], { type: "model-fit", id: "flash", values: {} })).toEqual([])
  })

  test("the working folder reminder fires once per folder and compaction, with the listing in place of its variable", async () => {
    const reminder = Nudge.defaults().find((item) => item.id === Nudge.WORKING_FOLDER_ID)!
    expect(reminder.hook).toEqual({ type: "working-folder" })
    expect(reminder.text).toContain("#<WORKING_FOLDER_LISTING>")
    const event: Nudge.Event = { type: "working-folder", id: "/work|cmp_1", listing: "Current working folder: /work" }
    expect(Nudge.select([reminder], event).map((match) => match.occurrence)).toEqual(["working-folder:/work|cmp_1"])
    expect(Nudge.select([reminder], { type: "clock", at: new Date() })).toEqual([])
    expect(Nudge.periodic("working-folder:/work|cmp_1")).toBe(false)
    const rendered = await Template.render(reminder.text, {
      context: { operatorName: "Nancy" },
      values: { WORKING_FOLDER_LISTING: event.listing },
    })
    expect(rendered.text).toBe(
      "Current working folder: /work\nKeep project writes inside the working folder unless Nancy explicitly approves a different location.",
    )
  })

  test("the scratch cleanup warning fires once per cleanup cycle and names ./saved", () => {
    const warning = Nudge.defaults().find((item) => item.id === Nudge.SCRATCH_CLEANUP_ID)!
    expect(warning.hook).toEqual({ type: "scratch-cleanup" })
    expect(warning.text).toContain("./saved")
    expect(warning.text).toContain("trash-list.txt")
    const cycle: Nudge.Event = { type: "scratch-cleanup", id: "elara:100" }
    expect(Nudge.select([warning], cycle).map((match) => match.occurrence)).toEqual(["scratch-cleanup:elara:100"])
    expect(Nudge.select([warning], { type: "clock", at: new Date() })).toEqual([])
    expect(Nudge.ambient(cycle), "an interactive officer would never be warned").toBeFalse()
    const prior = { occurrence: "scratch-cleanup:elara:100", firedAt: 0 }
    expect(Nudge.deliverable({ prior, occurrence: "scratch-cleanup:elara:100", spammable: false, now: 1, compactedAfter: false })).toBeFalse()
    expect(
      Nudge.deliverable({ prior, occurrence: "scratch-cleanup:elara:900", spammable: false, now: 1, compactedAfter: false }),
      "the next cycle's warning was held back until a compaction",
    ).toBeTrue()
  })

  test("the former hardcoded system nudges are now explicit hooks, each selecting its own event", () => {
    const restart = definition({ type: "session-restarted" })
    expect(Nudge.matches(restart, { type: "session-restarted", id: "r1" })).toBe(true)
    expect(Nudge.matches(restart, { type: "empty-turn", id: "e1", count: 1 })).toBe(false)

    const repeated = definition({ type: "repeated-tool", tool: "bash", count: 3, kind: "identical" })
    const call = (over: Partial<{ name: string; count: number; kind: "identical" | "failure" }> = {}) => ({
      type: "repeated-tool" as const,
      id: "d",
      name: over.name ?? "bash",
      input: "x",
      count: over.count ?? 3,
      kind: over.kind ?? ("identical" as const),
    })
    expect(Nudge.matches(repeated, call())).toBe(true)
    expect(Nudge.matches(repeated, call({ name: "read" }))).toBe(false)
    expect(Nudge.matches(repeated, call({ count: 2 }))).toBe(false)
    expect(Nudge.matches(repeated, call({ count: 5 }))).toBe(true)
    expect(Nudge.matches(repeated, call({ kind: "failure" }))).toBe(false)

    const empty = definition({ type: "empty-turn", count: 1 })
    expect(Nudge.matches(empty, { type: "empty-turn", id: "e1", count: 1 })).toBe(true)
    expect(Nudge.matches(empty, { type: "empty-turn", id: "e2", count: 2 })).toBe(false)

    expect(Nudge.matches(definition({ type: "announced-tool" }), { type: "announced-tool", id: "a", text: "Let me read the file." })).toBe(true)
    expect(Nudge.matches(definition({ type: "announced-tool" }), { type: "announced-tool", id: "a", text: "The file is fine." })).toBe(false)
  })

  test("step-token budgets fire only above their threshold and only on their own channel", () => {
    const answer = definition({ type: "step-tokens", channel: "answer", tokens: 4_000 })
    const step = (channel: "reasoning" | "answer" | "tool", tokens: number) => ({
      type: "step-tokens" as const,
      id: `s:1:${channel}`,
      channel,
      tokens,
    })
    expect(Nudge.matches(answer, step("answer", 4_000))).toBe(true)
    expect(Nudge.matches(answer, step("answer", 3_999))).toBe(false)
    expect(Nudge.matches(answer, step("reasoning", 40_000))).toBe(false)
    expect(Nudge.matches(answer, step("tool", 40_000))).toBe(false)

    const reasoning = definition({ type: "step-tokens", channel: "reasoning", tokens: 8_000 })
    expect(Nudge.matches(reasoning, step("reasoning", 8_000))).toBe(true)
    expect(Nudge.matches(reasoning, step("reasoning", 7_999))).toBe(false)

    expect(Nudge.occurrence(step("answer", 9_000))).toBe("step-tokens:s:1:answer")
    expect(Nudge.periodic(Nudge.occurrence(step("answer", 9_000)))).toBe(false)
  })

  test("the shipped step budgets name their channel and threshold, and the answer one is the default budget", () => {
    const byId = new Map(Nudge.defaults().map((item) => [item.id, item]))
    expect(byId.get(Nudge.STEP_REASONING_ID)!.hook).toEqual({
      type: "step-tokens",
      channel: "reasoning",
      tokens: 8_000,
    })
    expect(byId.get(Nudge.STEP_TOOL_ID)!.hook).toEqual({ type: "step-tokens", channel: "tool", tokens: 8_000 })
    expect(byId.get(Nudge.STEP_ANSWER_ID)!.hook).toEqual({ type: "step-tokens", channel: "answer", tokens: 4_000 })
  })

  test("the doom-loop default catches a repeated call of ANY tool and grounds its body in the clock", () => {
    const item = Nudge.defaults().find((entry) => entry.id === Nudge.DOOM_LOOP_ID)!
    expect(item.hook).toEqual({ type: "repeated-tool", count: 3, kind: "identical" })
    expect(item.text).toBe(
      "Last 3 tool calls were the same call. Don't loop - do better. Now is #<DATE>, #<WEEKDAY> #<TIME>.",
    )
    const loop = (name: string) =>
      ({ type: "repeated-tool", id: `doom-${name}`, name, input: "{}", count: 3, kind: "identical" }) as const
    expect(Nudge.matches(item, loop("coordination"))).toBe(true)
    expect(Nudge.matches(item, loop("bash"))).toBe(true)
  })

  test("a stored bash-only doom-loop copy becomes the shipped one and keeps its owner's choices", () => {
    const stored = {
      id: Nudge.DOOM_LOOP_ID,
      name: "Break a repeating tool loop",
      enabled: false,
      default: true,
      hook: { type: "repeated-tool", tool: "bash", count: 3, kind: "identical" },
      stuckDetected: true,
      text: "Last 3 bash calls got same result. Don't loop - do better. Now is $(date '+%Y-%m-%d %A %H:%M:%S').",
    } as ConfigNudge.Info
    const merged = Nudge.withDefaults([stored]).find((item) => item.id === Nudge.DOOM_LOOP_ID)!
    expect(merged.hook).toEqual({ type: "repeated-tool", count: 3, kind: "identical" })
    expect(merged.text).toStartWith("Last 3 tool calls were the same call.")
    expect(merged.enabled).toBe(false)
    const edited = Nudge.withDefaults([{ ...stored, text: "My own words." }]).find((item) => item.id === Nudge.DOOM_LOOP_ID)!
    expect(edited.hook).toEqual({ type: "repeated-tool", tool: "bash", count: 3, kind: "identical" })
  })

  test("the stuck default is a normal nudge selected by the no-progress event, and names the clock", () => {
    const item = Nudge.defaults().find((entry) => entry.id === Nudge.STUCK_ID)!
    expect(item.hook).toEqual({ type: "stuck" })
    expect(item.text).toBe(
      "This did not change the result. Use other tool / command / rethink. Now is #<DATE>, #<WEEKDAY> #<TIME>.",
    )
    expect(Nudge.matches(item, { type: "stuck", id: "affective" })).toBe(true)
    expect(Nudge.matches(item, { type: "session-restarted", id: "r" })).toBe(false)
    expect(Nudge.occurrence({ type: "stuck", id: "affective" })).toBe("stuck:affective")
    expect(Nudge.periodic(Nudge.occurrence({ type: "stuck", id: "affective" }))).toBe(false)
  })

  test("every shipped stuck detector is marked so it counts toward the officer's rescue counter", () => {
    const byId = new Map(Nudge.defaults().map((entry) => [entry.id, entry]))
    for (const id of [
      Nudge.STUCK_ID,
      Nudge.DOOM_LOOP_ID,
      Nudge.FAILURE_STREAK_ID,
      Nudge.STEP_REASONING_ID,
    ])
      expect(byId.get(id)!.stuckDetected).toBe(true)
    expect(byId.get(Nudge.NEW_DAY_ID)!.stuckDetected).toBeUndefined()
  })

  test("🔴 NO shipped nudge may wake an officer, and the cleanup nudge is the one that decides scratch-cleanup", () => {
    for (const entry of Nudge.defaults()) expect([entry.id, entry.wake]).toEqual([entry.id, undefined])
    expect(Nudge.defaults().some((entry) => entry.id === Nudge.PROJECT_CLEANUP_ID)).toBe(true)
  })

  test("the cadence defaults carry the gates the owner asked for", () => {
    const byId = new Map(Nudge.defaults().map((item) => [item.id, item]))
    const delegate = byId.get(Nudge.DELEGATE_CHECK_ID)!
    expect(delegate.hook).toEqual({ type: "interval", minutes: 60 })
    expect(delegate.minSubordinates).toBe(1)
    expect(delegate.tokenRate).toEqual({ tokens: 20_000, windowSeconds: 3_600 })
    const optimization = byId.get(Nudge.PROJECT_OPTIMIZATION_ID)!
    expect(optimization.hook).toEqual({ type: "interval", minutes: 1_440 })
    expect(optimization.minSubordinates).toBe(1)
    const cleanup = byId.get(Nudge.PROJECT_CLEANUP_ID)!
    expect(cleanup.hook).toEqual({ type: "interval", minutes: 4_320 })
    expect(cleanup.minSubordinates).toBe(1)
    expect(cleanup.requireTmpFolder).toBe(true)
  })

  test("the bloated-file JavaScript hook checks the edited path and byte size", () => {
    const item = Nudge.defaults().find((entry) => entry.id === Nudge.BLOATED_TODO_ID)!
    const matches = (filePath: string, sizeBytes: number) =>
      Nudge.matches(item, { type: "file-edit", id: filePath, path: filePath, sizeBytes })
    expect(matches("C:/work/TODO/plan.txt", 50 * 1024 + 1)).toBe(true)
    expect(matches("C:/work/notes.md", 50 * 1024 + 1)).toBe(true)
    expect(matches("C:/work/Todo.txt", 50 * 1024)).toBe(false)
    expect(matches("C:/work/notes.txt", 50 * 1024 + 1)).toBe(false)
    expect(Nudge.matches(item, { type: "tool", id: "read", name: "read", input: { path: "TODO.txt" } })).toBe(false)
  })

  test("file edit events require a successful text writing tool", () => {
    const directory = "C:/work"
    const edited = (name: string, input: unknown, output: unknown) =>
      Nudge.editedPaths({ type: "tool", id: "x", name, input, output }, directory)
    expect(edited("write", { path: "todo.md" }, { type: "content" })).toEqual([path.resolve(directory, "todo.md")])
    expect(edited("write", { path: "todo.md" }, { type: "error" })).toEqual([])
    expect(edited("read", { path: "todo.md" }, { type: "content" })).toEqual([])
    expect(edited("write-hex", { path: "todo.md" }, { type: "content" })).toEqual([])
    expect(edited("bash", { command: "printf x > todo.md" }, { type: "content" })).toEqual([])
    expect(
      edited("apply_patch", { patchText: "*** Update File: todo.md\n*** Add File: notes.txt" }, { type: "content" }),
    ).toHaveLength(2)
  })

  test("a settled text edit reads the new file size before matching", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "novaclaw-nudge-"))
    try {
      const target = path.join(directory, "todo.md")
      await fs.writeFile(target, "x".repeat(50 * 1024 + 1))
      const event = {
        type: "tool" as const,
        id: "write-1",
        name: "write",
        input: { path: "todo.md" },
        output: { type: "content" },
      }
      const edited = await Nudge.editedFileEvents(event, directory)
      expect(edited).toEqual([{ type: "file-edit", id: `write-1:${target}`, path: target, sizeBytes: 50 * 1024 + 1 }])
      const item = Nudge.defaults().find((entry) => entry.id === Nudge.BLOATED_TODO_ID)!
      expect(Nudge.matches(item, edited[0]!)).toBe(true)
      expect(await Nudge.fileEditEvents(["todo.md"], directory, "snapshot-1")).toEqual([
        { type: "file-edit", id: `snapshot-1:${target}`, path: target, sizeBytes: 50 * 1024 + 1 },
      ])
      expect(await Nudge.editedFileEvents({ ...event, output: { type: "error" } }, directory)).toEqual([])
    } finally {
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  test("the time-safety example catches direct timestamp arithmetic and Date construction", () => {
    const item = Nudge.defaults().find((entry) => entry.id === Nudge.JAVASCRIPT_TIME_ID)!
    expect(
      Nudge.matches(item, { type: "tool", id: "a", name: "write", input: { content: "done - message.time.created" } }),
    ).toBe(true)
    expect(
      Nudge.matches(item, { type: "tool", id: "b", name: "write", input: { content: "new Date(event.timestamp)" } }),
    ).toBe(true)
    expect(
      Nudge.matches(item, { type: "tool", id: "c", name: "write", input: { content: "const label = title.trim()" } }),
    ).toBe(false)
  })

  test("the shipped time-safety nudge ignores what the agent reads and matches only what it writes", () => {
    const item = Nudge.defaults().find((entry) => entry.id === Nudge.JAVASCRIPT_TIME_ID)!
    const matches = (name: string, input: unknown, output?: unknown) =>
      Nudge.matches(item, { type: "tool", id: "x", name, input, ...(output === undefined ? {} : { output }) })

    expect(matches("bash", { command: 'bun -e "console.log(new Date(r.time_created).toISOString())"' })).toBe(false)
    expect(matches("read", { path: "packages/core/src/nudge.test.ts" }, "done - message.time.created")).toBe(false)
    expect(matches("grep", { pattern: "createdAt" }, "a.ts:12: const t = a.createdAt - b.createdAt")).toBe(false)

    expect(matches("write", { content: "const elapsed = endedAt - startedAt" })).toBe(true)
    expect(
      matches("edit", {
        oldString: "const t = 0",
        newString: "const elapsed = message.time.created - message.time.updated",
      }),
    ).toBe(true)
    expect(matches("apply_patch", { patchText: "+  const at = new Date(event.timestamp)" })).toBe(true)
  })

  test("text-match still reads a tool's output, so stored hooks are not silently narrowed", () => {
    expect(
      Nudge.matches(definition({ type: "text-match", pattern: "permission denied" }), {
        type: "tool",
        id: "a",
        name: "bash",
        input: { command: "cat secret" },
        output: "cat: secret: Permission denied",
      }),
    ).toBe(true)
  })

  test("invalid regex is inert rather than crashing a turn", () => {
    expect(
      Nudge.matches(definition({ type: "text-match", pattern: "[" }), {
        type: "tool",
        id: "a",
        name: "write",
        input: "anything",
      }),
    ).toBe(false)
  })

  test("matches MCP prefixes, file operation+extension, compaction, and pressure", () => {
    expect(
      Nudge.matches(definition({ type: "mcp-call", server: "github" }), {
        type: "tool",
        id: "1",
        name: "github_create_issue",
        input: {},
      }),
    ).toBe(true)
    expect(
      Nudge.matches(definition({ type: "file-read", extension: ".ts" }), {
        type: "tool",
        id: "2",
        name: "read",
        input: { path: "src/a.ts" },
      }),
    ).toBe(true)
    expect(
      Nudge.matches(definition({ type: "file-write", extension: "ts" }), {
        type: "tool",
        id: "3",
        name: "read",
        input: { path: "src/a.ts" },
      }),
    ).toBe(false)
    expect(
      Nudge.matches(definition({ type: "file-write", extension: "tsx" }), {
        type: "tool",
        id: "4",
        name: "apply_patch",
        input: { patchText: "*** Begin Patch\n*** Update File: src/a.tsx\n@@\n-old\n+new\n*** End Patch" },
      }),
    ).toBe(true)
    expect(Nudge.matches(definition({ type: "after-compaction" }), { type: "compaction", id: "cmp" })).toBe(true)
    expect(
      Nudge.matches(definition({ type: "resource-pressure", level: "floor" }), {
        type: "resource",
        level: "warning",
        bucket: "h",
      }),
    ).toBe(false)
  })

  test("time windows support ordinary and overnight ranges with one daily occurrence", () => {
    const night = definition({ type: "time-of-day", after: "18:00", before: "06:00" })
    expect(Nudge.matches(night, { type: "clock", at: new Date(2026, 8, 8, 23, 0) })).toBe(true)
    expect(Nudge.matches(night, { type: "clock", at: new Date(2026, 8, 8, 12, 0) })).toBe(false)
    expect(Nudge.occurrence({ type: "clock", at: new Date(2026, 8, 8, 23, 0) })).toBe("clock:2026-09-08")
  })

  test("before and after hooks distinguish tool calls and bash commands", () => {
    const before = { type: "tool-call", tool: "write", phase: "before" } as const
    const shell = { type: "shell-command", pattern: "rm\\s+-r", phase: "before" } as const
    const call = { type: "tool", id: "call-1", name: "write", input: { path: "x" } } as const
    expect(Nudge.matches(definition(before), { ...call, phase: "before" })).toBe(true)
    expect(Nudge.matches(definition(before), { ...call, phase: "after" })).toBe(false)
    expect(
      Nudge.matches(definition(shell), {
        type: "tool",
        id: "call-2",
        name: "bash",
        phase: "before",
        input: { command: "rm -rf x" },
      }),
    ).toBe(true)
    expect(
      Nudge.matches(definition(shell), {
        type: "tool",
        id: "call-2",
        name: "bash",
        phase: "after",
        input: { command: "rm -rf x" },
      }),
    ).toBe(false)
  })

  test("interval occurrences recur by elapsed bucket", () => {
    const item = definition({ type: "interval", minutes: 5 })
    const first = { type: "clock", at: new Date("2026-09-24T10:01:00Z") } as const
    const second = { type: "clock", at: new Date("2026-09-24T10:06:00Z") } as const
    expect(Nudge.matches(item, first)).toBe(true)
    expect(Nudge.occurrenceFor(item, first)).not.toBe(Nudge.occurrenceFor(item, second))
    expect(Nudge.prompt(item)).toContain('nudge({"op":"disable","id":"test"})')
  })

  test("model-judged hooks match the clock tick and take a fresh occurrence", () => {
    const at = new Date("2026-10-02T10:00:00Z")
    const ask = definition({ type: "ask", question: "Is work unfinished?" })
    const prompt = definition({ type: "prompt", request: "Write the next instruction." })
    expect(Nudge.isModelHook(ask.hook)).toBe(true)
    expect(Nudge.isModelHook(prompt.hook)).toBe(true)
    expect(Nudge.isModelHook({ type: "new-day" })).toBe(false)
    expect(Nudge.matches(ask, { type: "clock", at })).toBe(true)
    expect(Nudge.matches(prompt, { type: "clock", at })).toBe(true)
    expect(Nudge.matches(ask, { type: "tool", id: "t", name: "bash", input: {} })).toBe(false)
    expect(Nudge.matches(prompt, { type: "file-edit", id: "f", path: "a.ts", sizeBytes: 1 })).toBe(false)
    expect(Nudge.occurrenceFor(ask, { type: "clock", at })).toBe(`model:${at.getTime()}`)
    expect(Nudge.periodic(Nudge.occurrenceFor(ask, { type: "clock", at }))).toBe(false)
    expect(Nudge.occurrenceFor(ask, { type: "clock", at: new Date(at.getTime() + 1) })).not.toBe(
      Nudge.occurrenceFor(ask, { type: "clock", at }),
    )
  })

  test("a prompt-bodied nudge needs no static text, but an ask hook still does", () => {
    const empty = (hook: ConfigNudge.Hook): ConfigNudge.Info => ({ ...definition(hook), text: "" })
    expect(Nudge.matches(empty({ type: "prompt", request: "Write it." }), { type: "clock", at: new Date() })).toBe(true)
    expect(Nudge.matches(empty({ type: "ask", question: "Anything?" }), { type: "clock", at: new Date() })).toBe(false)
  })

  test("the judge wording is the owner's template, verbatim", () => {
    expect(Nudge.askPrompt("Is it done?")).toBe(
      'Given the above, answer exactly "yes" or "no", if the below holds: Is it done?',
    )
    expect(Nudge.bodyPrompt("Write a nudge")).toBe(
      'Given the above, generate a prompt fulfilling the below ```-quoted request\n```\nWrite a nudge\n```\n\nQuote result in "```"',
    )
    expect(Nudge.answeredYes("Yes.")).toBe(true)
    expect(Nudge.answeredYes("**yes** — it is done")).toBe(true)
    expect(Nudge.answeredYes("No")).toBe(false)
    expect(Nudge.answeredYes("not yet")).toBe(false)
    expect(Nudge.fencedBody("Here you go:\n```\nDo the thing.\n```")).toBe("Do the thing.")
    expect(Nudge.fencedBody("```output\nDo the thing.\n```")).toBe("Do the thing.")
    expect(Nudge.fencedBody("no fence here")).toBeUndefined()
    expect(Nudge.fencedBody("```\n```")).toBeUndefined()
  })
})

describe("withDefaults", () => {
  test("a fresh agent gets every shipped default", () => {
    expect(Nudge.withDefaults(undefined).map((item) => item.id)).toEqual(Nudge.defaults().map((item) => item.id))
  })

  test("an explicit empty list is honored — an officer that wants no nudges keeps none", () => {
    expect(Nudge.withDefaults([])).toEqual([])
  })

  test("an untouched stored resource notice is renamed and reworded; a customized one is left alone", () => {
    const legacy = {
      id: Nudge.LOW_RESOURCE_ID,
      name: "Protect work when resources run low",
      enabled: false,
      hook: { type: "resource-pressure", level: "either" },
      text:
        "This instance is low on memory or disk headroom. Avoid starting memory- or disk-intensive work. " +
        "Use tool_search for resource status, then resource_status for the live figures and confirm recovery before resuming heavy work.",
    } as ConfigNudge.Info
    const migrated = Nudge.withDefaults([legacy]).find((item) => item.id === Nudge.LOW_RESOURCE_ID)!
    expect(migrated.name).toBe("Resources Monitor")
    expect(migrated.text).toBe(
      "This instance is low on memory or disk headroom. Use tool_search for resource status, then resource_status for the live figures.",
    )
    expect(migrated.enabled).toBe(false)

    expect(
      Nudge.withDefaults([{ ...legacy, text: "Watch the memory please." }]).find(
        (item) => item.id === Nudge.LOW_RESOURCE_ID,
      )?.text,
    ).toBe("Watch the memory please.")
  })

  test("the duplicated restart wording is dropped from an untouched stored nudge; an edit is kept", () => {
    const legacy = {
      id: Nudge.SESSION_RESTART_ID,
      name: "Session restarted",
      enabled: false,
      hook: { type: "session-restarted" },
      text: "Session restarted. Recover and proceed.",
    } as ConfigNudge.Info
    const migrated = Nudge.withDefaults([legacy]).find((item) => item.id === Nudge.SESSION_RESTART_ID)!
    expect(Nudge.prompt(migrated)).toContain("Nudge — Session restarted: Recover and proceed.")
    expect(migrated.enabled).toBe(false)
    expect(
      Nudge.withDefaults([{ ...legacy, text: "Back online, carry on." }]).find(
        (item) => item.id === Nudge.SESSION_RESTART_ID,
      )?.text,
    ).toBe("Back online, carry on.")
  })

  test("the shipped resource notice reports rather than instructs", () => {
    const item = Nudge.defaults().find((entry) => entry.id === Nudge.LOW_RESOURCE_ID)!
    expect(item.name).toBe("Resources Monitor")
    expect(item.text).toBe(
      "This instance is low on memory or disk headroom. Use tool_search for resource status, then resource_status for the live figures.",
    )
    expect(item.text).not.toContain("Avoid starting")
    expect(item.text).not.toContain("confirm recovery")
  })

  test("a stored built-in predating a shipped behavior flag gains it, and keeps its own choices", () => {
    const stale = {
      id: Nudge.DOOM_LOOP_ID,
      name: "Break a repeating tool loop",
      enabled: false,
      hook: { type: "repeated-tool", tool: "bash", count: 3, kind: "identical" },
      text: "Last 3 bash calls got same result. Don't loop - do better. Now is $(date '+%Y-%m-%d %A %H:%M:%S').",
    } as ConfigNudge.Info
    const merged = Nudge.withDefaults([stale]).find((item) => item.id === Nudge.DOOM_LOOP_ID)!
    expect(merged.stuckDetected).toBe(true)
    expect(merged.enabled).toBe(false)
    const off = Nudge.withDefaults([{ ...stale, stuckDetected: false }]).find((item) => item.id === Nudge.DOOM_LOOP_ID)!
    expect(off.stuckDetected).toBe(false)
  })

  test("a stored built-in gains the default marker, keeps its choices, and new defaults are merged in", () => {
    const low = Nudge.defaults().find((item) => item.id === Nudge.LOW_RESOURCE_ID)!
    const stored = [
      { ...low, default: undefined, enabled: false },
      { id: "personal", name: "Personal", hook: { type: "after-compaction" }, text: "Keep me." },
    ] as ConfigNudge.Info[]
    const merged = Nudge.withDefaults(stored)
    const first = merged.find((item) => item.id === Nudge.LOW_RESOURCE_ID)!
    expect(first.default).toBe(true)
    expect(first.enabled).toBe(false)
    expect(merged.find((item) => item.id === "personal")?.text).toBe("Keep me.")
    expect(merged.some((item) => item.id === Nudge.DELEGATE_CHECK_ID)).toBe(true)
    expect(merged.filter((item) => item.id === Nudge.LOW_RESOURCE_ID)).toHaveLength(1)
  })

  test("🔴 a user's own nudge is never marked default, even when an earlier build stamped it so", () => {
    const personal = {
      id: "user-muoh5euc-50dnhr",
      name: "RE HoG hourly nudge",
      hook: { type: "interval", minutes: 60 },
      text: "Give the session its next piece of work.",
    } as ConfigNudge.Info
    const plain = Nudge.withDefaults([personal]).find((item) => item.id === personal.id)!
    expect(plain.default).not.toBe(true)
    const stamped = Nudge.withDefaults([{ ...personal, default: true }]).find((item) => item.id === personal.id)!
    expect(stamped.default).not.toBe(true)
  })
})

describe("the quiet rule", () => {
  const MINUTE = 60_000
  const NOW = 1_789_000_000_000
  const caseOf = (
    over: Partial<{
      occurrence: string
      firedAt: number
      spammable: boolean
      now: number
      compactedAfter: boolean
    }> = {},
  ) => ({
    prior: { occurrence: "tool:call-1", firedAt: over.firedAt ?? NOW - 31 * MINUTE },
    occurrence: over.occurrence ?? "tool:call-2",
    spammable: over.spammable ?? false,
    now: over.now ?? NOW,
    compactedAfter: over.compactedAfter ?? false,
  })

  test("a trigger that fires on every edit delivers once, not on every edit", () => {
    expect(Nudge.deliverable(caseOf({ firedAt: NOW - 5 * MINUTE }))).toBe(false)
    expect(Nudge.deliverable(caseOf())).toBe(false)
  })

  test("a compaction re-arms it, because that is where the reminder gets summarised away", () => {
    expect(Nudge.deliverable(caseOf({ compactedAfter: true }))).toBe(true)
    expect(Nudge.deliverable(caseOf({ compactedAfter: true, firedAt: NOW - 40_000 }))).toBe(false)
  })

  test("spammable is the opt-out, and it is total — except against a replay", () => {
    expect(Nudge.deliverable(caseOf({ spammable: true, firedAt: NOW - 1_000 }))).toBe(true)
    expect(Nudge.deliverable(caseOf({ spammable: true, occurrence: "tool:call-1" }))).toBe(false)
  })

  test("a nudge whose occurrence IS a period does not wait for a compaction", () => {
    expect(Nudge.deliverable(caseOf({ occurrence: "clock:2026-09-12" }))).toBe(true)
    expect(Nudge.deliverable(caseOf({ occurrence: "resource:warning:memory" }))).toBe(true)
    expect(Nudge.periodic("tool:call-2")).toBe(false)
    expect(Nudge.periodic("script:deadbeef")).toBe(false)
  })
})

describe("the Markdown budget", () => {
  const withProject = async (build: (dir: string) => Promise<void>, run: (dir: string) => Promise<void>) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "novaclaw-md-"))
    try {
      await build(dir)
      await run(dir)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  }

  test("counts .md recursively, excluding ./tmp and .git", () =>
    withProject(
      async (dir) => {
        await fs.writeFile(path.join(dir, "a.md"), "x")
        await fs.mkdir(path.join(dir, "docs"))
        await fs.writeFile(path.join(dir, "docs", "b.md"), "x")
        await fs.writeFile(path.join(dir, "c.txt"), "x")
        await fs.mkdir(path.join(dir, "tmp"))
        await fs.writeFile(path.join(dir, "tmp", "scratch.md"), "x")
        await fs.mkdir(path.join(dir, ".git"))
        await fs.writeFile(path.join(dir, ".git", "note.md"), "x")
      },
      async (dir) => {
        expect(await Nudge.countProjectMarkdown(dir)).toBe(2)
      },
    ))

  test("createdPaths is a write target or an apply_patch Add, never an Update or an edit", () => {
    expect(
      Nudge.createdPaths({ type: "tool", id: "1", name: "write", input: { path: "New.md", content: "" } }),
    ).toEqual(["New.md"])
    expect(
      Nudge.createdPaths({
        type: "tool",
        id: "2",
        name: "edit",
        input: { path: "old.md", oldString: "a", newString: "b" },
      }),
    ).toEqual([])
    expect(
      Nudge.createdPaths({
        type: "tool",
        id: "3",
        name: "apply_patch",
        input: {
          patchText: "*** Begin Patch\n*** Add File: new.md\n+x\n*** Update File: old.md\n@@\n-a\n+b\n*** End Patch",
        },
      }),
    ).toEqual(["new.md"])
  })

  test("the gate refuses a NEW project .md over the budget, and lets tmp and existing files through", () =>
    withProject(
      async (dir) => {
        await fs.writeFile(path.join(dir, "one.md"), "x")
        await fs.writeFile(path.join(dir, "two.md"), "x")
      },
      async (dir) => {
        const hook = { type: "markdown-budget" as const, count: 1 }
        const write = (target: string) => ({
          type: "tool" as const,
          id: "w",
          name: "write",
          input: { path: target, content: "" },
        })
        expect(await Nudge.markdownBudgetGate({ hook, event: write("new.md"), directory: dir })).toEqual({ count: 2 })
        expect(await Nudge.markdownBudgetGate({ hook, event: write("tmp/new.md"), directory: dir })).toBeUndefined()
        expect(await Nudge.markdownBudgetGate({ hook, event: write("one.md"), directory: dir })).toBeUndefined()
        expect(await Nudge.markdownBudgetGate({ hook, event: write("notes.txt"), directory: dir })).toBeUndefined()
        expect(
          await Nudge.markdownBudgetGate({ hook: { ...hook, count: 5 }, event: write("new.md"), directory: dir }),
        ).toBeUndefined()
      },
    ))

  test("the shipped Markdown budget refuses with the live count in its exact text", async () => {
    const item = Nudge.defaults().find((entry) => entry.id === Nudge.MARKDOWN_BUDGET_ID)!
    expect(item.hook).toEqual({ type: "markdown-budget", count: 20 })
    expect((await Template.render(item.text, { context: { operatorName: "Nancy" }, values: { COUNT: "23" } })).text).toBe(
      "Project already has 23 .md files. Either create under ./tmp or prune the existing ones.",
    )
  })

  test("every shipped nudge renders cleanly, with the clock from the instance and no shell", async () => {
    const now = new Date(2026, 2, 14, 18, 40, 5).getTime()
    for (const nudge of NudgeDefinition.defaults()) {
      const rendered = await Template.render(nudge.text ?? "", {
        context: { operatorName: "Nancy", agentName: "Mira", now, workingFolder: "/work" },
        values: {
          COUNT: "23",
          WORKING_FOLDER_LISTING: "Current working folder: /work",
          ABSOLUTE_FILE_PATH: "/work/TODO.md",
          SUBSTITUTION: "This turn ran on a.",
          MODEL_FIT: "Your model is below your role.",
          QUALITY_PROVISION: "Set up checks.",
          TEXTUAL_CALL: "Call the tool properly.",
          GOAL_DRIVE: "Work the durable goal.",
          CUT_REPLY: "Your reply was cut off; continue it.",
          UNFINISHED_SHELLS: "Your commands are still running.",
          FINISH_AUDIT: "The work is not done yet.",
          QUALITY_FAILURE: "The tests failed.",
        },
        command: async () => {
          throw new Error(`${nudge.id} runs a shell command`)
        },
      })
      expect(rendered.failure, nudge.id).toBeUndefined()
      expect(rendered.text, nudge.id).not.toContain("#<")
    }
    const day = NudgeDefinition.defaults().find((nudge) => nudge.id === NudgeDefinition.NEW_DAY_ID)!
    expect((await Template.render(day.text ?? "", { context: { operatorName: "Nancy", now } })).text).toBe("Today is 2026-03-14, Saturday.")
  })

  test("🔴 every shipped nudge text is on record, so a stored untouched copy can always be recognised and upgraded", () => {
    for (const nudge of NudgeDefinition.defaults())
      expect(SHIPPED_TEXTS[nudge.id] ?? [], `${nudge.id}: append its current text to nudge-shipped.ts`).toContain(nudge.text!)
  })

  test("a stored copy of a shipped text takes today's text; an edited one is kept", () => {
    const folder = NudgeDefinition.defaults().find((nudge) => nudge.id === NudgeDefinition.WORKING_FOLDER_ID)!
    const stale = SHIPPED_TEXTS[NudgeDefinition.WORKING_FOLDER_ID]!.find((text) => text.includes("the user explicitly"))!
    expect(NudgeDefinition.refreshStoredDefault({ ...folder, text: stale }).text).toBe(folder.text)
    expect(NudgeDefinition.refreshStoredDefault({ ...folder, text: "My own words." }).text).toBe("My own words.")
  })
})
