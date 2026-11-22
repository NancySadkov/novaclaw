import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { ComputerCoordinates } from "./coordinates"
import { ComputerLoop } from "./loop"
import { ComputerTool } from "../tool/computer"


const ROOT = path.resolve(import.meta.dir, "..", "..", "..", "..")
const COMPUTER_DIR = "packages/core/src/computer"
const TOOL = "packages/core/src/tool/computer.ts"

const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "")

const read = (relative: string): string => fs.readFileSync(path.join(ROOT, relative), "utf8")

const modules = (): ReadonlyArray<{ readonly file: string; readonly text: string }> =>
  fs
    .readdirSync(path.join(ROOT, COMPUTER_DIR), { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isFile() &&
        entry.name.endsWith(".ts") &&
        !entry.name.includes(".test.") &&
        !entry.name.endsWith(".d.ts"),
    )
    .map((entry) => ({ file: entry.name, text: read(`${COMPUTER_DIR}/${entry.name}`) }))


describe("the directory-sweeping guards cover every module, including the new ones", () => {
  const EXPECTED = [
    "actions.ts",
    "control-target.ts",
    "coordinates.ts",
    "driver.ts",
    "evidence.ts",
    "grounding-consensus.ts",
    "ledger.ts",
    "loop.ts",
    "prompt.ts",
    "proposal.ts",
    "verify.ts",
    "windows-native.ts",
  ]

  test("the swept set is exactly the known modules", () => {
    expect(
      modules()
        .map((m) => m.file)
        .sort(),
    ).toEqual(EXPECTED)
  })

  test("S5's driver is in the swept set — one-exec-gate covers it for free, and now provably", () => {
    expect(modules().map((m) => m.file)).toContain("driver.ts")
  })

  test("🔴 the driver starts no process itself — it takes injected effects", () => {
    const RAW_EXEC = /\b(spawnSync|spawn|execSync|execFile|Bun\.spawn|child_process)\b/
    expect(RAW_EXEC.test(code(read(`${COMPUTER_DIR}/driver.ts`)))).toBe(false)
    expect(RAW_EXEC.test(code('const r = spawnSync("scrot", argv)'))).toBe(true)
  })
})


const SNIFF = /\bsniffSpace\b/

describe("G8 — `sniffSpace` never reaches the click path", () => {
  test("🔴 it appears in no module but the one that defines it", () => {
    const offenders = modules()
      .filter((module) => module.file !== "coordinates.ts" && SNIFF.test(code(module.text)))
      .map(
        (module) =>
          `${COMPUTER_DIR}/${module.file} references sniffSpace. The coordinate space is DECLARED in ` +
          `the task spec, never inferred: a model declaring \`pixels\` while emitting normalized is ` +
          `NEVER caught, because the result is an ordinary top-left pixel.`,
      )
    expect(offenders).toEqual([])
  })

  test("nor does the tool", () => {
    expect(SNIFF.test(code(read(TOOL)))).toBe(false)
  })

  test("it is not imported anywhere in the loop, in any import form", () => {
    for (const module of modules()) {
      if (module.file === "coordinates.ts") continue
      const source = code(module.text)
      expect(source).not.toContain("sniffSpace")
      expect(source).not.toMatch(/import\s*\{[^}]*sniffSpace/)
    }
  })

  test("the guard bites (negative control)", () => {
    expect(SNIFF.test(code('import { sniffSpace } from "./coordinates"'))).toBe(true)
    expect(SNIFF.test(code("const spaces = ComputerCoordinates.sniffSpace(point, viewport)"))).toBe(true)
    expect(SNIFF.test(code("const space = spec.space ?? sniffSpace(p, v)[0]"))).toBe(true)
    expect(SNIFF.test(code("// ⚠️ `sniffSpace` is not imported and must never be."))).toBe(false)
    expect(SNIFF.test(code("/** never wire sniffSpace into the click path */"))).toBe(false)
  })

  test("the diagnostic still exists — this guard is about WHERE it is used, not whether it may exist", () => {
    expect(ComputerCoordinates.sniffSpace({ x: 500, y: 400 }, { width: 1280, height: 800 })).toEqual([
      "normalized-1000",
      "pixels",
    ])
  })
})

describe("G8 — a `toPixels` error is SURFACED, never clamped", () => {
  const CLAMPED =
    /Math\.(min|max)\([^\n]*\b(toPixels|converted|toPixelPoint)\b|\b(toPixels|converted|toPixelPoint)\b[^\n]*Math\.(min|max)\(/

  test("🔴 no module clamps a converted coordinate", () => {
    const offenders = modules()
      .filter((module) => CLAMPED.test(code(module.text)))
      .map(
        (module) =>
          `${COMPUTER_DIR}/${module.file} clamps a conversion. Out of range is an ERROR — a clamped point is a silent misclick.`,
      )
    expect(offenders).toEqual([])
  })

  test("the clamp guard bites (negative control)", () => {
    expect(CLAMPED.test(code("const p = { x: Math.min(view.width, toPixels(raw).point.x) }"))).toBe(true)
    expect(CLAMPED.test(code("const converted = clampToScreen(Math.max(0, raw.x))"))).toBe(true)
    expect(CLAMPED.test(code("width: Math.max(1, bottomRight.point.x - topLeft.point.x)"))).toBe(false)
  })

  test("🔴 the error's most actionable field reaches the model", () => {
    const spec: ComputerLoop.TaskSpec = {
      goal: "click the button",
      checkpoints: [{ id: "cp1", question: "Is the dialog open?" }],
      budget: { maxSteps: 2, maxPromptTokens: 500_000 },
      space: "normalized-1000",
      viewport: { width: 1280, height: 800 },
      actionOptions: { display: ":99", screenshotPath: "/tmp/shot.png" },
    }
    let transition = ComputerLoop.start(spec)
    transition = ComputerLoop.next(transition.state, {
      kind: "captured",
      capture: { ok: true, digest: "d0" },
      image: { mime: "image/png", data: "B64" },
    })
    transition = ComputerLoop.next(transition.state, { kind: "adjudicated", text: '{"checkpoint":"no"}' })
    transition = ComputerLoop.next(transition.state, {
      kind: "captured",
      capture: { ok: true, digest: "d1" },
      image: { mime: "image/png", data: "B64" },
    })
    transition = ComputerLoop.next(transition.state, {
      kind: "planner-replied",
      text: JSON.stringify({
        observation: "a menu",
        action: { kind: "click", button: "left", target: "Button" },
        expect: "the dialog opens",
      }),
    })
    expect(transition.command.kind).toBe("ask-grounder")
    transition = ComputerLoop.next(transition.state, {
      kind: "grounder-replied",
      text: JSON.stringify({ x: 1200, y: 500 }),
    })
    expect(transition.command.kind).toBe("ask-grounder")
    transition = ComputerLoop.next(transition.state, {
      kind: "grounder-replied",
      text: JSON.stringify({ x: 1200, y: 500 }),
    })
    expect(transition.command.kind).toBe("ask-grounder")
    transition = ComputerLoop.next(transition.state, {
      kind: "grounder-replied",
      text: JSON.stringify({ x: 1200, y: 500 }),
    })
    expect(transition.command.kind).toBe("ask-planner")
    const prompt = (transition.command as { prompt: { user: string } }).prompt
    expect(prompt.user).toContain("outside the declared 0–1000 range")
    expect(prompt.user).toContain("it would be in range as pixels")
    expect(transition.command.kind).not.toBe("act")
  })
})


describe("none of the loop entered the tool's input schema", () => {
  const fields = Object.keys(ComputerTool.Input.fields)

  test("🔴 the field list is a ratchet", () => {
    expect(fields.sort()).toEqual(
      [
        "action",
        "amount",
        "app",
        "button",
        "buttons",
        "delta_y",
        "direction",
        "display",
        "double",
        "height",
        "key",
        "keys",
        "match",
        "method",
        "region",
        "speed",
        "submit",
        "target",
        "text",
        "title",
        "x",
        "y",
      ].sort(),
    )
  })

  test("🔴 no loop vocabulary is in it", () => {
    for (const forbidden of [
      "watch",
      "expect",
      "checkpoint",
      "checkpoints",
      "abstain",
      "claim_done",
      "observation",
      "goal",
      "ledger",
      "budget",
      "space",
      "pointerOffset",
      "evidence",
      "predicted",
    ])
      expect(fields).not.toContain(forbidden)
  })

  test("the tool stays DEFERRED — that is where the ~2.4 KB per request came from", () => {
    expect(code(read(TOOL))).toContain("Tool.withDeferred(")
  })

  test("🔴 the tool imports the action + coordinate layers and nothing of the loop", () => {
    const source = code(read(TOOL))
    expect(source).toContain('from "../computer/actions"')
    expect(source).toContain('from "../computer/coordinates"')
    for (const module of ["loop", "driver", "proposal", "prompt", "ledger", "evidence"])
      expect(source).not.toContain(`../computer/${module}"`)
  })

  test("and the loop does not import the tool back", () => {
    for (const module of modules()) expect(code(module.text)).not.toContain('from "../tool/computer"')
  })
})
