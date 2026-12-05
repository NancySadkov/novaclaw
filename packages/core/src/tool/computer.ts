export * as ComputerTool from "./computer"

import { Directory } from "../util/directory"
import { ToolFailure } from "@novaclaw/llm"
import { Effect, Layer, Schema } from "effect"
import fs from "node:fs/promises"
import path from "node:path"
import { createHash } from "node:crypto"
import { makeLocationNode } from "../effect/app-node"
import { Config } from "../config"
import { ConfigComputer } from "../config/computer"
import { Desktop } from "../desktop/desktop"
import { Image } from "../image"
import { Offline } from "../offline"
import { Scratch } from "../scratch"
import { EFFECTIVE_CONFIG_DEFAULTS, resolveSessionConfig, type SessionLike } from "../session/config-resolve"
import { SessionComponentRegistry } from "../session/component-registry"
import { SessionExecutionAttempt } from "../session/execution-attempt"
import { SessionOrigin } from "../session/origin"
import { SessionSchema } from "../session/schema"
import { SessionStore } from "../session/store"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "computer"

export const description =
  "Desktop control. windows: list windows with id, machine, pid, program, title, cwd, command line. " +
  "bind: chat default window by id, app, title or pid; any action takes window for once. " +
  "read_text: window text, read before answering. elements: clickable names; click target by name. " +
  "x, y, region: 0-1000 grid of last picture. screenshot: attached and saved as PNG, path in result. " +
  "Background input; covered windows raised briefly to draw; one action at a time per screen. " +
  "close: ask window to close. assist/unassist: background input for programs listed in computer.assist. " +
  "Click success proves nothing: verify by reading"

export const ACTIONS = [
  "windows",
  "bind",
  "unbind",
  "screenshot",
  "read_text",
  "elements",
  "click",
  "double_click",
  "right_click",
  "move",
  "type",
  "type_submit",
  "key",
  "scroll",
  "close",
  "assist",
  "unassist",
] as const

const ALIASES = [
  "list_windows",
  "mouse_move",
  "click_element",
  "left_click",
  "doubleClick",
  "keypress",
  "keyDown",
  "press_key",
  "press",
  "key_sequence",
  "scroll_down",
  "copy_text",
] as const

const Coordinate = Schema.Union([Schema.Finite, Schema.FiniteFromString])

export const Input = Schema.Struct({
  action: Schema.Literals([...ACTIONS, ...ALIASES]).annotate({ description: "Action" }),
  window: Schema.String.pipe(Schema.optional).annotate({
    description: 'Window id, e.g. "server:3409162"',
  }),
  app: Schema.String.pipe(Schema.optional).annotate({
    description: 'bind: program file, e.g. "firefox.exe"',
  }),
  title: Schema.String.pipe(Schema.optional).annotate({
    description: "bind: part of title",
  }),
  pid: Coordinate.pipe(Schema.optional).annotate({ description: "bind: owning pid" }),
  machine: Schema.String.pipe(Schema.optional).annotate({
    description: 'Screen when unbound, default "server"',
  }),
  match: Schema.String.pipe(Schema.optional).annotate({
    description: "windows, elements: filter text",
  }),
  target: Schema.String.pipe(Schema.optional).annotate({
    description: "click: exact control name from elements",
  }),
  x: Coordinate.pipe(Schema.optional).annotate({ description: "X, 0-1000" }),
  y: Coordinate.pipe(Schema.optional).annotate({ description: "Y, 0-1000" }),
  button: Schema.String.pipe(Schema.optional).annotate({
    description: "left (default), middle or right",
  }),
  method: Schema.Literals(["mouse", "accessibility"]).pipe(Schema.optional).annotate({
    description:
      'Used only by `click` with x/y: "mouse" (default) posts the click to the window; "accessibility" performs the control\'s own action for programs that ignore background clicks.',
  }),
  double: Schema.Boolean.pipe(Schema.optional).annotate({ description: "click twice" }),
  text: Schema.String.pipe(Schema.optional).annotate({ description: "Text to type" }),
  submit: Schema.Boolean.pipe(Schema.optional).annotate({ description: "Press Enter after typing" }),
  keys: Schema.Union([Schema.String, Schema.Array(Schema.String)])
    .pipe(Schema.optional)
    .annotate({ description: 'Keys, e.g. "ctrl+s"' }),
  buttons: Schema.Array(Schema.String).pipe(Schema.optional).annotate({ description: "Alias of keys" }),
  key: Schema.String.pipe(Schema.optional).annotate({ description: "One key" }),
  direction: Schema.Union([Schema.Literals(["up", "down", "left", "right"]), Schema.Finite, Schema.FiniteFromString])
    .pipe(Schema.optional)
    .annotate({ description: "Scroll direction" }),
  amount: Coordinate.pipe(Schema.optional).annotate({ description: "Scroll clicks, 1-25" }),
  height: Coordinate.pipe(Schema.optional).annotate({ description: "Scroll pixels" }),
  delta_y: Coordinate.pipe(Schema.optional).annotate({ description: "Wheel delta, negative down" }),
  speed: Coordinate.pipe(Schema.optional).annotate({ description: "Alias of delta_y" }),
  region: Schema.String.pipe(Schema.optional).annotate({
    description: 'screenshot: "x,y,width,height" crop on 0-1000 grid',
  }),
}).annotate({ identifier: "ComputerTool.Input" })

export interface Input extends Schema.Schema.Type<typeof Input> {}

export interface Point {
  readonly x: number
  readonly y: number
}

export type Action =
  | { readonly kind: "windows"; readonly match?: string }
  | { readonly kind: "bind" }
  | { readonly kind: "unbind" }
  | { readonly kind: "screenshot"; readonly region?: Desktop.Rect }
  | { readonly kind: "read_text" }
  | { readonly kind: "elements"; readonly match?: string }
  | { readonly kind: "invoke"; readonly target: string }
  | {
      readonly kind: "click"
      readonly button: Desktop.Button
      readonly count: 1 | 2
      readonly point?: Point
      readonly accessibility?: boolean
    }
  | { readonly kind: "move"; readonly point: Point }
  | { readonly kind: "type"; readonly text: string; readonly submit: boolean }
  | { readonly kind: "key"; readonly keys: string }
  | { readonly kind: "scroll"; readonly direction: Desktop.ScrollDirection; readonly amount: number }
  | { readonly kind: "close" }
  | { readonly kind: "assist"; readonly on: boolean }

export const parseRegion = (raw: string): Desktop.Rect | { readonly error: string } => {
  const parts = raw.split(",").map((part) => part.trim())
  if (parts.length !== 4) return { error: `region must be "x,y,width,height" — got ${parts.length} value(s): ${raw}` }
  const [x, y, width, height] = parts.map(Number)
  for (const [label, value] of [
    ["x", x],
    ["y", y],
    ["width", width],
    ["height", height],
  ] as const)
    if (value === undefined || !Number.isFinite(value)) return { error: `region ${label} is not a number: ${raw}` }
  return { x: x!, y: y!, width: width!, height: height! }
}

export const toAction = (input: Input): Action | { readonly error: string } => {
  const point = () => (input.x === undefined || input.y === undefined ? undefined : { x: input.x, y: input.y })
  switch (input.action) {
    case "windows":
    case "list_windows": {
      const match = input.match?.trim()
      return match ? { kind: "windows", match } : { kind: "windows" }
    }
    case "bind":
      return { kind: "bind" }
    case "unbind":
      return { kind: "unbind" }
    case "screenshot": {
      if (input.region === undefined) return { kind: "screenshot" }
      const region = parseRegion(input.region)
      return "error" in region ? region : { kind: "screenshot", region }
    }
    case "copy_text":
    case "read_text":
      return { kind: "read_text" }
    case "elements": {
      const match = input.match?.trim()
      return match ? { kind: "elements", match } : { kind: "elements" }
    }
    case "close":
      return { kind: "close" }
    case "assist":
      return { kind: "assist", on: true }
    case "unassist":
      return { kind: "assist", on: false }
    case "move":
    case "mouse_move": {
      const p = point()
      return p ? { kind: "move", point: p } : { error: "move needs both x and y" }
    }
    case "click":
    case "click_element":
    case "left_click":
    case "right_click": {
      const target = input.target?.trim()
      if (target) {
        if (input.action === "right_click" || (input.button ?? "left") !== "left")
          return { error: "a click by `target` invokes the control itself, so it has no button; use x and y for a right-click" }
        if (input.double === true) return { error: "a click by `target` invokes the control once; use x and y for a double-click" }
        if (input.x !== undefined || input.y !== undefined)
          return { error: "give `target` (a name from `elements`) or x and y, not both" }
        return { kind: "invoke", target }
      }
      const p = point()
      const button = input.action === "right_click" ? "right" : (input.button ?? "left")
      if (button !== "left" && button !== "middle" && button !== "right")
        return { error: `click button must be left, middle, or right — got ${button}` }
      if (input.double === true) {
        if (button !== "left") return { error: "double-click supports only the left button" }
        return { kind: "click", button: "left", count: 2, ...(p ? { point: p } : {}) }
      }
      return {
        kind: "click",
        button,
        count: 1,
        ...(p ? { point: p } : {}),
        ...(input.method === "accessibility" ? { accessibility: true } : {}),
      }
    }
    case "double_click":
    case "doubleClick": {
      const p = point()
      return { kind: "click", button: "left", count: 2, ...(p ? { point: p } : {}) }
    }
    case "type":
    case "type_submit":
      return input.text === undefined
        ? { error: `${input.action} needs text` }
        : { kind: "type", text: input.text, submit: input.action === "type_submit" || input.submit === true }
    case "key":
    case "keypress":
    case "keyDown":
    case "press_key":
    case "press":
    case "key_sequence": {
      const raw = input.keys ?? input.buttons ?? input.key ?? input.button
      if (raw === undefined) return { error: "key needs keys" }
      let normalized = raw
      if (typeof raw === "string" && /^\s*\[/.test(raw)) {
        try {
          const parsed: unknown = JSON.parse(raw)
          if (Array.isArray(parsed) && parsed.every((part) => typeof part === "string")) normalized = parsed
        } catch {}
      }
      const keys = typeof normalized === "string" ? normalized.trim().replace(/\s+/g, "+") : normalized.join("+")
      return keys === "" ? { error: "key needs keys" } : { kind: "key", keys }
    }
    case "scroll":
    case "scroll_down": {
      const delta = typeof input.direction === "number" ? input.direction : (input.delta_y ?? input.speed)
      const direction =
        input.action === "scroll_down"
          ? "down"
          : typeof input.direction === "string"
            ? input.direction
            : delta === undefined || delta === 0
              ? undefined
              : delta < 0
                ? "down"
                : "up"
      if (direction === undefined) return { error: "scroll needs a direction or non-zero delta_y" }
      const raw = Math.abs(input.amount ?? input.height ?? delta ?? 3)
      const amount = raw > 25 ? Math.min(25, Math.max(1, Math.round(raw / 120))) : Math.max(1, Math.round(raw))
      return { kind: "scroll", direction, amount }
    }
  }
}

export const GRID = 1000

export const gridToPixels = (point: Point, area: Desktop.Rect): Point | { readonly error: string } => {
  for (const axis of ["x", "y"] as const)
    if (!Number.isFinite(point[axis]) || point[axis] < 0 || point[axis] > GRID)
      return { error: `${axis}=${point[axis]} is outside the 0–1000 grid` }
  return {
    x: Math.min(area.width - 1, Math.max(0, Math.round((point.x * area.width) / GRID))),
    y: Math.min(area.height - 1, Math.max(0, Math.round((point.y * area.height) / GRID))),
  }
}

export const regionToPixels = (region: Desktop.Rect, area: Desktop.Rect): Desktop.Rect | { readonly error: string } => {
  if (region.width <= 0 || region.height <= 0) return { error: "region width and height must be above 0" }
  if (region.x < 0 || region.y < 0 || region.x + region.width > GRID + 0.5 || region.y + region.height > GRID + 0.5)
    return { error: "region must lie inside the 0–1000 grid" }
  const left = Math.floor((region.x * area.width) / GRID)
  const top = Math.floor((region.y * area.height) / GRID)
  const right = Math.min(area.width, Math.ceil(((region.x + region.width) * area.width) / GRID))
  const bottom = Math.min(area.height, Math.ceil(((region.y + region.height) * area.height) / GRID))
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) }
}

export interface Binding {
  readonly window: string
  readonly pid: number
  readonly executable: string
}

export const encodeBinding = (window: Desktop.Window): string =>
  JSON.stringify({ window: window.id, pid: window.pid, executable: window.executable } satisfies Binding)

export const parseBinding = (value: string): Binding | undefined => {
  try {
    const parsed = JSON.parse(value) as Partial<Binding>
    return typeof parsed.window === "string" && typeof parsed.pid === "number" && typeof parsed.executable === "string"
      ? { window: parsed.window, pid: parsed.pid, executable: parsed.executable }
      : undefined
  } catch {
    return undefined
  }
}

export const describeWindow = (window: Desktop.Window): string =>
  [
    window.id,
    `pid ${window.pid}`,
    window.executable || "?",
    JSON.stringify(window.title),
    ...(window.minimized ? ["minimized"] : window.foreground ? ["in front"] : window.covered ? ["covered"] : []),
    ...(window.cwd ? [`cwd ${window.cwd}`] : []),
    ...(window.commandLine ? [`cmd ${window.commandLine.length > 200 ? window.commandLine.slice(0, 200) + "…" : window.commandLine}`] : []),
  ].join(" · ")

export const listWindows = (listing: Desktop.Listing, machines: ReadonlyArray<Desktop.Machine>, match?: string): string => {
  const needle = match?.toLowerCase()
  const shown = listing.windows.filter(
    (window) =>
      needle === undefined ||
      [window.title, window.executable, window.commandLine, window.cwd, String(window.pid)].some((field) => field.toLowerCase().includes(needle)),
  )
  const sections = machines.map((machine) => {
    const rows = shown.filter((window) => window.machine === machine.id)
    const unreachable = listing.unreachable.find((entry) => entry.machine === machine.id)
    const heading = `${machine.id} — ${machine.label} (${machine.local ? "this server" : "connected client"}, ${machine.platform})`
    if (unreachable) return `${heading}\n  unreachable: ${unreachable.reason}`
    return rows.length === 0
      ? `${heading}\n  ${needle === undefined ? "no windows" : `no window matches ${JSON.stringify(match)}`}`
      : `${heading}\n${rows.map((window) => `  ${describeWindow(window)}`).join("\n")}`
  })
  return sections.length === 0 ? "No screen is reachable: this server has none and no client with a screen is connected." : sections.join("\n\n")
}

export const pickWindow = (
  windows: ReadonlyArray<Desktop.Window>,
  wanted: { readonly app?: string; readonly title?: string; readonly pid?: number },
): Desktop.Window | { readonly error: string } => {
  if (wanted.app === undefined && wanted.title === undefined && wanted.pid === undefined)
    return { error: "bind needs `window` (an id from `windows`), or `app`, `title` or `pid` to find one" }
  const found = windows.filter(
    (window) =>
      (wanted.app === undefined || window.executable.toLowerCase() === wanted.app.toLowerCase()) &&
      (wanted.title === undefined || window.title.toLowerCase().includes(wanted.title.toLowerCase())) &&
      (wanted.pid === undefined || window.pid === wanted.pid),
  )
  if (found.length === 1) return found[0]!
  if (found.length === 0) return { error: "no window matches that; call `windows` to see them all" }
  return {
    error: `${found.length} windows match; bind one by its id:\n${found.slice(0, 12).map((window) => `  ${describeWindow(window)}`).join("\n")}`,
  }
}

export const unbound = (): string =>
  "No window is chosen for this chat and nothing was pointed at yet. Call computer with action \"windows\" to see them, " +
  "then \"bind\" one by its id, or pass its id in `window`."

export const DESKTOP_OFF =
  "Using this server's screen is switched off in NovaClaw's Settings, Computer Use. Only the person at it can switch it on."

export const OFFLINE_REFUSAL =
  "Controlling a real screen is unavailable in offline/airgap mode; use an isolated X display or turn offline mode off"

export const resolveBinding = <E, R>(
  sessionID: SessionSchema.ID,
  getSession: (id: SessionSchema.ID) => Effect.Effect<SessionLike | undefined, E, R>,
): Effect.Effect<string | undefined, E, R> =>
  resolveSessionConfig(EFFECTIVE_CONFIG_DEFAULTS, sessionID, (id) => getSession(SessionSchema.ID.make(id))).pipe(
    Effect.map((resolved) => resolved.controlBinding),
  )

export const observationOfCapture = (input: {
  readonly handle: string
  readonly bytes: Uint8Array
  readonly capturedAt: number
  readonly dimensions: { readonly width: number; readonly height: number }
  readonly requestedRegion?: Desktop.Rect
}): SessionComponentRegistry.Observation => ({
  handle: input.handle,
  capturedAt: Math.max(0, Math.floor(input.capturedAt)),
  digest: createHash("sha256").update(input.bytes).digest("hex"),
  region: input.requestedRegion
    ? { x: input.requestedRegion.x, y: input.requestedRegion.y, width: input.dimensions.width, height: input.dimensions.height }
    : null,
})

const CapturedImage = Schema.Struct({ data: Schema.String, mime: Schema.String }).annotate({
  identifier: "ComputerTool.CapturedImage",
})

const Output = Schema.Struct({
  action: Schema.String,
  ok: Schema.Boolean,
  detail: Schema.String,
  screenshotPath: Schema.String.pipe(Schema.optional),
  image: CapturedImage.pipe(Schema.optional),
})

const StructuredOutput = Schema.Struct({
  action: Schema.String,
  ok: Schema.Boolean,
  detail: Schema.String,
  screenshotPath: Schema.String.pipe(Schema.optional),
})

type OutputEncoded = (typeof Output)["Encoded"]

export const toStructured = (output: OutputEncoded): (typeof StructuredOutput)["Type"] => ({
  action: output.action,
  ok: output.ok,
  detail: output.detail,
  ...(output.screenshotPath === undefined ? {} : { screenshotPath: output.screenshotPath }),
})

export const toModelContent = (output: OutputEncoded): ReadonlyArray<Tool.Content> =>
  output.image === undefined
    ? [{ type: "text", text: output.detail }]
    : [
        { type: "text", text: output.detail },
        {
          type: "file",
          data: output.image.data,
          mime: output.image.mime,
          ...(output.screenshotPath === undefined ? {} : { name: output.screenshotPath }),
        },
      ]

const attach = (
  images: Image.Interface,
  file: string,
  bytes: Uint8Array,
): Effect.Effect<{ readonly image?: { readonly data: string; readonly mime: string }; readonly note?: string }> =>
  Effect.gen(function* () {
    const content = {
      uri: `file://${file}`,
      name: file,
      content: Buffer.from(bytes).toString("base64"),
      encoding: "base64" as const,
      mime: "image/png",
    }
    const normalized = yield* images.normalize(file, content).pipe(
      Effect.catchTag("Image.ResizerUnavailableError", () => Effect.succeed(content)),
    )
    return normalized.content === content.content
      ? { image: { data: content.content, mime: content.mime } }
      : {
          image: { data: normalized.content, mime: normalized.mime },
          note: " The attached copy is scaled down to fit; the saved file has every pixel.",
        }
  }).pipe(
    Effect.catch((error: unknown) =>
      Effect.succeed({
        note:
          ` ⚠️ The picture could NOT be attached (${String(error)}), so you have not seen it; say so rather than ` +
          "describing the screen. Capture a smaller `region`, or work from the saved file.",
      }),
    ),
  )

export const MAX_SAVED_SCREENSHOTS = 40

const saveScreenshot = (agent: string, bytes: Uint8Array) =>
  Effect.tryPromise({
    try: async () => {
      const folder = path.join(await Scratch.ensureForAgent(agent), "screenshots")
      await Directory.ensure(folder)
      const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").replace(/\..*/, "")
      const file = path.join(folder, `${stamp}-${createHash("sha256").update(bytes).digest("hex").slice(0, 6)}.png`)
      await fs.writeFile(file, bytes)
      const saved = (await fs.readdir(folder)).filter((entry) => entry.endsWith(".png")).sort()
      await Promise.all(saved.slice(0, Math.max(0, saved.length - MAX_SAVED_SCREENSHOTS)).map((entry) => fs.rm(path.join(folder, entry), { force: true })))
      return file
    },
    catch: (error) => new ToolFailure({ message: `computer: cannot save the screenshot — ${String(error)}` }),
  })

export const metadata = {
  sideEffect: "non-idempotent",
  description,
  input: Input,
  output: Output,
  structured: StructuredOutput,
} as const

const MAX_SESSIONS = 256
const pointedWindows = new Map<string, string>()
const rememberPointed = (sessionID: string, window: string) => {
  pointedWindows.delete(sessionID)
  if (pointedWindows.size >= MAX_SESSIONS) pointedWindows.delete(pointedWindows.keys().next().value!)
  pointedWindows.set(sessionID, window)
}

const fail = (message: string) => Effect.fail(new ToolFailure({ message: message.startsWith("computer:") ? message : `computer: ${message}` }))

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const config = yield* Config.Service
    const desktop = yield* Desktop.Service
    const images = yield* Image.Service
    const sessions = yield* SessionStore.Service
    const components = yield* SessionComponentRegistry.Service
    const offline = yield* Offline.Service

    const execute = (input: Input, context: Tool.Context) =>
      Effect.gen(function* () {
        const caller: Desktop.Caller = { sessionID: context.sessionID, agent: context.agent }
        const settings = Config.latest(yield* config.entries(), "computer") as ConfigComputer.Info | undefined
        const serverAllowed = settings?.desktop !== false
        const action = toAction(input)
        if ("error" in action) return yield* fail(action.error)
        const machines = yield* desktop.machines(caller)
        const platformOf = (machine: string) => machines.find((entry) => entry.id === machine)?.platform
        const guard = (machine: string) =>
          machine === Desktop.SERVER && !serverAllowed
            ? fail(DESKTOP_OFF)
            : offline.policy.enabled && !(machine === Desktop.SERVER && platformOf(machine) === "x11")
              ? fail(OFFLINE_REFUSAL)
              : Effect.void
        const surface = Desktop.DesktopError
        const desktopFailure = <A>(effect: Effect.Effect<A, InstanceType<typeof surface>>) =>
          effect.pipe(Effect.catchTag("Desktop.DesktopError", (error) => fail(error.message)))
        const visible = (windows: ReadonlyArray<Desktop.Window>) =>
          windows.filter((window) => window.machine !== Desktop.SERVER || serverAllowed)

        if (action.kind === "windows") {
          const listing = yield* desktop.windows(caller)
          const shownMachines = machines.filter((machine) => machine.id !== Desktop.SERVER || serverAllowed)
          return {
            action: input.action,
            ok: true,
            detail:
              (serverAllowed ? "" : `${DESKTOP_OFF}\n\n`) +
              listWindows({ ...listing, windows: visible(listing.windows) }, shownMachines, action.match),
          }
        }

        if (action.kind === "unbind") {
          yield* components.remove({ sessionID: context.sessionID, kind: "control_binding" }).pipe(Effect.ignore)
          pointedWindows.delete(context.sessionID)
          return { action: input.action, ok: true, detail: "This chat has no default window any more." }
        }

        if (action.kind === "bind") {
          const chosen = input.window?.trim()
            ? yield* desktopFailure(desktop.window(caller, input.window.trim()))
            : yield* Effect.gen(function* () {
                const listing = yield* desktop.windows(caller)
                const picked = pickWindow(visible(listing.windows), {
                  ...(input.app?.trim() ? { app: input.app.trim() } : {}),
                  ...(input.title?.trim() ? { title: input.title.trim() } : {}),
                  ...(input.pid === undefined ? {} : { pid: input.pid }),
                })
                return "error" in picked ? yield* fail(picked.error) : picked
              })
          yield* guard(chosen.machine)
          yield* components.put({ sessionID: context.sessionID, kind: "control_binding", value: encodeBinding(chosen) })
          return {
            action: input.action,
            ok: true,
            detail: `This chat now works with ${describeWindow(chosen)}. It is driven in the background; the person's mouse, keyboard and clipboard are left alone.`,
          }
        }

        const binding = yield* resolveBinding(context.sessionID, sessions.get)
        const bound = binding === undefined ? undefined : parseBinding(binding)
        const explicit = input.window?.trim() || undefined

        const current = (id: string, expected?: Binding) =>
          desktopFailure(desktop.window(caller, id)).pipe(
            Effect.catch(() =>
              fail(
                `the window ${id} is gone (closed, or its program restarted). Call \`windows\` and bind the one you want again.`,
              ),
            ),
            Effect.flatMap((window) =>
              expected !== undefined && (window.pid !== expected.pid || window.executable.toLowerCase() !== expected.executable.toLowerCase())
                ? fail(
                    `the window ${id} now belongs to ${window.executable} (pid ${window.pid}), not the ${expected.executable} (pid ${expected.pid}) this chat bound. Call \`windows\` and bind again.`,
                  )
                : Effect.succeed(window),
            ),
          )

        const chosenWindow = explicit
          ? yield* current(explicit)
          : bound
            ? yield* current(bound.window, bound)
            : undefined
        if (binding !== undefined && bound === undefined && explicit === undefined)
          return yield* fail("this chat's saved window choice is from an older NovaClaw and no longer valid; call `windows` and bind again")

        if (action.kind === "screenshot") {
          const attempt = yield* SessionExecutionAttempt.currentFence()
          if (attempt === undefined) return yield* fail("no current execution attempt is available for this capture")
          const machine = chosenWindow?.machine ?? input.machine?.trim() ?? Desktop.SERVER
          yield* guard(machine)
          const area = chosenWindow ?? (yield* desktopFailure(desktop.screen(caller, machine)))
          const region = action.region === undefined ? undefined : regionToPixels(action.region, area)
          if (region !== undefined && "error" in region) return yield* fail(region.error)
          const shot = yield* desktopFailure(
            desktop.capture(caller, chosenWindow ? { window: chosenWindow.id } : { machine }, region),
          )
          const file = yield* saveScreenshot(context.agent, shot.png)
          const capture = yield* attach(images, file, shot.png)
          yield* components.put({
            sessionID: context.sessionID,
            kind: "observation",
            value: observationOfCapture({
              handle: file,
              bytes: shot.png,
              capturedAt: Date.now(),
              dimensions: { width: shot.width, height: shot.height },
              ...(region === undefined ? {} : { requestedRegion: region }),
            }),
            attempt,
          })
          const subject = chosenWindow ? describeWindow(chosenWindow) : `the whole screen of ${machine}`
          return {
            action: input.action,
            ok: true,
            detail:
              `Screenshot of ${subject}${action.region ? `, region ${input.region}` : ""}, ${shot.width}x${shot.height}, saved to ${file}. ` +
              (action.region
                ? "Grid coordinates read off this crop are relative to the crop, not the window. "
                : chosenWindow
                  ? "x and y are on the 0–1000 grid over this window. "
                  : "x and y are on the 0–1000 grid over the whole screen; a click goes to the window under that point. ") +
              (shot.flashed
                ? `It was covered, so it was raised for ${(shot.flashMs / 1000).toFixed(1)} s to draw itself and then put back. `
                : "") +
              (capture.note ?? ""),
            screenshotPath: file,
            ...(capture.image === undefined ? {} : { image: capture.image }),
          }
        }

        let window = chosenWindow
        let point: Point | undefined
        const wanted = action.kind === "click" || action.kind === "move" ? action.point : undefined
        if (window === undefined && wanted !== undefined) {
          const machine = input.machine?.trim() || Desktop.SERVER
          yield* guard(machine)
          const screen = yield* desktopFailure(desktop.screen(caller, machine))
          const onScreen = gridToPixels(wanted, screen)
          if ("error" in onScreen) return yield* fail(onScreen.error)
          window = yield* desktopFailure(desktop.windowAt(caller, machine, { x: screen.x + onScreen.x, y: screen.y + onScreen.y }))
          point = { x: screen.x + onScreen.x - window.x, y: screen.y + onScreen.y - window.y }
        } else if (window !== undefined && wanted !== undefined) {
          const local = gridToPixels(wanted, window)
          if ("error" in local) return yield* fail(local.error)
          point = local
        }
        if (window === undefined) {
          const pointed = pointedWindows.get(context.sessionID)
          if (pointed === undefined) return yield* fail(unbound())
          window = yield* current(pointed)
        }
        yield* guard(window.machine)
        const where = `${window.executable} ${JSON.stringify(window.title)} (${window.id})`

        if (action.kind === "read_text" || action.kind === "elements") {
          const text = yield* desktopFailure(
            action.kind === "read_text" ? desktop.readText(caller, window.id) : desktop.elements(caller, window.id, action.match),
          )
          if (!explicit && !bound) rememberPointed(context.sessionID, window.id)
          return {
            action: input.action,
            ok: true,
            detail: SessionOrigin.externalContentFrame(`${action.kind === "elements" ? "elements" : "text"} read from ${where}`) + text,
          }
        }

        if (action.kind === "assist") {
          if (action.on) {
            const allowed = (settings?.assist ?? []).map((value) => value.trim().toLowerCase())
            if (!allowed.includes(window.executable.toLowerCase()))
              return yield* fail(
                `assist is not enabled for ${window.executable}. Only the person at that computer can enable it, by adding that program to computer.assist in settings.`,
              )
          }
          const said = yield* desktopFailure(desktop.assist(caller, window.id, action.on))
          return { action: input.action, ok: true, detail: said }
        }

        const sent: Desktop.Input =
          action.kind === "invoke"
            ? { kind: "invoke", name: action.target }
            : action.kind === "click"
              ? {
                  kind: "click",
                  button: action.button,
                  count: action.count,
                  ...(point === undefined ? {} : point),
                  ...(action.accessibility ? { accessibility: true } : {}),
                }
              : action.kind === "move"
                ? { kind: "move", ...point! }
                : action.kind === "type"
                  ? { kind: "type", text: action.text, submit: action.submit }
                  : action.kind === "key"
                    ? { kind: "key", keys: action.keys }
                    : action.kind === "scroll"
                      ? { kind: "scroll", direction: action.direction, amount: action.amount }
                      : { kind: "close" }
        const said = yield* desktopFailure(desktop.send(caller, window.id, sent))
        if (!explicit && !bound) rememberPointed(context.sessionID, window.id)
        return { action: input.action, ok: true, detail: `${said} in ${where}` }
      })

    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toStructuredOutput: ({ output }) => toStructured(output),
            toModelOutput: ({ output }) => toModelContent(output),
            execute: (input, context) =>
              execute(input, context).pipe(Effect.mapError(Tool.absorb((error) => `computer: ${String(error)}`))),
          }),
        ),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/computer",
  layer,
  deps: [
    ToolRegistry.node,
    Config.node,
    Desktop.node,
    Image.node,
    SessionStore.node,
    SessionComponentRegistry.node,
    Offline.node,
  ],
})
