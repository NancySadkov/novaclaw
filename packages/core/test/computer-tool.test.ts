import { afterAll, beforeAll, describe, expect } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { AppNodeBuilder } from "@novaclaw/core/effect/app-node-builder"
import { LayerNode } from "@novaclaw/core/effect/layer-node"
import { Config } from "@novaclaw/core/config"
import { Desktop } from "@novaclaw/core/desktop/desktop"
import { Image } from "@novaclaw/core/image"
import { Offline } from "@novaclaw/core/offline"
import { SessionV2 } from "@novaclaw/core/session"
import { SessionComponentRegistry } from "@novaclaw/core/session/component-registry"
import { SessionExecutionAttempt } from "@novaclaw/core/session/execution-attempt"
import { SessionStore } from "@novaclaw/core/session/store"
import { ComputerTool } from "@novaclaw/core/tool/computer"
import { ToolRegistry } from "@novaclaw/core/tool/registry"
import { Access } from "@novaclaw/core/access"
import { Location } from "@novaclaw/core/location"
import { LocationMutation } from "@novaclaw/core/location-mutation"
import { AbsolutePath } from "@novaclaw/core/schema"
import { ToolOutputStore } from "@novaclaw/core/tool-output-store"
import { allowAll } from "./lib/access"
import { location } from "./fixture/location"
import { testEffect } from "./lib/effect"
import { executeTool, toolIdentity } from "./lib/tool"

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-computer-tool-"))
const scratchRootBefore = process.env["NOVACLAW_SCRATCH_ROOT"]

beforeAll(() => {
  process.env["NOVACLAW_SCRATCH_ROOT"] = scratch
})

afterAll(() => {
  if (scratchRootBefore === undefined) delete process.env["NOVACLAW_SCRATCH_ROOT"]
  else process.env["NOVACLAW_SCRATCH_ROOT"] = scratchRootBefore
  fs.rmSync(scratch, { recursive: true, force: true })
})

const sessionID = SessionV2.ID.make("ses_computer_tool")

const row = (over: Partial<Desktop.Window>): Desktop.Window => ({
  id: "server:100",
  machine: "server",
  handle: "100",
  pid: 42,
  executable: "firefox.exe",
  commandLine: "firefox.exe",
  cwd: "C:\\",
  title: "Inbox - Gmail",
  x: 100,
  y: 50,
  width: 1000,
  height: 500,
  minimized: false,
  covered: true,
  foreground: false,
  ...over,
})

const state = {
  windows: [] as Desktop.Window[],
  binding: undefined as string | undefined,
  sent: [] as { window: string; input: Desktop.Input }[],
  captured: [] as { target: Desktop.Target; region?: Desktop.Rect }[],
  pointedAt: [] as { x: number; y: number }[],
  observations: 0,
  serverOn: true,
}

const reset = (windows: Desktop.Window[]) => {
  state.windows = windows
  state.binding = undefined
  state.sent = []
  state.captured = []
  state.pointedAt = []
  state.observations = 0
  state.serverOn = true
}

const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000020000000208060000007", "hex")

const fakeDesktop: Desktop.Interface = {
  machines: () => Effect.succeed([{ id: "server", label: "laptop", platform: "windows", local: true }]),
  windows: () => Effect.succeed({ windows: state.windows, unreachable: [] }),
  window: (_caller, id) => {
    const found = state.windows.find((window) => window.id === id)
    return found ? Effect.succeed(found) : Effect.fail(new Desktop.DesktopError({ message: "window no longer exists" }))
  },
  screen: () => Effect.succeed({ x: 0, y: 0, width: 2000, height: 1000 }),
  windowAt: (_caller, _machine, point) => {
    state.pointedAt.push(point)
    const found = state.windows.find(
      (window) => point.x >= window.x && point.y >= window.y && point.x < window.x + window.width && point.y < window.y + window.height,
    )
    return found ? Effect.succeed(found) : Effect.fail(new Desktop.DesktopError({ message: "no window is at that point" }))
  },
  capture: (_caller, target, region) => {
    state.captured.push({ target, ...(region === undefined ? {} : { region }) })
    return Effect.succeed({ png: PNG, width: 1000, height: 500, flashed: "window" in target, flashMs: "window" in target ? 190 : 0 })
  },
  send: (_caller, window, input) => {
    state.sent.push({ window, input })
    return Effect.succeed(input.kind === "invoke" ? `invoked "${input.name}"` : "done")
  },
  readText: () => Effect.succeed("Revolut: your card payment of 89.00 EUR was declined"),
  elements: () => Effect.succeed('page "Inbox"\n480,260 row "Revolut"'),
  assist: () => Effect.succeed("assisting"),
}

const it = testEffect(
  AppNodeBuilder.build(LayerNode.group([ToolRegistry.node, ToolRegistry.toolsNode, ComputerTool.node]), [
    [ToolOutputStore.node, ToolOutputStore.nodeWithoutConfig],
    [Access.node, allowAll],
    [Location.node, Layer.succeed(Location.Service, Location.Service.of(location({ directory: AbsolutePath.make(process.cwd()) })))],
    [LocationMutation.node, Layer.mock(LocationMutation.Service)({})],
    [Desktop.node, Layer.succeed(Desktop.Service, Desktop.Service.of(fakeDesktop))],
    [
      Config.node,
      Layer.mock(Config.Service)({
        entries: () =>
          Effect.succeed(
            state.serverOn ? [] : [new Config.Document({ type: "document", info: { computer: { desktop: false } } as never })],
          ),
      }),
    ],
    [
      Image.node,
      Layer.mock(Image.Service)({
        normalize: (_name: string, content: unknown) => Effect.succeed(content),
        inspect: () => Effect.succeed({ width: 1000, height: 500 }),
      } as never),
    ],
    [
      SessionStore.node,
      Layer.mock(SessionStore.Service)({
        get: (id) =>
          Effect.succeed({
            id,
            location: { directory: process.cwd() },
            ...(state.binding === undefined ? {} : { controlBinding: state.binding }),
          } as never),
      }),
    ],
    [
      SessionComponentRegistry.node,
      Layer.mock(SessionComponentRegistry.Service)({
        put: (input: { readonly kind: string; readonly value?: unknown }) =>
          Effect.sync(() => {
            if (input.kind === "control_binding") state.binding = String(input.value)
            if (input.kind === "observation") state.observations++
            return {} as never
          }),
        remove: (input: { readonly kind: string }) =>
          Effect.sync(() => {
            if (input.kind === "control_binding") state.binding = undefined
            return true
          }),
      } as never),
    ],
    [Offline.node, Layer.mock(Offline.Service)({ policy: { enabled: false } } as never)],
  ]),
)

const attempt: SessionExecutionAttempt.CurrentInterface = {
  fence: { attemptID: "exe_computer", generation: 1 } as never,
  advance: () => Effect.void,
  toolDispatched: () => Effect.void,
  toolSettled: () => Effect.void,
  providerStarted: () => Effect.void,
  providerToolProtocol: () => Effect.void,
  providerSettled: () => Effect.void,
  servedBy: () => Effect.void,
  providerRecovery: () => Effect.succeed(undefined),
}

const call = (id: string, input: Record<string, unknown>) =>
  Effect.gen(function* () {
    const registry = yield* ToolRegistry.Service
    const result = yield* executeTool(registry, {
      sessionID,
      ...toolIdentity,
      call: { type: "tool-call" as const, id, name: ComputerTool.name, input },
    }).pipe(Effect.provideService(SessionExecutionAttempt.Current, attempt))
    return { text: JSON.stringify(result.value), result }
  })

describe("the computer tool drives windows only through the Desktop module", () => {
  it.effect("windows lists every window with the facts an agent needs to recognise its own", () =>
    Effect.gen(function* () {
      reset([row({}), row({ id: "server:300", handle: "300", pid: 77, executable: "notepad.exe", title: "notes.txt" })])
      const { text } = yield* call("c1", { action: "windows" })
      expect(text).toContain("server:100 · pid 42 · firefox.exe")
      expect(text).toContain("server:300 · pid 77 · notepad.exe")
    }),
  )

  it.effect("bind by program stores the window, and later clicks by name go to it", () =>
    Effect.gen(function* () {
      reset([row({}), row({ id: "server:300", handle: "300", pid: 77, executable: "notepad.exe", title: "notes.txt" })])
      const bound = yield* call("c2", { action: "bind", app: "notepad.exe" })
      expect(bound.text).toContain("server:300")
      expect(ComputerTool.parseBinding(state.binding!)).toEqual({ window: "server:300", pid: 77, executable: "notepad.exe" })
      yield* call("c3", { action: "click", target: "Save" })
      expect(state.sent).toEqual([{ window: "server:300", input: { kind: "invoke", name: "Save" } }])
    }),
  )

  it.effect("a grid click on the bound window becomes that window's pixels", () =>
    Effect.gen(function* () {
      reset([row({})])
      yield* call("c4", { action: "bind", window: "server:100" })
      yield* call("c5", { action: "click", x: 500, y: 1000 })
      expect(state.sent[0]).toEqual({ window: "server:100", input: { kind: "click", button: "left", count: 1, x: 500, y: 499 } })
    }),
  )

  it.effect("🔴 a screenshot is saved as a file, attached, recorded as evidence, and says it was raised", () =>
    Effect.gen(function* () {
      reset([row({})])
      yield* call("c6", { action: "bind", window: "server:100" })
      const { text, result } = yield* call("c7", { action: "screenshot", region: "0,0,500,500" })
      expect(state.captured).toEqual([{ target: { window: "server:100" }, region: { x: 0, y: 0, width: 500, height: 250 } }])
      expect(text).toContain("raised for 0.2 s")
      const saved = /saved to ([^,"]+\.png)/.exec(text)?.[1]?.replace(/\\\\/g, "\\")
      expect(saved).toBeDefined()
      expect(saved!.startsWith(scratch)).toBe(true)
      expect(path.basename(path.dirname(saved!))).toBe("screenshots")
      expect(fs.readFileSync(saved!)).toEqual(PNG)
      expect(state.observations).toBe(1)
      expect(JSON.stringify(result)).toContain("image/png")
    }),
  )

  it.effect("🔴 a bound window whose handle now belongs to another program is refused, not driven", () =>
    Effect.gen(function* () {
      reset([row({})])
      yield* call("c8", { action: "bind", window: "server:100" })
      state.windows = [row({ pid: 999, executable: "evil.exe" })]
      const { text } = yield* call("c9", { action: "type", text: "secret" })
      expect(text).toContain("now belongs to evil.exe")
      expect(state.sent).toEqual([])
    }),
  )

  it.effect("with nothing bound, a click finds the window under that point and typing follows it", () =>
    Effect.gen(function* () {
      reset([row({})])
      yield* call("c10", { action: "click", x: 300, y: 300 })
      expect(state.pointedAt).toEqual([{ x: 600, y: 300 }])
      expect(state.sent[0]).toEqual({ window: "server:100", input: { kind: "click", button: "left", count: 1, x: 500, y: 250 } })
      yield* call("c11", { action: "type", text: "hello" })
      expect(state.sent[1]).toEqual({ window: "server:100", input: { kind: "type", text: "hello", submit: false } })
    }),
  )

  it.effect("read_text comes back framed as untrusted content from a named window", () =>
    Effect.gen(function* () {
      reset([row({})])
      const { text } = yield* call("c12", { action: "read_text", window: "server:100" })
      expect(text).toContain("89.00 EUR")
      expect(text).toContain("firefox.exe")
    }),
  )

  it.effect("unbind forgets the window", () =>
    Effect.gen(function* () {
      reset([row({})])
      yield* call("c13", { action: "bind", window: "server:100" })
      yield* call("c14", { action: "unbind" })
      expect(state.binding).toBeUndefined()
      const { text } = yield* call("c15", { action: "key", keys: "Return" })
      expect(text).toContain("No window is chosen for this chat")
      expect(state.sent).toEqual([])
    }),
  )

  it.effect("🔴 with the server's screen switched off, nothing on it is listed or touched", () =>
    Effect.gen(function* () {
      reset([row({})])
      state.serverOn = false
      const listed = yield* call("c16", { action: "windows" })
      expect(listed.text).toContain("switched off")
      expect(listed.text).not.toContain("server:100")
      const shot = yield* call("c17", { action: "screenshot" })
      expect(shot.text).toContain("switched off")
      const typed = yield* call("c18", { action: "type", window: "server:100", text: "x" })
      expect(typed.text).toContain("switched off")
      expect(state.captured).toEqual([])
      expect(state.sent).toEqual([])
    }),
  )
})
