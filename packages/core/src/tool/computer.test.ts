import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { DateTime, Effect, Schema } from "effect"
import { Model, type ToolContent } from "@novaclaw/llm"
import * as OpenAIChat from "@novaclaw/llm/protocols/openai-compatible-chat"
import { ComputerTool } from "./computer"
import { Tool } from "./tool"
import type { Desktop } from "../desktop/desktop"
import { ModelV2 } from "../model"
import { ProviderV2 } from "../provider"
import { SessionMessage } from "../session/message"
import { type SessionLike } from "../session/config-resolve"
import { SessionSchema } from "../session/schema"
import { SessionOrigin } from "../session/origin"
import { toLLMMessages, type InputCapabilities } from "../session/runner/to-llm-message"

const input = (over: Partial<ComputerTool.Input>): ComputerTool.Input =>
  ({ action: "screenshot", ...over }) as ComputerTool.Input

const window = (over: Partial<Desktop.Window> = {}): Desktop.Window => ({
  id: "server:100",
  machine: "server",
  handle: "100",
  pid: 42,
  executable: "firefox.exe",
  commandLine: '"C:\\Program Files\\Mozilla Firefox\\firefox.exe"',
  cwd: "C:\\Program Files\\Mozilla Firefox",
  title: "Inbox - Gmail - Mozilla Firefox",
  x: 10,
  y: 20,
  width: 1000,
  height: 500,
  minimized: false,
  covered: false,
  foreground: false,
  ...over,
})

describe("flat input becomes an action, or an honest refusal", () => {
  test("a move without coordinates is refused, not defaulted to a corner", () => {
    expect(ComputerTool.toAction(input({ action: "move" }))).toEqual({ error: "move needs both x and y" })
    expect(ComputerTool.toAction(input({ action: "move", x: 10 }))).toEqual({ error: "move needs both x and y" })
    expect(ComputerTool.toAction(input({ action: "move", x: 10, y: 20 }))).toEqual({ kind: "move", point: { x: 10, y: 20 } })
  })

  test("a click without coordinates is legal — it clicks where the pointer already is", () => {
    expect(ComputerTool.toAction(input({ action: "click" }))).toEqual({ kind: "click", button: "left", count: 1 })
    expect(ComputerTool.toAction(input({ action: "click", button: "right", x: 1, y: 2 }))).toEqual({
      kind: "click",
      button: "right",
      count: 1,
      point: { x: 1, y: 2 },
    })
  })

  test("type and key refuse rather than sending nothing", () => {
    expect(ComputerTool.toAction(input({ action: "type" }))).toEqual({ error: "type needs text" })
    expect(ComputerTool.toAction(input({ action: "key" }))).toEqual({ error: "key needs keys" })
    expect(ComputerTool.toAction(input({ action: "type", text: "hi" }))).toEqual({ kind: "type", text: "hi", submit: false })
  })

  test("normalizes the computer-use keyboard dialects observed from Holo", () => {
    expect(ComputerTool.toAction(input({ action: "keypress", keys: ["CTRL", "O"] }))).toEqual({ kind: "key", keys: "CTRL+O" })
    expect(ComputerTool.toAction(input({ action: "keyDown", buttons: ["ctrl", "o"] }))).toEqual({ kind: "key", keys: "ctrl+o" })
    expect(ComputerTool.toAction(input({ action: "key", button: "ctrl o" }))).toEqual({ kind: "key", keys: "ctrl+o" })
    expect(ComputerTool.toAction(input({ action: "click", button: "ctrl o" }))).toEqual({
      error: "click button must be left, middle, or right — got ctrl o",
    })
    expect(ComputerTool.toAction(input({ action: "press_key", key: "enter" }))).toEqual({ kind: "key", keys: "enter" })
    expect(ComputerTool.toAction(input({ action: "left_click", x: 10, y: 20 }))).toEqual({
      kind: "click",
      button: "left",
      count: 1,
      point: { x: 10, y: 20 },
    })
    expect(ComputerTool.toAction(input({ action: "click", double: true, x: 540, y: 445 }))).toEqual({
      kind: "click",
      button: "left",
      count: 2,
      point: { x: 540, y: 445 },
    })
  })

  test("decodes Holo's numeric-string coordinates but not invented null spellings", () => {
    const decoded = Schema.decodeUnknownSync(ComputerTool.Input)({ action: "click", x: "280", y: "480" })
    expect(ComputerTool.toAction(decoded)).toEqual({ kind: "click", button: "left", count: 1, point: { x: 280, y: 480 } })
    expect(() => Schema.decodeUnknownSync(ComputerTool.Input)({ action: "click", x: "None", y: "480" })).toThrow()
  })

  test("scroll needs a direction but defaults its amount, and normalizes pixel-style dialects", () => {
    expect(ComputerTool.toAction(input({ action: "scroll" }))).toEqual({ error: "scroll needs a direction or non-zero delta_y" })
    expect(ComputerTool.toAction(input({ action: "scroll", direction: "down" }))).toEqual({ kind: "scroll", direction: "down", amount: 3 })
    expect(ComputerTool.toAction(input({ action: "scroll", direction: "down", height: 800 }))).toEqual({ kind: "scroll", direction: "down", amount: 7 })
    expect(ComputerTool.toAction(input({ action: "scroll", delta_y: -200 }))).toEqual({ kind: "scroll", direction: "down", amount: 2 })
    expect(ComputerTool.toAction(input({ action: "scroll_down", speed: -500 }))).toEqual({ kind: "scroll", direction: "down", amount: 4 })
    expect(ComputerTool.toAction(input({ action: "scroll", direction: "up", amount: 0.2 }))).toEqual({ kind: "scroll", direction: "up", amount: 1 })
  })

  test("read_text is the name for reading a window, and the old copy_text spelling still reaches it", () => {
    expect(ComputerTool.toAction(input({ action: "read_text" }))).toEqual({ kind: "read_text" })
    expect(ComputerTool.toAction(input({ action: "copy_text" }))).toEqual({ kind: "read_text" })
  })

  test("windows and elements carry their filter only when one was given", () => {
    expect(ComputerTool.toAction(input({ action: "elements" }))).toEqual({ kind: "elements" })
    expect(ComputerTool.toAction(input({ action: "elements", match: "  " }))).toEqual({ kind: "elements" })
    expect(ComputerTool.toAction(input({ action: "elements", match: " Inbox " }))).toEqual({ kind: "elements", match: "Inbox" })
    expect(ComputerTool.toAction(input({ action: "windows", match: " firefox " }))).toEqual({ kind: "windows", match: "firefox" })
    expect(ComputerTool.toAction(input({ action: "list_windows" }))).toEqual({ kind: "windows" })
  })

  test("assist and unassist map to one action with a direction, and the description states the human gate", () => {
    expect(ComputerTool.toAction(input({ action: "assist" }))).toEqual({ kind: "assist", on: true })
    expect(ComputerTool.toAction(input({ action: "unassist" }))).toEqual({ kind: "assist", on: false })
    expect(ComputerTool.description).toContain("computer.assist")
  })

  test("a click by target invokes one control and refuses coordinates, buttons and doubles with it", () => {
    expect(ComputerTool.toAction(input({ action: "click", target: " Anthropic " }))).toEqual({ kind: "invoke", target: "Anthropic" })
    for (const over of [{ x: 10, y: 20 }, { button: "right" }, { double: true }] as const) {
      const refused = ComputerTool.toAction(input({ action: "click", target: "Anthropic", ...over }))
      expect("error" in refused).toBe(true)
    }
  })

  test("a click asks for accessibility only when it is named", () => {
    expect(ComputerTool.toAction(input({ action: "click", x: 10, y: 20, method: "accessibility" }))).toMatchObject({ accessibility: true })
    expect(ComputerTool.toAction(input({ action: "click", x: 10, y: 20 }))).not.toHaveProperty("accessibility")
  })

  test("every declared action maps to something — no silent hole in the switch", () => {
    for (const action of ComputerTool.Input.fields.action.literals) {
      const result = ComputerTool.toAction(input({ action, x: 1, y: 2, text: "t", keys: "Return", direction: "up" }))
      expect("error" in result).toBe(false)
    }
  })

  test("the description teaches the window list, reading before answering, and the queue", () => {
    for (const phrase of ["windows:", "pid", "cwd", "command line", "read_text", "read before answering", "target", "one action at a time per screen", "raised briefly", "saved as PNG"])
      expect(ComputerTool.description).toContain(phrase)
  })
})

describe("the 0–1000 grid becomes pixels of what the agent looked at", () => {
  const area = { x: 0, y: 0, width: 1435, height: 900 }

  test("the grid's ends are the area's first and last pixel, never one past it", () => {
    expect(ComputerTool.gridToPixels({ x: 0, y: 0 }, area)).toEqual({ x: 0, y: 0 })
    expect(ComputerTool.gridToPixels({ x: 1000, y: 1000 }, area)).toEqual({ x: 1434, y: 899 })
    expect(ComputerTool.gridToPixels({ x: 500, y: 500 }, area)).toEqual({ x: 718, y: 450 })
  })

  test("🔴 a point off the grid is refused, not clamped into a different click", () => {
    expect(ComputerTool.gridToPixels({ x: 1200, y: 10 }, area)).toEqual({ error: "x=1200 is outside the 0–1000 grid" })
    expect(ComputerTool.gridToPixels({ x: 10, y: -1 }, area)).toEqual({ error: "y=-1 is outside the 0–1000 grid" })
  })

  test("a region on the grid covers at least the pixels it names", () => {
    expect(ComputerTool.regionToPixels({ x: 0, y: 0, width: 1000, height: 1000 }, area)).toEqual({ x: 0, y: 0, width: 1435, height: 900 })
    expect(ComputerTool.regionToPixels({ x: 500, y: 500, width: 100, height: 100 }, area)).toEqual({ x: 717, y: 450, width: 144, height: 90 })
    expect(ComputerTool.regionToPixels({ x: 900, y: 0, width: 200, height: 10 }, area)).toEqual({ error: "region must lie inside the 0–1000 grid" })
    expect(ComputerTool.regionToPixels({ x: 1, y: 1, width: 0, height: 5 }, area)).toEqual({ error: "region width and height must be above 0" })
  })

  test("region text parsing names the part that is wrong", () => {
    expect(ComputerTool.parseRegion(" 1 , 2 , 3 , 4 ")).toEqual({ x: 1, y: 2, width: 3, height: 4 })
    for (const raw of ["1,2,3", "", "1,2,3,4,5"]) expect(ComputerTool.parseRegion(raw)).toMatchObject({ error: expect.stringContaining("x,y,width,height") })
    expect(ComputerTool.parseRegion("10,20,wide,40")).toMatchObject({ error: expect.stringContaining("width") })
    expect("error" in ComputerTool.toAction(input({ action: "screenshot", region: "nonsense" }))).toBe(true)
  })
})

describe("picking and remembering a window", () => {
  const listed = [
    window(),
    window({ id: "server:200", handle: "200", pid: 42, title: "arXiv - Mozilla Firefox" }),
    window({ id: "server:300", handle: "300", pid: 77, executable: "notepad.exe", title: "notes.txt - Notepad" }),
    window({ id: "dev_ab12cd34:9", machine: "dev_ab12cd34", handle: "9", pid: 5, executable: "chrome.exe", title: "Amazon.de" }),
  ]

  test("bind finds exactly one window by program, title or pid", () => {
    expect(ComputerTool.pickWindow(listed, { app: "NOTEPAD.EXE" })).toMatchObject({ id: "server:300" })
    expect(ComputerTool.pickWindow(listed, { app: "firefox.exe", title: "arxiv" })).toMatchObject({ id: "server:200" })
    expect(ComputerTool.pickWindow(listed, { pid: 5 })).toMatchObject({ id: "dev_ab12cd34:9" })
  })

  test("🔴 an ambiguous bind lists the candidates by id instead of guessing", () => {
    const refused = ComputerTool.pickWindow(listed, { app: "firefox.exe" })
    if (!("error" in refused)) throw new Error("an ambiguous bind must be refused")
    expect(refused.error).toContain("2 windows match")
    expect(refused.error).toContain("server:100")
    expect(refused.error).toContain("server:200")
    expect(ComputerTool.pickWindow(listed, {})).toMatchObject({ error: expect.stringContaining("`window`") })
    expect(ComputerTool.pickWindow(listed, { app: "word.exe" })).toMatchObject({ error: expect.stringContaining("`windows`") })
  })

  test("a binding round-trips and an old-format binding is not mistaken for one", () => {
    const encoded = ComputerTool.encodeBinding(window())
    expect(ComputerTool.parseBinding(encoded)).toEqual({ window: "server:100", pid: 42, executable: "firefox.exe" })
    expect(ComputerTool.parseBinding("windows-window:100:42:firefox.exe")).toBeUndefined()
    expect(ComputerTool.parseBinding("x11-sandbox:%3A99")).toBeUndefined()
  })

  test("a session inherits its ancestor's binding and its own outranks it", () => {
    const root = ComputerTool.encodeBinding(window())
    const own = ComputerTool.encodeBinding(window({ id: "server:300", pid: 77, executable: "notepad.exe" }))
    const sessions: Record<string, SessionLike> = {
      ses_root: { id: "ses_root", controlBinding: root },
      ses_child: { id: "ses_child", parentID: "ses_root" },
      ses_own: { id: "ses_own", parentID: "ses_root", controlBinding: own },
      ses_bare: { id: "ses_bare" },
    }
    const resolved = (id: string) =>
      Effect.runSync(ComputerTool.resolveBinding(SessionSchema.ID.make(id), (key) => Effect.succeed(sessions[String(key)])))
    expect(resolved("ses_child")).toBe(root)
    expect(resolved("ses_own")).toBe(own)
    expect(resolved("ses_bare")).toBeUndefined()
  })

  test("the window list shows what an agent needs to recognise its own program", () => {
    const text = ComputerTool.listWindows(
      { windows: listed, unreachable: [] },
      [
        { id: "server", label: "laptop", platform: "windows", local: true },
        { id: "dev_ab12cd34", label: "phone-box", platform: "windows", local: false },
      ],
    )
    expect(text).toContain("server — laptop (this server, windows)")
    expect(text).toContain("dev_ab12cd34 — phone-box (connected client, windows)")
    expect(text).toContain("server:300 · pid 77 · notepad.exe")
    expect(text).toContain("cwd C:\\Program Files\\Mozilla Firefox")
    expect(text).toContain('cmd "C:\\Program Files\\Mozilla Firefox\\firefox.exe"')
    expect(ComputerTool.listWindows({ windows: listed, unreachable: [] }, [{ id: "server", label: "l", platform: "windows", local: true }], "77")).not.toContain("firefox.exe ·")
  })

  test("an unreachable machine is reported, not silently left out", () => {
    const text = ComputerTool.listWindows(
      { windows: [], unreachable: [{ machine: "dev_ab12cd34", reason: "The client disconnected." }] },
      [{ id: "dev_ab12cd34", label: "phone-box", platform: "windows", local: false }],
    )
    expect(text).toContain("unreachable: The client disconnected.")
  })

  test("🔴 an agent with nothing chosen is told how to choose, with no internal names", () => {
    const text = ComputerTool.unbound()
    expect(text).toContain('"windows"')
    expect(text).toContain('"bind"')
    expect(text).not.toContain("control_binding")
    expect(ComputerTool.DESKTOP_OFF).toContain("Settings")
    expect(ComputerTool.name).toBe("computer")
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
    expect(source).toContain("value: observationOfCapture(")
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
