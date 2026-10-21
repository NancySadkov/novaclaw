import { describe, expect, test } from "bun:test"
import { ComputerLoop as LOOP } from "./loop"
import { ComputerEvidence as CE } from "./evidence"
import { ComputerActions } from "./actions"
import { ComputerProposal } from "./proposal"
import type { ComputerPrompt } from "./prompt"



const CP9 = { id: "cp9", question: "Is a dialog headed 'Choose a new spell to research' visible?" }

const spec = (over: Partial<LOOP.TaskSpec> = {}): LOOP.TaskSpec => ({
  goal: "Start a new game of Master of Magic and end turn one.",
  checkpoints: [CP9],
  budget: { maxSteps: 8, maxPromptTokens: 500_000 },
  space: "normalized-1000",
  viewport: { width: 1280, height: 800 },
  actionOptions: { display: ":99", screenshotPath: "/tmp/novaclaw-cu.png" },
  ...over,
})

const image = (tag: string): ComputerPrompt.Image => ({ mime: "image/png", data: `BASE64_${tag}` })

const captured = (tag: string): LOOP.Event => ({
  kind: "captured",
  capture: CE.captured(`digest-${tag}`),
  image: image(tag),
})

const captureFailed = (reason: string): LOOP.Event => ({ kind: "captured", capture: CE.captureFailed(reason) })

const propose = (over: Record<string, unknown> = {}): LOOP.Event => ({
  kind: "planner-replied",
  text: JSON.stringify({
    observation: "the main menu",
    action: { kind: "click", button: "left", target: "target-464-684" },
    expect: "The Game Options dialog is showing.",
    ...over,
  }),
})

const proposeAt = (x: number, y: number): LOOP.Event =>
  propose({ action: { kind: "click", button: "left", target: `target-${x}-${y}` } })

const adjudged = (reply: Record<string, unknown>, promptTokens?: number): LOOP.Event => ({
  kind: "adjudicated",
  text: JSON.stringify({ observed: "a screen", ...reply }),
  ...(promptTokens === undefined ? {} : { promptTokens }),
})

const ok = CE.captured

const quiet = (): CE.Input => ({
  kind: "click",
  watchIdlePair: [ok("84624392"), ok("84624392")],
  watchAfter: ok("84624392"),
  frameIdlePair: [ok("a34d5244"), ok("a34d5244")],
  frameAfter: ok("dc5020c7"),
})

const moved = (): CE.Input => ({ ...quiet(), watchAfter: ok("region-after") })

const acted = (evidence: CE.Input, tag = "after"): LOOP.Event => ({ kind: "acted", evidence, image: image(tag) })

interface Run {
  readonly commands: ReadonlyArray<LOOP.Command>
  readonly state: LOOP.State
  readonly last: LOOP.Command
  readonly outcome?: LOOP.Outcome
}

const drive = (task: LOOP.TaskSpec, events: ReadonlyArray<LOOP.Event>): Run => {
  let transition = LOOP.start(task)
  const commands: LOOP.Command[] = [transition.command]
  const answerPreaction = () => {
    if (transition.command.kind === "capture" && transition.command.purpose === "preaction") {
      transition = LOOP.next(transition.state, captured(`preaction-${transition.state.step}`))
      commands.push(transition.command)
    }
    if (transition.command.kind === "ask-preaction-critic") {
      transition = LOOP.next(transition.state, {
        kind: "preaction-critiqued",
        text: JSON.stringify({ approve: true, reason: "the point is centred on the visible target" }),
      })
      commands.push(transition.command)
    }
  }
  const answerGrounder = () => {
    while (transition.command.kind === "ask-grounder") {
      const match = transition.command.prompt.user.match(/target-(\d+)-(\d+)/)
      const text = match === null ? "{}" : JSON.stringify({ x: Number(match[1]), y: Number(match[2]) })
      transition = LOOP.next(transition.state, { kind: "grounder-replied", text })
      commands.push(transition.command)
    }
    answerPreaction()
  }
  for (const event of events) {
    if (transition.command.kind === "finish") break
    transition = LOOP.next(transition.state, event)
    commands.push(transition.command)
    answerGrounder()
  }
  answerGrounder()
  return { commands, state: transition.state, last: transition.command, outcome: transition.state.outcome }
}

const CALIBRATE: ReadonlyArray<LOOP.Event> = [captured("start"), adjudged({ checkpoint: "no" })]

const step = (
  proposal: LOOP.Event,
  evidence: CE.Input,
  verdict: Record<string, unknown>,
  tag: string,
  confirm?: Record<string, unknown>,
  lookahead?: Record<string, unknown>,
): ReadonlyArray<LOOP.Event> => [
  captured(tag),
  proposal,
  acted(evidence, `${tag}-after`),
  adjudged(verdict),
  ...(verdict.checkpoint === "yes"
    ? [adjudged(confirm ?? { checkpoint: "yes" })]
    : lookahead === undefined
      ? []
      : [adjudged(lookahead), ...(lookahead.checkpoint === "yes" ? [adjudged(confirm ?? { checkpoint: "yes" })] : [])]),
]

const commandKinds = (run: Run) => run.commands.map((c) => c.kind)


describe("a clean 3-step run reaches Done — and only through the harness's own adjudication", () => {
  const run = drive(spec(), [
    ...CALIBRATE,
    ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "no" }, "s1"),
    ...step(proposeAt(500, 600), moved(), { predicted: "yes", checkpoint: "no" }, "s2"),
    ...step(proposeAt(300, 400), moved(), { predicted: "yes", checkpoint: "yes" }, "s3"),
  ])

  test("it finishes Done with the terminal checkpoint satisfied", () => {
    expect(run.outcome).toEqual({
      kind: "done",
      detail: expect.stringContaining("cp9") as unknown as string,
      checkpointsSatisfied: 1,
    })
    expect(run.state.step).toBe(3)
  })

  test("the model never claimed anything — `Done` came from an adjudicated frame", () => {
    expect(run.state.ledger.map((e) => e.verdict)).toEqual([
      "attributed/pred:yes",
      "attributed/pred:yes",
      "attributed/pred:yes",
    ])
    expect(run.outcome?.kind === "done" && run.outcome.detail).toContain("harness-captured frame")
  })

  test("the command sequence includes a fresh grounded critique before every pointer action", () => {
    expect(commandKinds(run)).toEqual([
      "capture",
      "ask-adjudicator",
      "capture",
      "ask-planner",
      "ask-grounder",
      "ask-grounder",
      "ask-grounder",
      "capture",
      "ask-preaction-critic",
      "act",
      "ask-adjudicator",
      "capture",
      "ask-planner",
      "ask-grounder",
      "ask-grounder",
      "ask-grounder",
      "capture",
      "ask-preaction-critic",
      "act",
      "ask-adjudicator",
      "capture",
      "ask-planner",
      "ask-grounder",
      "ask-grounder",
      "ask-grounder",
      "capture",
      "ask-preaction-critic",
      "act",
      "ask-adjudicator",
      "ask-adjudicator",
      "finish",
    ])
  })

  test("the ledger is one line per step and the planner sees only the newest frame", () => {
    expect(run.state.ledger).toHaveLength(3)
    expect(run.state.image).toEqual(image("s3-after"))
    const planners = run.commands.filter((c) => c.kind === "ask-planner")
    expect(planners).toHaveLength(3)
    for (const command of planners) {
      if (command.kind !== "ask-planner") continue
      expect(command.prompt.image).toBeDefined()
      expect(`${command.prompt.system}${command.prompt.user}`).not.toContain("BASE64")
    }
  })

  test("the act command carries exactly what `ComputerActions.build` produced", () => {
    const act = run.commands.find((c) => c.kind === "act")
    if (act?.kind !== "act") throw new Error("expected an act command")
    const built = ComputerActions.build(
      { kind: "click", button: "left", point: { x: 594, y: 547 } },
      spec().actionOptions,
    )
    if (!built.ok) throw new Error("fixture does not build")
    expect(act.execution).toEqual({ kind: "argv", argv: built.argv, env: { DISPLAY: ":99" } })
    expect(act.action).toEqual({ kind: "click", button: "left", point: { x: 594, y: 547 } })
    expect(act.watch).toEqual({ x: 553, y: 522, width: 82, height: 51 })
  })
})

describe("the measured split grounding contract is the only pointer path", () => {
  const reachBlindGrounder = () => {
    let transition = LOOP.start(spec())
    transition = LOOP.next(transition.state, captured("start"))
    transition = LOOP.next(transition.state, adjudged({ checkpoint: "no" }))
    transition = LOOP.next(transition.state, captured("s1"))
    transition = LOOP.next(transition.state, proposeAt(500, 500))
    expect(transition.command.kind).toBe("ask-grounder")
    return transition
  }

  test("the wired grounder sees one label and image, never the goal, ledger, or prediction", () => {
    const run = drive(spec(), [...CALIBRATE, captured("s1"), proposeAt(464, 684)])
    const command = run.commands.find((item) => item.kind === "ask-grounder")
    if (command?.kind !== "ask-grounder") throw new Error("expected the blind grounding call")
    const rendered = `${command.prompt.system}\n${command.prompt.user}`
    expect(rendered).toContain("target-464-684")
    expect(command.prompt.image).toEqual(image("s1"))
    expect(rendered).not.toContain(spec().goal)
    expect(rendered).not.toContain("STEP LOG")
    expect(rendered).not.toContain("Game Options dialog")
  })

  test("a positional description is stopped before the grounder sees it", () => {
    const run = drive(spec(), [
      ...CALIBRATE,
      captured("s1"),
      propose({ action: { kind: "click", button: "left", target: "button at the bottom right" } }),
    ])
    expect(commandKinds(run)).not.toContain("ask-grounder")
    expect(run.last.kind).toBe("ask-planner")
    if (run.last.kind === "ask-planner") expect(run.last.prompt.user).toContain("visible label and nothing else")
  })

  test("the derived watch contains edge points without clipping outside the viewport", () => {
    expect(LOOP.watchAround({ x: 0, y: 0 }, { width: 1280, height: 800 })).toEqual({
      x: 0,
      y: 0,
      width: 82,
      height: 51,
    })
    expect(LOOP.watchAround({ x: 1279, y: 799 }, { width: 1280, height: 800 })).toEqual({
      x: 1198,
      y: 749,
      width: 82,
      height: 51,
    })
  })

  test("an edge point is described at its true crop-local position, never falsely as the centre", () => {
    const run = drive(spec(), [...CALIBRATE, captured("edge"), proposeAt(0, 0)])
    const critic = run.commands.find((command) => command.kind === "ask-preaction-critic")
    if (critic?.kind !== "ask-preaction-critic") throw new Error("expected the pre-action critic")
    expect(critic.prompt.user).toContain("POINT IN THIS 82x51 CROP: x=0, y=0")
    expect(critic.prompt.user).not.toContain("exact centre")
  })

  test("C2 draws three blind samples of the identical frame and label, then executes their spatial majority", () => {
    let transition = reachBlindGrounder()
    if (transition.command.kind !== "ask-grounder") throw new Error("expected the first grounding sample")
    const prompts = [transition.command.prompt]

    transition = LOOP.next(transition.state, { kind: "grounder-replied", text: '{"x":500,"y":500}' })
    if (transition.command.kind !== "ask-grounder") throw new Error("expected the second grounding sample")
    prompts.push(transition.command.prompt)
    transition = LOOP.next(transition.state, { kind: "grounder-replied", text: '{"x":506,"y":504}' })
    if (transition.command.kind !== "ask-grounder") throw new Error("expected the third grounding sample")
    prompts.push(transition.command.prompt)
    transition = LOOP.next(transition.state, { kind: "grounder-replied", text: '{"x":900,"y":900}' })

    expect(prompts[1]).toEqual(prompts[0])
    expect(prompts[2]).toEqual(prompts[0])
    expect(transition.command).toMatchObject({ kind: "capture", purpose: "preaction" })
    transition = LOOP.next(transition.state, captured("preaction-majority"))
    expect(transition.command.kind).toBe("ask-preaction-critic")
    transition = LOOP.next(transition.state, {
      kind: "preaction-critiqued",
      text: '{"approve":true,"reason":"the point is centred on the target"}',
    })
    expect(transition.command.kind).toBe("act")
    if (transition.command.kind !== "act") return
    expect(transition.command.action).toEqual({ kind: "click", button: "left", point: { x: 640, y: 400 } })
  })

  test("C2 abstains when three valid samples have no spatial majority", () => {
    let transition = reachBlindGrounder()
    for (const point of [
      { x: 100, y: 100 },
      { x: 500, y: 500 },
      { x: 900, y: 900 },
    ]) {
      transition = LOOP.next(transition.state, { kind: "grounder-replied", text: JSON.stringify(point) })
    }
    expect(transition.command.kind).toBe("ask-planner")
    if (transition.command.kind !== "ask-planner") return
    expect(transition.command.prompt.user).toContain("did not reach spatial consensus")
    expect(transition.command.prompt.user).toContain("Choose a different visible label or abstain")
  })
})


describe("🔴 G13 — two no-visible-effects on DIFFERENT targets stops the run", () => {
  const autolock = drive(spec(), [
    ...CALIBRATE,
    ...step(proposeAt(464, 684), quiet(), { predicted: "no", checkpoint: "no" }, "s1"),
    ...step(proposeAt(300, 200), quiet(), { predicted: "no", checkpoint: "no" }, "s2"),
    ...step(proposeAt(100, 100), moved(), { predicted: "yes", checkpoint: "no" }, "s3"),
  ])

  test("the run stops at step 2 and names the SIGNATURE, not a cause", () => {
    expect(autolock.outcome?.kind).toBe("blocked")
    if (autolock.outcome?.kind !== "blocked") return
    expect(autolock.outcome.reason).toBe("repeated-no-visible-effect")
    expect(autolock.state.step).toBe(2)
  })

  test("the detail is a DIFFERENTIAL — both causes present, neither asserted as the answer", () => {
    if (autolock.outcome?.kind !== "blocked") return expect.unreachable()
    const detail = autolock.outcome.detail
    expect(detail).toContain("autolock")
    expect(detail).toContain("already-selected")
    expect(detail).toContain("outside the watch region")
    expect(detail).toContain("two causes and does not distinguish them")
    expect(detail).toContain("Do not adjust coordinates")
  })

  test("with NO attributed step the detail points at (a); with one it points at (b)", () => {
    if (autolock.outcome?.kind !== "blocked") return expect.unreachable()
    expect(autolock.state.attributedSteps).toBe(0)
    expect(autolock.outcome.detail).toContain("(a) is the first thing to check")

    const afterAttribution = drive(spec(), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "no" }, "s1"),
      ...step(proposeAt(300, 200), quiet(), { predicted: "no", checkpoint: "no" }, "s2"),
      ...step(proposeAt(100, 100), quiet(), { predicted: "no", checkpoint: "no" }, "s3"),
    ])
    expect(afterAttribution.outcome?.kind).toBe("blocked")
    if (afterAttribution.outcome?.kind !== "blocked") return
    expect(afterAttribution.outcome.reason).toBe("repeated-no-visible-effect")
    expect(afterAttribution.state.attributedSteps).toBe(1)
    expect(afterAttribution.outcome.detail).toContain("1 earlier step(s) in this run measured `attributed`")
    expect(afterAttribution.outcome.detail).toContain("Weigh (b) first")
    expect(afterAttribution.outcome.detail).toContain("not excluded")
  })

  test("it does NOT spend the whole budget discovering it", () => {
    expect(autolock.state.step).toBeLessThan(spec().budget.maxSteps)
    expect(autolock.commands.filter((c) => c.kind === "act")).toHaveLength(2)
  })

  test("the negative control: the same two steps with the second one attributed keeps going", () => {
    const healthy = drive(spec(), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), quiet(), { predicted: "no", checkpoint: "no" }, "s1"),
      ...step(proposeAt(300, 200), moved(), { predicted: "yes", checkpoint: "no" }, "s2"),
    ])
    expect(healthy.outcome).toBeUndefined()
    expect(healthy.state.ledger.map((e) => e.verdict)).toEqual(["no-visible-effect/pred:no", "attributed/pred:yes"])
  })

  test("a single no-visible-effect is not autolock — one is a finding, two is a diagnosis", () => {
    const once = drive(spec(), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), quiet(), { predicted: "no", checkpoint: "no" }, "s1"),
    ])
    expect(once.outcome).toBeUndefined()
    expect(once.last.kind).toBe("capture")
  })
})


describe("🔴 G7 — the budget is TWO hard counters and either one ends the run", () => {
  test("maxSteps: the step after the last affordable one is `Blocked(budget)`", () => {
    const run = drive(spec({ budget: { maxSteps: 2, maxPromptTokens: 500_000 } }), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { checkpoint: "no" }, "s1"),
      ...step(proposeAt(300, 200), moved(), { checkpoint: "no" }, "s2"),
      ...step(proposeAt(100, 100), moved(), { checkpoint: "no" }, "s3"),
    ])
    expect(run.outcome?.kind).toBe("blocked")
    if (run.outcome?.kind !== "blocked") return
    expect(run.outcome.reason).toBe("budget")
    expect(run.outcome.detail).toContain("step budget")
    expect(run.state.step).toBe(2)
    expect(run.state.ledger).toHaveLength(2)
  })

  test("maxPromptTokens: the counter is spent from the wire's own usage and blocks mid-step", () => {
    const run = drive(spec({ budget: { maxSteps: 50, maxPromptTokens: 5_000 } }), [
      ...CALIBRATE,
      captured("s1"),
      { kind: "planner-replied", text: (propose() as { text: string }).text, promptTokens: 9_000 },
      acted(moved(), "s1-after"),
    ])
    expect(run.outcome?.kind).toBe("blocked")
    if (run.outcome?.kind !== "blocked") return
    expect(run.outcome.reason).toBe("budget")
    expect(run.outcome.detail).toContain("prompt-token budget")
    expect(run.commands.filter((c) => c.kind === "ask-adjudicator")).toHaveLength(1)
  })

  test("the negative control: the identical script under a real budget runs on", () => {
    const run = drive(spec({ budget: { maxSteps: 50, maxPromptTokens: 500_000 } }), [
      ...CALIBRATE,
      captured("s1"),
      { kind: "planner-replied", text: (propose() as { text: string }).text, promptTokens: 9_000 },
      acted(moved(), "s1-after"),
    ])
    expect(run.outcome).toBeUndefined()
    expect(run.last.kind).toBe("ask-adjudicator")
  })

  test("with no reported usage the estimate is spent instead, so the counter is never free", () => {
    const run = drive(spec(), [...CALIBRATE, captured("s1"), propose()])
    expect(run.state.promptTokens).toBeGreaterThan(1_000)
  })
})


describe("abstaining twice is `Blocked(cannot-see)` — and abstaining once is a legal answer", () => {
  const abstain: LOOP.Event = {
    kind: "planner-replied",
    text: JSON.stringify({ abstain: true, reason: "I cannot see the New Game button on this screen." }),
  }

  test("two in a row stop the run", () => {
    const run = drive(spec(), [...CALIBRATE, captured("s1"), abstain, captured("s2"), abstain])
    expect(run.outcome?.kind).toBe("blocked")
    if (run.outcome?.kind !== "blocked") return
    expect(run.outcome.reason).toBe("cannot-see")
    expect(run.state.ledger.map((e) => e.verdict)).toEqual(["abstained", "abstained"])
  })

  test("🔴 CONSECUTIVE, not cumulative: an action between them resets the counter (G12)", () => {
    const run = drive(spec(), [
      ...CALIBRATE,
      captured("s1"),
      abstain,
      ...step(proposeAt(464, 684), moved(), { checkpoint: "no" }, "s2"),
      captured("s3"),
      abstain,
    ])
    expect(run.outcome).toBeUndefined()
    expect(run.state.ledger).toHaveLength(3)
  })

  test("an abstention never becomes an `act` command — nothing is executed", () => {
    const run = drive(spec(), [...CALIBRATE, captured("s1"), abstain])
    expect(commandKinds(run)).not.toContain("act")
  })
})


describe("🔴 G1 — `claim_done` with no satisfied checkpoint is NOT Done", () => {
  const claim: LOOP.Event = {
    kind: "planner-replied",
    text: JSON.stringify({ claim_done: true, evidence: "The turn counter has advanced and the map is showing." }),
  }

  test("the model declares victory and the adjudicator says no — the run is not Done", () => {
    const run = drive(spec(), [...CALIBRATE, captured("s1"), claim, adjudged({ checkpoint: "no" })])
    expect(run.outcome).toBeUndefined()
    expect(run.state.checkpointIndex).toBe(0)
    expect(run.state.ledger.map((e) => e.verdict)).toEqual(["claim REJECTED"])
    expect(run.last.kind).toBe("capture")
  })

  test("🔴 the negative control: the SAME claim with an affirmative adjudication IS Done", () => {
    const run = drive(spec(), [...CALIBRATE, captured("s1"), claim, adjudged({ checkpoint: "yes" })])
    expect(run.outcome?.kind).toBe("done")
  })

  test("the claim is an INPUT to the check: the model's evidence never reaches the reader", () => {
    const run = drive(spec(), [...CALIBRATE, captured("s1"), claim])
    const ask = run.last
    if (ask.kind !== "ask-adjudicator") throw new Error("expected an adjudication call")
    const rendered = `${ask.prompt.system}\n${ask.prompt.user}`
    expect(rendered).not.toContain("turn counter has advanced")
    expect(rendered).not.toContain("claim")
    expect(rendered).toContain(CP9.question)
  })

  test("an unreadable adjudication of a claim leaves the run exactly where it was", () => {
    const run = drive(spec(), [
      ...CALIBRATE,
      captured("s1"),
      claim,
      { kind: "adjudicated", text: "I think it is finished, yes." },
    ])
    expect(run.outcome).toBeUndefined()
    expect(run.state.checkpointIndex).toBe(0)
    expect(run.state.ledger[0]?.verdict).toBe("claim unreadable")
  })

  test("🔴 a task with no terminal checkpoint terminates `Blocked(done-unverifiable)` and says so", () => {
    const run = drive(spec({ checkpoints: [] }), [captured("start")])
    expect(run.outcome?.kind).toBe("blocked")
    if (run.outcome?.kind !== "blocked") return
    expect(run.outcome.reason).toBe("done-unverifiable")
    expect(run.outcome.detail).toContain("failure of the task spec")
    expect(commandKinds(run)).toEqual(["finish"])
  })
})


describe("🔴 G14 — a yes-machine adjudicator voids the run rather than scoring it", () => {
  test("the terminal checkpoint answered YES on the START frame is `Void`", () => {
    const run = drive(spec(), [captured("start"), adjudged({ checkpoint: "yes" })])
    expect(run.outcome?.kind).toBe("void")
    if (run.outcome?.kind !== "void") return
    expect(run.outcome.reason).toBe("adjudicator-uncalibrated")
    expect(run.outcome.detail).toContain("START frame")
    expect(commandKinds(run)).not.toContain("ask-planner")
  })

  test("the negative control: `no` on the start frame proceeds to the first observation", () => {
    const run = drive(spec(), [...CALIBRATE])
    expect(run.outcome).toBeUndefined()
    expect(run.last).toEqual({ kind: "capture", scope: "frame", purpose: "observe" })
    expect(run.state.step).toBe(1)
  })

  test("an unreadable calibration reply is `Void` too — the channel was never calibrated", () => {
    const run = drive(spec(), [captured("start"), { kind: "adjudicated", text: "not json" }])
    expect(run.outcome?.kind).toBe("void")
    if (run.outcome?.kind !== "void") return
    expect(run.outcome.reason).toBe("adjudicator-unreadable")
  })
})


describe("🔴 a checkpoint award is CONFIRMED before it counts", () => {
  const twoCheckpoints = spec({
    checkpoints: [{ id: "cp1", question: "Is the C:\\MOM> prompt showing?" }, CP9],
    noProgressLimit: 99,
  })

  const claiming = (confirm: Record<string, unknown>) =>
    drive(twoCheckpoints, [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "yes" }, "s1", confirm),
    ])

  test("POSITIVE CONTROL — a confirmed claim advances the checkpoint", () => {
    const run = claiming({ checkpoint: "yes" })
    expect(run.state.checkpointIndex).toBe(1)
    expect(run.state.ledger.at(-1)?.checkpoint).toBe("1/2")
  })

  test("a claim the confirming re-ask REFUSES advances nothing", () => {
    const run = claiming({ checkpoint: "no" })
    expect(run.state.checkpointIndex).toBe(0)
  })

  test("an UNREADABLE confirmation advances nothing either — never `yes` on an unanswered question", () => {
    const run = drive(twoCheckpoints, [
      ...CALIBRATE,
      captured("s1"),
      proposeAt(464, 684),
      acted(moved(), "s1-after"),
      adjudged({ predicted: "yes", checkpoint: "yes" }),
      { kind: "adjudicated", text: "the screen looks right to me" },
    ])
    expect(run.state.checkpointIndex).toBe(0)
  })

  test("a confirmation that ANSWERS NOTHING advances nothing — the third state, not a `yes`", () => {
    const run = drive(twoCheckpoints, [
      ...CALIBRATE,
      captured("s1"),
      proposeAt(464, 684),
      acted(moved(), "s1-after"),
      adjudged({ predicted: "yes", checkpoint: "yes" }),
      { kind: "adjudicated", text: JSON.stringify({ observed: "a screen" }) },
    ])
    expect(run.state.checkpointIndex).toBe(0)
  })

  test("a REFUSED award is visible in the ledger, so the planner is not told it advanced", () => {
    expect(claiming({ checkpoint: "no" }).state.ledger.at(-1)?.checkpoint).toBe("0/2?")
    expect(claiming({ checkpoint: "yes" }).state.ledger.at(-1)?.checkpoint).toBe("1/2")
  })

  test("the confirmation asks the SAME checkpoint that was claimed, not the next one", () => {
    const asks = claiming({ checkpoint: "yes" }).commands.filter((c) => c.kind === "ask-adjudicator")
    const confirmation = asks.at(-1)
    if (confirmation?.kind !== "ask-adjudicator") throw new Error("expected a confirming adjudication")
    expect(confirmation.prompt.user).toContain("Is the C:\\MOM> prompt showing?")
    expect(confirmation.prompt.user).not.toContain(CP9.question)
  })

  test("G5 still holds on the SECOND call — the confirmation is blind, and carries no prediction", () => {
    const asks = claiming({ checkpoint: "yes" }).commands.filter((c) => c.kind === "ask-adjudicator")
    const confirmation = asks.at(-1)
    if (confirmation?.kind !== "ask-adjudicator") throw new Error("expected a confirming adjudication")
    const rendered = `${confirmation.prompt.system}${confirmation.prompt.user}`
    expect(rendered).not.toContain(twoCheckpoints.goal)
    expect(rendered).not.toContain("click")
    expect(rendered).not.toContain("The Game Options dialog is showing.")
    expect(confirmation.prompt.user).not.toContain("STATEMENT")
    const first = asks.at(-2)
    if (first?.kind !== "ask-adjudicator") throw new Error("expected the step adjudication")
    expect(first.prompt.user).toContain("The Game Options dialog is showing.")
  })

  test("it costs ONE extra call, and only on a step that claims something", () => {
    const claimed = claiming({ checkpoint: "yes" }).commands.filter((c) => c.kind === "ask-adjudicator").length
    const quietRun = drive(spec({ noProgressLimit: 99 }), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "no" }, "s1"),
    ])
    const unclaimed = quietRun.commands.filter((c) => c.kind === "ask-adjudicator").length
    expect(claimed - unclaimed).toBe(1)
  })

  test("a refused award is NOT progress — it must not reset the no-progress counter", () => {
    const run = drive(spec({ checkpoints: [{ id: "cp1", question: "q1" }, CP9], noProgressLimit: 99 }), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), quiet(), { predicted: "yes", checkpoint: "yes" }, "s1", { checkpoint: "no" }),
    ])
    expect(run.state.noProgress).toBe(1)
  })

  test("the terminal checkpoint is gated too — a refused claim does not reach `Done`", () => {
    const run = drive(spec(), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "yes" }, "s1", { checkpoint: "no" }),
    ])
    expect(run.outcome?.kind).not.toBe("done")
    const confirmed = drive(spec(), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "yes" }, "s1"),
    ])
    expect(confirmed.outcome?.kind).toBe("done")
  })

  test("the confirmation SPENDS budget like any other call — G7 has no free calls", () => {
    const script = (confirmationTokens: number) => [
      ...CALIBRATE,
      captured("s1"),
      proposeAt(464, 684),
      acted(moved(), "s1-after"),
      adjudged({ predicted: "yes", checkpoint: "yes" }, 1_200),
      adjudged({ checkpoint: "yes" }, confirmationTokens),
    ]
    const cheap = drive(spec(), script(0))
    const dear = drive(spec(), script(1_300))
    expect(dear.state.promptTokens - cheap.state.promptTokens).toBe(1_300)
  })
})

describe("C4 — executable state may veto a visual checkpoint, never originate one", () => {
  const verified = spec({
    checkpoints: [{ ...CP9, verifier: { id: "dosbox-state" } }],
    noProgressLimit: 99,
  })

  const visuallyConfirmed = (result: "pass" | "fail" | "unavailable") =>
    drive(verified, [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "yes" }, "s1"),
      { kind: "checkpoint-verified", result, evidence: `state reader: ${result}` },
    ])

  test("a passing verifier confirms an already-visual award", () => {
    const run = visuallyConfirmed("pass")
    expect(run.outcome).toMatchObject({ kind: "done", checkpointsSatisfied: 1 })
    expect(commandKinds(run)).toContain("verify-checkpoint")
  })

  test("a failing verifier vetoes the visual opinion", () => {
    const run = visuallyConfirmed("fail")
    expect(run.state.checkpointIndex).toBe(0)
    expect(run.state.ledger.at(-1)?.checkpoint).toBe("0/1?")
  })

  test("a visual refusal never calls the verifier and awards nothing", () => {
    const run = drive(verified, [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "no" }, "s1"),
    ])
    expect(commandKinds(run)).not.toContain("verify-checkpoint")
    expect(run.state.checkpointIndex).toBe(0)
  })

  test("an unavailable declared verifier blocks by name", () => {
    const run = visuallyConfirmed("unavailable")
    expect(run.outcome).toMatchObject({ kind: "blocked", reason: "checkpoint-verifier-unavailable" })
    expect(run.outcome?.detail).toContain("state reader: unavailable")
  })

  test("a model claim cannot bypass the executable veto", () => {
    const run = drive(verified, [
      ...CALIBRATE,
      captured("s1"),
      {
        kind: "planner-replied",
        text: JSON.stringify({ claim_done: true, evidence: "the turn appears complete" }),
      },
      adjudged({ checkpoint: "yes" }),
      { kind: "checkpoint-verified", result: "fail", evidence: "turn counter is still 1" },
    ])
    expect(run.outcome).toBeUndefined()
    expect(run.state.checkpointIndex).toBe(0)
    expect(run.state.ledger.at(-1)?.verdict).toBe("claim verifier REJECTED")
  })
})


describe("🔴 the one-level lookahead — an award must not require the exact frame", () => {
  const CP_A = { id: "cp-a", question: "Is the main menu showing?" }
  const CP_B = { id: "cp-b", question: "Is the Game Options dialog showing?" }
  const three = spec({ checkpoints: [CP_A, CP_B, CP9], noProgressLimit: 99 })

  const overshoot = (lookahead: Record<string, unknown>, confirm?: Record<string, unknown>) =>
    drive(three, [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "no" }, "s1", confirm, lookahead),
    ])

  test("POSITIVE — a confirmed lookahead awards BOTH: the one seen and the one it implies", () => {
    const run = overshoot({ checkpoint: "yes" })
    expect(run.state.checkpointIndex).toBe(2)
  })

  test("🔴 NEGATIVE CONTROL — a lookahead that answers `no` advances NOTHING", () => {
    const run = overshoot({ checkpoint: "no" })
    expect(run.state.checkpointIndex).toBe(0)
  })

  test("an award nobody looked at is MARKED — `^` in the ledger's checkpoint column", () => {
    expect(overshoot({ checkpoint: "yes" }).state.ledger.at(-1)?.checkpoint).toBe("2/3^")
    const ordinary = drive(three, [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "yes" }, "s1"),
    ])
    expect(ordinary.state.ledger.at(-1)?.checkpoint).toBe("1/3")
  })

  test("it asks the checkpoint AFTER the next one — not the next one twice", () => {
    const asks = overshoot({ checkpoint: "no" }).commands.filter((c) => c.kind === "ask-adjudicator")
    const probe = asks.at(-1)
    if (probe?.kind !== "ask-adjudicator") throw new Error("expected a lookahead adjudication")
    expect(probe.prompt.user).toContain(CP_B.question)
    expect(probe.prompt.user).not.toContain(CP_A.question)
  })

  test("G5 holds on the probe too — it is blind, and carries no prediction and no goal", () => {
    const asks = overshoot({ checkpoint: "no" }).commands.filter((c) => c.kind === "ask-adjudicator")
    const probe = asks.at(-1)
    if (probe?.kind !== "ask-adjudicator") throw new Error("expected a lookahead adjudication")
    const rendered = `${probe.prompt.system}${probe.prompt.user}`
    expect(rendered).not.toContain(three.goal)
    expect(rendered).not.toContain("STATEMENT")
  })

  test("🔴 the lookahead award is CONFIRMED like any other — a refused confirmation advances nothing", () => {
    const run = overshoot({ checkpoint: "yes" }, { checkpoint: "no" })
    expect(run.state.checkpointIndex).toBe(0)
    expect(run.state.ledger.at(-1)?.checkpoint).toBe("0/3?")
  })

  test("🔴 it is NOT gated on the step having been attributed — §7g's ruling, applied here", () => {
    const run = drive(three, [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), quiet(), { predicted: "no", checkpoint: "no" }, "s1", undefined, {
        checkpoint: "yes",
      }),
    ])
    expect(run.state.checkpointIndex).toBe(2)
  })

  test("no checkpoint after the next one means NO probe — the cost is zero on a short battery", () => {
    const run = drive(spec({ noProgressLimit: 99 }), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "no" }, "s1"),
    ])
    expect(run.commands.filter((c) => c.kind === "ask-adjudicator").length).toBe(2)
  })

  test("the probe is bounded — one confirmed lookahead advances by 2 and never further", () => {
    const four = spec({ checkpoints: [CP_A, CP_B, { id: "cp-c", question: "Is the map showing?" }, CP9] })
    const run = drive(four, [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "no" }, "s1", undefined, {
        checkpoint: "yes",
      }),
    ])
    expect(run.state.checkpointIndex).toBe(2)
  })

  test("🔴 the widened `Done` path is still the harness's own adjudication of the TERMINAL checkpoint", () => {
    const two = spec({ checkpoints: [CP_A, CP9] })
    const run = drive(two, [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "no" }, "s1", undefined, {
        checkpoint: "yes",
      }),
    ])
    expect(run.outcome?.kind).toBe("done")
    const unfinished = drive(two, [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { predicted: "yes", checkpoint: "no" }, "s1", undefined, {
        checkpoint: "no",
      }),
    ])
    expect(unfinished.outcome?.kind).not.toBe("done")
  })

  test("an UNREADABLE probe reply advances nothing — never `yes` on an unanswered question", () => {
    const run = drive(three, [
      ...CALIBRATE,
      captured("s1"),
      proposeAt(464, 684),
      acted(moved(), "s1-after"),
      adjudged({ predicted: "yes", checkpoint: "no" }),
      { kind: "adjudicated", text: "I am not sure what this screen is." },
    ])
    expect(run.state.checkpointIndex).toBe(0)
    expect(run.outcome?.kind).toBeUndefined()
  })

  test("a confirmed lookahead is PROGRESS — it resets the no-progress counter", () => {
    const run = drive(three, [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), quiet(), { predicted: "no", checkpoint: "no" }, "s1", undefined, {
        checkpoint: "yes",
      }),
    ])
    expect(run.state.noProgress).toBe(0)
  })
})


describe("🔴 G2 — a stale capture is `capture-failed`, NEVER `no-visible-effect`", () => {
  test("the after-capture fails and the loop refuses to read the stale digest as evidence", () => {
    const stale: CE.Input = { ...quiet(), watchAfter: CE.captureFailed("scrot exited 1") }
    const run = drive(spec(), [...CALIBRATE, captured("s1"), proposeAt(464, 684), acted(stale, "s1-after")])
    expect(run.outcome?.kind).toBe("blocked")
    if (run.outcome?.kind !== "blocked") return
    expect(run.outcome.reason).toBe("capture-failed")
    expect(run.outcome.detail).toContain("watchAfter")
    expect(run.outcome.detail).toContain("scrot -o")
    expect(run.state.ledger.map((e) => e.verdict)).not.toContain("no-visible-effect")
  })

  test("🔴 the negative control: the identical script with a REAL capture reads no-visible-effect", () => {
    const run = drive(spec(), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), quiet(), { predicted: "no", checkpoint: "no" }, "s1"),
    ])
    expect(run.outcome).toBeUndefined()
    expect(run.state.ledger[0]?.verdict).toBe("no-visible-effect/pred:no")
  })

  test("a failed OBSERVE capture stops the run before a coordinate is grounded from nothing", () => {
    const run = drive(spec(), [...CALIBRATE, captureFailed("no such file")])
    expect(run.outcome?.kind).toBe("blocked")
    if (run.outcome?.kind !== "blocked") return
    expect(run.outcome.reason).toBe("capture-failed")
    expect(commandKinds(run)).not.toContain("ask-planner")
  })

  test("a failed START capture stops the run before calibration", () => {
    const run = drive(spec(), [captureFailed("display :99 not reachable")])
    expect(run.outcome?.kind).toBe("blocked")
    if (run.outcome?.kind !== "blocked") return
    expect(run.outcome.reason).toBe("capture-failed")
  })

  test("a failed FRAME capture is advisory and the step still produces a verdict", () => {
    const degraded: CE.Input = { ...quiet(), frameAfter: CE.captureFailed("scrot exited 1") }
    const run = drive(spec(), [...CALIBRATE, ...step(proposeAt(464, 684), degraded, { checkpoint: "no" }, "s1")])
    expect(run.outcome).toBeUndefined()
    expect(run.state.ledger[0]?.verdict).toContain("no-visible-effect")
  })
})


describe("🔴 G6 — an action byte-identical to one that just did nothing is refused before execution", () => {
  const repeated = drive(spec(), [
    ...CALIBRATE,
    ...step(proposeAt(464, 684), quiet(), { predicted: "no", checkpoint: "no" }, "s1"),
    captured("s2"),
    proposeAt(464, 684),
  ])

  test("the identical proposal produces a re-prompt, not an act command", () => {
    expect(repeated.last.kind).toBe("ask-planner")
    if (repeated.last.kind !== "ask-planner") return
    expect(repeated.last.prompt.user).toContain("byte-identical")
    expect(repeated.commands.filter((c) => c.kind === "act")).toHaveLength(1)
  })

  test("🔴 the negative control: without the preceding no-effect the SAME repeat executes", () => {
    const fine = drive(spec(), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), moved(), { checkpoint: "no" }, "s1"),
      captured("s2"),
      proposeAt(464, 684),
    ])
    expect(fine.last.kind).toBe("act")
  })

  test("a DIFFERENT target after a no-effect is allowed — the interlock is on repetition, not on retry", () => {
    const different = drive(spec(), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), quiet(), { checkpoint: "no" }, "s1"),
      captured("s2"),
      proposeAt(300, 200),
    ])
    expect(different.last.kind).toBe("act")
  })

  test("the refusal costs the step once the single repair is spent (G3)", () => {
    const exhausted = drive(spec(), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), quiet(), { checkpoint: "no" }, "s1"),
      captured("s2"),
      proposeAt(464, 684),
      proposeAt(464, 684),
    ])
    expect(exhausted.state.ledger.map((e) => e.verdict)).toEqual(["no-visible-effect", "refused: repeat"])
    expect(exhausted.last.kind).toBe("capture")
  })
})


describe("🔴 a repeat refusal escalates ONCE, with different CONTENT, then names the cause", () => {
  const plannerPrompts = (run: Run): ReadonlyArray<string> =>
    run.commands.flatMap((c) => (c.kind === "ask-planner" ? [c.prompt.user] : []))

  const stuckEpisode: ReadonlyArray<LOOP.Event> = [
    ...CALIBRATE,
    ...step(proposeAt(464, 684), quiet(), { checkpoint: "no" }, "s1"),
    captured("s2"),
    proposeAt(464, 684),
    proposeAt(464, 684),
    captured("s3"),
    proposeAt(464, 684),
    proposeAt(464, 684),
  ]

  const stuck = drive(spec(), stuckEpisode)
  const prompts = plannerPrompts(stuck)

  test("the FIRST stuck step still gets the plain G6 note — the control for 'the content differs'", () => {
    expect(prompts[2]).toContain("byte-identical")
    expect(prompts[2]).not.toContain("Answer with exactly ONE")
  })

  test("the SECOND stuck step's repair is a DIFFERENT question, not the same one asked again", () => {
    const escalated = prompts[4] ?? ""
    expect(escalated).not.toBe(prompts[2])
    expect(escalated).not.toContain("byte-identical")
    expect(escalated).toContain("2 consecutive steps")
    expect(escalated).toContain('click "target-464-684"')
    expect(escalated).toContain("the command ran, and the screen did not move")
    expect(escalated).toContain("Answer with exactly ONE")
    expect(escalated).toContain('{"abstain": true')
  })

  test("§3 — the escalated note carries the planner's label and suggests no coordinate", () => {
    const note = LOOP.repeatEscalationNote({ action: 'click "DONE"', steps: 2 })
    const numbers = note.match(/\d+/g) ?? []
    expect(new Set(numbers)).toEqual(new Set(["1", "2"]))
    expect(note).toContain('click "DONE"')
  })

  test("declining the escalation ends the run naming the CAUSE, not `no-progress`", () => {
    expect(stuck.outcome).toMatchObject({ kind: "blocked", reason: "stuck-on-refused-action" })
    if (stuck.outcome?.kind !== "blocked") return
    expect(stuck.outcome.detail).toContain('click "target-464-684"')
    expect(stuck.outcome.detail).toContain("2 consecutive steps")
    expect(stuck.state.ledger.map((e) => e.verdict)).toEqual([
      "no-visible-effect",
      "refused: repeat",
      "refused: repeat",
    ])
  })

  test("the BOUND: one escalated note per episode, and the episode costs 4 planner calls not 10", () => {
    expect(LOOP.REPEAT_ESCALATIONS).toBe(1)
    expect(prompts).toHaveLength(5)
    expect(prompts.filter((p) => p.includes("Answer with exactly ONE"))).toHaveLength(1)
  })

  test("🔴 the negative control: a DIFFERENT action on the escalated repair EXECUTES", () => {
    const recovered = drive(spec(), [...stuckEpisode.slice(0, stuckEpisode.length - 1), proposeAt(300, 200)])
    expect(recovered.last.kind).toBe("act")
    expect(recovered.outcome).toBeUndefined()
  })

  test("🔴 the negative control: ABSTAIN on the escalated repair is ACCEPTED, not blocked", () => {
    const abstained = drive(spec(), [
      ...stuckEpisode.slice(0, stuckEpisode.length - 1),
      propose({
        abstain: true,
        reason: "the only control I can see has been measured as dead",
        action: null,
        expect: null,
      }),
    ])
    expect(abstained.outcome).toBeUndefined()
    expect(abstained.state.ledger.map((e) => e.verdict)).toEqual(["no-visible-effect", "refused: repeat", "abstained"])
  })

  test("an ABSTAIN ends the episode, so a later relapse gets the full ladder again", () => {
    const relapse = drive(spec({ budget: { maxSteps: 12, maxPromptTokens: 500_000 }, noProgressLimit: 9 }), [
      ...stuckEpisode.slice(0, stuckEpisode.length - 1),
      propose({
        abstain: true,
        reason: "the only control I can see has been measured as dead",
        action: null,
        expect: null,
      }),
      captured("s4"),
      proposeAt(464, 684),
      proposeAt(464, 684),
    ])
    expect(relapse.outcome).toBeUndefined()
    const last = plannerPrompts(relapse).at(-1) ?? ""
    expect(last).toContain("byte-identical")
    expect(last).not.toContain("Answer with exactly ONE")
  })

  test("the episode is CLEARED by a step that ends any other way — a later stuck step starts plain", () => {
    const reset = drive(spec(), [
      ...CALIBRATE,
      ...step(proposeAt(464, 684), quiet(), { checkpoint: "no" }, "s1"),
      captured("s2"),
      proposeAt(464, 684),
      proposeAt(464, 684),
      captured("s3"),
      proposeAt(300, 200),
      acted(moved(), "s3-after"),
      adjudged({ checkpoint: "no" }),
      ...step(proposeAt(700, 700), quiet(), { checkpoint: "no" }, "s4"),
      captured("s5"),
      proposeAt(700, 700),
    ])
    expect(reset.outcome).toBeUndefined()
    const last = plannerPrompts(reset).at(-1) ?? ""
    expect(last).toContain("byte-identical")
    expect(last).not.toContain("Answer with exactly ONE")
  })
})


describe("🔴 the Guard calls `ComputerActions.build`, which is where value-level validation lives", () => {
  const cases: ReadonlyArray<{
    readonly name: string
    readonly action: Record<string, unknown>
    readonly says: string
  }> = [
    { name: "a keysym spec `build` rejects", action: { kind: "key", keys: "ctrl s" }, says: "keysym" },
    { name: "a scroll beyond MAX_SCROLL", action: { kind: "scroll", direction: "down", amount: 40 }, says: "exceeds" },
    { name: "an empty `type` string", action: { kind: "type", text: "" }, says: "nothing to type" },
    { name: "an empty `type_submit` string", action: { kind: "type_submit", text: "" }, says: "nothing to type" },
  ]

  for (const testCase of cases) {
    test(`${testCase.name} never becomes an act command`, () => {
      const proposal: LOOP.Event = {
        kind: "planner-replied",
        text: JSON.stringify({ observation: "a screen", action: testCase.action, expect: "something changes" }),
      }
      const parsed = JSON.parse((proposal as { text: string }).text) as Record<string, unknown>
      expect(parsed.action).toBeDefined()

      const run = drive(spec(), [...CALIBRATE, captured("s1"), proposal])
      expect(commandKinds(run)).not.toContain("act")
      expect(run.last.kind).toBe("ask-planner")
      if (run.last.kind !== "ask-planner") return
      expect(run.last.prompt.user).toContain(testCase.says)
      expect(run.last.prompt.user).toContain("REFUSED")
    })
  }

  test("🔴 the negative control: the same actions, in range, DO reach the substrate", () => {
    for (const action of [
      { kind: "key", keys: "ctrl+s" },
      { kind: "scroll", direction: "down", amount: 3 },
      { kind: "type", text: "magic" },
      { kind: "type_submit", text: "magic" },
    ]) {
      const run = drive(spec(), [
        ...CALIBRATE,
        captured("s1"),
        {
          kind: "planner-replied",
          text: JSON.stringify({ observation: "a screen", action, expect: "something changes" }),
        },
      ])
      expect(run.last.kind).toBe("act")
      if (run.last.kind !== "act") continue
      const built = ComputerActions.build(action as ComputerActions.Action, spec().actionOptions)
      if (!built.ok) throw new Error(`fixture does not build: ${built.reason}`)
      expect(run.last.execution).toEqual({ kind: "argv", argv: built.argv, env: built.env })
    }
  })

  test("S1's schema really is silent about these — the hole was S4's to close, not S1's", () => {
    for (const action of [
      { kind: "key", keys: "ctrl s" },
      { kind: "scroll", direction: "down", amount: 40 },
      { kind: "type", text: "" },
      { kind: "type_submit", text: "" },
    ]) {
      const issues = ComputerProposal.errorsOf(
        ComputerProposal.structuralIssues({ observation: "a screen", action, expect: "something changes" }),
      )
      expect(issues).toEqual([])
    }
  })
})


describe("a coordinate outside the declared space is a refusal, never a clamp", () => {
  test("x = 1200 in `normalized-1000` is refused, and the message names the space it would fit", () => {
    const run = drive(spec(), [...CALIBRATE, captured("s1"), proposeAt(1200, 684)])
    expect(commandKinds(run)).not.toContain("act")
    if (run.last.kind !== "ask-planner") throw new Error("expected a re-prompt")
    expect(run.last.prompt.user).toContain("outside the declared")
    expect(run.last.prompt.user).toContain("pixels")
  })

  test("the pointer offset is applied AFTER conversion, and never to the watch region", () => {
    const run = drive(spec({ pointerOffset: { x: -18, y: -8 } }), [...CALIBRATE, captured("s1"), proposeAt(464, 684)])
    if (run.last.kind !== "act") throw new Error("expected an act command")
    expect(run.last.action).toEqual({ kind: "click", button: "left", point: { x: 594 - 18, y: 547 - 8 } })
    expect(run.last.watch).toEqual({ x: 553, y: 522, width: 82, height: 51 })
  })
})


describe("the remaining terminal cases", () => {
  test("K consecutive steps with nothing attributed and no checkpoint is `Blocked(no-progress)`", () => {
    const inconclusive: CE.Input = {
      ...quiet(),
      watchIdlePair: [ok("a"), ok("b")],
      watchAfter: ok("c"),
    }
    const run = drive(spec({ noProgressLimit: 3, budget: { maxSteps: 20, maxPromptTokens: 900_000 } }), [
      ...CALIBRATE,
      ...step(proposeAt(100, 100), inconclusive, { checkpoint: "no" }, "s1"),
      ...step(proposeAt(200, 200), inconclusive, { checkpoint: "no" }, "s2"),
      ...step(proposeAt(300, 300), inconclusive, { checkpoint: "no" }, "s3"),
    ])
    expect(run.outcome?.kind).toBe("blocked")
    if (run.outcome?.kind !== "blocked") return
    expect(run.outcome.reason).toBe("no-progress")
    expect(run.state.ledger.map((e) => e.verdict)).toEqual([
      "needs-adjudication",
      "needs-adjudication",
      "needs-adjudication",
    ])
  })

  test("an attributed change resets the no-progress counter", () => {
    const inconclusive: CE.Input = { ...quiet(), watchIdlePair: [ok("a"), ok("b")], watchAfter: ok("c") }
    const run = drive(spec({ noProgressLimit: 3, budget: { maxSteps: 20, maxPromptTokens: 900_000 } }), [
      ...CALIBRATE,
      ...step(proposeAt(100, 100), inconclusive, { checkpoint: "no" }, "s1"),
      ...step(proposeAt(200, 200), moved(), { checkpoint: "no" }, "s2"),
      ...step(proposeAt(300, 300), inconclusive, { checkpoint: "no" }, "s3"),
    ])
    expect(run.outcome).toBeUndefined()
  })

  test("an exec failure is recorded and the loop re-observes rather than dying", () => {
    const run = drive(spec(), [
      ...CALIBRATE,
      captured("s1"),
      proposeAt(464, 684),
      { kind: "act-failed", reason: "xdotool: exit 1" },
    ])
    expect(run.outcome).toBeUndefined()
    expect(run.state.ledger[0]?.verdict).toContain("act-failed")
    expect(run.last.kind).toBe("capture")
  })

  test("an unreadable proposal gets exactly one repair, then costs the step (G3)", () => {
    const junk: LOOP.Event = { kind: "planner-replied", text: "I would click the New Game button." }
    const run = drive(spec(), [...CALIBRATE, captured("s1"), junk, junk])
    expect(run.state.ledger.map((e) => e.verdict)).toEqual(["unreadable reply"])
    expect(run.commands.filter((c) => c.kind === "ask-planner")).toHaveLength(2)
    expect(run.last.kind).toBe("capture")
  })

  test("a structurally invalid proposal is repaired with S1's own words", () => {
    const noExpect: LOOP.Event = {
      kind: "planner-replied",
      text: JSON.stringify({
        observation: "the main menu",
        action: { kind: "click", point: { x: 464, y: 684 } },
        watch: { x: 440, y: 660, width: 60, height: 50 },
      }),
    }
    const run = drive(spec(), [...CALIBRATE, captured("s1"), noExpect])
    if (run.last.kind !== "ask-planner") throw new Error("expected a repair")
    expect(run.last.prompt.user).toContain("`expect` is missing")
    expect(commandKinds(run)).not.toContain("act")
  })

  test("an event in a phase that cannot consume it is `Void(protocol)` — a harness bug, never a score", () => {
    const run = drive(spec(), [...CALIBRATE, captured("s1"), acted(moved(), "wrong")])
    expect(run.outcome?.kind).toBe("void")
    if (run.outcome?.kind !== "void") return
    expect(run.outcome.reason).toBe("protocol")
    expect(run.outcome.detail).toContain("propose")
  })

  test("a terminal state is idempotent — feeding it more events changes nothing", () => {
    const run = drive(spec({ checkpoints: [] }), [captured("start")])
    const again = LOOP.next(run.state, captured("more"))
    expect(again.state.outcome).toEqual(run.outcome!)
    expect(again.command).toEqual({ kind: "finish", outcome: run.outcome! })
  })
})


describe("the reducer is pure: no I/O, no clock, and the same input twice is the same output", () => {
  test("`next` does not mutate the state it was given", () => {
    const first = LOOP.start(spec())
    const before = JSON.stringify(first.state)
    LOOP.next(first.state, captured("start"))
    expect(JSON.stringify(first.state)).toBe(before)
  })

  test("replaying the same event sequence twice produces identical states", () => {
    const script = [...CALIBRATE, ...step(proposeAt(464, 684), moved(), { checkpoint: "no" }, "s1")]
    expect(JSON.stringify(drive(spec(), script).state)).toBe(JSON.stringify(drive(spec(), script).state))
  })
})
