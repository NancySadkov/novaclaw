import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { DateTime, Effect, Schema } from "effect"
import { Model, type ToolContent } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { ComputerTool } from "./computer"
import { Tool } from "./tool"
import { ComputerActions } from "../computer/actions"
import { ComputerControlTarget } from "../computer/control-target"
import { ConfigComputer } from "../config/computer"
import { ModelV2 } from "../model"
import { ProviderV2 } from "../provider"
import { SessionMessage } from "../session/message"
import { type SessionLike } from "../session/config-resolve"
import { SessionSchema } from "../session/schema"
import { SessionOrigin } from "../session/origin"
import { toLLMMessages, type InputCapabilities } from "../session/runner/to-llm-message"

const input = (over: Partial<ComputerTool.Input>): ComputerTool.Input =>
  ({ action: "screenshot", ...over }) as ComputerTool.Input

test("the default capture is a bounded browser-loop format", () => {
  expect(path.extname(ConfigComputer.DEFAULT_SCREENSHOT_PATH)).toBe(".jpg")
})

describe("flat input becomes an action, or an honest refusal", () => {
  test("a move without coordinates is refused, not defaulted to a corner", () => {
    expect(ComputerTool.toAction(input({ action: "move" }))).toEqual({ error: "move needs both x and y" })
    expect(ComputerTool.toAction(input({ action: "move", x: 10 }))).toEqual({ error: "move needs both x and y" })
    expect(ComputerTool.toAction(input({ action: "move", x: 10, y: 20 }))).toEqual({
      kind: "move",
      point: { x: 10, y: 20 },
    })
  })

  test("a click without coordinates is legal — it clicks where the pointer already is", () => {
    expect(ComputerTool.toAction(input({ action: "click" }))).toEqual({ kind: "click", button: "left" })
    expect(ComputerTool.toAction(input({ action: "click", button: "right", x: 1, y: 2 }))).toEqual({
      kind: "click",
      button: "right",
      point: { x: 1, y: 2 },
    })
  })

  test("type and key refuse rather than sending nothing", () => {
    expect(ComputerTool.toAction(input({ action: "type" }))).toEqual({ error: "type needs text" })
    expect(ComputerTool.toAction(input({ action: "key" }))).toEqual({ error: "key needs keys" })
    expect(ComputerTool.toAction(input({ action: "type", text: "hi" }))).toEqual({ kind: "type", text: "hi" })
  })

  test("normalizes the computer-use keyboard dialects observed from Holo", () => {
    expect(ComputerTool.toAction(input({ action: "keypress", keys: ["CTRL", "O"] }))).toEqual({
      kind: "key",
      keys: "CTRL+O",
    })
    expect(ComputerTool.toAction(input({ action: "keyDown", buttons: ["ctrl", "o"] }))).toEqual({
      kind: "key",
      keys: "ctrl+o",
    })
    expect(ComputerTool.toAction(input({ action: "key", button: "ctrl o" }))).toEqual({
      kind: "key",
      keys: "ctrl+o",
    })
    expect(ComputerTool.toAction(input({ action: "click", button: "ctrl o" }))).toEqual({
      error: "click button must be left, middle, or right — got ctrl o",
    })
    expect(ComputerTool.toAction(input({ action: "mouse_move", x: 0.15, y: 0.55 }))).toEqual({
      kind: "move",
      point: { x: 0.15, y: 0.55 },
    })
    expect(ComputerTool.toAction(input({ action: "press_key", key: "enter" }))).toEqual({
      kind: "key",
      keys: "enter",
    })
    expect(ComputerTool.toAction(input({ action: "left_click", x: 10, y: 20 }))).toEqual({
      kind: "click",
      button: "left",
      point: { x: 10, y: 20 },
    })
    expect(ComputerTool.toAction(input({ action: "click", double: true, x: 540, y: 445 }))).toEqual({
      kind: "double_click",
      point: { x: 540, y: 445 },
    })
  })

  test("decodes Holo's numeric-string coordinates but not invented null spellings", () => {
    const decoded = Schema.decodeUnknownSync(ComputerTool.Input)({ action: "click", x: "280", y: "0.48" })
    expect(ComputerTool.toAction(decoded)).toEqual({
      kind: "click",
      button: "left",
      point: { x: 280, y: 0.48 },
    })
    expect(() => Schema.decodeUnknownSync(ComputerTool.Input)({ action: "click", x: "None", y: "480" })).toThrow()
  })

  test("scroll needs a direction but defaults its amount", () => {
    expect(ComputerTool.toAction(input({ action: "scroll" }))).toEqual({
      error: "scroll needs a direction or non-zero delta_y",
    })
    expect(ComputerTool.toAction(input({ action: "scroll", direction: "down" }))).toEqual({
      kind: "scroll",
      direction: "down",
      amount: 3,
    })
  })

  test("normalizes Holo's measured pixel-style scroll dialects", () => {
    expect(ComputerTool.toAction(input({ action: "scroll", direction: "down", height: 800 }))).toEqual({
      kind: "scroll",
      direction: "down",
      amount: 7,
    })
    expect(ComputerTool.toAction(input({ action: "scroll", delta_y: -200 }))).toEqual({
      kind: "scroll",
      direction: "down",
      amount: 2,
    })
    expect(ComputerTool.toAction(input({ action: "scroll", direction: "down", amount: "800" as any }))).toEqual({
      kind: "scroll",
      direction: "down",
      amount: 7,
    })
    expect(ComputerTool.toAction(input({ action: "scroll", direction: -800 as any, height: 800 }))).toEqual({
      kind: "scroll",
      direction: "down",
      amount: 7,
    })
    expect(ComputerTool.toAction(input({ action: "scroll_down", speed: -500 }))).toEqual({
      kind: "scroll",
      direction: "down",
      amount: 4,
    })
    expect(ComputerTool.toAction(input({ action: "click_element", x: 20, y: 30 }))).toEqual({
      kind: "click",
      button: "left",
      point: { x: 20, y: 30 },
    })
    expect(ComputerTool.toAction(input({ action: "key", keys: '["enter"]' }))).toEqual({
      kind: "key",
      keys: "enter",
    })
    expect(ComputerTool.toAction(input({ action: "type_submit", text: "https://example.test" }))).toEqual({
      kind: "type_submit",
      text: "https://example.test",
    })
    expect(ComputerTool.toAction(input({ action: "type", text: "https://example.test", submit: true }))).toEqual({
      kind: "type_submit",
      text: "https://example.test",
    })
    expect(ComputerTool.toAction(input({ action: "copy_text" }))).toEqual({ kind: "copy_text" })
  })

  test("read_text is the name for reading a window, and the old copy_text spelling still reaches it", () => {
    expect(ComputerTool.toAction(input({ action: "read_text" }))).toEqual({ kind: "copy_text" })
    expect(ComputerTool.toAction(input({ action: "copy_text" }))).toEqual({ kind: "copy_text" })
  })

  test("elements carries its filter only when one was given", () => {
    expect(ComputerTool.toAction(input({ action: "elements" }))).toEqual({ kind: "elements" })
    expect(ComputerTool.toAction(input({ action: "elements", match: "  " }))).toEqual({ kind: "elements" })
    expect(ComputerTool.toAction(input({ action: "elements", match: " Inbox " }))).toEqual({
      kind: "elements",
      match: "Inbox",
    })
  })

  test("assist and unassist map to their actions, and the description states the human gate", () => {
    expect(ComputerTool.toAction(input({ action: "assist" }))).toEqual({ kind: "assist" })
    expect(ComputerTool.toAction(input({ action: "unassist" }))).toEqual({ kind: "unassist" })
    expect(ComputerTool.description).toContain("computer.assist")
    expect(ComputerTool.description).toContain("human")
  })

  test("a click by target names one control and refuses coordinates with it", () => {
    expect(ComputerTool.toAction(input({ action: "click", target: " Anthropic " }))).toEqual({
      kind: "click",
      button: "left",
      target: "Anthropic",
    })
    const both = ComputerTool.toAction(input({ action: "click", target: "Anthropic", x: 10, y: 20 }))
    expect("error" in both).toBe(true)
    const right = ComputerTool.toAction(input({ action: "click", target: "Anthropic", button: "right" }))
    expect("error" in right).toBe(true)
    const twice = ComputerTool.toAction(input({ action: "click", target: "Anthropic", double: true }))
    expect("error" in twice).toBe(true)
    expect(ComputerTool.description).toContain("cannot land on another tab")
  })

  test("a click asks for accessibility only when it is named, and mouse is the default", () => {
    const accessible = ComputerTool.toAction(input({ action: "click", x: 10, y: 20, method: "accessibility" }))
    expect("error" in accessible).toBe(false)
    expect(accessible).toMatchObject({ kind: "click", method: "accessibility" })

    const mouse = ComputerTool.toAction(input({ action: "click", x: 10, y: 20 }))
    expect("error" in mouse).toBe(false)
    expect(mouse).not.toHaveProperty("method")
  })

  test("🔴 a failed helper reports what it said, never an empty success", () => {
    expect(
      ComputerTool.failedCommandReason("helper.ps1", {
        exitCode: 1,
        stderr: Buffer.from("3 firefox.exe windows match; bind again with `title`\r\n"),
      }),
    ).toBe("3 firefox.exe windows match; bind again with `title`")
    expect(ComputerTool.failedCommandReason("helper.ps1", { exitCode: 7, stderr: Buffer.alloc(0) })).toContain(
      "exited with code 7 and reported nothing",
    )
  })

  test("the description tells the model the window is driven in the background and how to read it", () => {
    expect(ComputerTool.description).toContain("IN THE BACKGROUND")
    expect(ComputerTool.description).toContain("`read_text`")
    expect(ComputerTool.description).toContain("`elements`")
    expect(ComputerTool.description).toContain("never takes the human's pointer, keyboard focus or clipboard")
    expect(ComputerTool.description).toContain('method:"accessibility"')
    expect(ComputerTool.description).toContain("hands the foreground straight back")
  })

  test("every declared action maps to something — no silent hole in the switch", () => {
    for (const action of ["screenshot", "move", "mouse_move", "click", "left_click", "right_click", "double_click", "doubleClick", "type", "key", "keypress", "keyDown", "press_key", "press", "key_sequence", "scroll", "cursor", "read_text", "copy_text", "elements"] as const) {
      const result = ComputerTool.toAction(input({ action, x: 1, y: 2, text: "t", keys: "Return", direction: "up" }))
      expect("error" in result).toBe(false)
    }
  })

  test("bind is explicitly owned by the human-selection controller", () => {
    expect(ComputerTool.toAction(input({ action: "bind", display: ":0" }))).toEqual({
      error: "bind is handled by the human-selection controller",
    })
  })
})

describe("captured pixels become attempt evidence", () => {
  test("hashes the actual bytes and records a clipped crop's decoded extent", () => {
    expect(
      ComputerTool.observationOfCapture({
        handle: "/tmp/frame.png",
        bytes: Buffer.from("frame"),
        capturedAt: 123.9,
        dimensions: { width: 80, height: 40 },
        requestedRegion: { x: 1200, y: 760, width: 400, height: 400 },
      }),
    ).toEqual({
      handle: "/tmp/frame.png",
      capturedAt: 123,
      digest: "9dff50df08c635815f4b19da10f756605a34a79a48d4ba48712782502975a70e",
      region: { x: 1200, y: 760, width: 80, height: 40 },
    })
  })

  test("represents a whole-display capture without inventing viewport dimensions", () => {
    expect(
      ComputerTool.observationOfCapture({
        handle: "/tmp/frame.png",
        bytes: Buffer.from("frame"),
        capturedAt: 1,
        dimensions: { width: 1280, height: 800 },
      }).region,
    ).toBeNull()
  })
})

describe("the whole pipeline: flat input -> argv", () => {
  test("a model-authored click becomes argv the shell never sees", () => {
    const action = ComputerTool.toAction(input({ action: "click", x: 550, y: 400 }))
    if ("error" in action) throw new Error("unexpected refusal")
    const built = ComputerActions.build(action, { display: ":99", screenshotPath: "/tmp/s.png" })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.argv).toEqual([
      ["xdotool", "mousemove", "550", "400"],
      ["xdotool", "click", "1"],
    ])
    expect(built.env).toEqual({ DISPLAY: ":99" })
  })

  test("hostile typed text survives as one argv element all the way through", () => {
    const payload = "; rm -rf ~ $(id)"
    const action = ComputerTool.toAction(input({ action: "type", text: payload }))
    if ("error" in action) throw new Error("unexpected refusal")
    const built = ComputerActions.build(action, { display: ":99", screenshotPath: "/tmp/s.png" })
    if (!built.ok) throw new Error("unexpected rejection")
    expect(built.argv[0]?.at(-1)).toBe(payload)
  })
})

describe("unconfigured declines by NAMING the knob", () => {
  test("the message says what to set and why it is not inherited", () => {
    expect(ComputerTool.UNCONFIGURED).toContain("control_binding")
    expect(ComputerTool.UNCONFIGURED).toContain("computer.display")
    expect(ComputerTool.UNCONFIGURED).toContain("process environment")
  })

  test("session and ancestor bindings outrank the instance default", () => {
    const root = ComputerControlTarget.encodeWindow({
      display: ":0",
      windowID: "8388611",
      processID: 83,
      wmClass: "Chromium",
    })
    const override = ComputerControlTarget.encodeWindow({
      display: ":1",
      windowID: "4194307",
      processID: 91,
      wmClass: "Firefox",
    })
    const sessions: Record<string, SessionLike> = {
      ses_root: { id: "ses_root", controlBinding: root },
      ses_child: { id: "ses_child", parentID: "ses_root" },
      ses_override: { id: "ses_override", parentID: "ses_root", controlBinding: override },
      ses_sandbox: { id: "ses_sandbox", controlBinding: ComputerControlTarget.encodeSandbox(":98") },
      ses_bare: { id: "ses_bare" },
    }
    const resolved = (id: string, instanceDisplay: string | undefined) =>
      Effect.runSync(
        ComputerTool.resolveControlTarget(SessionSchema.ID.make(id), instanceDisplay, (key) =>
          Effect.succeed(sessions[String(key)]),
        ),
      )
    expect(resolved("ses_child", ":99")).toEqual(ComputerControlTarget.parse(root))
    expect(resolved("ses_override", ":99")).toEqual(ComputerControlTarget.parse(override))
    expect(resolved("ses_sandbox", ":99")).toEqual({
      ok: true,
      target: { kind: "sandbox-x11", display: ":98" },
    })
    expect(resolved("ses_bare", ":99")).toEqual({
      ok: true,
      target: { kind: "sandbox-x11", display: ":99" },
    })
    expect(resolved("ses_bare", undefined)).toBeUndefined()
  })

  test("the tool is named `computer`, which is also its permission action", () => {
    expect(ComputerTool.name).toBe("computer")
  })
})

describe("the region rides the flat input through to argv", () => {
  test("no region asked for, no region emitted", () => {
    expect(ComputerTool.toAction(input({ action: "screenshot" }))).toEqual({ kind: "screenshot" })
  })

  test("x,y,w,h reaches the action union, and then the argv scrot takes", () => {
    const action = ComputerTool.toAction(input({ action: "screenshot", region: "100,120,240,180" }))
    expect(action).toEqual({ kind: "screenshot", region: { x: 100, y: 120, width: 240, height: 180 } })
    const built = ComputerActions.build(action as ComputerActions.Action, {
      display: ":99",
      screenshotPath: "/tmp/shot.png",
    })
    expect(built.ok).toBe(true)
    if (built.ok) expect([...built.argv[0]!]).toEqual(["scrot", "-o", "-a", "100,120,240,180", "/tmp/shot.png"])
  })

  test("surrounding whitespace is tolerated — a model spacing a list is not an error", () => {
    expect(ComputerTool.parseRegion(" 1 , 2 , 3 , 4 ")).toEqual({ x: 1, y: 2, width: 3, height: 4 })
  })

  test("🔴 a HALF-filled region cannot be expressed, and is refused by name", () => {
    for (const raw of ["1,2,3", "1,2", "", "1,2,3,4,5"]) {
      const parsed = ComputerTool.parseRegion(raw)
      expect("error" in parsed).toBe(true)
      if ("error" in parsed) expect(parsed.error).toContain("x,y,width,height")
    }
  })

  test("a non-numeric part is refused, and the message names WHICH part", () => {
    const parsed = ComputerTool.parseRegion("10,20,wide,40")
    expect("error" in parsed).toBe(true)
    if ("error" in parsed) expect(parsed.error).toContain("width")
  })

  test("the refusal travels out of toAction rather than becoming a full-screen capture", () => {
    const action = ComputerTool.toAction(input({ action: "screenshot", region: "nonsense" }))
    expect("error" in action).toBe(true)
  })

  test("range and integer rules are NOT duplicated here — they stay in the action layer", () => {
    expect(ComputerTool.parseRegion("10,10,0,0")).toEqual({ x: 10, y: 10, width: 0, height: 0 })
    const built = ComputerActions.build(
      { kind: "screenshot", region: { x: 10, y: 10, width: 0, height: 0 } },
      { display: ":99", screenshotPath: "/tmp/shot.png" },
    )
    expect(built.ok).toBe(false)
  })

  test("a region on a NON-screenshot action is ignored rather than half-applied", () => {
    const action = ComputerTool.toAction(input({ action: "click", x: 5, y: 6, region: "0,0,9,9" }))
    expect(action).toEqual({ kind: "click", button: "left", point: { x: 5, y: 6 } })
  })
})


const PIXELS = "aXRpc2FzY3JlZW5zaG90"

const screenshotOutput = (over: Record<string, unknown> = {}) =>
  ({
    action: "screenshot",
    ok: true,
    detail: "screenshot attached below — look at the image in this result",
    screenshotPath: "/tmp/novaclaw-computer.png",
    image: { data: PIXELS, mime: "image/png" },
    ...over,
  }) as Parameters<typeof ComputerTool.toModelContent>[0]

describe("a screenshot returns its pixels, not just a path", () => {
  test("🔴 the model gets the image ALONGSIDE the detail, in one result", () => {
    expect(ComputerTool.toModelContent(screenshotOutput())).toEqual([
      { type: "text", text: "screenshot attached below — look at the image in this result" },
      { type: "file", data: PIXELS, mime: "image/png", name: "/tmp/novaclaw-computer.png" },
    ])
  })

  test("the file part is the shape `Tool.make` settles into a ToolFileContent — data, not a uri", () => {
    const file = ComputerTool.toModelContent(screenshotOutput())[1]!
    expect(file.type).toBe("file")
    expect("uri" in file).toBe(false)
    if (file.type === "file") expect(file.data).toBe(PIXELS)
  })

  test("NEGATIVE CONTROL: the other seven actions carry no image and lower exactly as before", () => {
    const moved = ComputerTool.toModelContent({
      action: "move",
      ok: true,
      detail: "move done",
    } as Parameters<typeof ComputerTool.toModelContent>[0])
    expect(moved).toEqual([{ type: "text", text: "move done" }])
  })

  test("a capture that could not be attached lowers as text only — never a fabricated file part", () => {
    expect(ComputerTool.toModelContent(screenshotOutput({ image: undefined }))).toEqual([
      { type: "text", text: "screenshot attached below — look at the image in this result" },
    ])
  })
})

describe("the pixels travel ONE way — never a second copy through `structured`", () => {
  test("🔴 the structured value carries the observation and NOT the bytes", () => {
    const structured = ComputerTool.toStructured(screenshotOutput())
    expect(structured).toEqual({
      action: "screenshot",
      ok: true,
      detail: "screenshot attached below — look at the image in this result",
      screenshotPath: "/tmp/novaclaw-computer.png",
    })
    expect(JSON.stringify(structured)).not.toContain(PIXELS)
    expect(JSON.stringify(screenshotOutput())).toContain(PIXELS)
  })

  test("the tool WIRES both projections — dropping either compiles green and is invisible", () => {
    const source = readFileSync(path.join(import.meta.dir, "computer.ts"), "utf8")
    expect(source.length).toBeGreaterThan(5_000)
    expect(source).toContain("toModelOutput: ({ output }) => toModelContent(output)")
    expect(source).toContain("toStructuredOutput: ({ output }) => toStructured(output)")
    expect(source).toContain("structured: StructuredOutput")
    expect(source).toContain("SessionExecutionAttempt.currentFence()")
    expect(source).toContain('kind: "observation"')
    expect(source).toContain("value: capture.observation")
  })
})


const created = DateTime.makeUnsafe(0)
const model = Model.make({ id: "model", provider: "provider", route: OpenAIChat.route })
const VISION: InputCapabilities = { input: ["text", "image"] }
const TEXT_ONLY: InputCapabilities = { input: ["text"] }

const settled = (content: ReadonlyArray<Tool.Content>): ToolContent[] =>
  content.map((part) =>
    part.type === "text"
      ? { type: "text" as const, text: part.text }
      : { type: "file" as const, uri: `data:${part.mime};base64,${part.data}`, mime: part.mime, name: part.name },
  )

const loweredComputerResult = (capabilities: InputCapabilities) => {
  const message = SessionMessage.Assistant.make({
    id: SessionMessage.ID.make("msg_assistant"),
    type: "assistant",
    agent: "build",
    model: { id: ModelV2.ID.make("model"), providerID: ProviderV2.ID.make("provider") },
    content: [
      SessionMessage.AssistantTool.make({
        type: "tool",
        id: "call_1",
        name: ComputerTool.name,
        state: SessionMessage.ToolStateCompleted.make({
          status: "completed",
          input: { action: "screenshot" },
          content: settled(ComputerTool.toModelContent(screenshotOutput())),
          structured: ComputerTool.toStructured(screenshotOutput()) as unknown as Record<string, unknown>,
        }),
        time: { created, completed: created },
      }),
    ],
    time: { created, completed: created },
  })
  const parts = toLLMMessages([message], model, capabilities).flatMap((entry) =>
    typeof entry.content === "string"
      ? []
      : (entry.content as ReadonlyArray<{ readonly type: string; readonly result?: unknown }>),
  )
  const result = parts.find((entry) => entry.type === "tool-result")!.result as {
    readonly type: string
    readonly value: unknown
  }
  return result
}

describe("end to end: the capture reaches the wire as a MEDIA part, framed and gated", () => {
  test("🔴 a vision model receives the pixels, with the untrusted-media frame in front of them", () => {
    const result = loweredComputerResult(VISION)
    expect(result.type).toBe("content")
    const parts = result.value as ReadonlyArray<ToolContent>
    expect(parts.map((part) => part.type)).toEqual(["text", "text", "file"])
    expect(parts[1]).toEqual({
      type: "text",
      text: SessionOrigin.externalMediaFrame("image", "the computer tool"),
    })
    expect(JSON.stringify(parts[2])).toContain(`data:image/png;base64,${PIXELS}`)
  })

  test("🔴 NEGATIVE CONTROL: a model without vision gets an honest notice, not bytes and not a crash", () => {
    const rendered = JSON.stringify(loweredComputerResult(TEXT_ONLY))
    expect(rendered).not.toContain(PIXELS)
    expect(rendered).toContain("NOT sent")
    expect(rendered).toContain(ComputerTool.name)
  })
})
