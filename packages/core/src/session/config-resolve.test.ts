import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { Effect } from "effect"
import {
  attendedRoot,
  narrowRootType,
  ownerAgentOf,
  resolveConfig,
  agentOf,
  sessionConfigChain,
  resolveSessionConfig,
  rootAttendance,
  rootSessionType,
  SESSION_CONFIG_FIELDS,
  type EffectiveConfig,
  type RootType,
  type SessionConfig,
  type SessionLike,
  type SessionType,
} from "./config-resolve"
import { stripComments } from "../../test/lib/source-scan"

const DEFAULTS: EffectiveConfig = {
  type: "interactive",
  priority: 0,
  responder: "nova",
}

describe("resolveConfig — simple fields (undefined = inherit)", () => {
  test("empty chain -> defaults verbatim", () => expect(resolveConfig(DEFAULTS, [])).toEqual(DEFAULTS))

  test("a root layer overrides defined fields, inherits the rest", () => {
    const eff = resolveConfig(DEFAULTS, [{ model: { providerID: "dgx", id: "qwen" }, affective: true }])
    expect(eff.model).toEqual({ providerID: "dgx", id: "qwen" })
    expect(eff.affective).toBe(true)
    expect(eff.agent).toBeUndefined()
  })

  test("child inherits parent's override for its own undefined field", () => {
    const root: SessionConfig = { model: { providerID: "dgx", id: "qwen" }, agent: "build" }
    const child: SessionConfig = { agent: "review" }
    const eff = resolveConfig(DEFAULTS, [root, child])
    expect(eff.model).toEqual({ providerID: "dgx", id: "qwen" })
    expect(eff.agent).toBe("review")
  })

  test("three-level chain: nearest-defined wins", () => {
    const eff = resolveConfig(DEFAULTS, [{ agent: "a" }, { agent: "b" }, { responder: "operator" }])
    expect(eff.agent).toBe("b")
    expect(eff.responder).toBe("operator")
  })

  test("controlBinding inherits the nearest explicit display and otherwise stays absent", () => {
    expect(resolveConfig(DEFAULTS, []).controlBinding).toBeUndefined()
    expect(resolveConfig(DEFAULTS, [{ controlBinding: ":99" }, {}]).controlBinding).toBe(":99")
    expect(resolveConfig(DEFAULTS, [{ controlBinding: ":99" }, { controlBinding: ":100" }]).controlBinding).toBe(":100")
  })

  test("feature toggles (T1): tri-state — child inherits parent's stance, own stance wins, explicit false is real", () => {
    expect(resolveConfig(DEFAULTS, [{}]).quality).toBeUndefined()
    expect(resolveConfig(DEFAULTS, [{ quality: true }, {}]).quality).toBe(true)
    expect(resolveConfig(DEFAULTS, [{ quality: true }, { quality: false }]).quality).toBe(false)
    expect(resolveConfig(DEFAULTS, [{ affective: true }, { affective: false }]).affective).toBe(false)
  })

  test("feature toggles flow through the effectful walk (session rows carry them)", () => {
    const sessions: Record<string, SessionLike> = {
      root: { id: "root", quality: true, affective: true },
      child: { id: "child", parentID: "root", affective: false },
    }
    const resolved = Effect.runSync(resolveSessionConfig(DEFAULTS, "child", (id) => Effect.succeed(sessions[id])))
    expect(resolved.quality).toBe(true)
    expect(resolved.affective).toBe(false)
  })

  test("quality and context inherit officer settings when the session has no override", () => {
    expect(SESSION_CONFIG_FIELDS.quality.fallback).toEqual({ kind: "officer", block: "quality" })
    expect(SESSION_CONFIG_FIELDS.contextBudget.fallback).toEqual({ kind: "officer", block: "context" })
    expect(SESSION_CONFIG_FIELDS.controlBinding.fallback).toEqual({ kind: "instance", block: "computer" })
  })

  test("thinkingBudget is tri-state: absent inherits, explicit false wins, and it never defaults to false", () => {
    expect(resolveConfig(DEFAULTS, []).thinkingBudget).toBeUndefined()
    expect(resolveConfig(DEFAULTS, [{}, {}]).thinkingBudget).toBeUndefined()
    expect(resolveConfig(DEFAULTS, [{ thinkingBudget: false }]).thinkingBudget).toBe(false)
    expect(resolveConfig(DEFAULTS, [{ thinkingBudget: false }, {}]).thinkingBudget).toBe(false)
    expect(resolveConfig(DEFAULTS, [{ thinkingBudget: false }, { thinkingBudget: true }]).thinkingBudget).toBe(true)
  })

  test("thinkingBudget flows through the effectful walk off the session row", () => {
    const sessions: Record<string, SessionLike> = {
      root: { id: "root", thinkingBudget: false },
      child: { id: "child", parentID: "root" },
      loud: { id: "loud", parentID: "root", thinkingBudget: true },
    }
    const walk = (id: string) => Effect.runSync(resolveSessionConfig(DEFAULTS, id, (x) => Effect.succeed(sessions[x])))
    expect(walk("child").thinkingBudget).toBe(false)
    expect(walk("loud").thinkingBudget).toBe(true)
  })

  test("contextBudget is a sparse override: absent inherits and an explicit child stance wins", () => {
    expect(resolveConfig(DEFAULTS, []).contextBudget).toBeUndefined()
    expect(resolveConfig(DEFAULTS, [{ contextBudget: false }, {}]).contextBudget).toBe(false)
    expect(resolveConfig(DEFAULTS, [{ contextBudget: false }, { contextBudget: true }]).contextBudget).toBe(true)

    const sessions: Record<string, SessionLike> = {
      root: { id: "root", contextBudget: true },
      child: { id: "child", parentID: "root" },
      override: { id: "override", parentID: "root", contextBudget: false },
    }
    const walk = (id: string) => Effect.runSync(resolveSessionConfig(DEFAULTS, id, (x) => Effect.succeed(sessions[x])))
    expect(walk("child").contextBudget).toBe(true)
    expect(walk("override").contextBudget).toBe(false)
  })

  test("short Chat is sparse: absent inherits and an explicit child posture wins", () => {
    expect(resolveConfig(DEFAULTS, []).shortChat).toBeUndefined()
    expect(resolveConfig(DEFAULTS, [{ shortChat: true }, {}]).shortChat).toBe(true)
    expect(resolveConfig(DEFAULTS, [{ shortChat: true }, { shortChat: false }]).shortChat).toBe(false)
    const sessions: Record<string, SessionLike> = {
      root: { id: "root", shortChat: true },
      child: { id: "child", parentID: "root" },
      override: { id: "override", parentID: "root", shortChat: false },
    }
    const walk = (id: string) => Effect.runSync(resolveSessionConfig(DEFAULTS, id, (x) => Effect.succeed(sessions[x])))
    expect(walk("child").shortChat).toBe(true)
    expect(walk("override").shortChat).toBe(false)
  })

  test("B10 responder: defaults to nova, inherits down the chain, child can override", () => {
    expect(resolveConfig(DEFAULTS, []).responder).toBe("nova")
    expect(resolveConfig(DEFAULTS, [{ responder: "operator" }, {}]).responder).toBe("operator")
    expect(resolveConfig(DEFAULTS, [{ responder: "operator" }, { responder: "nova" }]).responder).toBe("nova")
  })
})

describe("resolveSessionConfig — the effectful parentID walk", () => {
  const runWalk = (sessionID: string, sessions: Record<string, SessionLike>) =>
    Effect.runSync(resolveSessionConfig(DEFAULTS, sessionID, (id: string) => Effect.succeed(sessions[id])))

  test("single root session resolves its own config", () =>
    expect(runWalk("root", { root: { id: "root", model: { providerID: "dgx", id: "qwen" } } }).model).toEqual({
      providerID: "dgx",
      id: "qwen",
    }))

  test("a child inherits the parent's model + overrides its agent", () => {
    const eff = runWalk("child", {
      root: { id: "root", model: { providerID: "dgx", id: "qwen" }, agent: "build" },
      child: { id: "child", parentID: "root", agent: "review" },
    })
    expect(eff.model).toEqual({ providerID: "dgx", id: "qwen" })
    expect(eff.agent).toBe("review")
  })

  test("three-level chain resolves the nearest-defined value", () =>
    expect(
      runWalk("gc", {
        root: { id: "root", agent: "a" },
        parent: { id: "parent", parentID: "root", agent: "b" },
        gc: { id: "gc", parentID: "parent" }, // inherits agent "b"
      }).agent,
    ).toBe("b"))

  test("a missing parent stops the walk gracefully", () =>
    expect(runWalk("child", { child: { id: "child", parentID: "ghost", agent: "x" } }).agent).toBe("x"))

  test("a cyclic parentID chain terminates (guarded, does not hang)", () =>
    expect(runWalk("a", { a: { id: "a", parentID: "b" }, b: { id: "b", parentID: "a" } }).responder).toBe("nova"))

})

describe("rootAttendance — the chain ROOT's thread type (Agent Jail P0b)", () => {
  const rootOf = (sid: string, sessions: Record<string, SessionLike>) =>
    Effect.runSync(rootAttendance(sid, (id) => Effect.succeed(sessions[id])))

  test("a bare root reports its own type; untyped root defaults to interactive", () => {
    expect(rootOf("r", { r: { id: "r", type: "goal-oriented" } })).toBe("goal-oriented")
    expect(rootOf("r", { r: { id: "r" } })).toBe("interactive")
  })

  test("a sub-agent under a goal root is UNATTENDED (root type wins, not the target's)", () =>
    expect(
      rootOf("child", {
        root: { id: "root", type: "goal-oriented" },
        child: { id: "child", parentID: "root", type: "sub-agent" },
      }),
    ).toBe("goal-oriented"))

  test("a sub-agent under an interactive root reports the interactive root", () =>
    expect(
      rootOf("child", {
        root: { id: "root", type: "interactive" },
        child: { id: "child", parentID: "root", type: "sub-agent" },
      }),
    ).toBe("interactive"))

  test("a session id that names NO row keeps the default — nothing was declared, so nothing faulted", () => {
    expect(rootOf("nope", {})).toBe("interactive")
  })

  test("a chain that dangles at a missing parent is UNKNOWN — the deepest KNOWN layer is not evidence about the root", () => {
    expect(rootOf("child", { child: { id: "child", parentID: "ghost", type: "sub-agent" } })).toBe("unknown")
    expect(rootOf("child", { child: { id: "child", parentID: "ghost", type: "goal-oriented" } })).toBe("unknown")
    expect(rootOf("child", { child: { id: "child", parentID: "ghost" } })).toBe("unknown")
  })

  test("a cyclic chain is UNKNOWN — a ring of unattended rows used to answer 'interactive'", () => {
    expect(rootOf("a", { a: { id: "a", parentID: "b" }, b: { id: "b", parentID: "a" } })).toBe("unknown")
    expect(
      rootOf("a", {
        a: { id: "a", parentID: "b", type: "goal-oriented" },
        b: { id: "b", parentID: "a", type: "goal-oriented" },
      }),
    ).toBe("unknown")
  })

  test("a typed store failure still PROPAGATES — it is a different fault and is not swallowed here", () => {
    expect(Effect.runSync(rootAttendance("x", () => Effect.fail("db unreadable" as const)).pipe(Effect.flip))).toBe(
      "db unreadable",
    )
  })
})

describe("the unreadable chain reaches the confinement DECISION, not just the report", () => {
  const decide = (sid: string, sessions: Record<string, SessionLike>) => {
    const root = Effect.runSync(rootAttendance(sid, (id) => Effect.succeed(sessions[id])))
    return { root, attended: attendedRoot(root) }
  }

  test("each unreadable chain is not attended", () => {
    for (const [label, sid, sessions] of [
      ["dangling parent", "child", { child: { id: "child", parentID: "ghost", type: "sub-agent" } }],
      ["dangling parent, untyped", "child", { child: { id: "child", parentID: "ghost" } }],
      ["cycle", "a", { a: { id: "a", parentID: "b" }, b: { id: "b", parentID: "a" } }],
      [
        "cycle of unattended rows",
        "a",
        {
          a: { id: "a", parentID: "b", type: "goal-oriented" },
          b: { id: "b", parentID: "a", type: "goal-oriented" },
        },
      ],
    ] as const) {
      const { root, attended } = decide(sid, sessions as Record<string, SessionLike>)
      expect(root, label).toBe("unknown")
      expect(attended, label).toBe(false)
    }
  })

  test("NEGATIVE CONTROL: a healthy attended chain is still attended", () => {
    const healthy = decide("child", {
      root: { id: "root", type: "interactive" },
      child: { id: "child", parentID: "root", type: "sub-agent" },
    })
    expect(healthy).toEqual({ root: "interactive", attended: true })
    expect(attendedRoot("interactive")).toBe(true)
    expect(attendedRoot("sub-agent")).toBe(true)
  })
})

describe("narrowRootType — the ONE collapse point for the root tri-state", () => {
  const KNOWN: SessionType[] = ["interactive", "sub-agent", "goal-oriented"]

  test("it is the identity on every readable answer — nothing else is reinterpreted", () => {
    for (const type of KNOWN) expect(narrowRootType(type)).toBe(type)
  })

  test("an unreadable chain narrows to an UNATTENDED type, so a SessionType-only consumer contains it", () => {
    const narrowed = narrowRootType("unknown")
    expect(KNOWN).toContain(narrowed)
    expect(attendedRoot(narrowed)).toBe(false)
  })

  test("attendedRoot and the narrowing can never disagree — there is no second collapse", () => {
    for (const value of [...KNOWN, "unknown"] as RootType[])
      expect(attendedRoot(value), value).toBe(attendedRoot(narrowRootType(value)))
  })

  test("the narrow adapter `rootSessionType` routes through it — every legacy call site fail-closes", () => {
    const via = (sid: string, sessions: Record<string, SessionLike>) =>
      Effect.runSync(rootSessionType(sid, (id) => Effect.succeed(sessions[id])))
    expect(attendedRoot(via("child", { child: { id: "child", parentID: "ghost", type: "sub-agent" } }))).toBe(false)
    expect(attendedRoot(via("a", { a: { id: "a", parentID: "b" }, b: { id: "b", parentID: "a" } }))).toBe(false)
    expect(via("r", { r: { id: "r", type: "interactive" } })).toBe("interactive")
    expect(attendedRoot(via("r", { r: { id: "r", type: "interactive" } }))).toBe(true)
    expect(attendedRoot(via("nope", {}))).toBe(true)
  })
})

describe("the root tri-state has ONE collapse point (shrink-only ledger)", () => {
  const SRC = path.resolve(import.meta.dir, "..")
  const SELF = path.resolve(import.meta.dir, "config-resolve.test.ts")


  const SHAPES: ReadonlyArray<{ readonly pattern: RegExp; readonly what: string }> = [
    { pattern: /\brootAttendance\s*\(/, what: "reads the three-valued root answer" },
    { pattern: /\bRootType\b/, what: "names the three-valued root type" },
    { pattern: /\bnarrowRootType\s*\(/, what: "collapses the three-valued root answer" },
  ]

  const shapesIn = (text: string) => SHAPES.filter((shape) => shape.pattern.test(text)).map((shape) => shape.what)

  const collect = (dir: string, out: Array<{ name: string; text: string }> = []) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "gen") continue
        collect(full, out)
      } else if (entry.isFile() && entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts")) {
        if (full === SELF || entry.name.endsWith(".test.ts")) continue
        out.push({
          name: path.relative(SRC, full).replaceAll("\\", "/"),
          text: stripComments(fs.readFileSync(full, "utf8")),
        })
      }
    }
    return out
  }
  const sources = collect(SRC)

  const LEDGER = new Map<string, string>([
    [
      "session/config-resolve.ts",
      "The walk that produces it, and the ONE collapse point: `narrowRootType` is the single place " +
        '`"unknown"` becomes anything else, `attendedRoot` is defined through it, and ' +
        "`rootSessionType` is the adapter that carries the contained answer to the `SessionType`-only " +
        "consumers (HostExec / AgentJail).",
    ],
  ])

  test("the sweep actually has the package to look at", () => {
    expect(sources.length).toBeGreaterThan(200)
    const names = new Set(sources.map((file) => file.name))
    for (const name of ["session/config-resolve.ts", "access.ts", "tool/bash.ts", "session/runner/llm.ts"])
      expect(names, `${name} is not in the sweep`).toContain(name)
  })

  test("no unledgered file holds the three-valued root answer", () => {
    const offenders = sources
      .filter((file) => !LEDGER.has(file.name))
      .flatMap((file) => {
        const found = shapesIn(file.text)
        return found.length === 0 ? [] : [`${file.name} → ${found.join(", ")}`]
      })
      .sort()
    expect(offenders).toEqual([])
  })

  test("the ledger can only SHRINK — an entry that no longer applies must be dropped", () => {
    const stale: string[] = []
    for (const name of LEDGER.keys()) {
      const file = sources.find((item) => item.name === name)
      if (file === undefined) stale.push(`${name} (no longer exists — drop the ledger entry)`)
      else if (shapesIn(file.text).length === 0) stale.push(`${name} (no longer holds it — drop the ledger entry)`)
    }
    expect(stale).toEqual([])
  })

  test("the guard bites, and stays silent on the correct shapes (negative control)", () => {
    expect(shapesIn(`const root = yield* rootAttendance(id, get)`)).toContain("reads the three-valued root answer")
    expect(shapesIn(`readonly rootType?: RootType`)).toContain("names the three-valued root type")
    expect(shapesIn(`HostExec.decide({ rootType: narrowRootType(root) })`)).toContain(
      "collapses the three-valued root answer",
    )
    expect(shapesIn(`const rootType = yield* rootSessionType(sessionID, get)`)).toEqual([])
    expect(shapesIn(`if (!AgentJail.attendedRoot(rootType)) steer(nudge)`)).toEqual([])
    expect(shapesIn(`readonly rootType?: SessionType`)).toEqual([])
    expect(shapesIn(stripComments(`// rootAttendance() returns RootType\nconst x = 1`))).toEqual([])
  })
})

describe("resolveConfig — thread type + priority (K1)", () => {
  test("defaults: interactive at priority 0", () => {
    const resolved = resolveConfig(DEFAULTS, [])
    expect(resolved.type).toBe("interactive")
    expect(resolved.priority).toBe(0)
  })

  test("a session's own type/priority override the defaults", () => {
    const resolved = resolveConfig(DEFAULTS, [{ type: "goal-oriented", priority: 5 }])
    expect(resolved.type).toBe("goal-oriented")
    expect(resolved.priority).toBe(5)
  })

  test("a child inherits the parent's type/priority when it defines none", () => {
    const resolved = resolveConfig(DEFAULTS, [{ type: "goal-oriented", priority: 3 }, {}])
    expect(resolved.type).toBe("goal-oriented")
    expect(resolved.priority).toBe(3)
  })

  test("a child's own type/priority win over the parent's", () => {
    const resolved = resolveConfig(DEFAULTS, [
      { type: "goal-oriented", priority: 3 },
      { type: "sub-agent", priority: 1 },
    ])
    expect(resolved.type).toBe("sub-agent")
    expect(resolved.priority).toBe(1)
  })

  test("priority 0 on a child is a real override, not inherit", () => {
    const resolved = resolveConfig(DEFAULTS, [{ priority: 9 }, { priority: 0 }])
    expect(resolved.priority).toBe(0)
  })

  test("type/priority flow through the effectful walk", () => {
    const sessions: Record<string, SessionLike> = {
      root: { id: "root", type: "goal-oriented", priority: 7 },
      child: { id: "child", parentID: "root" },
    }
    const resolved = Effect.runSync(resolveSessionConfig(DEFAULTS, "child", (id) => Effect.succeed(sessions[id])))
    expect(resolved).toMatchObject({ type: "goal-oriented", priority: 7 })
  })
})

describe("agentOf — the agent in force, not the one on the row", () => {
  const agentFor = (sessions: Record<string, SessionLike>, id: string) =>
    agentOf(Effect.runSync(sessionConfigChain(id, (each) => Effect.succeed(sessions[each]))))

  test("🔴 a child that declares no agent inherits its parent's", () => {
    const sessions: Record<string, SessionLike> = {
      officer: { id: "officer", agent: "marshal" },
      worker: { id: "worker", parentID: "officer" },
    }
    expect(agentFor(sessions, "worker")).toBe("marshal")
  })

  test("a child's OWN agent still wins", () => {
    const sessions: Record<string, SessionLike> = {
      officer: { id: "officer", agent: "marshal" },
      worker: { id: "worker", parentID: "officer", agent: "plan" },
    }
    expect(agentFor(sessions, "worker")).toBe("plan")
  })

  test("it inherits through MORE than one hop — a sub-agent's sub-agent", () => {
    const sessions: Record<string, SessionLike> = {
      officer: { id: "officer", agent: "marshal" },
      worker: { id: "worker", parentID: "officer" },
      helper: { id: "helper", parentID: "worker" },
    }
    expect(agentFor(sessions, "helper")).toBe("marshal")
  })

  test("no agent anywhere in the chain is undefined, never a guess", () => {
    const sessions: Record<string, SessionLike> = {
      root: { id: "root" },
      child: { id: "child", parentID: "root" },
    }
    expect(agentFor(sessions, "child")).toBeUndefined()
  })

  test("an empty or blank agent is treated as ABSENT, so inheritance continues", () => {
    const sessions: Record<string, SessionLike> = {
      officer: { id: "officer", agent: "marshal" },
      worker: { id: "worker", parentID: "officer", agent: "   " },
    }
    expect(agentFor(sessions, "worker")).toBe("marshal")
  })
})

describe("ownerAgentOf — workers proxy their officer's durable components", () => {
  test("a specialist worker still owns no private RAG cabinet", () => {
    const chain: SessionConfig[] = [{ agent: "daedalus" }, { agent: "code-reviewer" }]
    expect(ownerAgentOf(chain)).toBe("daedalus")
    expect(agentOf(chain)).toBe("code-reviewer")
  })

  test("nested and resumed workers retain the root officer owner", () => {
    const chain: SessionConfig[] = [{ agent: "daedalus" }, {}, { agent: "investigator" }, {}]
    expect(ownerAgentOf(chain)).toBe("daedalus")
  })
})