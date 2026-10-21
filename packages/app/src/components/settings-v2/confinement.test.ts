import { describe, expect, test } from "bun:test"
import { AgentJail } from "@novaclaw/core/agent-jail"
import { dict as en } from "@/i18n/en"
import {
  BACKENDED_PLATFORMS,
  confinementState,
  type ConfinementState,
  type ShellStatusWithJail,
} from "./confinement-state"


const keys = new Set(Object.keys(en))
const has = (key: string) => keys.has(key)

const PLATFORMS: NodeJS.Platform[] = ["win32", "darwin", "linux", "freebsd", "openbsd", "sunos", "aix", "android"]

describe("confinement surface", () => {
  test("BACKENDED_PLATFORMS is what detectBackend actually implements, not a guess", () => {
    const implemented = PLATFORMS.filter((platform) => AgentJail.detectBackend(platform, () => 0).kind !== "none")
    expect([...BACKENDED_PLATFORMS].sort()).toEqual([...implemented].sort())
    expect(implemented).toEqual(["linux"])
  })

  test("every backend kind the kernel can name has copy on the screen", () => {
    for (const kind of AgentJail.BACKEND_KINDS) {
      expect(has(`settings.confinement.backend.${kind}`), `no label for backend "${kind}"`).toBe(true)
    }
    for (const platform of PLATFORMS)
      for (const run of [() => 0, () => 1, () => undefined])
        expect(AgentJail.BACKEND_KINDS as readonly string[]).toContain(AgentJail.detectBackend(platform, run).kind)
  })

  test("every ENCLOSURE kind the kernel can produce has copy, and the enumeration is the real one", () => {
    for (const kind of AgentJail.ENCLOSURE_KINDS)
      expect(has(`settings.confinement.enclosure.${kind}`), `no label for enclosure "${kind}"`).toBe(true)

    const reached = new Set<string>()
    const probes = [
      { readText: () => undefined, runText: () => undefined },
      { readText: (p: string) => (p === "/.dockerenv" ? "" : undefined), runText: () => undefined },
      { readText: () => undefined, runText: (_c: string, a: readonly string[]) => (a[0] === "--vm" ? "kvm" : "none") },
      { readText: (p: string) => (p === "/proc/1/cgroup" ? "0::/init.scope" : undefined), runText: () => "none" },
    ]
    for (const platform of PLATFORMS) for (const probe of probes) reached.add(AgentJail.detectEnclosure(platform, probe).kind)
    for (const kind of reached) expect(AgentJail.ENCLOSURE_KINDS as readonly string[]).toContain(kind)
    expect([...reached].sort()).toEqual([...AgentJail.ENCLOSURE_KINDS].sort())
  })

  test("every confinement reason the kernel can produce has a verdict AND an explanation", () => {
    for (const reason of AgentJail.CONFINEMENT_REASONS) {
      expect(has(`settings.confinement.reason.${reason}`), `no explanation for "${reason}"`).toBe(true)
      expect(has(`settings.confinement.verdict.${reason}`), `no verdict chip for "${reason}"`).toBe(true)
    }
    for (const kind of ["unreported", "unknown", "checking"]) {
      expect(has(`settings.confinement.reason.${kind}`)).toBe(true)
      expect(has(`settings.confinement.verdict.${kind}`)).toBe(true)
    }
    for (const key of ["unreported", "checking", "none", "exit", "error", "noOutcome"])
      expect(has(`settings.confinement.probe.${key}`), key).toBe(true)
  })

  test("the reasons the kernel actually reaches are all in CONFINEMENT_REASONS", () => {
    const reached = new Set<string>()
    for (const platform of PLATFORMS)
      for (const run of [
        () => ({ kind: "exited", status: 0 }) as const,
        () => ({ kind: "exited", status: 1 }) as const,
        () => ({ kind: "unavailable", detail: "ENOENT" }) as const,
      ])
        reached.add(AgentJail.detectPosture(platform, run).reason)
    for (const reason of reached) expect(AgentJail.CONFINEMENT_REASONS as readonly string[]).toContain(reason)
    expect([...reached].sort()).toEqual(["backend-absent", "backend-blocked", "confined", "platform-unsupported"])
  })


  const shell = (platform: string, jail?: ShellStatusWithJail["jail"]): ShellStatusWithJail =>
    ({
      platform,
      agentShell: "",
      bash: null,
      git: null,
      jail,
    }) as ShellStatusWithJail

  test("no status at all says UNKNOWN — never 'you are unprotected'", () => {
    const state = confinementState(undefined)
    expect(state.kind).toBe("unknown")
    expect("jail" in state).toBe(false)
    expect(en["settings.confinement.reason.unknown"]).toContain("does not know")
  })

  test("a backend-capable platform with no posture says UNREPORTED, not 'no sandbox'", () => {
    const state = confinementState(shell("linux"))
    expect(state.kind).toBe("unreported")
    expect(state.kind).not.toBe("confined")
  })

  test("a platform with no backend at all is answered WITHOUT the instance, and honestly", () => {
    for (const platform of ["win32", "darwin"]) {
      const state = confinementState(shell(platform))
      expect(state.kind).toBe("platform-unsupported")
      const posture = (state as Extract<ConfinementState, { jail: unknown }>).jail
      expect(posture).toEqual({ kind: "none", fs: false, net: false, reason: "platform-unsupported" })
      expect(posture.probeCommand).toBeUndefined()
      expect(posture.bash).toBeUndefined()
      const kernel = AgentJail.detectPosture(platform as NodeJS.Platform, () => {
        throw new Error("must not probe")
      })
      expect(posture.reason).toBe(kernel.reason)
      expect(posture.kind).toBe(kernel.backend.kind)
    }
  })

  test("a reported posture is passed through verbatim — the screen never re-decides", () => {
    const wire = AgentJail.postureWire(AgentJail.detectPosture("linux", () => ({ kind: "exited", status: 1 })))
    const state = confinementState(shell("linux", wire))
    expect(state.kind).toBe("backend-blocked")
    expect((state as Extract<ConfinementState, { jail: unknown }>).jail).toBe(wire)
    expect(wire.bash.unattended).toBe("raw")
    expect(wire.bash.untrusted).toBe("deny")
  })

  test("the copy states the loosening rather than implying a boundary", () => {
    const text = en["settings.confinement.reason.platform-unsupported"]
    expect(text).toContain("no operating-system sandbox")
    expect(text).toContain("{{platform}}")
    const meanwhile = en["settings.confinement.meanwhile"]
    expect(meanwhile).toContain("Analyze mode")
    expect(meanwhile).toContain("Admin")
    expect(meanwhile).toContain("instruction the model follows rather than a wall")
    expect(meanwhile).toContain("recipe")
  })
})
