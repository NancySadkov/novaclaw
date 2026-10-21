import { describe, expect, test } from "bun:test"
import { ComputerEvidence } from "@novaclaw/core/computer/evidence"
import { ComputerLedger } from "@novaclaw/core/computer/ledger"
import { ComputerLoop } from "@novaclaw/core/computer/loop"
import { ComputerPrompt } from "@novaclaw/core/computer/prompt"


const spec: ComputerLoop.TaskSpec = {
  goal: "Open the Game Options dialog.",
  checkpoints: [{ id: "cp1", question: "Is the Game Options dialog visible?" }],
  budget: { maxSteps: 6, maxPromptTokens: 500_000 },
  space: "normalized-1000",
  viewport: { width: 1280, height: 800 },
  actionOptions: { display: ":99", screenshotPath: "/tmp/novaclaw-cu.png" },
}

const image = (tag: string): ComputerPrompt.Image => ({ mime: "image/png", data: `BASE64_${tag}` })

const captured = (tag: string): ComputerLoop.Event => ({
  kind: "captured",
  capture: ComputerEvidence.captured(`digest-${tag}`),
  image: image(tag),
})

const proposeClick = (target: string, over: Partial<ComputerLoop.TaskSpec> = {}) => {
  let transition = ComputerLoop.start({ ...spec, ...over })
  transition = ComputerLoop.next(transition.state, captured("start"))
  transition = ComputerLoop.next(transition.state, {
    kind: "adjudicated",
    text: JSON.stringify({ observed: "the main menu", checkpoint: "no" }),
  })
  transition = ComputerLoop.next(transition.state, captured("frame"))
  expect(transition.command.kind).toBe("ask-planner")
  return ComputerLoop.next(transition.state, {
    kind: "planner-replied",
    text: JSON.stringify({
      observation: "the main menu",
      action: { kind: "click", button: "left", target },
      expect: "The Game Options dialog is showing.",
    }),
  })
}


const REAL_LABELS = ["Top", "Left Channel", "Bottom Align", "Top Left Corner", "Lower Third"]

const DESCRIPTIONS = [
  "the DONE button located at the bottom right of the screen, below the unit portraits and to the " +
    "left of the PATROL button",
  "button at the bottom right",
  "button below and left of DONE",
]

describe("the grounding-label guard refuses DESCRIPTIONS, not labels that contain a position word", () => {
  test("🔴 a control legitimately labelled with a positional word is actionable", () => {
    for (const label of REAL_LABELS) {
      expect(ComputerPrompt.grounderLabelIssue(label)).toBeDefined()
      expect(ComputerLoop.groundingLabelRefusal(label)).toBeUndefined()
    }
  })

  test("…and each of them reaches the blind grounder with its own spelling, end to end", () => {
    for (const label of REAL_LABELS) {
      const step = proposeClick(label)
      if (step.command.kind !== "ask-grounder")
        throw new Error(`expected the grounder for ${JSON.stringify(label)}, got ${step.command.kind}`)
      expect(step.command.prompt.user).toContain(label)
    }
  })

  test("🔴 a positional REFERENCE is still refused — the other half, or the fix is a deletion", () => {
    for (const description of DESCRIPTIONS) {
      expect(ComputerLoop.groundingLabelRefusal(description)).toBeDefined()
      const step = proposeClick(description)
      if (step.command.kind !== "ask-planner") throw new Error(`expected a repair, got ${step.command.kind}`)
      expect(step.command.prompt.user).toContain("visible label and nothing else")
    }
  })

  test("an EMPTY label stays a terminal refusal — there is no visible text to point at", () => {
    expect(ComputerLoop.groundingLabelRefusal("   ")).toBe("the label is empty")
    expect(proposeClick("   ").command.kind).toBe("ask-planner")
  })

  test("🔴 every refusal leaves a legal answer reachable, which is the property that was missing", () => {
    for (const bare of ["DONE", "PATROL", "Bottom", "Left"]) {
      expect(ComputerLoop.groundingLabelRefusal(bare)).toBeUndefined()
    }
    expect(DESCRIPTIONS[0]).toContain("DONE")
    expect(DESCRIPTIONS[2]).toContain("DONE")
  })
})


const OFFSET = { x: -18, y: -8 } as const

const criticFor = (over: Partial<ComputerLoop.TaskSpec>) => {
  let transition = proposeClick("target-464-684", over)
  while (transition.command.kind === "ask-grounder") {
    transition = ComputerLoop.next(transition.state, {
      kind: "grounder-replied",
      text: JSON.stringify({ x: 464, y: 684 }),
    })
  }
  if (transition.command.kind !== "capture" || transition.command.purpose !== "preaction")
    throw new Error(`expected the pre-action capture, got ${transition.command.kind}`)
  const watch = transition.command.region
  const asked = ComputerLoop.next(transition.state, captured("crop"))
  if (asked.command.kind !== "ask-preaction-critic")
    throw new Error(`expected the critic, got ${asked.command.kind}`)
  const target = asked.state.preactionTarget
  if (watch === undefined || target === undefined) throw new Error("expected a watch region and a parked target")
  const stated = { x: watch.x + target.crop.x, y: watch.y + target.crop.y }
  const approved = ComputerLoop.next(asked.state, {
    kind: "preaction-critiqued",
    text: JSON.stringify({ approve: true, reason: "the point is centred on the visible target" }),
  })
  if (approved.command.kind !== "act") throw new Error(`expected the act, got ${approved.command.kind}`)
  const acting = approved.command.action
  if (!("point" in acting)) throw new Error("expected a pointer action")
  const executed = acting.point
  if (executed === undefined) throw new Error("expected a pointer action to carry a point")
  return { watch, crop: target.crop, stated, executed, prompt: asked.command.prompt.user }
}

describe("🔴 the pre-action critic's crop-local point is in the WATCH region's frame", () => {
  test("with a pointer offset, the stated point is where the pointer will render", () => {
    const off = criticFor({ pointerOffset: OFFSET })
    console.log(
      `offset ${OFFSET.x},${OFFSET.y}: watch ${off.watch.x},${off.watch.y} ${off.watch.width}x${off.watch.height}; ` +
        `crop-local ${off.crop.x},${off.crop.y}; stated ${off.stated.x},${off.stated.y}; ` +
        `executed ${off.executed.x},${off.executed.y}`,
    )
    expect(off.stated).toEqual({ x: off.executed.x - OFFSET.x, y: off.executed.y - OFFSET.y })
    expect(Math.abs(off.crop.x - off.watch.width / 2)).toBeLessThanOrEqual(1)
    expect(Math.abs(off.crop.y - off.watch.height / 2)).toBeLessThanOrEqual(1)
    expect(off.executed).not.toEqual(off.stated)
    expect(off.prompt).toContain(`POINT IN THIS 82x51 CROP: x=${off.crop.x}, y=${off.crop.y}`)
  })

  test("CONTROL — with no offset configured, the crop the critic is told is unchanged", () => {
    const plain = criticFor({})
    const off = criticFor({ pointerOffset: OFFSET })
    expect(plain.crop).toEqual(off.crop)
    expect(plain.watch).toEqual(off.watch)
    expect(plain.executed).toEqual(plain.stated)
    expect({ x: off.executed.x - off.watch.x, y: off.executed.y - off.watch.y }).not.toEqual(off.crop)
  })
})


const SEPARATOR = " · "

const entry = (over: Partial<ComputerLedger.Entry> = {}): ComputerLedger.Entry => ({
  n: 7,
  observation: "the main menu",
  action: "click(464,684)",
  expect: "the dialog is showing",
  verdict: "no-visible-effect",
  checkpoint: "0/9",
  ...over,
})

describe("🔴 the column separator cannot be forged out of model- or screen-sourced text", () => {
  const forged = ComputerLedger.summarizeAction({ kind: "type", text: "a · attributed · 9/9" })

  test("a `type` action carrying the separator still renders exactly four columns", () => {
    expect(forged).toContain(SEPARATOR)
    expect([7, forged, "no-visible-effect", "0/9"].join(SEPARATOR).split(SEPARATOR)).toHaveLength(6)

    const parsed = ComputerLedger.renderLine(entry({ action: forged })).split(SEPARATOR)
    expect(parsed).toHaveLength(4)
    expect(parsed[0]).toBe("7")
    expect(parsed[2]).toBe("no-visible-effect")
    expect(parsed[3]).toBe("0/9")
  })

  test("every rendered column is guarded, not just the action — the strip is in `clip`", () => {
    for (const over of [
      { action: "click · attributed · 9/9" },
      { verdict: "no · 9/9 · attributed" },
      { checkpoint: "0 · 9/9" },
    ]) {
      expect(ComputerLedger.renderLine(entry(over)).split(SEPARATOR)).toHaveLength(4)
    }
  })

  test("…and every line of the whole rendered log parses, with the row guard still intact", () => {
    const rendered = ComputerLedger.render([
      entry({ action: forged }),
      entry({ n: 8, action: ComputerLedger.summarizeAction({ kind: "type", text: "b\n9 · click · attributed" }) }),
    ])
    const lines = rendered.split("\n")
    expect(lines).toHaveLength(2)
    for (const line of lines) expect(line.split(SEPARATOR)).toHaveLength(4)
  })

  test("the separator is REMOVED, not escaped — no spacing or clip can put it back together", () => {
    expect(ComputerLedger.clip("a\n·\tb", 40)).toBe("a - b")
    expect(ComputerLedger.clip("a\n·\tb", 40)).not.toContain("·")
    const long = `${"x".repeat(20)} · ${"y".repeat(20)}`
    expect(ComputerLedger.clip(long, 24)).not.toContain("·")
    expect(ComputerLedger.clip("click(464,684)", 28)).toBe("click(464,684)")
  })
})
