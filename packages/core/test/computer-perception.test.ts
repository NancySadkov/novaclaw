import { describe, expect, test } from "bun:test"
import { ComputerEvidence } from "@novaclaw/core/computer/evidence"
import { ComputerLoop } from "@novaclaw/core/computer/loop"
import { WindowsComputer } from "@novaclaw/core/computer/windows-native"
import type { ComputerActions } from "@novaclaw/core/computer/actions"
import type { ComputerControlTarget } from "@novaclaw/core/computer/control-target"
import type { ComputerPrompt } from "@novaclaw/core/computer/prompt"



const target: ComputerControlTarget.WindowsWindow = {
  kind: "windows-window",
  windowHandle: "1844674407370955",
  processID: 42,
  executable: "dosbox-x.exe",
}

const inspection: WindowsComputer.Inspection = {
  handle: target.windowHandle,
  processID: target.processID,
  executable: target.executable,
  title: "DOSBox-X",
  className: "SDL_app",
  covered: false,
  visible: true,
  minimized: false,
  foreground: true,
  x: 10,
  y: 20,
  width: 1435,
  height: 900,
}

const move = (point: ComputerActions.Point, space: Parameters<typeof WindowsComputer.build>[5]) =>
  WindowsComputer.build({ kind: "move", point }, target, inspection, "helper.ps1", "shot.png", space)

const xy = (built: WindowsComputer.Built): readonly [string, string] => {
  if (!built.ok) throw new Error(`expected argv, got a refusal: ${built.reason}`)
  const argv = built.argv[0]!
  return [argv[argv.indexOf("-X") + 1]!, argv[argv.indexOf("-Y") + 1]!] as const
}

describe("the Windows click path takes its coordinate space from the caller", () => {
  test("🔴 `x: 1` declared as a fraction is the RIGHT edge of the window", () => {
    const [x, y] = xy(move({ x: 1, y: 0.5 }, "normalized-1"))
    console.log(`normalized-1 {x:1,y:0.5} on ${inspection.width}x${inspection.height} -> -X ${x} -Y ${y}`)
    expect([x, y]).toEqual(["1435", "450"])
  })

  test("🔴 `x: 1` declared as pixels is pixel 1 — the LEFT edge", () => {
    const [x, y] = xy(move({ x: 1, y: 450 }, "pixels"))
    console.log(`pixels {x:1,y:450} on ${inspection.width}x${inspection.height} -> -X ${x} -Y ${y}`)
    expect([x, y]).toEqual(["1", "450"])
  })

  test("the same `x: 1` on Holo's 0-1000 grid is a thousandth of the window", () => {
    expect(xy(move({ x: 500, y: 500 }, "normalized-1000"))).toEqual(["718", "450"])
    expect(xy(move({ x: 500, y: 500 }, "pixels"))).toEqual(["500", "500"])
  })

  test("a click's move step is converted in the declared space too, not only `move`", () => {
    const built = WindowsComputer.build(
      { kind: "click", button: "left", point: { x: 1, y: 0.5 } },
      target,
      inspection,
      "helper.ps1",
      "shot.png",
      "normalized-1",
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.argv[0]).toEqual(expect.arrayContaining(["-X", "1435", "-Y", "450"]))
  })

  test("🔴 a point outside the declared space is REFUSED, and the refusal names the space that fits", () => {
    const built = move({ x: 1300, y: 10 }, "normalized-1000")
    expect(built.ok).toBe(false)
    if (built.ok) return
    console.log(`refusal: ${built.reason}`)
    expect(built.reason).toContain("normalized-1000")
    expect(built.reason).toContain("pixels")
  })
})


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

const toPreActionCritic = () => {
  let transition = ComputerLoop.start(spec)
  transition = ComputerLoop.next(transition.state, captured("start"))
  transition = ComputerLoop.next(transition.state, {
    kind: "adjudicated",
    text: JSON.stringify({ observed: "the main menu", checkpoint: "no" }),
  })
  expect(transition.command).toMatchObject({ kind: "capture" })
  transition = ComputerLoop.next(transition.state, captured("frame"))
  expect(transition.command.kind).toBe("ask-planner")
  transition = ComputerLoop.next(transition.state, {
    kind: "planner-replied",
    text: JSON.stringify({
      observation: "the main menu",
      action: { kind: "click", button: "left", target: "target-464-684" },
      expect: "The Game Options dialog is showing.",
    }),
  })
  while (transition.command.kind === "ask-grounder") {
    transition = ComputerLoop.next(transition.state, {
      kind: "grounder-replied",
      text: JSON.stringify({ x: 464, y: 684 }),
    })
  }
  if (transition.command.kind !== "capture" || transition.command.purpose !== "preaction")
    throw new Error(`expected the pre-action capture, got ${transition.command.kind}`)
  const region = transition.command.region
  const cropped = ComputerLoop.next(transition.state, captured("crop"))
  return { region, cropped }
}

describe("the pre-action watch crop is a witness, not the screen", () => {
  test("🔴 `State.image` after the watch comparison is the FRAME, not the crop", () => {
    const { region, cropped } = toPreActionCritic()
    const frameArea = spec.viewport.width * spec.viewport.height
    const cropArea = region === undefined ? frameArea : region.width * region.height
    console.log(
      `frame ${spec.viewport.width}x${spec.viewport.height} = ${frameArea}px; ` +
        `pre-action crop ${region?.width}x${region?.height} = ${cropArea}px ` +
        `(${((cropArea / frameArea) * 100).toFixed(1)}% of the frame)`,
    )
    expect(cropArea).toBeLessThan(frameArea * 0.2)

    expect(cropped.command.kind).toBe("ask-preaction-critic")
    expect(cropped.state.image).toEqual(image("frame"))
    expect(cropped.state.image).not.toEqual(image("crop"))
  })

  test("the critic itself still gets the crop — the fix moves the picture, it does not withhold it", () => {
    const { cropped } = toPreActionCritic()
    if (cropped.command.kind !== "ask-preaction-critic") throw new Error("expected the pre-action critic")
    expect(cropped.command.prompt.image).toEqual(image("crop"))
  })

  test("🔴 the planner's re-ground repair is shown the frame when the critic refuses the point", () => {
    const { cropped } = toPreActionCritic()
    const refused = ComputerLoop.next(cropped.state, {
      kind: "preaction-critiqued",
      text: JSON.stringify({ approve: false, reason: "the point is on the window chrome" }),
    })
    if (refused.command.kind !== "ask-planner") throw new Error(`expected the planner, got ${refused.command.kind}`)
    expect(refused.command.prompt.user).toContain("Re-ground from this screen")
    expect(refused.command.prompt.image).toEqual(image("frame"))
  })

  test("🔴 and so is the checkpoint adjudicator when the after-frame capture fails", () => {
    const { cropped } = toPreActionCritic()
    const approved = ComputerLoop.next(cropped.state, {
      kind: "preaction-critiqued",
      text: JSON.stringify({ approve: true, reason: "the point is centred on the visible target" }),
    })
    expect(approved.command.kind).toBe("act")
    const adjudicating = ComputerLoop.next(approved.state, {
      kind: "acted",
      evidence: {
        kind: "click",
        watchIdlePair: [ComputerEvidence.captured("w0"), ComputerEvidence.captured("w0")],
        watchAfter: ComputerEvidence.captured("w1"),
        frameIdlePair: [ComputerEvidence.captured("f0"), ComputerEvidence.captured("f0")],
        frameAfter: ComputerEvidence.captureFailed("scrot exited 1"),
      },
    })
    if (adjudicating.command.kind !== "ask-adjudicator")
      throw new Error(`expected the adjudicator, got ${adjudicating.command.kind}`)
    expect(adjudicating.command.prompt.image).toEqual(image("frame"))
    expect(adjudicating.command.prompt.image).not.toEqual(image("crop"))
  })
})
