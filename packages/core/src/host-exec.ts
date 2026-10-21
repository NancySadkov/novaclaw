export * as HostExec from "./host-exec"


import { Effect } from "effect"
import { AgentJail } from "./agent-jail"
import { Shell } from "./shell"
import { Global } from "./global"
import type { SessionType } from "./session/config-resolve"


export type Shape =
  | { readonly kind: "shell-command"; readonly shell: string; readonly command: string }
  | { readonly kind: "runtime-eval"; readonly runtime: string; readonly program: string }
  /**
   * A literal argv — `file` is `argv[0]`, and NOTHING parses the rest.
   *
   * **Added 2026-08-06 for Computer Use P1, and it is a safety shape rather than a convenience.**
   * The `computer` tool's `type` action carries text the MODEL chose, read off a screen that is
   * untrusted input by construction (`session/origin.ts`'s framing exists for exactly that). The two
   * shapes above both end in a command STRING, so expressing `xdotool type <text>` through either
   * means pasting that text onto a shell command line — `; rm -rf ~`, `$(curl …|sh)` — an injection
   * a page can talk the grounder into writing. This shape is how a caller stays inside ruling 6's
   * one gate without ever building such a string.
   *
   * ⚠️ **It is NOT a general escape hatch, and the distinction is worth holding.** `shell-command`
   * exists because a human-approved `bash` command legitimately wants shell semantics — pipes,
   * globs, redirection. This shape exists because a MACHINE-authored argument list must never
   * acquire them. Reach for it when the arguments come from a model or a screen; do not reach for it
   * to avoid quoting.
   */
  | { readonly kind: "argv"; readonly argv: ReadonlyArray<string> }

export function shellProgram(shell: string, command: string): string {
  const owned = ownedShellCommand(shell, command)
  return Shell.name(shell) === "bash" ? `set -o pipefail\n${owned}` : owned
}

export function ownedShellCommand(shell: string, command: string): string {
  if (!Shell.posix(shell)) return command
  return `__novaclaw_wait_for_owned_children() {
  __novaclaw_owned_exit_status=$?
  trap - EXIT
  wait
  exit "$__novaclaw_owned_exit_status"
}
trap __novaclaw_wait_for_owned_children EXIT
${command}`
}

export function argvOf(shape: Shape): string[] {
  if (shape.kind === "shell-command") return [shape.shell, "-c", shellProgram(shape.shell, shape.command)]
  if (shape.kind === "runtime-eval") return [shape.runtime, "-e", shape.program]
  return [...shape.argv]
}

export type Consent = "per-command" | "none"


const WIN32_FUNCTIONAL_KEYS: ReadonlySet<string> = new Set([
  "SYSTEMROOT",
  "WINDIR",
  "SYSTEMDRIVE",
  "COMSPEC",
  "PATHEXT",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "USERNAME",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMW6432",
  "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS",
  "OS",
])

export function curatedEnv(
  processEnv: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const out = AgentJail.unattendedChildEnv(processEnv)
  if (platform !== "win32") return out
  for (const [key, value] of Object.entries(processEnv))
    if (typeof value === "string" && WIN32_FUNCTIONAL_KEYS.has(key.toUpperCase())) out[key] = value
  return out
}

export interface Env {
  readonly vars: Record<string, string>
  readonly inherit: boolean
}


export interface EnvRequest {
  readonly consent: Consent
  readonly rootType?: SessionType
  readonly hostileInput?: Hostility
  readonly backend?: AgentJail.BackendInfo
  readonly overlay?: Record<string, string> | undefined
  readonly egress?: Record<string, string> | undefined
  readonly credentials?: Record<string, string> | undefined
  readonly safeMode?: boolean
  readonly processEnv?: Record<string, string | undefined>
  readonly platform?: NodeJS.Platform
}

export interface Request extends EnvRequest {
  readonly shape: Shape
  readonly cwd: string
  readonly worktree: string
}

export interface SessionHost {
  readonly rootType: SessionType
  readonly hostileInput?: Hostility
  readonly egress?: Record<string, string> | undefined
  readonly backend?: AgentJail.BackendInfo
  readonly safeMode?: boolean
}

export type Decision = AgentJail.BashDecision


export function resolveShell(): string {
  return Shell.agentDefault()
}

const DENY_ROUTING =
  "Use the native tools instead — read/edit/write/create/glob/grep cover file work and are " +
  "permission-gated per path. Do not retry the same command."

export function denyMessage(rootType: SessionType, hostileInput?: Hostility, safeMode?: boolean): string {
  if (hostileInput !== "unknown") return AgentJail.denyMessage(rootType, hostileInput, safeMode)
  return (
    `I could not tell whether an untrusted messenger chat drives this turn — the messenger database ` +
    `could not be read — and a containment question this host cannot answer is not a licence to run ` +
    `raw, so the command is refused instead of run unconfined on a guess. This host also has no ` +
    `sandbox backend to run it under. ` +
    DENY_ROUTING
  )
}

export function probe(): AgentJail.BackendInfo {
  return AgentJail.probe()
}


export interface ChainBinding {
  readonly status: string
  readonly trust: string
}

export type Hostility = boolean | "unknown"

export interface ChainLookup {
  readonly bindingsForSession: (id: string) => Effect.Effect<ReadonlyArray<ChainBinding>, unknown>
  readonly parentOf: (id: string) => Effect.Effect<string | undefined, unknown>
}

type ParentLookup = { readonly read: boolean; readonly parent: string | undefined }

export function chainHasHostileBinding(sessionID: string, lookup: ChainLookup): Effect.Effect<Hostility> {
  return Effect.gen(function* () {
    const seen = new Set<string>()
    let id: string | undefined = sessionID
    let unread = false
    while (id !== undefined && !seen.has(id)) {
      seen.add(id)
      const bindings = yield* lookup.bindingsForSession(id).pipe(
        Effect.map((list): { readonly read: boolean; readonly list: ReadonlyArray<ChainBinding> } => ({
          read: true,
          list,
        })),
        Effect.orElseSucceed((): { readonly read: boolean; readonly list: ReadonlyArray<ChainBinding> } => ({
          read: false,
          list: [],
        })),
      )
      if (bindings.list.some((b) => b.status === "active" && (b.trust === "client" || b.trust === "audience")))
        return true
      if (!bindings.read) unread = true
      const parent: ParentLookup = yield* lookup.parentOf(id).pipe(
        Effect.map((value): ParentLookup => ({ read: true, parent: value })),
        Effect.orElseSucceed((): ParentLookup => ({ read: false, parent: undefined })),
      )
      if (!parent.read) {
        unread = true
        break
      }
      id = parent.parent
    }
    return unread ? "unknown" : false
  })
}

const takesUnattendedArm = (hostility: Hostility | undefined): boolean => hostility === true || hostility === "unknown"

export function decide(input: {
  readonly rootType?: SessionType
  readonly hostileInput?: Hostility
  readonly backend?: AgentJail.BackendInfo
  readonly safeMode?: boolean
}): Decision {
  const backend = input.backend ?? AgentJail.probe()
  const unattended = takesUnattendedArm(input.hostileInput)
  const safeMode = input.safeMode === true
  if (input.rootType === undefined)
    return unattended
      ? AgentJail.decideBash({ rootType: "goal-oriented", backend, hostileInput: true, safeMode })
      : "raw"
  return AgentJail.decideBash({ rootType: input.rootType, backend, hostileInput: unattended, safeMode })
}

export function childEnv(request: EnvRequest): Env {
  const decision = decide({
    ...(request.rootType === undefined ? {} : { rootType: request.rootType }),
    ...(request.hostileInput === undefined ? {} : { hostileInput: request.hostileInput }),
    ...(request.backend === undefined ? {} : { backend: request.backend }),
    ...(request.safeMode === undefined ? {} : { safeMode: request.safeMode }),
  })
  const temporary = decision === "confined" ? "/tmp" : Global.Path.tmp
  const tempVars = { TMPDIR: temporary, TMP: temporary, TEMP: temporary }
  if (decision === "raw" && request.consent === "per-command")
    return {
      vars: { ...request.overlay, ...request.egress, ...request.credentials, ...tempVars },
      inherit: true,
    }
  return {
    vars: {
      ...curatedEnv(request.processEnv ?? process.env, request.platform ?? process.platform),
      ...request.overlay,
      ...request.egress,
      ...tempVars,
    },
    inherit: false,
  }
}

export type Plan =
  | { readonly via: "none"; readonly decision: "deny"; readonly message: string }
  | {
      readonly via: "shell"
      readonly decision: "raw"
      readonly shell: string
      readonly command: string
      readonly env: Env
    }
  | {
      readonly via: "exec"
      readonly decision: "raw" | "confined"
      readonly file: string
      readonly args: readonly string[]
      readonly env: Env
    }


export type PersistenceSurface = "scheduled task" | "service" | "registry run key" | "WMI event subscription" | "POSIX timer or job"

const SHELL_SEPARATORS = /\n|&&|\|\||;|\|/

const COMMAND_WRAPPERS: ReadonlySet<string> = new Set([
  "sudo",
  "doas",
  "env",
  "command",
  "nohup",
  "exec",
  "nice",
  "time",
])

function wordBasename(token: string): string {
  const unquoted = token.replace(/^["']+|["']+$/g, "")
  const parts = unquoted.split(/[\\/]/)
  return (parts[parts.length - 1] ?? unquoted).toLowerCase()
}

function headWord(segment: string): { head: string; rest: string } | undefined {
  const tokens = segment.trim().split(/\s+/).filter(Boolean)
  let index = 0
  while (index < tokens.length) {
    const token = tokens[index]!
    if (COMMAND_WRAPPERS.has(wordBasename(token)) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      index += 1
      continue
    }
    break
  }
  const head = tokens[index]
  if (head === undefined) return undefined
  return { head: wordBasename(head), rest: tokens.slice(index + 1).join(" ").toLowerCase() }
}

export function persistenceRegistration(
  shape: Shape,
  platform: NodeJS.Platform = process.platform,
): PersistenceSurface | undefined {
  const segments =
    shape.kind === "shell-command"
      ? shape.command.split(SHELL_SEPARATORS)
      : shape.kind === "runtime-eval"
        ? shape.program.split(SHELL_SEPARATORS)
        : [shape.argv.join(" ")]

  for (const segment of segments) {
    const words = headWord(segment)
    if (words === undefined) continue
    const { head, rest } = words
    const lower = segment.toLowerCase()

    if (platform === "win32") {
      if (head === "schtasks" || head === "schtasks.exe" || head === "at" || head === "at.exe")
        return "scheduled task"
      if ((head === "sc" || head === "sc.exe") && /^(create|config)\b/.test(rest)) return "service"
      if (
        (head === "reg" || head === "reg.exe") &&
        /\badd\b/.test(rest) &&
        /(\\run\b|runonce|winlogon|image file execution)/.test(rest)
      )
        return "registry run key"
      if (head === "wmic" && /(eventfilter|eventconsumer|call\s+create)/.test(rest)) return "WMI event subscription"
      if (head === "powershell" || head === "powershell.exe" || head === "pwsh" || head === "pwsh.exe") {
        if (/register-scheduledtask|new-scheduledtask|set-scheduledtask|\bschtasks\b/.test(lower))
          return "scheduled task"
        if (/new-service|set-service|sc\.exe\s+create/.test(lower)) return "service"
        if (/new-itemproperty/.test(lower) && /(\\run\b|runonce)/.test(lower)) return "registry run key"
        if (/register-cimindicationevent|commandlineeventconsumer/.test(lower)) return "WMI event subscription"
      }
      continue
    }

    if (head === "crontab" && !/^(-l|--list)(\s|$)/.test(rest)) return "POSIX timer or job"
    if ((head === "at" || head === "atd") && rest.length > 0) return "POSIX timer or job"
    if (head === "systemctl" && /(enable|link|start)\b/.test(rest) && /\.timer\b/.test(rest)) return "POSIX timer or job"
    if (head === "systemd-run" && /--on-(calendar|active)/.test(rest)) return "POSIX timer or job"
    if (head === "launchctl" && /^(load|bootstrap)\b/.test(rest)) return "POSIX timer or job"
  }
  return undefined
}

export function persistenceDenyMessage(surface: PersistenceSurface): string {
  return (
    `I will not register operating-system persistence (${surface}). Such an entry is not a child of ` +
    `this instance — the operating system spawns it later, outside the only process tree the instance ` +
    `can stop — so it would outlive this session and the server as an orphan that fires on its own. ` +
    `Recurring or long-lived work belongs to a NovaClaw session or goal, which the instance owns and ` +
    `reaps; do not retry this command.`
  )
}

export function plan(request: Request): Plan {
  const persistence = persistenceRegistration(request.shape, request.platform ?? process.platform)
  if (persistence !== undefined)
    return { via: "none", decision: "deny", message: persistenceDenyMessage(persistence) }
  const backend = request.backend ?? AgentJail.probe()
  const decision = decide({
    ...(request.rootType === undefined ? {} : { rootType: request.rootType }),
    ...(request.hostileInput === undefined ? {} : { hostileInput: request.hostileInput }),
    ...(request.safeMode === undefined ? {} : { safeMode: request.safeMode }),
    backend,
  })
  const overlay =
    request.shape.kind === "shell-command" && (request.platform ?? process.platform) === "win32"
      ? {
          ...request.overlay,
          ...Shell.toolchainEnv(request.shape.shell, { ...(request.processEnv ?? process.env), ...request.overlay }),
        }
      : request.overlay
  const env = childEnv({ ...request, backend, overlay })
  if (decision === "deny")
    return {
      via: "none",
      decision,
      message: denyMessage(request.rootType ?? "goal-oriented", request.hostileInput, request.safeMode),
    }
  if (decision === "confined")
    return {
      via: "exec",
      decision,
      file: "bwrap",
      args: AgentJail.wrapArgv({ worktree: request.worktree, cwd: request.cwd, argv: argvOf(request.shape) }),
      env,
    }
  if (request.shape.kind === "runtime-eval")
    return {
      via: "exec",
      decision,
      file: request.shape.runtime,
      args: ["-e", request.shape.program],
      env,
    }
  if (request.shape.kind === "argv") {
    const [file, ...args] = request.shape.argv
    if (file === undefined) return { via: "none", decision: "deny", message: "empty argv: nothing to execute" }
    return { via: "exec", decision, file, args, env }
  }
  return {
    via: "shell",
    decision,
    shell: request.shape.shell,
    command: shellProgram(request.shape.shell, request.shape.command),
    env,
  }
}


export interface SpawnPlan {
  readonly denied?: string
  readonly file?: string
  readonly args?: readonly string[]
  readonly shell?: string
  readonly command?: string
  readonly env?: Record<string, string>
  readonly inherit?: boolean
}

export function spawnPlan(request: Request): SpawnPlan {
  const p = plan(request)
  if (p.via === "none") return { denied: p.message }
  if (p.via === "exec") return { file: p.file, args: p.args, env: p.env.vars, inherit: p.env.inherit }
  return { shell: p.shell, command: p.command, env: p.env.vars, inherit: p.env.inherit }
}
