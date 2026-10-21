import { describe, expect, test } from "bun:test"
import { AgentJail } from "./agent-jail"
import type { SessionType } from "./session/config-resolve"


const exited =
  (status: number): AgentJail.ProbeRunner =>
  () => ({ kind: "exited", status })
const unavailable =
  (detail?: string): AgentJail.ProbeRunner =>
  () => ({ kind: "unavailable", detail })
const never: AgentJail.ProbeRunner = () => {
  throw new Error("the probe runner must not be called on a platform with no backend")
}

describe("AgentJail posture", () => {
  test("linux + a sandbox that comes up = confined, and the verdict is detectBackend's own", () => {
    const posture = AgentJail.detectPosture("linux", exited(0))
    expect(posture.reason).toBe("confined")
    expect(posture.backend).toEqual(AgentJail.NAMESPACES)
    expect(posture.backend).toBe(AgentJail.detectBackend("linux", () => 0))
  })

  test("linux + bwrap NOT installed = backend-absent (the tool could not start)", () => {
    const posture = AgentJail.detectPosture("linux", unavailable("ENOENT"))
    expect(posture.reason).toBe("backend-absent")
    expect(posture.backend).toEqual(AgentJail.NO_BACKEND)
    expect(posture.probe?.observation).toEqual({ kind: "unavailable", detail: "ENOENT" })
  })

  test("linux + bwrap present but REFUSED = backend-blocked, with the exit status kept", () => {
    const posture = AgentJail.detectPosture("linux", exited(1))
    expect(posture.reason).toBe("backend-blocked")
    expect(posture.backend).toEqual(AgentJail.NO_BACKEND)
    expect(posture.probe?.observation).toEqual({ kind: "exited", status: 1 })
    expect(posture.reason).not.toBe(AgentJail.detectPosture("linux", unavailable()).reason)
  })

  test("the probe COMMAND is reported verbatim, so the claim is checkable by hand", () => {
    const posture = AgentJail.detectPosture("linux", exited(1))
    expect(posture.probe?.command).toBe(`bwrap ${AgentJail.PROBE_ARGS.join(" ")}`)
    expect(posture.probe?.command).toContain("--unshare-all")
  })

  test("no probe ATTEMPTED = platform-unsupported, and that is observed rather than assumed", () => {
    for (const platform of ["win32", "darwin"] as const) {
      const posture = AgentJail.detectPosture(platform, never)
      expect(posture.reason).toBe("platform-unsupported")
      expect(posture.probe).toBeUndefined()
      expect(posture.platform).toBe(platform)
    }
  })

  test("a PARTIAL backend is not confinement, and says so in its own words", () => {
    const partial: AgentJail.BackendInfo = { kind: "appcontainer", fs: true, net: false }
    expect(AgentJail.confinementReason(partial, undefined)).toBe("partial-backend")
    expect(AgentJail.confinementReason(AgentJail.NAMESPACES, undefined)).toBe("confined")
  })

  test("every kind detectBackend can return is a member of BACKEND_KINDS", () => {
    const produced = new Set<string>()
    for (const platform of ["win32", "darwin", "linux", "freebsd", "aix"] as NodeJS.Platform[])
      for (const run of [exited(0), exited(1), unavailable()])
        produced.add(AgentJail.detectPosture(platform, run).backend.kind)
    for (const kind of produced) expect(AgentJail.BACKEND_KINDS as readonly string[]).toContain(kind)
    expect(AgentJail.BACKEND_KINDS as readonly string[]).toContain(AgentJail.NO_BACKEND.kind)
    expect(AgentJail.BACKEND_KINDS as readonly string[]).toContain(AgentJail.NAMESPACES.kind)
  })

  test("bashPlan is decideBash's answer, not a restatement of it", () => {
    const partial: AgentJail.BackendInfo = { kind: "appcontainer", fs: true, net: false }
    for (const backend of [AgentJail.NO_BACKEND, AgentJail.NAMESPACES, partial]) {
      const plan = AgentJail.bashPlan(backend)
      expect(plan.attended).toBe(AgentJail.decideBash({ rootType: "interactive", backend }))
      expect(plan.unattended).toBe(AgentJail.decideBash({ rootType: "goal-oriented", backend }))
      expect(plan.unattendedSafeMode).toBe(AgentJail.decideBash({ rootType: "goal-oriented", backend, safeMode: true }))
      expect(plan.untrusted).toBe(AgentJail.decideBash({ rootType: "interactive", backend, hostileInput: true }))
    }
  })

  test("bashPlan on a backend-less host states the loosening OUT LOUD", () => {
    const plan = AgentJail.bashPlan(AgentJail.NO_BACKEND)
    expect(plan).toEqual({
      attended: "raw",
      unattended: "raw",
      unattendedSafeMode: "deny",
      untrusted: "deny",
    })
    expect(AgentJail.bashPlan(AgentJail.NAMESPACES)).toEqual({
      attended: "raw",
      unattended: "confined",
      unattendedSafeMode: "confined",
      untrusted: "confined",
    })
  })

  test("BASH_DECISIONS enumerates everything decideBash can return", () => {
    const partial: AgentJail.BackendInfo = { kind: "appcontainer", fs: true, net: false }
    const produced = new Set<string>()
    const roots: SessionType[] = ["interactive", "sub-agent", "goal-oriented"]
    for (const rootType of roots)
      for (const backend of [AgentJail.NO_BACKEND, AgentJail.NAMESPACES, partial])
        for (const hostileInput of [true, false, undefined])
          for (const safeMode of [true, false, undefined])
            produced.add(AgentJail.decideBash({ rootType, backend, hostileInput, safeMode }))
    for (const decision of produced) expect(AgentJail.BASH_DECISIONS as readonly string[]).toContain(decision)
    expect([...produced].sort()).toEqual([...AgentJail.BASH_DECISIONS].sort())
  })

  test("the plan's four rows cover every root type — none of them silently reads as another", () => {
    const roots: SessionType[] = ["interactive", "sub-agent"]
    for (const backend of [AgentJail.NO_BACKEND, AgentJail.NAMESPACES])
      for (const rootType of roots)
        expect(AgentJail.decideBash({ rootType, backend })).toBe(AgentJail.bashPlan(backend).attended)
    const unattendedRoots: SessionType[] = ["goal-oriented"]
    for (const backend of [AgentJail.NO_BACKEND, AgentJail.NAMESPACES])
      for (const rootType of unattendedRoots)
        expect(AgentJail.decideBash({ rootType, backend })).toBe(AgentJail.bashPlan(backend).unattended)
  })

  test("postureWire carries the evidence, and omits what was never measured", () => {
    const blocked = AgentJail.postureWire(AgentJail.detectPosture("linux", exited(1)))
    expect(blocked.reason).toBe("backend-blocked")
    expect(blocked.probeExit).toBe(1)
    expect("probeError" in blocked).toBe(false)
    expect(blocked.probeCommand).toContain("bwrap")
    expect(blocked.bash.unattended).toBe("raw")

    const absent = AgentJail.postureWire(AgentJail.detectPosture("linux", unavailable("ENOENT")))
    expect(absent.probeError).toBe("ENOENT")
    expect("probeExit" in absent).toBe(false)

    const unsupported = AgentJail.postureWire(AgentJail.detectPosture("win32", never))
    expect(unsupported.reason).toBe("platform-unsupported")
    expect("probeCommand" in unsupported).toBe(false)
    expect("probeExit" in unsupported).toBe(false)
    expect("probeError" in unsupported).toBe(false)
    expect(unsupported).toMatchObject({ kind: "none", fs: false, net: false })
  })

  test("posture() and probe() share ONE cache — one spawn per process, one answer", () => {
    AgentJail.resetProbeCache()
    const first = AgentJail.posture()
    expect(AgentJail.posture()).toBe(first)
    expect(AgentJail.probe()).toBe(first.backend)
    expect(AgentJail.probe()).toBe(AgentJail.posture().backend)
    AgentJail.resetProbeCache()
    expect(AgentJail.posture()).not.toBe(first)
  })

  test("posture() on THIS host is platform-honest and internally consistent", () => {
    AgentJail.resetProbeCache()
    const live = AgentJail.posture()
    expect(live.platform).toBe(process.platform)
    expect(AgentJail.confinementReason(live.backend, live.probe)).toBe(live.reason)
    if (process.platform !== "linux") {
      expect(live.reason).toBe("platform-unsupported")
      expect(live.probe).toBeUndefined()
      expect(live.backend).toEqual(AgentJail.NO_BACKEND)
    } else {
      expect(live.probe?.command).toContain("bwrap")
    }
  })
})
