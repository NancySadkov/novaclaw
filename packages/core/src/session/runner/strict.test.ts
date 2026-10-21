import { JhController } from "../../jh/controller"
import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { SessionStrict } from "./strict"
import { AgentJail } from "../../agent-jail"
import { HostExec } from "../../host-exec"
import { SessionInput } from "../input"
import type { SessionMessage } from "../message"
import type { JhEngine } from "../../jh/engine"
import type { JhLog } from "../../jh/log"
import { JhTree } from "../../jh/tree"
import { Global } from "../../global"


describe("SessionStrict.flagsFor", () => {
  test("all groups default → every flag undefined (engine defaults ON)", () => {
    const flags = SessionStrict.flagsFor({})
    expect(Object.values(flags).every((v) => v === undefined)).toBe(true)
  })
  test("a group set to false disables exactly its family", () => {
    const flags = SessionStrict.flagsFor({ editingAids: false, recovery: true })
    expect(flags.numberedWorkspace).toBe(false)
    expect(flags.fullFiles).toBe(false)
    expect(flags.txEdits).toBe(false)
    expect(flags.coordMode).toBe(false)
    expect(flags.keepBest).toBeUndefined()
    expect(flags.staleness).toBeUndefined()
    expect(flags.budgetAware).toBeUndefined()
  })
})

describe("SessionStrict.milestone", () => {
  const seq = (entry: JhLog.Entry): JhLog.Sequenced => ({ ...entry, seq: 1 }) as JhLog.Sequenced
  test("phase-level structure events surface; leaf-level ones stay quiet", () => {
    expect(SessionStrict.milestone(seq({ type: "committed", step: "root.2" }))).toContain("committed root.2")
    expect(SessionStrict.milestone(seq({ type: "committed", step: "root.2.3" }))).toBeUndefined()
    expect(SessionStrict.milestone(seq({ type: "expanded", step: "root", children: 3 }))).toContain("3 children")
  })
  test("safety events always surface, at any depth", () => {
    expect(
      SessionStrict.milestone(seq({ type: "restored_best", step: "root.2.3.4", score: 0.8, reason: "drop" })),
    ).toContain("restored_best")
    expect(SessionStrict.milestone(seq({ type: "coord_mode", step: "root.9.9", file: "a.c" }))).toContain("coord_mode")
    expect(SessionStrict.milestone(seq({ type: "task_blocked", reason: "wall_exhausted" }))).toContain("wall_exhausted")
  })
  test("leaf noise (action/observation/verification) never surfaces", () => {
    expect(SessionStrict.milestone(seq({ type: "action", step: "root.1", tool: "run" }))).toBeUndefined()
    expect(SessionStrict.milestone(seq({ type: "verification", step: "root", ok: false, detail: "x" }))).toBeUndefined()
  })
})

describe("SessionStrict.lastUserText", () => {
  const user = (text: string) => ({ type: "user", text }) as unknown as SessionMessage.Message
  const assistant = () => ({ type: "assistant", content: [] }) as unknown as SessionMessage.Message
  test("returns the NEWEST real user text", () => {
    expect(SessionStrict.lastUserText([user("first"), assistant(), user("second")])).toBe("second")
  })
  test("skips harness-provenance steers and blank messages", () => {
    expect(
      SessionStrict.lastUserText([
        user("real task"),
        user(`${SessionInput.STEER_PROVENANCE_PREFIX}nudge`),
        user("   "),
      ]),
    ).toBe("real task")
    expect(SessionStrict.lastUserText([assistant()])).toBeUndefined()
  })
})

describe("SessionStrict racing helpers (improve11 P5)", () => {
  const mk = () => {
    const src = fs.mkdtempSync(path.join(os.tmpdir(), "jh-fork-src-"))
    fs.writeFileSync(path.join(src, "a.c"), "original A")
    fs.mkdirSync(path.join(src, "sub"))
    fs.writeFileSync(path.join(src, "sub", "b.txt"), "original B")
    fs.mkdirSync(path.join(src, ".git"))
    fs.writeFileSync(path.join(src, ".git", "HEAD"), "ref: x")
    return src
  }
  test("forkWorkspace copies the tree (without .git); applyBack applies ONLY changed+new files", async () => {
    const src = mk()
    const baseline = await SessionStrict.manifestFor(src)
    const fork = await SessionStrict.forkWorkspace(src, 1)
    if ("refused" in fork) throw new Error(fork.refused)
    expect(fs.readFileSync(path.join(fork.dir, "a.c"), "utf8")).toBe("original A")
    expect(fs.existsSync(path.join(fork.dir, ".git"))).toBe(false)
    fs.writeFileSync(path.join(fork.dir, "a.c"), "WINNER A")
    fs.writeFileSync(path.join(fork.dir, "c.c"), "NEW C")
    const applied = await SessionStrict.applyBack(fork.dir, src, baseline)
    expect(applied.sort()).toEqual(["a.c", "c.c"])
    expect(fs.readFileSync(path.join(src, "a.c"), "utf8")).toBe("WINNER A")
    expect(fs.readFileSync(path.join(src, "c.c"), "utf8")).toBe("NEW C")
    expect(fs.readFileSync(path.join(src, "sub", "b.txt"), "utf8")).toBe("original B")
    fs.rmSync(fork.dir, { recursive: true, force: true })
  })
  test("deletions are NOT propagated (v1 safety)", async () => {
    const src = mk()
    const baseline = await SessionStrict.manifestFor(src)
    const fork = await SessionStrict.forkWorkspace(src, 2)
    if ("refused" in fork) throw new Error(fork.refused)
    fs.rmSync(path.join(fork.dir, "sub", "b.txt"))
    const applied = await SessionStrict.applyBack(fork.dir, src, baseline)
    expect(applied).toEqual([])
    expect(fs.existsSync(path.join(src, "sub", "b.txt"))).toBe(true)
    fs.rmSync(fork.dir, { recursive: true, force: true })
  })
  test("sweepStaleForks removes attempt workspaces past the retention window, keeps fresh ones", async () => {
    const src = mk()
    const fork = await SessionStrict.forkWorkspace(src, 2)
    if ("refused" in fork) throw new Error(fork.refused)
    const old = fs.mkdtempSync(path.join(Global.Path.tmp, "jh-attempt9-stale-"))
    const aged = Date.now() - SessionStrict.FORK_RETENTION_MS - 60_000
    fs.utimesSync(old, aged / 1000, aged / 1000)
    expect(await SessionStrict.sweepStaleForks()).toBeGreaterThan(0)
    expect(fs.existsSync(old)).toBe(false)
    expect(fs.existsSync(fork.dir)).toBe(true)
    fs.rmSync(fork.dir, { recursive: true, force: true })
  })
  test("the fork bound REFUSES with a named reason (no silent cap)", async () => {
    const src = fs.mkdtempSync(path.join(os.tmpdir(), "jh-fork-big-"))
    for (let i = 0; i <= SessionStrict.MAX_FORK_FILES; i++) fs.writeFileSync(path.join(src, `f${i}`), "")
    const refused = await SessionStrict.forkWorkspace(src, 2)
    expect("refused" in refused && refused.refused).toContain("files")
  })
})

describe("SessionStrict.environmentFor (the shell it TELLS the model about)", () => {
  test("a bash shell is described in POSIX terms, on Windows too", () => {
    const text = SessionStrict.environmentFor("win32", "C:\\soft\\Git\\bin\\bash.exe")
    expect(text).toContain("bash")
    expect(text).toContain('PATH="$PATH:/dir/bin"')
    expect(text).not.toContain("cmd.exe")
  })
  test("APPEND, never prepend — the BusyBox-shadowing trap is named where the model reads it", () => {
    expect(SessionStrict.environmentFor("win32", "/usr/bin/bash")).toContain("PREPENDING")
  })
  test("cmd.exe is still described correctly when that IS the shell", () => {
    const text = SessionStrict.environmentFor("win32", "C:\\WINDOWS\\system32\\cmd.exe")
    expect(text).toContain("cmd.exe")
    expect(text).toContain("set PATH=")
  })
})

describe("SessionStrict.listFilesFor", () => {
  test("binary placeholders, dotfile skip, and a NAMED cap (no silent truncation)", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jh-strictls-"))
    fs.writeFileSync(path.join(dir, "a.c"), "int main(){}")
    fs.writeFileSync(path.join(dir, "a.exe"), Buffer.from([1, 2, 3]))
    fs.writeFileSync(path.join(dir, ".gitignore"), "x")
    for (let i = 0; i < SessionStrict.FILE_LIST_CAP + 3; i++) fs.writeFileSync(path.join(dir, `f${i}.txt`), String(i))
    const files = SessionStrict.listFilesFor(dir)
    expect(files.some((f) => f.name === ".gitignore")).toBe(false)
    expect(files.length).toBe(SessionStrict.FILE_LIST_CAP + 1)
    expect(files.at(-1)!.name).toContain("more files not shown")
    const exe = files.find((f) => f.name === "a.exe")
    if (exe) expect(exe.content).toContain("<compiled binary")
  })

  test("does not read an oversized file into the prompt, and refreshes a cached file after it changes", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jh-strictls-cap-"))
    const file = path.join(dir, "notes.txt")
    fs.writeFileSync(file, "first")
    expect(SessionStrict.listFilesFor(dir).find((entry) => entry.name === "notes.txt")?.content).toBe("first")

    fs.writeFileSync(file, "second content")
    expect(SessionStrict.listFilesFor(dir).find((entry) => entry.name === "notes.txt")?.content).toBe("second content")

    fs.truncateSync(file, SessionStrict.MAX_FILE_CONTENT_BYTES + 1)
    expect(SessionStrict.listFilesFor(dir).find((entry) => entry.name === "notes.txt")?.content).toContain(
      "workspace preview cap",
    )
  })
})

describe("SessionStrict.routeOf (P14.1 routing)", () => {
  test("explicit verdicts route where they say", () => {
    expect(SessionStrict.routeOf("CHAT")).toBe("chat")
    expect(SessionStrict.routeOf("TASK")).toBe("task")
    expect(SessionStrict.routeOf("The verdict is: chat.")).toBe("chat")
  })
  test("garbage and ambiguity resolve to task (the user turned Strict on)", () => {
    expect(SessionStrict.routeOf("")).toBe("task")
    expect(SessionStrict.routeOf("I am not sure what this is")).toBe("task")
    expect(SessionStrict.routeOf("chatty tasking")).toBe("task")
  })
  test("the LAST token wins — a reasoning model weighs both words before concluding", () => {
    expect(SessionStrict.routeOf("This could be a TASK... no, it's small talk. CHAT")).toBe("chat")
    expect(SessionStrict.routeOf("Sounds like CHAT at first, but they want a file: TASK")).toBe("task")
  })
})

describe("SessionStrict.resumeIntent (P14.1 resume)", () => {
  test("bare continuation requests match", () => {
    for (const t of [
      "resume",
      "Resume.",
      "continue",
      "CONTINUE!",
      "resume the task",
      "continue where you left off",
      "resume it please",
      "continue the run",
    ])
      expect(SessionStrict.resumeIntent(t)).toBe(true)
  })
  test("messages carrying new content or unrelated text never match", () => {
    for (const t of [
      "continue, but make the button red",
      "resume tomorrow at 5",
      "continue the analysis of chapter two",
      "hi",
      "fix the bug in main.c",
      "please resume", // must START with the verb — 'please resume the big red task' shapes are unbounded
      "",
      "   ",
    ])
      expect(SessionStrict.resumeIntent(t)).toBe(false)
  })
})

describe("SessionStrict.summaryPrompt (P14.1 final answer)", () => {
  test("done runs state completion; goal and journal are embedded verbatim", () => {
    const p = SessionStrict.summaryPrompt({
      goal: "build the widget",
      status: "done",
      milestones: ["committed root.1 — wrote widget.c"],
      appliedFiles: [],
      keptBest: false,
    })
    expect(p.user).toContain("build the widget")
    expect(p.user).toContain("completed — every step verified")
    expect(p.user).toContain("committed root.1")
    expect(p.system).toContain("ONLY on the journal")
  })
  test("stopped runs carry the reason, and the kept-best framing ONLY when a best was held", () => {
    const held = SessionStrict.summaryPrompt({
      goal: "g",
      status: "blocked",
      reason: "aborted",
      milestones: [],
      keptBest: true,
    })
    expect(held.user).toContain("stopped early (aborted)")
    expect(held.user).toContain("best verified state was kept")
    expect(held.user).toContain("(no phase milestones recorded)")
    const notHeld = SessionStrict.summaryPrompt({
      goal: "g",
      status: "blocked",
      reason: "aborted",
      milestones: [],
      keptBest: false,
    })
    expect(notHeld.user).toContain("stopped early (aborted)")
    expect(notHeld.user).not.toContain("best verified state was kept")
    expect(notHeld.user).toContain("the run's last state")
  })
  test("the journal is capped in lines and line length; applied files are named", () => {
    const many = Array.from({ length: 100 }, (_, i) => `line-${i} ` + "x".repeat(300))
    const p = SessionStrict.summaryPrompt({
      goal: "g",
      status: "done",
      milestones: many,
      appliedFiles: ["a.c", "b.c"],
      keptBest: true,
    })
    expect(p.user).not.toContain("line-59 ")
    expect(p.user).toContain("line-99")
    expect(p.user).toContain("…")
    expect(p.user).toContain("Files applied to the folder: a.c, b.c")
  })

  test("🔴 the prompt forbids NEGATIVE speculation, not just positive claims", () => {
    const p = SessionStrict.summaryPrompt({
      goal: "g",
      status: "blocked",
      reason: "completion_unverified",
      milestones: [],
      keptBest: false,
    })
    expect(p.system).toContain("don't claim it works")
    expect(p.system.toLowerCase()).toContain("unknown")
    expect(p.system.toLowerCase()).toContain("unconfirmed")
    expect(p.system).toContain("say NOTHING about it")
  })

  test("the instruction survives every outcome, because the failure was on a blocked run", () => {
    for (const status of ["done", "blocked"] as const)
      expect(SessionStrict.summaryPrompt({ goal: "g", status, milestones: [], keptBest: false }).system).toContain(
        "say NOTHING about it",
      )
  })
})

describe("SessionStrict.terminalNotice (the honest terminal claim)", () => {
  test("a completed run says so and never mentions a fallback state", () => {
    for (const keptBest of [true, false]) {
      const text = SessionStrict.terminalNotice({ status: "done", steps: 7, single: true, keptBest })
      expect(text).toContain("7 steps, every one verified")
      expect(text).not.toContain("best verified state")
    }
  })
  test("a stopped run claims the kept best ONLY when the engine held one", () => {
    const held = SessionStrict.terminalNotice({
      status: "blocked",
      reason: "aborted",
      steps: 3,
      single: true,
      keptBest: true,
    })
    expect(held).toContain("stopped at your request")
    expect(held).toContain("the best verified state was kept in the working directory")
    const notHeld = SessionStrict.terminalNotice({
      status: "blocked",
      reason: "aborted",
      steps: 3,
      single: true,
      keptBest: false,
    })
    expect(notHeld).toContain("stopped at your request")
    expect(notHeld).not.toContain("best verified state was kept")
    expect(notHeld).toContain("the run's last state")
    for (const text of [held, notHeld]) expect(text).toContain('Say "resume"')
  })
  test("a blocked run names its reason, and racing names the attempt workspaces", () => {
    const raced = SessionStrict.terminalNotice({
      status: "blocked",
      reason: "wall_exhausted",
      steps: 12,
      single: false,
      keptBest: true,
    })
    expect(raced).toContain("wall_exhausted")
    expect(raced).toContain("in the attempt workspaces")
    const noReason = SessionStrict.terminalNotice({ status: "blocked", steps: 1, single: true, keptBest: false })
    expect(noReason).toContain("(blocked)")
  })
})

describe("SessionStrict.runTask resume (P14.1)", () => {
  test("the resumed tree is continued, not re-planned from the user's resume message", async () => {
    const tree = JhTree.create({ goal: "THE-RESUMED-GOAL", size: "atomic", success: "the task is complete" })
    const state = {
      tree,
      artifacts: [],
      log: [],
      controller: JhController.create(),
      telemetry: new Map(),
    } as JhEngine.State
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "jh-resume-"))
    const report = await SessionStrict.runTask({
      task: "resume", // the user's continuation word — must NOT become the goal
      cwd,
      strict: {},
      completeOnce: () => Effect.succeed("not json"),
      onMilestone: () => Effect.void,
      resume: state,
    }).pipe(Effect.runPromise)
    const root = report.state.tree.nodes.get(report.state.tree.root)!
    expect(root.draft.goal).toBe("THE-RESUMED-GOAL")
    expect(report.state.log.some((e) => e.type === "task_started")).toBe(false)
  })
})

describe("SessionStrict token budgets", () => {
  const calls: Array<{ maxTokens: number; system: string }> = []
  const run = (strict: Parameters<typeof SessionStrict.runTask>[0]["strict"]) => {
    calls.length = 0
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "jh-budget-"))
    return SessionStrict.runTask({
      task: "do the thing",
      cwd,
      strict,
      completeOnce: (system, _user, maxTokens) => {
        calls.push({ maxTokens, system })
        return Effect.succeed("not json")
      },
      onMilestone: () => Effect.void,
    }).pipe(Effect.runPromise)
  }

  test("execution steps are billed the configured budget", async () => {
    await run({ executionTokens: 8000 })
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((c) => c.maxTokens === 8000)).toBe(true)
  })

  test("unset = the documented default, never an accidental small number", async () => {
    await run({})
    expect(calls.every((c) => c.maxTokens === SessionStrict.EXECUTION_TOKENS_DEFAULT)).toBe(true)
    expect(SessionStrict.EXECUTION_TOKENS_DEFAULT).toBe(24_576)
  })

  test("reasoning is OFF unless budgeted — 0/undefined/negative buy no think calls", async () => {
    for (const strict of [{}, { reasoningTokens: 0 }, { reasoningTokens: -5 }]) {
      await run(strict)
      expect(calls.some((c) => c.system.includes("no JSON"))).toBe(false)
    }
  })

  test("a non-zero reasoning budget turns the stage on and is billed SEPARATELY from execution", async () => {
    await run({ reasoningTokens: 20_000, executionTokens: 8000 })
    const think = calls.filter((c) => c.system.includes("no JSON"))
    const exec = calls.filter((c) => !c.system.includes("no JSON"))
    expect(think.length).toBeGreaterThan(0)
    expect(think.every((c) => c.maxTokens === 20_000)).toBe(true)
    expect(exec.every((c) => c.maxTokens === 8000)).toBe(true)
  })
})

describe("SessionStrict.materializingExecutor (P14.1 materialization)", () => {
  const fake = (ok: boolean, output: string) => ({
    run: (_input: { tool: string; args: Readonly<Record<string, unknown>>; produces: never[]; cwd: string }) =>
      Effect.succeed({ ok, output, artifacts: new Map<string, string>() }),
  })
  const call = (tool: string, args: Record<string, unknown>, executor: ReturnType<typeof fake>, sink: unknown[]) =>
    Effect.runPromise(
      SessionStrict.materializingExecutor(executor as never, (action) => Effect.sync(() => void sink.push(action))).run(
        { tool, args, produces: [], cwd: "." },
      ),
    )

  test("state-changing tools + run are reported; reads and notes are not", async () => {
    const seen: Array<{ tool: string }> = []
    for (const tool of ["run", "write_file", "append_file", "edit_file", "replace_lines", "read_file", "note"])
      await call(tool, { path: "x" }, fake(true, "ok"), seen)
    expect(seen.map((a) => a.tool)).toEqual(["run", "write_file", "append_file", "edit_file", "replace_lines"])
  })

  test("the observation passes through untouched and ok/failure is reflected", async () => {
    const seen: Array<{ ok: boolean; output: string }> = []
    const good = await call("run", { command: "make" }, fake(true, "built"), seen)
    const bad = await call("run", { command: "make" }, fake(false, "boom"), seen)
    expect(good.ok).toBe(true)
    expect(bad.ok).toBe(false)
    expect(seen.map((a) => a.ok)).toEqual([true, false])
    expect(seen.map((a) => a.output)).toEqual(["built", "boom"])
  })

  test("string args and output are truncated at capture (a whole file must not flood the chat)", async () => {
    const seen: Array<{ args: Record<string, unknown>; output: string }> = []
    const bigContent = "x".repeat(SessionStrict.ACTION_ARG_CAP + 500)
    const bigOutput = "y".repeat(SessionStrict.ACTION_OUTPUT_CAP + 500)
    await call("write_file", { path: "big.c", content: bigContent, lines: 42 }, fake(true, bigOutput), seen)
    const action = seen[0]!
    expect(String(action.args.content).length).toBeLessThan(SessionStrict.ACTION_ARG_CAP + 100)
    expect(String(action.args.content)).toContain("more chars")
    expect(action.args.path).toBe("big.c")
    expect(action.args.lines).toBe(42)
    expect(action.output.length).toBeLessThan(SessionStrict.ACTION_OUTPUT_CAP + 100)
  })

  test("a throwing reporter never breaks the engine action", async () => {
    const result = await Effect.runPromise(
      SessionStrict.materializingExecutor(
        fake(true, "fine") as never,
        () => Effect.fail(new Error("reporter died")) as never,
      ).run({ tool: "run", args: {}, produces: [], cwd: "." }),
    )
    expect(result.ok).toBe(true)
  })
})

describe("SessionStrict.commandPlan (the host-execution gate, as Strict consumes it)", () => {
  const FULL: AgentJail.BackendInfo = { kind: "namespaces", fs: true, net: true }
  const NONE = AgentJail.NO_BACKEND
  const plan = (host?: SessionStrict.RunArgs["host"]) =>
    SessionStrict.commandPlan({
      command: "make all",
      cwd: "/home/nancy/proj",
      shell: "/bin/bash",
      ...(host === undefined ? {} : { host }),
    })

  test("an UNATTENDED chain with a sandbox backend is CONFINED — bwrap, not a bare shell", () => {
    const p = plan({ rootType: "goal-oriented", backend: FULL })
    expect(p.file).toBe("bwrap")
    expect(p.shell).toBeUndefined()
    expect(p.denied).toBeUndefined()
    const args = p.args ?? []
    expect(args.slice(args.indexOf("--") + 1)).toEqual([
      "/bin/bash",
      "-c",
      HostExec.shellProgram("/bin/bash", "make all"),
    ])
    expect(p.inherit).toBe(false)
  })

  test("an UNATTENDED chain on a backend-less host RUNS by default, and is DENIED under safe mode", () => {
    for (const rootType of ["goal-oriented"] as const) {
      const allowed = plan({ rootType, backend: NONE })
      expect(allowed.denied).toBeUndefined()
      expect(allowed.shell).toBe("/bin/bash")
      expect(allowed.inherit).toBe(false)

      const refused = plan({ rootType, backend: NONE, safeMode: true })
      expect(refused.denied).toContain("Safe mode is ON")
      expect(refused.file).toBeUndefined()
      expect(refused.shell).toBeUndefined()
    }
  })

  test("a messenger-driven turn takes the unattended arm even under an INTERACTIVE root", () => {
    expect(plan({ rootType: "interactive", hostileInput: true, backend: NONE }).denied).toContain("messenger")
    expect(plan({ rootType: "interactive", hostileInput: true, backend: FULL }).file).toBe("bwrap")
  })

  test("an ATTENDED chain is unchanged — it runs raw through the shell", () => {
    const p = plan({ rootType: "interactive", backend: NONE })
    expect(p.shell).toBe("/bin/bash")
    expect(p.file).toBeUndefined()
    expect(p.denied).toBeUndefined()
  })

  test("NO host declared still runs raw (A1's tradeoff: refusing would delete Strict on Windows)…", () => {
    const p = plan()
    expect(p.denied).toBeUndefined()
    expect(p.shell).toBe("/bin/bash")
  })

  test("…but the CREDENTIAL half never needs a declaration: no inheritance, ever", () => {
    for (const host of [
      undefined,
      { rootType: "interactive" as const, backend: NONE },
      { rootType: "goal-oriented" as const, backend: FULL },
    ]) {
      const p = plan(host)
      if (p.denied !== undefined) continue
      expect(p.inherit).toBe(false)
      expect(p.env?.OPENAI_API_KEY).toBeUndefined()
      expect(p.env?.NOVACLAW_INSTANCE_SPARK_TOKEN).toBeUndefined()
    }
  })

  test("the egress overlay the runner passes reaches the child (OFF-C)", () => {
    const p = plan({ rootType: "interactive", backend: NONE, egress: { HTTPS_PROXY: "http://127.0.0.1:9" } })
    expect(p.env?.HTTPS_PROXY).toBe("http://127.0.0.1:9")
  })
})

describe("SessionStrict.reviveForResume (P14.1 resume fix)", () => {
  const node = (id: string, status: "pending" | "expanded" | "committed" | "blocked") =>
    [id, { id, parent: undefined, draft: {}, children: [], status, depth: 0 }] as const

  test("blocked nodes return to pending (a stop mid-step must not brick the resume)", () => {
    const state = {
      tree: { root: "root", nodes: new Map([node("root", "blocked")]) },
      artifacts: [],
      log: [],
      controller: JhController.create(),
      telemetry: new Map(),
    } as never
    const revived = SessionStrict.reviveForResume(state) as never as {
      tree: { nodes: Map<string, { status: string }> }
    }
    expect(revived.tree.nodes.get("root")!.status).toBe("pending")
  })

  test("committed and expanded work is never touched; untouched states return the SAME object", () => {
    const nodes = new Map([node("root", "expanded"), node("root.1", "committed"), node("root.2", "pending")])
    const state = {
      tree: { root: "root", nodes },
      artifacts: [],
      log: [],
      controller: JhController.create(),
      telemetry: new Map(),
    } as never
    const revived = SessionStrict.reviveForResume(state)
    expect(revived).toBe(state)
    const mixed = {
      tree: {
        root: "root",
        nodes: new Map([node("root", "expanded"), node("root.1", "committed"), node("root.2", "blocked")]),
      },
      artifacts: [],
      log: [],
      controller: JhController.create(),
      telemetry: new Map(),
    } as never
    const out = SessionStrict.reviveForResume(mixed) as never as { tree: { nodes: Map<string, { status: string }> } }
    expect(out.tree.nodes.get("root")!.status).toBe("expanded")
    expect(out.tree.nodes.get("root.1")!.status).toBe("committed")
    expect(out.tree.nodes.get("root.2")!.status).toBe("pending")
  })
})

describe("SessionStrict.filesWritten", () => {
  const act = (tool: string, path: string | undefined, ok = true): SessionStrict.MaterializedAction => ({
    tool,
    args: path === undefined ? {} : { path },
    ok,
    output: "",
  })

  test("every write atom is recognised, and each file appears once", () => {
    expect(
      SessionStrict.filesWritten([
        act("write_file", "a.ts"),
        act("append_file", "b.ts"),
        act("edit_file", "c.ts"),
        act("replace_lines", "a.ts"),
      ]),
    ).toEqual(["a.ts", "b.ts", "c.ts"])
  })

  test("reads and runs are not writes", () => {
    expect(
      SessionStrict.filesWritten([act("read_file", "a.ts"), act("run", undefined), act("note", undefined)]),
    ).toEqual([])
  })

  test("🔴 a FAILED write is not reported — it did not change the folder", () => {
    expect(SessionStrict.filesWritten([act("write_file", "a.ts", false)])).toEqual([])
    expect(SessionStrict.filesWritten([act("write_file", "a.ts", false), act("write_file", "b.ts")])).toEqual(["b.ts"])
  })

  test("🔴 a bare git_revert UN-records everything — the changes are gone", () => {
    expect(SessionStrict.filesWritten([act("write_file", "a.ts"), act("git_revert", ".")])).toEqual([])
    expect(SessionStrict.filesWritten([act("write_file", "a.ts"), act("git_revert", undefined)])).toEqual([])
  })

  test("a targeted git_revert removes only that file", () => {
    expect(
      SessionStrict.filesWritten([act("write_file", "a.ts"), act("write_file", "b.ts"), act("git_revert", "a.ts")]),
    ).toEqual(["b.ts"])
  })

  test("a FAILED revert changes nothing, so the writes still stand", () => {
    expect(SessionStrict.filesWritten([act("write_file", "a.ts"), act("git_revert", ".", false)])).toEqual(["a.ts"])
  })

  test("a write after a revert is recorded again", () => {
    expect(
      SessionStrict.filesWritten([act("write_file", "a.ts"), act("git_revert", "."), act("write_file", "a.ts")]),
    ).toEqual(["a.ts"])
  })

  test("a missing or blank path is ignored rather than reported as an empty filename", () => {
    expect(SessionStrict.filesWritten([act("write_file", undefined), act("write_file", "  ")])).toEqual([])
  })

  test("no actions means no claim", () => {
    expect(SessionStrict.filesWritten([])).toEqual([])
  })
})

describe("SessionStrict — a project that starts red", () => {
  test("the opening notice states the consequence, and does not call it a failure", () => {
    const notice = SessionStrict.baselineRedNotice("test failed with exit 1")
    expect(notice).toContain("ALREADY failing")
    expect(notice).toContain("expected if fixing them is the task")
    expect(notice).toContain("test failed with exit 1")
    expect(notice.toLowerCase()).not.toContain("error:")
  })

  test("🔴 the terminal notice stops accusing the work when the checks were already red", () => {
    const red = SessionStrict.terminalNotice({
      status: "blocked",
      reason: "completion_unverified",
      steps: 2,
      single: true,
      keptBest: false,
      baselineRed: true,
    })
    expect(red).toContain("ALREADY failing before this run started")
    expect(red).toContain("does not say the work is wrong")
  })

  test("and it says so plainly when the run DID break them", () => {
    const green = SessionStrict.terminalNotice({
      status: "blocked",
      reason: "completion_unverified",
      steps: 2,
      single: true,
      keptBest: false,
      baselineRed: false,
    })
    expect(green).toContain("were passing before this run started")
  })

  test("an UNSAMPLED run claims neither — silence, not a guess", () => {
    const notice = SessionStrict.terminalNotice({
      status: "blocked",
      reason: "completion_unverified",
      steps: 2,
      single: true,
      keptBest: false,
    })
    expect(notice).not.toContain("before this run started")
    expect(notice).toContain("did NOT pass this project's own verification commands")
  })

  test("the clause never leaks onto unrelated outcomes", () => {
    for (const reason of ["aborted", "wall_exhausted"] as const)
      expect(
        SessionStrict.terminalNotice({
          status: "blocked",
          reason,
          steps: 1,
          single: true,
          keptBest: false,
          baselineRed: true,
        }),
      ).not.toContain("before this run started")
    expect(
      SessionStrict.terminalNotice({ status: "done", steps: 1, single: true, keptBest: false, baselineRed: true }),
    ).toContain("Strict task complete")
  })
})
