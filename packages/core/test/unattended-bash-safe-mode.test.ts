import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { AgentJail } from "@novaclaw/core/agent-jail"
import { HostExec } from "@novaclaw/core/host-exec"
import {
  EFFECTIVE_CONFIG_DEFAULTS,
  MODE_RULES,
  SESSION_CONFIG_FIELDS,
  resolveConfig,
} from "@novaclaw/core/session/config-resolve"


const NONE = AgentJail.NO_BACKEND
const FULL: AgentJail.BackendInfo = { kind: "namespaces", fs: true, net: true }
const UNATTENDED = ["goal-oriented"] as const
const ATTENDED = ["interactive", "sub-agent"] as const

const coreSrc = path.resolve(fileURLToPath(new URL(".", import.meta.url)), "..", "src")
const source = (relative: string) => readFileSync(path.join(coreSrc, relative), "utf8")

const expectSource = (file: string, what: string, present: boolean) => expect(present, `${file}: ${what}`).toBe(true)
const has = (text: string, needle: string | RegExp) =>
  typeof needle === "string" ? text.includes(needle) : needle.test(text)

const planFor = (input: {
  rootType: (typeof UNATTENDED)[number] | (typeof ATTENDED)[number]
  backend: AgentJail.BackendInfo
  safeMode?: boolean
}) =>
  HostExec.plan({
    shape: { kind: "shell-command", shell: "/bin/bash", command: "echo hi" },
    cwd: "/w",
    worktree: "/w",
    consent: "none",
    processEnv: { PATH: "/usr/bin" },
    platform: "linux",
    ...input,
  })

describe("① unattended bash is ALLOWED by default (owner 2026-07-30)", () => {
  test("the DEFAULT config is the one this claim is about — `bypass`, whose overlay allows bash", () => {
    expect(EFFECTIVE_CONFIG_DEFAULTS.permissionMode).toBe("bypass")
    expect(MODE_RULES.bypass).toContainEqual({ action: "bash", resource: "*", effect: "allow" })
  })

  test("an unattended chain on a host with NO sandbox backend now RUNS its command", () => {
    for (const rootType of UNATTENDED) {
      const decision = HostExec.decide({ rootType, backend: NONE })
      expect(decision, `${rootType} on a backend-less host must not be refused`).toBe("raw")
      const plan = planFor({ rootType, backend: NONE })
      expect(plan.via, `${rootType} produced no runnable plan`).not.toBe("none")
      expect(plan.decision).toBe("raw")
    }
  })

  test("the Linux beachhead is UNTOUCHED — a real backend still confines, safe mode or not", () => {
    for (const rootType of UNATTENDED)
      for (const safeMode of [undefined, false, true]) {
        expect(HostExec.decide({ rootType, backend: FULL, safeMode })).toBe("confined")
        const plan = planFor({ rootType, backend: FULL, safeMode })
        expect(plan.via).toBe("exec")
        if (plan.via === "exec") expect(plan.file).toBe("bwrap")
      }
  })

  test("attended chains are unchanged in every position", () => {
    for (const rootType of ATTENDED)
      for (const safeMode of [undefined, false, true]) {
        expect(HostExec.decide({ rootType, backend: NONE, safeMode })).toBe("raw")
        expect(HostExec.decide({ rootType, backend: FULL, safeMode })).toBe("raw")
      }
  })
})

describe("② safe mode restores the refusal, and the refusal NAMES ITSELF (ruling 2)", () => {
  test("unattended + safe mode + no backend ⇒ refused, with no process planned", () => {
    for (const rootType of UNATTENDED) {
      expect(HostExec.decide({ rootType, backend: NONE, safeMode: true })).toBe("deny")
      const plan = planFor({ rootType, backend: NONE, safeMode: true })
      expect(plan.via).toBe("none")
      if (plan.via === "none") {
        expect(plan.message).toContain("Safe mode is ON")
        expect(plan.message).toContain("Tuning")
        expect(plan.message).not.toContain("no sandbox backend yet")
      }
    }
  })

  test("the switch is INERT in every position it is not about", () => {
    for (const rootType of [...ATTENDED, ...UNATTENDED])
      for (const backend of [NONE, FULL])
        expect(HostExec.decide({ rootType, backend, safeMode: false })).toBe(HostExec.decide({ rootType, backend }))
  })

  test("safe mode never buys an untrusted messenger turn the host", () => {
    for (const hostileInput of [true, "unknown"] as const)
      for (const safeMode of [undefined, false, true]) {
        expect(HostExec.decide({ rootType: "interactive", backend: NONE, hostileInput, safeMode })).toBe("deny")
        expect(HostExec.decide({ rootType: "goal-oriented", backend: NONE, hostileInput, safeMode })).toBe("deny")
        expect(HostExec.decide({ rootType: "interactive", backend: FULL, hostileInput, safeMode })).toBe("confined")
      }
  })

  test("safeMode is a tri-state SessionConfig field with sparse-override inheritance", () => {
    const D = EFFECTIVE_CONFIG_DEFAULTS
    expect(resolveConfig(D, [{}, {}]).safeMode).toBeUndefined()
    expect(resolveConfig(D, [{ safeMode: true }, {}]).safeMode).toBe(true)
    expect(resolveConfig(D, [{ safeMode: true }, { safeMode: false }]).safeMode).toBe(false)
    expect(resolveConfig(D, [{ safeMode: false }, { safeMode: true }]).safeMode).toBe(true)
    expect(SESSION_CONFIG_FIELDS.safeMode.column).toBe("safe_mode")
  })
})


describe("④ the WIRING — the half that compiles green when it goes missing", () => {

  test("tool/bash.ts resolves safe mode and hands it to the ONE gate", () => {
    const text = source("tool/bash.ts")
    expectSource(
      "tool/bash.ts",
      "no longer resolves the session config for safeMode",
      has(text, "resolvedConfig.safeMode"),
    )
    expectSource(
      "tool/bash.ts",
      "the jail decision no longer receives safeMode",
      has(text, /HostExec\.decide\(\{[^}]*safeMode[^}]*\}\)/),
    )
    expectSource(
      "tool/bash.ts",
      "the deny text no longer receives safeMode — it would blame the platform for the user's own switch",
      has(text, /HostExec\.denyMessage\(rootType, hostileInput, safeMode\)/),
    )
    expectSource("tool/bash.ts", "the spawn plan no longer receives safeMode", has(text, /^\s*safeMode,$/m))
  })

  test("tool/bash.ts keeps the operator's credentials off the newly-raw unattended path", () => {
    const text = source("tool/bash.ts")
    expectSource(
      "tool/bash.ts",
      "the consent predicate is no longer read off the gate's decision",
      has(text, 'const humanCouldAnswer = jailDecision === "raw" && attendedRoot(rootType)'),
    )
    expectSource(
      "tool/bash.ts",
      "consent is no longer keyed on whether a human could answer",
      has(text, 'consent: humanCouldAnswer ? "per-command" : "none"'),
    )
    expectSource(
      "tool/bash.ts",
      "the peer-token gate went back to keying on the jail decision (it now admits unattended raw)",
      !has(text, 'if (jailDecision !== "confined") {'),
    )
  })

  test("the Strict runner carries safeMode, or `bash` and Strict would disagree", () => {
    const strictDrain = source("session/runner/strict-drain.ts")
    expectSource(
      "session/runner/strict-drain.ts",
      "the Strict host no longer carries safeMode — the switch would govern bash and not Strict",
      has(strictDrain, "safeMode: resolved.safeMode"),
    )
    expectSource(
      "session/runner/strict.ts",
      "commandPlan drops safeMode on the floor before it reaches the gate",
      has(source("session/runner/strict.ts"), "safeMode: input.host?.safeMode"),
    )
  })
})
