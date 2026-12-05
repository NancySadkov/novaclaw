export * as SessionStrict from "./strict"


import { Directory } from "../../util/directory"
import { Effect } from "effect"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Global } from "../../global"
import { JhArtifact } from "../../jh/artifact"
import { JhBasicTools } from "../../jh/tools-basic"
import { JhBudget } from "../../jh/budget"
import { JhEngine } from "../../jh/engine"
import { JhLog } from "../../jh/log"
import { JhProcessRunner } from "../../jh/process-runner"
import { HostExec } from "../../host-exec"
import { Presence } from "../../presence"
import { Shell } from "../../shell"
import type { ConfigStrict } from "../../config/strict"
import { SessionInput } from "../input"
import type { SessionMessage } from "../message"
import { Quality } from "./quality"
import { TaskConstraint } from "./task-constraint"
import { displayPath } from "../../util/path"

export const WALL_DEFAULT_MIN = 45
export const MAX_DEPTH = 5
export const MAX_TOTAL_STEPS = 64
export const EXECUTION_TOKENS_DEFAULT = 24_576
const THINK_ON = ["decompose", "recover"] as const
const positive = (n: number | undefined): number | undefined =>
  n !== undefined && Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined
export const MAX_FORK_BYTES = 256 * 1024 * 1024
export const MAX_FORK_FILES = 5000
export const MAX_ATTEMPTS = 8
export const FILE_LIST_CAP = 24
export const MAX_FILE_CONTENT_BYTES = 512 * 1024
const BINARY_EXTS = new Set([".exe", ".o", ".obj", ".dll", ".so", ".dylib", ".bin", ".a", ".lib"])

type WorkspaceContentCacheEntry = Readonly<{ mtimeMs: number; ctimeMs: number; size: number; content: string }>
const WORKSPACE_CONTENT_CACHE_LIMIT = 512
const workspaceContentCache = new Map<string, WorkspaceContentCacheEntry>()

const cacheWorkspaceContent = (full: string, entry: WorkspaceContentCacheEntry): void => {
  workspaceContentCache.delete(full)
  workspaceContentCache.set(full, entry)
  while (workspaceContentCache.size > WORKSPACE_CONTENT_CACHE_LIMIT) {
    const oldest = workspaceContentCache.keys().next().value
    if (oldest === undefined) break
    workspaceContentCache.delete(oldest)
  }
}

export const ROUTE_TOKENS = 2048

export const ROUTE_SYSTEM = [
  "You route messages for a work agent that operates on the user's project folder.",
  "Decide whether the user's message is a WORK TASK or ORDINARY CHAT.",
  "A WORK TASK asks for something to be DONE in the folder: create, edit, fix, refactor, build,",
  "install, set up, convert, run, verify, or produce a file, program, document, or dataset.",
  "ORDINARY CHAT is everything else: greetings, thanks, acknowledgements, questions answered in",
  "words, explanations, opinions, status questions, small talk.",
  "Reply with exactly one word: TASK or CHAT.",
].join("\n")

export function routeOf(reply: string): "task" | "chat" {
  const matches = reply.toUpperCase().match(/\b(TASK|CHAT)\b/g)
  return matches !== null && matches[matches.length - 1] === "CHAT" ? "chat" : "task"
}

const RESUME_TAIL = new Set([
  "the",
  "that",
  "this",
  "task",
  "run",
  "job",
  "it",
  "work",
  "working",
  "please",
  "with",
  "on",
  "going",
  "go",
  "ahead",
  "from",
  "where",
  "you",
  "we",
  "left",
  "off",
  "stopped",
  "was",
  "were",
  "previous",
  "last",
  "earlier",
  "interrupted",
  "your",
  "my",
  "again",
  "now",
])

export function resumeIntent(text: string): boolean {
  const words = text
    .trim()
    .toLowerCase()
    .replace(/[.!?,;…'"“”‘’]+/g, " ")
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0 || words.length > 7) return false
  if (words[0] !== "resume" && words[0] !== "continue") return false
  return words.slice(1).every((w) => RESUME_TAIL.has(w))
}

export const SUMMARY_TOKENS = 4096
const SUMMARY_LINE_MAX = 240
const SUMMARY_LINES_MAX = 40

const KEPT_BEST = "the best verified state was kept"
const NO_BEST_HELD = "no separate best-verified state was held"

export function terminalNotice(input: {
  readonly status: string
  readonly reason?: string
  readonly steps: number
  readonly single: boolean
  readonly keptBest: boolean
  readonly baselineRed?: boolean
}): string {
  if (input.status === "done") return `✅ Strict task complete — ${input.steps} steps, every one verified.`
  const state = input.keptBest
    ? `${KEPT_BEST} in ${input.single ? "the working directory" : "the attempt workspaces"}`
    : `${NO_BEST_HELD}, so ${input.single ? "the working directory holds" : "the attempt workspaces hold"} the run's last state`
  if (input.reason === "aborted")
    return `⏹️ Strict run stopped at your request after ${input.steps} steps — ${state}. Say "resume" to pick it up again.`
  if (input.reason === "completion_unverified")
    return (
      `⚠️ Strict stopped after ${input.steps} steps: the work did NOT pass this project's own verification commands, so the task is not reported complete — ${state}.` +
      `${baselineClause(input.baselineRed)} Say "resume" to keep working on it.`
    )
  return `⚠️ Strict run stopped (${input.reason ?? "blocked"}) after ${input.steps} steps — ${state}. Say "resume" to continue it.`
}

export function summaryPrompt(input: {
  readonly goal: string
  readonly status: string
  readonly reason?: string
  readonly milestones: ReadonlyArray<string>
  readonly appliedFiles?: ReadonlyArray<string>
  readonly keptBest: boolean
}): { readonly system: string; readonly user: string } {
  const system = [
    "You report the outcome of an autonomous step-by-step work run to the user who requested it.",
    "Write a short, plain-language report: what was produced or changed (name the files), how it",
    "was verified, and — if the run stopped early — exactly what state the folder is in and what",
    "remains to be done. Base every claim ONLY on the journal below; if the journal doesn't show",
    "something was verified, don't claim it works.",
    "Never state that something is unknown, unconfirmed, or may not have happened either — that is",
    "also a claim, and the journal has to support it. If the journal does not mention a file or an",
    "outcome, say NOTHING about it rather than guessing in either direction.",
    "3-8 sentences, no headings, no apologies.",
  ].join("\n")
  const outcome =
    input.status === "done"
      ? "completed — every step verified"
      : `stopped early (${input.reason ?? input.status}) — ${input.keptBest ? KEPT_BEST : `${NO_BEST_HELD}; what is on disk is the run's last state`}`
  const journal = input.milestones
    .slice(-SUMMARY_LINES_MAX)
    .map((line) => (line.length > SUMMARY_LINE_MAX ? line.slice(0, SUMMARY_LINE_MAX) + "…" : line))
    .join("\n")
  const applied =
    input.appliedFiles !== undefined && input.appliedFiles.length > 0
      ? `\n\nFiles applied to the folder: ${input.appliedFiles.join(", ")}`
      : ""
  return {
    system,
    user: `The task: ${input.goal}\n\nOutcome: ${outcome}\n\nRun journal (phase-level):\n${journal || "(no phase milestones recorded)"}${applied}`,
  }
}

export function flagsFor(
  strict: ConfigStrict.Info,
): Pick<
  JhEngine.Deps,
  | "staleness"
  | "regressionGate"
  | "phaseGate"
  | "keepBest"
  | "restoreOnDrop"
  | "ladder"
  | "rederive"
  | "numberedWorkspace"
  | "fullFiles"
  | "txEdits"
  | "coordMode"
  | "budgetAware"
> {
  const off = (group: boolean | undefined) => (group === false ? false : undefined)
  return {
    staleness: off(strict.verification),
    regressionGate: off(strict.verification),
    phaseGate: off(strict.verification),
    keepBest: off(strict.recovery),
    restoreOnDrop: off(strict.recovery),
    ladder: off(strict.recovery),
    rederive: off(strict.recovery),
    numberedWorkspace: off(strict.editingAids),
    fullFiles: off(strict.editingAids),
    txEdits: off(strict.editingAids),
    coordMode: off(strict.editingAids),
    budgetAware: off(strict.budgetSteering),
  }
}

export const COMPLETION_TYPECHECK_TIMEOUT = 120_000
export const COMPLETION_LINT_TIMEOUT = 120_000

export interface CompletionCheck {
  readonly label: "typecheck" | "test" | "lint"
  readonly command: string
  readonly timeoutMs: number
}

export function completionChecks(quality: Quality.Config | undefined): ReadonlyArray<CompletionCheck> {
  if (quality === undefined || !quality.enabled) return []
  const out: CompletionCheck[] = []
  if (quality.commands.typecheck)
    out.push({ label: "typecheck", command: quality.commands.typecheck, timeoutMs: COMPLETION_TYPECHECK_TIMEOUT })
  if (quality.commands.test) out.push({ label: "test", command: quality.commands.test, timeoutMs: quality.testTimeout })
  if (quality.commands.lint)
    out.push({ label: "lint", command: quality.commands.lint, timeoutMs: COMPLETION_LINT_TIMEOUT })
  return out
}

export function completionGateFor(
  runner: JhProcessRunner.Runner,
  checks: ReadonlyArray<CompletionCheck>,
  cwd: string,
): () => Effect.Effect<{ readonly ok: boolean; readonly detail: string }> {
  return () =>
    Effect.gen(function* () {
      for (const check of checks) {
        const r = yield* runner.run({ command: check.command, cwd, timeoutMs: check.timeoutMs })
        const ok = r.exitCode === 0 && !r.timedOut
        if (!ok)
          return {
            ok: false,
            detail: Quality.failureMessage({
              label: check.label,
              command: check.command,
              output: r.output,
              ...(r.exitCode === undefined ? {} : { exit: r.exitCode }),
              ...(r.timedOut ? { timedOut: true } : {}),
            }),
          }
      }
      return { ok: true, detail: `this project's own checks pass (${checks.map((c) => c.label).join(", ")})` }
    })
}

export function baselineRedNotice(detail: string): string {
  return (
    `🔎 Heads-up before starting: this project's own verification commands are ALREADY failing. ` +
    `That is expected if fixing them is the task — but if it is not, this run will end ` +
    `"not verified" no matter how well the work goes, because the completion gate runs these same ` +
    `commands.\n\n${detail}`
  )
}

export function baselineClause(baselineRed: boolean | undefined): string {
  if (baselineRed === undefined) return ""
  return baselineRed
    ? " ⚠️ These commands were ALREADY failing before this run started, so this result does not say the work is wrong — it says the project is not in a verifiable state."
    : " These commands were passing before this run started."
}

const SAFETY_TYPES = new Set<JhLog.Entry["type"]>([
  "restored_best",
  "reverted",
  "rederived",
  "gate_yielded",
  "suspect_test",
  "coord_mode",
  "numerics_hint",
  "budget_note",
  "completion_gate",
  "depth_degraded",
  "root_degraded",
  "split_degraded",
  "task_done",
  "task_blocked",
])
const PHASE_TYPES = new Set<JhLog.Entry["type"]>(["expanded", "committed", "committed_best_effort"])
const isPhaseLevel = (step: string | undefined): boolean => step !== undefined && /^root(\.\d+)?$/.test(step)

export function milestone(entry: JhLog.Sequenced): string | undefined {
  const step = "step" in entry ? String((entry as { step?: unknown }).step ?? "") : undefined
  if (SAFETY_TYPES.has(entry.type) || (PHASE_TYPES.has(entry.type) && isPhaseLevel(step)))
    return JhLog.render([entry]).replace(/^\[\d+\] /, "")
  return undefined
}

export function lastUserText(context: readonly SessionMessage.Message[]): string | undefined {
  for (let i = context.length - 1; i >= 0; i--) {
    const message = context[i]!
    if (message.type !== "user") continue
    if (message.text.startsWith(SessionInput.STEER_PROVENANCE_PREFIX)) continue
    const text = message.text.trim()
    if (text) return text
  }
  return undefined
}

export function environmentFor(platform: NodeJS.Platform, shellPath: string = Shell.agentDefault()): string {
  const isBash = Shell.name(shellPath) === "bash"
  const shell = isBash
    ? `Each \`run\` command executes in a FRESH bash shell (\`${displayPath(shellPath)}\`) in the working directory; no PATH/cwd state persists between calls. Use POSIX syntax and FORWARD SLASHES \`/\` in ALL paths${platform === "win32" ? " (a Windows drive is `/c/...` to this bash)" : ""}. APPEND any needed directory inside the same command: \`PATH="$PATH:/dir/bin" your-command\` — PREPENDING a toolchain shadows the shell's own \`ls\`/\`head\`/\`cat\` and breaks later commands. Run a locally built program as \`./name\`. Reference files by relative path.`
    : platform === "win32"
      ? "Each `run` command executes in a FRESH Windows cmd.exe shell in the working directory. NO state (current directory, environment variables, PATH) persists between separate `run` calls. Use FORWARD SLASHES `/` in ALL paths. If a command needs a tool's directory on PATH, set it INSIDE that same command: `set PATH=C:/some/dir/bin;%PATH% && your-command`. A program built in the working directory must be run as `.\\name.exe` — a bare name fails. POSIX syntax (pipes into `head`, `2>/dev/null`, `VAR=x cmd`) does NOT work here. Reference files by relative path."
      : "Each `run` command executes in a FRESH /bin/sh shell in the working directory; no PATH/cwd state persists between calls. Prepend any needed PATH inside the command: `PATH=/dir/bin:$PATH your-command`. Run a locally built program as `./name`. Reference files by relative path."
  const guidance =
    "Work in SMALL VERIFIED STEPS: plan the TOP-LEVEL phases only (2-3 one-sentence phases, no nested sub-steps); each phase decomposes itself when you reach it. A step that can be verified by COMPILING or RUNNING something must be.\n" +
    "BUILD INCREMENTALLY WITH SURGICAL EDITS. Use `write_file` ONLY to create a NEW file. To CHANGE an existing file, prefer `replace_lines` (address the `N→` line numbers shown in the workspace) or `edit_file` for a short unique snippet; NEVER re-emit a whole file.\n" +
    "When a command fails, READ its diagnostics and fix the SPECIFIC thing they name, then re-verify."
  return `${shell}\n\n${guidance}`
}

export function listFilesFor(cwd: string): ReadonlyArray<{ readonly name: string; readonly content: string }> {
  try {
    const entries = fs
      .readdirSync(cwd, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith("."))
      .map((e) => {
        const full = path.join(cwd, e.name)
        let mtimeMs = 0
        let ctimeMs = 0
        let size = 0
        try {
          const st = fs.statSync(full)
          mtimeMs = Math.round(st.mtimeMs)
          ctimeMs = st.ctimeMs
          size = st.size
        } catch {}
        return { name: e.name, full, mtimeMs, ctimeMs, size }
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
    const shown = entries.slice(0, FILE_LIST_CAP)
    const files = shown.map((e) => {
      if (BINARY_EXTS.has(path.extname(e.name).toLowerCase()))
        return { name: e.name, content: `<compiled binary — ${e.size} bytes, mtime ${e.mtimeMs} (build succeeded)>` }
      if (e.size > MAX_FILE_CONTENT_BYTES)
        return {
          name: e.name,
          content: `<file omitted — ${e.size} bytes exceeds the ${MAX_FILE_CONTENT_BYTES} byte workspace preview cap; name it to read it>`,
        }
      const cached = workspaceContentCache.get(e.full)
      if (cached?.mtimeMs === e.mtimeMs && cached.ctimeMs === e.ctimeMs && cached.size === e.size)
        return { name: e.name, content: cached.content }
      try {
        const content = fs.readFileSync(e.full, "utf8")
        cacheWorkspaceContent(e.full, { mtimeMs: e.mtimeMs, ctimeMs: e.ctimeMs, size: e.size, content })
        return { name: e.name, content }
      } catch {
        return { name: e.name, content: "<unreadable>" }
      }
    })
    if (entries.length > shown.length)
      files.push({
        name: `(+${entries.length - shown.length} more files not shown — name one to read it)`,
        content: "",
      })
    return files
  } catch {
    return []
  }
}

const walkFiles = async (root: string): Promise<Array<{ rel: string; full: string; size: number }>> => {
  const out: Array<{ rel: string; full: string; size: number }> = []
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
      if (e.name === ".git") continue
      const full = path.join(dir, e.name)
      const r = rel ? `${rel}/${e.name}` : e.name
      if (e.isDirectory()) await walk(full, r)
      else if (e.isFile()) {
        let size = 0
        try {
          size = (await fs.promises.stat(full)).size
        } catch {}
        out.push({ rel: r, full, size })
      }
    }
  }
  await walk(root, "")
  return out
}
const sha1 = (buf: Buffer): string => crypto.createHash("sha1").update(buf).digest("hex")

export async function manifestFor(root: string): Promise<Map<string, string>> {
  const m = new Map<string, string>()
  for (const f of await walkFiles(root)) {
    try {
      m.set(f.rel, sha1(await fs.promises.readFile(f.full)))
    } catch {}
  }
  return m
}

export const FORK_RETENTION_MS = 3 * 24 * 60 * 60 * 1000

export async function sweepStaleForks(
  now: number = Date.now(),
  retentionMs: number = FORK_RETENTION_MS,
): Promise<number> {
  let removed = 0
  let entries: string[]
  try {
    entries = await fs.promises.readdir(Global.Path.tmp)
  } catch {
    return 0
  }
  for (const name of entries) {
    if (!name.startsWith("jh-attempt")) continue
    const full = path.join(Global.Path.tmp, name)
    try {
      const st = await fs.promises.stat(full)
      if (!st.isDirectory() || now - st.mtimeMs < retentionMs) continue
      await fs.promises.rm(full, { recursive: true, force: true })
      removed++
    } catch {}
  }
  return removed
}

export async function forkWorkspace(
  src: string,
  attempt: number,
): Promise<{ readonly dir: string } | { readonly refused: string }> {
  if (attempt === 1) await sweepStaleForks()
  const files = await walkFiles(src)
  const bytes = files.reduce((a, f) => a + f.size, 0)
  if (files.length > MAX_FORK_FILES)
    return { refused: `the folder has ${files.length} files (racing forks are capped at ${MAX_FORK_FILES})` }
  if (bytes > MAX_FORK_BYTES)
    return {
      refused: `the folder is ${(bytes / 1e6).toFixed(0)} MB (racing forks are capped at ${MAX_FORK_BYTES / 1e6} MB)`,
    }
  await Directory.ensure(Global.Path.tmp)
  const dir = await fs.promises.mkdtemp(path.join(Global.Path.tmp, `jh-attempt${attempt}-`))
  await fs.promises.cp(src, dir, { recursive: true, filter: (p) => path.basename(p) !== ".git" })
  return { dir }
}

export async function applyBack(
  winnerDir: string,
  dst: string,
  baseline: ReadonlyMap<string, string>,
): Promise<string[]> {
  const applied: string[] = []
  for (const f of await walkFiles(winnerDir)) {
    let content: Buffer
    try {
      content = await fs.promises.readFile(f.full)
    } catch {
      continue
    }
    if (baseline.get(f.rel) === sha1(content)) continue
    const target = path.join(dst, f.rel)
    await Directory.ensure(path.dirname(target))
    await fs.promises.writeFile(target, content)
    applied.push(f.rel)
  }
  return applied
}

const MATERIALIZED_TOOLS = new Set(["run", "write_file", "append_file", "edit_file", "replace_lines", "git_revert"])
export const ACTION_ARG_CAP = 2_000
export const ACTION_OUTPUT_CAP = 4_000
export const MATERIALIZED_ACTION_CAP = 500

export interface MaterializedAction {
  readonly tool: string
  readonly args: Record<string, unknown>
  readonly ok: boolean
  readonly output: string
}

const WRITE_TOOLS = new Set(["write_file", "append_file", "edit_file", "replace_lines"])

export const filesWritten = (actions: ReadonlyArray<MaterializedAction>): ReadonlyArray<string> => {
  const written = new Set<string>()
  for (const action of actions) {
    if (!action.ok) continue
    const raw = action.args.path
    const path = typeof raw === "string" ? raw.trim() : ""
    if (action.tool === "git_revert") {
      if (path === "" || path === ".") written.clear()
      else written.delete(path)
      continue
    }
    if (WRITE_TOOLS.has(action.tool) && path !== "") written.add(path)
  }
  return [...written]
}

const truncate = (text: string, cap: number) =>
  text.length > cap ? `${text.slice(0, cap)}\n… (${text.length - cap} more chars)` : text

export function materializingExecutor(
  executor: JhBasicTools.Executor,
  onAction: (action: MaterializedAction) => Effect.Effect<void>,
): JhBasicTools.Executor {
  return {
    run: (input) =>
      executor.run(input).pipe(
        Effect.tap((observation) => {
          if (!MATERIALIZED_TOOLS.has(input.tool)) return Effect.void
          const args: Record<string, unknown> = {}
          for (const [key, value] of Object.entries(input.args ?? {}))
            args[key] = typeof value === "string" ? truncate(value, ACTION_ARG_CAP) : value
          return onAction({
            tool: input.tool,
            args,
            ok: observation.ok,
            output: truncate(observation.output, ACTION_OUTPUT_CAP),
          }).pipe(Effect.ignore)
        }),
      ),
  }
}

export function reviveForResume(state: JhEngine.State): JhEngine.State {
  let changed = false
  const nodes = new Map(state.tree.nodes)
  for (const [id, node] of nodes)
    if (node.status === "blocked") {
      nodes.set(id, { ...node, status: "pending" })
      changed = true
    }
  return changed ? { ...state, tree: { ...state.tree, nodes } } : state
}

export interface RunArgs {
  readonly task: string
  readonly cwd: string
  readonly strict: ConfigStrict.Info
  readonly completeOnce: (system: string, user: string, maxTokens: number) => Effect.Effect<string, JhEngine.LLMFail>
  readonly onMilestone: (text: string) => Effect.Effect<void>
  readonly checkpoint?: (state: JhEngine.State) => Effect.Effect<void>
  readonly aborted?: () => boolean
  readonly resume?: JhEngine.State
  readonly onAction?: (action: MaterializedAction) => Effect.Effect<void>
  readonly host?: HostExec.SessionHost
  readonly quality?: Quality.Config
  readonly contextTokens?: number
  readonly now?: () => number
}

export function commandPlan(input: {
  readonly command: string
  readonly cwd: string
  readonly shell: string
  readonly overlay?: Record<string, string> | undefined
  readonly host?: HostExec.SessionHost
}): HostExec.SpawnPlan {
  return HostExec.spawnPlan({
    shape: { kind: "shell-command", shell: input.shell, command: input.command },
    cwd: input.cwd,
    worktree: input.cwd,
    consent: "none",
    rootType: input.host?.rootType,
    hostileInput: input.host?.hostileInput,
    backend: input.host?.backend,
    safeMode: input.host?.safeMode,
    overlay: input.overlay,
    egress: input.host?.egress,
  })
}

export interface StrictReport extends JhEngine.Report {
  readonly baselineRed?: boolean
}

export function runTask(args: RunArgs): Effect.Effect<StrictReport> {
  const nowFn = args.now ?? (() => Date.now())
  const agentShell = HostExec.resolveShell()
  const runner = JhProcessRunner.plannedRunner({
    plan: (input) =>
      commandPlan({
        command: input.command,
        cwd: input.cwd,
        shell: agentShell,
        ...(args.host === undefined ? {} : { host: args.host }),
      }),
  })
  const taskConstraint = TaskConstraint.capture(args.task, args.cwd)
  const gateChecks = completionChecks(args.quality)
  const wallMin =
    args.strict.wallMinutes !== undefined && args.strict.wallMinutes > 0 ? args.strict.wallMinutes : WALL_DEFAULT_MIN
  const queue: string[] = []
  const flush: Effect.Effect<void> = Effect.suspend(() => {
    if (queue.length === 0) return Effect.void
    const text = queue.splice(0, queue.length).join("\n")
    return args.onMilestone(text)
  })
  const execTokens = positive(args.strict.executionTokens) ?? EXECUTION_TOKENS_DEFAULT
  const reasonTokens = positive(args.strict.reasoningTokens)
  const withFlush =
    (maxTokens: number) =>
    (p: { readonly system: string; readonly user: string }): Effect.Effect<string, JhEngine.LLMFail> =>
      flush.pipe(Effect.andThen(args.completeOnce(p.system, p.user, maxTokens)))
  const deps: JhEngine.Deps = {
    introspect: withFlush(execTokens),
    ...(reasonTokens !== undefined ? { think: withFlush(reasonTokens), thinkOn: THINK_ON } : {}),
    executor: (() => {
      const guarded = TaskConstraint.guardingExecutor(JhBasicTools.basicExecutor(runner), taskConstraint)
      return args.onAction === undefined ? guarded : materializingExecutor(guarded, args.onAction)
    })(),
    runner,
    artifacts: JhArtifact.memory(),
    fileExists: (rel, base) => fs.existsSync(path.isAbsolute(rel) ? rel : path.join(base, rel)),
    filePresence: (rel, base) => Presence.probe(path.isAbsolute(rel) ? rel : path.join(base, rel)),
    cwd: args.cwd,
    environment: environmentFor(process.platform, agentShell),
    forceRootDecompose: true,
    verifyGoal: true,
    listFiles: () => listFilesFor(args.cwd),
    toolNames: JhBasicTools.TOOL_NAMES.filter((t) => t !== "git_revert"),
    limits: {
      maxDepth: MAX_DEPTH,
      maxTotalSteps: MAX_TOTAL_STEPS,
      ...(args.contextTokens === undefined ? {} : { contextTokens: args.contextTokens }),
    },
    trigger: JhBudget.DEFAULT_TRIGGER,
    budget: { startedAt: nowFn(), wallMs: wallMin * 60 * 1000, now: nowFn },
    ...flagsFor(args.strict),
    ...(gateChecks.length === 0 ? {} : { completionGate: completionGateFor(runner, gateChecks, args.cwd) }),
    aborted: args.aborted,
    checkpoint: args.checkpoint,
    onLog: (entry) => {
      const line = milestone(entry)
      if (line) queue.push(line)
    },
  }
  return Effect.gen(function* () {
    let baselineRed: boolean | undefined
    if (gateChecks.length > 0) {
      const baseline = yield* completionGateFor(runner, gateChecks, args.cwd)()
      baselineRed = !baseline.ok
      if (baselineRed) yield* args.onMilestone(baselineRedNotice(baseline.detail))
    }
    const report = yield* JhEngine.runTask(deps, { goal: args.task }, args.resume && reviveForResume(args.resume))
    yield* flush
    return { ...report, ...(baselineRed === undefined ? {} : { baselineRed }) }
  })
}
