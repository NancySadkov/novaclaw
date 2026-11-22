export * as AgentJail from "./agent-jail"

import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { StallLabel } from "./util/stall-label"
import { attendedRoot, type SessionType } from "./session/config-resolve"

export const BACKEND_KINDS = ["namespaces", "seatbelt", "appcontainer", "none"] as const
export type BackendKind = (typeof BACKEND_KINDS)[number]

export interface BackendInfo {
  readonly kind: BackendKind
  readonly fs: boolean
  readonly net: boolean
}

export const NO_BACKEND: BackendInfo = { kind: "none", fs: false, net: false }
export const NAMESPACES: BackendInfo = { kind: "namespaces", fs: true, net: true }


export const PROBE_ARGS = ["--die-with-parent", "--unshare-all", "--ro-bind", "/", "/", "true"] as const

export function detectBackend(
  platform: NodeJS.Platform,
  run: (cmd: string, args: readonly string[]) => number | undefined,
): BackendInfo {
  if (platform !== "linux") return NO_BACKEND
  return run("bwrap", PROBE_ARGS) === 0 ? NAMESPACES : NO_BACKEND
}


export type ProbeObservation =
  | { readonly kind: "exited"; readonly status: number }
  /** The probe binary could not be run at all (not installed, no permission, timed out). */
  | { readonly kind: "unavailable"; readonly detail?: string }

export type ProbeRunner = (cmd: string, args: readonly string[]) => ProbeObservation

export const CONFINEMENT_REASONS = [
  "confined",
  "partial-backend",
  "platform-unsupported",
  "backend-absent",
  "backend-blocked",
] as const
export type ConfinementReason = (typeof CONFINEMENT_REASONS)[number]

export interface JailPosture {
  readonly platform: string
  readonly backend: BackendInfo
  readonly reason: ConfinementReason
  readonly probe?: { readonly command: string; readonly observation: ProbeObservation }
}

export function confinementReason(backend: BackendInfo, probe: JailPosture["probe"]): ConfinementReason {
  if (backend.fs && backend.net) return "confined"
  if (backend.kind !== "none") return "partial-backend"
  if (!probe) return "platform-unsupported"
  return probe.observation.kind === "unavailable" ? "backend-absent" : "backend-blocked"
}

export function detectPosture(platform: NodeJS.Platform, run: ProbeRunner): JailPosture {
  let probe: JailPosture["probe"]
  const backend = detectBackend(platform, (cmd, args) => {
    const observation = run(cmd, args)
    probe = { command: [cmd, ...args].join(" "), observation }
    return observation.kind === "exited" ? observation.status : undefined
  })
  return { platform, backend, probe, reason: confinementReason(backend, probe) }
}

export const PROBE_TIMEOUT_MS = 5_000

let probed: JailPosture | undefined

export function posture(): JailPosture {
  probed ??= detectPosture(process.platform, (cmd, args) => {
    try {
      const result = StallLabel.within(`spawnSync ${cmd}`, () =>
        spawnSync(cmd, args as string[], { timeout: PROBE_TIMEOUT_MS, stdio: "ignore" }),
      )
      if (result.error) {
        const code = (result.error as NodeJS.ErrnoException).code
        return { kind: "unavailable", detail: code ?? result.error.message }
      }
      if (typeof result.status === "number") return { kind: "exited", status: result.status }
      return { kind: "unavailable", detail: result.signal ? `killed by ${result.signal}` : "no exit status" }
    } catch (error) {
      return { kind: "unavailable", detail: error instanceof Error ? error.message : String(error) }
    }
  })
  return probed
}

export function probe(): BackendInfo {
  return posture().backend
}

export function resetProbeCache(): void {
  probed = undefined
}

export { attendedRoot }

export const BASH_DECISIONS = ["raw", "confined", "deny"] as const
export type BashDecision = (typeof BASH_DECISIONS)[number]

export function decideBash(input: {
  readonly rootType: SessionType
  readonly backend: BackendInfo
  readonly hostileInput?: boolean
  readonly safeMode?: boolean
}): BashDecision {
  const hostile = input.hostileInput === true
  if (attendedRoot(input.rootType) && !hostile) return "raw"
  if (input.backend.fs && input.backend.net) return "confined"
  if (hostile) return "deny"
  if (input.safeMode === true) return "deny"
  return "raw"
}

export interface BashPlan {
  readonly attended: BashDecision
  readonly unattended: BashDecision
  readonly unattendedSafeMode: BashDecision
  readonly untrusted: BashDecision
}

export function bashPlan(backend: BackendInfo): BashPlan {
  return {
    attended: decideBash({ rootType: "interactive", backend }),
    unattended: decideBash({ rootType: "goal-oriented", backend }),
    unattendedSafeMode: decideBash({ rootType: "goal-oriented", backend, safeMode: true }),
    untrusted: decideBash({ rootType: "interactive", backend, hostileInput: true }),
  }
}

export interface JailPostureWire {
  readonly kind: BackendKind
  readonly fs: boolean
  readonly net: boolean
  readonly reason: ConfinementReason
  readonly probeCommand?: string
  readonly probeExit?: number
  readonly probeError?: string
  readonly bash: BashPlan
}

export function postureWire(value: JailPosture): JailPostureWire {
  const observation = value.probe?.observation
  return {
    kind: value.backend.kind,
    fs: value.backend.fs,
    net: value.backend.net,
    reason: value.reason,
    ...(value.probe === undefined ? {} : { probeCommand: value.probe.command }),
    ...(observation?.kind === "exited" ? { probeExit: observation.status } : {}),
    ...(observation?.kind === "unavailable" && observation.detail !== undefined
      ? { probeError: observation.detail }
      : {}),
    bash: bashPlan(value.backend),
  }
}

export interface WrapArgvInput {
  readonly worktree: string
  readonly cwd: string
  readonly argv: readonly string[]
}

export interface WrapInput {
  readonly worktree: string
  readonly cwd: string
  readonly shell: string
  readonly command: string
}

export function wrapArgv(input: WrapArgvInput): string[] {
  return [
    "--die-with-parent",
    "--unshare-all",
    ...["/usr", "/lib", "/lib64", "/bin", "/sbin", "/etc", "/opt"].flatMap((dir) => ["--ro-bind-try", dir, dir]),
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--tmpfs",
    "/home",
    "--tmpfs",
    "/root",
    "--bind",
    input.worktree,
    input.worktree,
    "--chdir",
    input.cwd,
    "--",
    ...input.argv,
  ]
}

export function wrapArgs(input: WrapInput): string[] {
  return wrapArgv({ worktree: input.worktree, cwd: input.cwd, argv: [input.shell, "-c", input.command] })
}

const SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "TZ",
  "SHELL",
  "TMPDIR",
] as const

export function unattendedChildEnv(processEnv: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of SAFE_ENV_KEYS) {
    const value = processEnv[key]
    if (typeof value === "string") out[key] = value
  }
  return out
}

const DENY_ROUTING =
  `Use the native tools instead — read/edit/write/create/glob/grep cover file work and are ` +
  `permission-gated per path. Do not retry the same command.`

export function denyMessage(rootType: SessionType, hostileInput?: boolean, safeMode?: boolean): string {
  const reason = hostileInput
    ? `This turn is driven by an untrusted messenger chat, so raw shell execution is unavailable and this host has no sandbox backend yet. `
    : safeMode === true
      ? `Safe mode is ON for this session, so an unattended shell command has to be sandbox-confined — ` +
        `and this host has no sandbox backend, so it is refused rather than run with the host user's ` +
        `full authority. Turn Safe mode off in this chat's Tuning controls to allow shell commands here. `
      : `Raw shell execution is not available to ${rootType} sessions on this host: unattended commands require sandbox confinement, and this platform has no sandbox backend yet. `
  return reason + DENY_ROUTING
}


export const ENCLOSURE_KINDS = ["container", "vm", "bare", "unknown"] as const
export type EnclosureKind = (typeof ENCLOSURE_KINDS)[number]

export interface Enclosure {
  readonly kind: EnclosureKind
  readonly evidence: string
  readonly platform: string
}

export interface HostProbe {
  readonly readText: (path: string) => string | undefined
  readonly runText: (cmd: string, args: readonly string[]) => string | undefined
}

const CGROUP_MARKS = ["docker", "libpod", "kubepods", "containerd", "lxc"] as const

export function detectEnclosure(platform: NodeJS.Platform, probe: HostProbe): Enclosure {
  if (platform !== "linux")
    return {
      kind: "unknown",
      evidence: `no enclosure probe exists for ${platform}: /proc and systemd-detect-virt are Linux-only`,
      platform,
    }

  for (const marker of ["/.dockerenv", "/run/.containerenv"])
    if (probe.readText(marker) !== undefined)
      return { kind: "container", evidence: `${marker} exists`, platform }

  const cgroup = probe.readText("/proc/1/cgroup")
  if (cgroup !== undefined) {
    const line = cgroup.split(/\r?\n/).find((entry) => CGROUP_MARKS.some((mark) => entry.includes(mark)))
    if (line !== undefined) return { kind: "container", evidence: `/proc/1/cgroup names ${line.trim()}`, platform }
  }

  const container = probe.runText("systemd-detect-virt", ["--container"])
  if (container !== undefined && container !== "" && container !== "none")
    return { kind: "container", evidence: `systemd-detect-virt --container reports ${container}`, platform }
  const vm = probe.runText("systemd-detect-virt", ["--vm"])
  if (vm !== undefined && vm !== "" && vm !== "none")
    return { kind: "vm", evidence: `systemd-detect-virt --vm reports ${vm}`, platform }

  if (container === undefined && vm === undefined && cgroup === undefined)
    return {
      kind: "unknown",
      evidence: "no probe answered: /proc/1/cgroup unreadable and systemd-detect-virt could not be run",
      platform,
    }
  return {
    kind: "bare",
    evidence:
      container === undefined && vm === undefined
        ? "/proc/1/cgroup names no container runtime; systemd-detect-virt could not be run"
        : "systemd-detect-virt reports none for both container and VM",
    platform,
  }
}

let enclosed: Enclosure | undefined

export function enclosure(): Enclosure {
  enclosed ??= detectEnclosure(process.platform, {
    readText: (path) => {
      try {
        return readFileSync(path, "utf8")
      } catch {
        return undefined
      }
    },
    runText: (cmd, args) => {
      try {
        const result = StallLabel.within(`spawnSync ${cmd}`, () =>
          spawnSync(cmd, args as string[], { timeout: PROBE_TIMEOUT_MS, encoding: "utf8" }),
        )
        if (result.error) return undefined
        return (result.stdout ?? "").trim()
      } catch {
        return undefined
      }
    },
  })
  return enclosed
}

export function resetEnclosureCache(): void {
  enclosed = undefined
}
