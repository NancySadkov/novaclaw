export * as ComputerTool from "./computer"

import { ToolFailure } from "@novaclaw/llm"
import { ChildProcess } from "effect/unstable/process"
import { Effect, Layer, Schema } from "effect"
import fs from "node:fs/promises"
import { createHash } from "node:crypto"
import { makeLocationNode } from "../effect/app-node"
import { Config } from "../config"
import { ConfigComputer } from "../config/computer"
import { ComputerActions } from "../computer/actions"
import { ComputerCoordinates } from "../computer/coordinates"
import { ComputerControlTarget } from "../computer/control-target"
import { WindowsComputer } from "../computer/windows-native"
import { HostExec } from "../host-exec"
import { Image } from "../image"
import { Location } from "../location"
import { Offline } from "../offline"
import { AppProcess } from "../process"
import { EFFECTIVE_CONFIG_DEFAULTS, resolveSessionConfig, type SessionLike } from "../session/config-resolve"
import { SessionComponentRegistry } from "../session/component-registry"
import { SessionExecutionAttempt } from "../session/execution-attempt"
import { SessionOrigin } from "../session/origin"
import { SessionSchema } from "../session/schema"
import { SessionStore } from "../session/store"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"
import { displayPath } from "../util/path"

export const name = "computer"

export const description = `Observe and control a graphical desktop: bind, screenshot, read_text, elements, move, click, type, key, scroll.

Preferred keyboard call: {"action":"key","keys":"ctrl+o"}. Nova also normalizes the common Computer Use forms {"action":"keypress","keys":["CTRL","O"]} and {"action":"keyDown","buttons":["ctrl","o"]}.

For tasks with no API and no text interface — a native app, a game, a site that will not work headlessly. Prefer a dedicated tool when one exists; this is the slow fallback.

\`bind\` is the ONLY real-desktop entry. On Windows, give the approved executable basename in \`app\` (for example \`firefox.exe\`). When that application has several windows, also give \`title\` with a distinctive part of the window title (for example "Gmail"); the refusal lists the open titles. Nova binds that window's HWND/PID/executable identity. On X11, approval gives the human 60 seconds to click one window on \`display\`. Later calls can see and address only that exact application window; ordinary actions use the durable grant.

On Windows the bound window is driven IN THE BACKGROUND: Nova never calls an activation, focus or pointer API, never types through the human's keyboard and never touches the clipboard. Every input is addressed to that one window and never takes the human's pointer, keyboard focus or clipboard, so several officers can drive different windows while the human keeps working. A \`click\` by \`target\` invokes the named control through the accessibility tree; on a fully covered Firefox Gmail window that opened a message and returned to the inbox, and the program's own brief raise was handed back in about 300 ms. A \`click\` by x/y posts mouse messages, which some programs ignore while inactive; \`method:"accessibility"\` performs the control's own action and briefly raises the window, and NovaClaw hands the foreground straight back (measured 220–266 ms). A covered window is fine. A minimized window is never restored, because that would put it on the human's screen: read_text and elements still work, but actions ask the human to restore it first.

\`read_text\` returns the text the window currently contains (for a browser: the page in the visible tab), read through the accessibility tree. It needs no pixels and no focus. Prefer it over a screenshot whenever the goal is to read: a page, an inbox, a message, a document.

\`assist\` is the exception for a program that ignores input while it is not foreground. With the human's permission — they list the executable in \`computer.assist\` — Nova redirects the window-state imports the program checks (foreground, active window, focus, cursor) so it accepts input while it stays in the background. It is refused for a program the human has not named, and \`unassist\` writes the original imports back. The human's screen, pointer and keyboard stay theirs. A program that resolves those functions at runtime instead of through its import table — Firefox is one — cannot be assisted at all; for those, read and click by \`target\`.

\`elements\` lists what the window is showing, starting with the page name, then its clickable things (links, buttons, fields, tabs, list rows) as \`x,y role "name"\`. Give \`match\` to keep only names containing that text. Only what is inside the visible page is listed, so scroll and list again to reach the rest.

To click one of them, pass its exact \`name\` as \`target\`. A \`target\` click invokes that named control inside the page you just read: it cannot land on another tab, and it cannot miss because the page moved. Pass \`x\` and \`y\` only when \`target\` is unavailable or you need a right-click, a double-click or a drag: a positional click goes to whichever tab the window is showing, so it can act on a different page than \`read_text\` returned.

\`screenshot\` returns the captured image in its own result — look at it directly; do not call \`read\` on the path. A browser stops repainting while other windows cover it completely; the result says so when that is the case, and then \`read_text\` and \`elements\` are the trustworthy view.

On Windows, x/y use the vision model's 0–1000 logical grid from top-left to bottom-right of the bound window, independent of window size. X11 uses screenshot pixels. Read the target off a fresh \`elements\` list or screenshot; never reuse a position from before an action, because what you clicked may have moved it. When the binding has several tabs, name the element in \`target\` instead: a point means something different on every tab.

⚠️ Verify by looking: a click that lands on nothing still reports success, so the only evidence it worked is \`read_text\`, \`elements\` or the screen changing.`

export const Input = Schema.Struct({
  action: Schema.Literals([
    "bind",
    "screenshot",
    "move",
    "mouse_move",
    "click",
    "click_element",
    "left_click",
    "right_click",
    "double_click",
    "doubleClick",
    "type",
    "type_submit",
    "key",
    "keypress",
    "keyDown",
    "press_key",
    "press",
    "key_sequence",
    "scroll",
    "scroll_down",
    "copy_text",
    "read_text",
    "elements",
    "assist",
    "unassist",
    "cursor",
  ]).annotate({ description: "What to do." }),
  display: Schema.String.pipe(Schema.optional).annotate({
    description:
      'X11 display used only by `bind`, e.g. ":0". Approval plus the user clicking a window creates the scoped grant.',
  }),
  app: Schema.String.pipe(Schema.optional).annotate({
    description: 'Windows executable basename used only by `bind`, e.g. "dosbox-x.exe" or "firefox.exe".',
  }),
  title: Schema.String.pipe(Schema.optional).annotate({
    description:
      'Used only by Windows `bind`: a distinctive part of the window title, e.g. "Gmail", to pick one window when the application has several.',
  }),
  match: Schema.String.pipe(Schema.optional).annotate({
    description: "Used only by `elements`: keep only elements whose name contains this text (case-insensitive).",
  }),
  target: Schema.String.pipe(Schema.optional).annotate({
    description:
      "Used only by `click` (Windows): the exact name of a control from `elements`. The control is invoked " +
      "by identity inside the page the window is showing, so the click cannot land on another tab or on an " +
      "element that has since moved. Prefer it over x/y; x/y route by position into whichever tab is visible.",
  }),
  x: Schema.Union([Schema.Finite, Schema.FiniteFromString]).pipe(Schema.optional).annotate({
    description: "Target X (Windows: 0–1000 grid; X11: pixels). Numeric strings are tolerated.",
  }),
  y: Schema.Union([Schema.Finite, Schema.FiniteFromString]).pipe(Schema.optional).annotate({
    description: "Target Y (Windows: 0–1000 grid; X11: pixels). Numeric strings are tolerated.",
  }),
  button: Schema.String.pipe(Schema.optional).annotate({
    description: 'Mouse button for `click` ("left", "middle", or "right"). Defaults to left.',
  }),
  method: Schema.Literals(["mouse", "accessibility"]).pipe(Schema.optional).annotate({
    description:
      'Used only by `click` with x/y: "mouse" (default) posts messages to the window and never activates it; ' +
      '"accessibility" performs the control\'s own action, for programs that ignore messages sent to an inactive ' +
      "window — it briefly raises the window and NovaClaw immediately hands the foreground back. Ignored when `target` is given.",
  }),
  double: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Compatibility flag: `click` with true is a double-click; prefer action `double_click`.",
  }),
  text: Schema.String.pipe(Schema.optional).annotate({ description: "Literal text for `type`." }),
  submit: Schema.Boolean.pipe(Schema.optional).annotate({
    description: "Compatibility flag: type text, then press Enter; prefer action type_submit.",
  }),
  keys: Schema.Union([Schema.String, Schema.Array(Schema.String)])
    .pipe(Schema.optional)
    .annotate({
      description: 'Key combination for `key`: preferably "ctrl+s"; ["CTRL","S"] is also accepted.',
    }),
  buttons: Schema.Array(Schema.String).pipe(Schema.optional).annotate({
    description: "Compatibility alias for a keyboard key array; prefer `keys`.",
  }),
  key: Schema.String.pipe(Schema.optional).annotate({
    description: "Compatibility alias for one keyboard key; prefer `keys`.",
  }),
  direction: Schema.Union([Schema.Literals(["up", "down", "left", "right"]), Schema.Finite, Schema.FiniteFromString])
    .pipe(Schema.optional)
    .annotate({
      description: "Scroll direction.",
    }),
  amount: Schema.Union([Schema.Finite, Schema.FiniteFromString]).pipe(Schema.optional).annotate({
    description: "Scroll clicks (1-25); larger pixel-style values are normalized safely.",
  }),
  height: Schema.Union([Schema.Finite, Schema.FiniteFromString]).pipe(Schema.optional).annotate({
    description: "Compatibility alias for a pixel-style scroll distance; prefer amount.",
  }),
  delta_y: Schema.Union([Schema.Finite, Schema.FiniteFromString]).pipe(Schema.optional).annotate({
    description: "Compatibility vertical wheel delta; Holo's measured negative value means down.",
  }),
  speed: Schema.Union([Schema.Finite, Schema.FiniteFromString]).pipe(Schema.optional).annotate({
    description: "Compatibility alias for vertical wheel delta; prefer direction plus amount.",
  }),
  region: Schema.String.pipe(Schema.optional).annotate({
    description:
      'Optional crop for `screenshot`, as "x,y,width,height" in screen pixels (e.g. "100,120,240,180"). ' +
      "Use it when part of the screen animates on its own — an attract loop, a video, a clock — so a " +
      "whole-screen capture cannot tell you whether YOUR action changed anything.",
  }),
}).annotate({ identifier: "ComputerTool.Input" })

const CapturedImage = Schema.Struct({
  data: Schema.String,
  mime: Schema.String,
}).annotate({ identifier: "ComputerTool.CapturedImage" })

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

export const parseRegion = (raw: string): ComputerActions.Region | { readonly error: string } => {
  const parts = raw.split(",").map((part) => part.trim())
  if (parts.length !== 4) return { error: `region must be "x,y,width,height" — got ${parts.length} value(s): ${raw}` }
  const [x, y, width, height] = parts.map(Number)
  for (const [name, value] of [
    ["x", x],
    ["y", y],
    ["width", width],
    ["height", height],
  ] as const)
    if (value === undefined || !Number.isFinite(value)) return { error: `region ${name} is not a number: ${raw}` }
  return { x: x!, y: y!, width: width!, height: height! }
}

export const toAction = (input: Input): ComputerActions.Action | { readonly error: string } => {
  const point = () => (input.x === undefined || input.y === undefined ? undefined : { x: input.x, y: input.y })
  switch (input.action) {
    case "bind":
      return { error: "bind is handled by the human-selection controller" }
    case "screenshot": {
      if (input.region === undefined) return { kind: "screenshot" }
      const region = parseRegion(input.region)
      return "error" in region ? region : { kind: "screenshot", region }
    }
    case "cursor":
      return { kind: "cursor" }
    case "copy_text":
    case "read_text":
      return { kind: "copy_text" }
    case "elements": {
      const match = input.match?.trim()
      return match ? { kind: "elements", match } : { kind: "elements" }
    }
    case "assist":
      return { kind: "assist" }
    case "unassist":
      return { kind: "unassist" }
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
        return { kind: "click", button: "left", target }
      }
      const p = point()
      const button = input.action === "right_click" ? "right" : (input.button ?? "left")
      if (button !== "left" && button !== "middle" && button !== "right")
        return { error: `click button must be left, middle, or right — got ${button}` }
      if (input.double === true) {
        if (button !== "left") return { error: "double-click supports only the left button" }
        return { kind: "double_click", ...(p ? { point: p } : {}) }
      }
      const method = input.method ?? "mouse"
      return { kind: "click", button, ...(p ? { point: p } : {}), ...(method === "accessibility" ? { method } : {}) }
    }
    case "double_click":
    case "doubleClick": {
      const p = point()
      return { kind: "double_click", ...(p ? { point: p } : {}) }
    }
    case "type":
    case "type_submit":
      return input.text === undefined
        ? { error: `${input.action} needs text` }
        : input.action === "type_submit" || input.submit === true
          ? { kind: "type_submit", text: input.text }
          : { kind: "type", text: input.text }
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
      const amount = raw > 25 ? Math.min(25, Math.max(1, Math.round(raw / 120))) : Math.round(raw)
      return { kind: "scroll", direction, amount }
    }
  }
}

export interface Input extends Schema.Schema.Type<typeof Input> {}

export const failedCommandReason = (
  file: string,
  result: { readonly exitCode: number; readonly stderr: Uint8Array },
): string => {
  const reported = Buffer.from(result.stderr).toString("utf8").trim()
  return reported === "" ? `${displayPath(file)} exited with code ${result.exitCode} and reported nothing` : reported
}

export const UNCONFIGURED =
  "No display is configured for computer use, so there is nothing to observe or click. " +
  "Set `computer.display` as the instance's SANDBOX default. A real desktop never uses that default: " +
  "it needs a human-granted, app-specific `control_binding` component. A display is never inherited " +
  "from the process environment: that would " +
  "either fail on a headless host or " +
  "silently drive the operator's real screen."

export const resolveControlTarget = <E, R>(
  sessionID: SessionSchema.ID,
  instanceDisplay: string | undefined,
  getSession: (id: SessionSchema.ID) => Effect.Effect<SessionLike | undefined, E, R>,
): Effect.Effect<ComputerControlTarget.Parsed | undefined, E, R> =>
  resolveSessionConfig(EFFECTIVE_CONFIG_DEFAULTS, sessionID, (id) => getSession(SessionSchema.ID.make(id))).pipe(
    Effect.map((resolved) =>
      resolved.controlBinding !== undefined
        ? ComputerControlTarget.parse(resolved.controlBinding)
        : instanceDisplay === undefined
          ? undefined
          : { ok: true, target: ComputerControlTarget.sandbox(instanceDisplay) },
    ),
  )

const captureMime = (screenshotPath: string): string => {
  const extension = screenshotPath.slice(screenshotPath.lastIndexOf(".") + 1).toLowerCase()
  if (extension === "jpg" || extension === "jpeg") return "image/jpeg"
  if (extension === "webp") return "image/webp"
  if (extension === "gif") return "image/gif"
  return "image/png"
}

export const observationOfCapture = (input: {
  readonly handle: string
  readonly bytes: Uint8Array
  readonly capturedAt: number
  readonly dimensions: { readonly width: number; readonly height: number }
  readonly requestedRegion?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
}): SessionComponentRegistry.Observation => ({
  handle: input.handle,
  capturedAt: Math.max(0, Math.floor(input.capturedAt)),
  digest: createHash("sha256").update(input.bytes).digest("hex"),
  region: input.requestedRegion
    ? {
        x: input.requestedRegion.x,
        y: input.requestedRegion.y,
        width: input.dimensions.width,
        height: input.dimensions.height,
      }
    : null,
})

const readCapture = (
  images: Image.Interface,
  screenshotPath: string,
  requestedRegion?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): Effect.Effect<{
  readonly image?: { readonly data: string; readonly mime: string }
  readonly observation?: SessionComponentRegistry.Observation
  readonly note?: string
}> =>
  Effect.gen(function* () {
    const captured = yield* Effect.tryPromise({
      try: async () => {
        const file = await fs.open(screenshotPath, "r")
        try {
          const [bytes, stat] = await Promise.all([file.readFile(), file.stat()])
          return { bytes, capturedAt: stat.mtimeMs }
        } finally {
          await file.close()
        }
      },
      catch: (error) => error,
    })
    const content = {
      uri: `file://${screenshotPath}`,
      name: screenshotPath,
      content: captured.bytes.toString("base64"),
      encoding: "base64" as const,
      mime: captureMime(screenshotPath),
    }
    const dimensions = yield* images
      .inspect(screenshotPath, content)
      .pipe(Effect.catch(() => Effect.succeed(undefined)))
    const observation = dimensions
      ? observationOfCapture({
          handle: screenshotPath,
          bytes: captured.bytes,
          capturedAt: captured.capturedAt,
          dimensions,
          ...(requestedRegion === undefined ? {} : { requestedRegion }),
        })
      : undefined
    const normalizedResult = yield* images.normalize(screenshotPath, content).pipe(
      Effect.catchTag("Image.ResizerUnavailableError", () => Effect.succeed(content)),
      Effect.match({ onFailure: (error) => ({ error }), onSuccess: (normalized) => ({ normalized }) }),
    )
    if ("error" in normalizedResult)
      return {
        ...(observation === undefined ? {} : { observation }),
        note:
          ` ⚠️ The image could NOT be attached to this result (${String(normalizedResult.error)}), so you have not seen ` +
          "it — say so rather than describing the screen. Capture a smaller `region` and try again.",
      }
    const normalized = normalizedResult.normalized
    const metadataNote =
      observation === undefined
        ? " ⚠️ The frame was returned but its dimensions could not be decoded, so no current observation component was recorded."
        : ""
    if (normalized.content === content.content)
      return {
        image: { data: content.content, mime: content.mime },
        ...(observation === undefined ? {} : { observation }),
        ...(metadataNote ? { note: metadataNote } : {}),
      }
    return {
      image: { data: normalized.content, mime: normalized.mime },
      ...(observation === undefined ? {} : { observation }),
      note:
        " ⚠️ The attached image was DOWNSCALED to fit attachment limits, so its pixels are NOT 1:1 " +
        "with screen pixels: give targets in normalized coordinates, or capture a `region` of the " +
        `screen instead of the whole thing.${metadataNote}`,
    }
  }).pipe(
    Effect.catch((error: unknown) =>
      Effect.succeed({
        note:
          ` ⚠️ The image could NOT be attached to this result (${String(error)}), so you have not seen ` +
          "it — say so rather than describing the screen. Capture a smaller `region` and try again.",
      }),
    ),
  )

export const metadata = {
  sideEffect: "non-idempotent",
  description,
  input: Input,
  output: Output,
  structured: StructuredOutput,
} as const

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const config = yield* Config.Service
    const processes = yield* AppProcess.Service
    const location = yield* Location.Service
    const images = yield* Image.Service
    const sessions = yield* SessionStore.Service
    const components = yield* SessionComponentRegistry.Service
    const offline = yield* Offline.Service

    yield* tools
      .register({
        [name]: Tool.withDeferred(
          Tool.make({
            ...metadata,
            toStructuredOutput: ({ output }) => toStructured(output),
            toModelOutput: ({ output }) => toModelContent(output),
            execute: (input, context) =>
              Effect.gen(function* () {
                const runArgv = (
                  argv: ReadonlyArray<string>,
                  overlay: Readonly<Record<string, string>> = {},
                  interactive = false,
                  exitStatus: "must-succeed" | "caller-inspects" = "must-succeed",
                ) => {
                  const plan = HostExec.plan({
                    shape: { kind: "argv", argv },
                    cwd: location.directory,
                    worktree: location.directory,
                    consent: "none",
                    overlay,
                  })
                  if (plan.via === "none") return Effect.fail(new ToolFailure({ message: plan.message }))
                  if (plan.via !== "exec")
                    return Effect.fail(new ToolFailure({ message: "computer: refusing a non-argv execution" }))
                  const run = processes.run(
                    ChildProcess.make(plan.file, [...plan.args], {
                      env: plan.env.vars,
                      extendEnv: plan.env.inherit,
                    }),
                  )
                  return (interactive ? run.pipe(Effect.timeout("60 seconds")) : run).pipe(
                    Effect.mapError(
                      (error) => new ToolFailure({ message: `computer: ${displayPath(plan.file)} failed — ${String(error)}` }),
                    ),
                    Effect.flatMap((result) =>
                      result.exitCode === 0 || exitStatus === "caller-inspects"
                        ? Effect.succeed(result)
                        : Effect.fail(new ToolFailure({ message: `computer: ${failedCommandReason(plan.file, result)}` })),
                    ),
                  )
                }

                const settings = Config.latest(yield* config.entries(), "computer") as ConfigComputer.Info | undefined
                if (input.action === "bind") {
                  const offlineRefusal = ComputerControlTarget.offlineRealDesktopRefusal(offline.policy.enabled)
                  if (offlineRefusal)
                    return yield* Effect.fail(
                      new ToolFailure({
                        message: `computer: ${offlineRefusal}`,
                      }),
                    )
                  if (process.platform === "win32") {
                    const executable = input.app?.trim()
                    if (!executable || !/^[^\\/:*?"<>|]+\.exe$/i.test(executable))
                      return yield* Effect.fail(
                        new ToolFailure({
                          message:
                            'computer: Windows bind needs an executable basename in `app`, for example "dosbox-x.exe"',
                        }),
                      )
                    const resource = `bind-windows-app/${encodeURIComponent(executable.toLowerCase())}`
                    const helper = yield* Effect.tryPromise({
                      try: () => WindowsComputer.ensureHelper(),
                      catch: (error) =>
                        new ToolFailure({ message: `computer: cannot prepare Windows helper — ${String(error)}` }),
                    })
                    yield* runArgv(WindowsComputer.assistRestoreArgv(helper), {}, false, "caller-inspects").pipe(Effect.option)
                    const result = yield* runArgv(
                      WindowsComputer.bindArgv(helper, executable, input.title?.trim()),
                      {},
                      true,
                    )
                    const selected = WindowsComputer.parseInspection(result.stdout.toString())
                    if (!selected)
                      return yield* Effect.fail(
                        new ToolFailure({ message: "computer: Windows returned no valid approved-window identity" }),
                      )
                    const binding = ComputerControlTarget.encodeWindowsWindow({
                      windowHandle: selected.handle,
                      processID: selected.processID,
                      executable: selected.executable,
                    })
                    yield* components.put({ sessionID: context.sessionID, kind: "control_binding", value: binding })
                    return {
                      action: input.action,
                      ok: true,
                      detail:
                        `Connected this session to the ${selected.executable} window ${JSON.stringify(selected.title)} only ` +
                        `(pid ${selected.processID}, HWND ${selected.handle}). It is driven in the background: it stays where ` +
                        "it is and the human's mouse, keyboard focus and clipboard are left alone. Other applications and " +
                        "the ambient desktop remain outside scope.",
                    }
                  }
                  const display = input.display?.trim()
                  if (!display)
                    return yield* Effect.fail(
                      new ToolFailure({
                        message: 'computer: bind needs the real desktop X11 display, for example ":0"',
                      }),
                    )
                  const resource = `bind-x11-window/${encodeURIComponent(display)}`
                  const selection = yield* runArgv(["xdotool", "selectwindow"], { DISPLAY: display }, true)
                  const selectedWindowID = ComputerControlTarget.parseWindowID(selection.stdout.toString())
                  if (!selectedWindowID)
                    return yield* Effect.fail(
                      new ToolFailure({ message: "computer: the window selector returned no valid X11 window id" }),
                    )
                  const selectedArg = ComputerControlTarget.xWindowArg(selectedWindowID)
                  const tree = yield* runArgv(["xwininfo", "-id", selectedArg, "-tree"], { DISPLAY: display })
                  const treeText = tree.stdout.toString()
                  const clientList = yield* runArgv(
                    ["xprop", "-root", "_NET_CLIENT_LIST_STACKING", "_NET_CLIENT_LIST"],
                    { DISPLAY: display },
                  )
                  const resolvedClient = ComputerControlTarget.resolveSelectedClient(
                    selectedWindowID,
                    treeText,
                    clientList.stdout.toString(),
                  )
                  if (!resolvedClient.ok)
                    return yield* Effect.fail(
                      new ToolFailure({
                        message: `computer: ${resolvedClient.reason}`,
                      }),
                    )
                  const windowID = resolvedClient.windowID
                  const windowArg = ComputerControlTarget.xWindowArg(windowID)
                  const [pidResult, classResult] = yield* Effect.all([
                    runArgv(["xdotool", "getwindowpid", windowArg], { DISPLAY: display }),
                    runArgv(["xprop", "-id", windowArg, "WM_CLASS"], { DISPLAY: display }),
                  ])
                  const processID = ComputerControlTarget.parseWindowPID(pidResult.stdout.toString())
                  const wmClass = ComputerControlTarget.parseWmClass(classResult.stdout.toString())
                  if (processID === undefined || wmClass === undefined)
                    return yield* Effect.fail(
                      new ToolFailure({
                        message:
                          "computer: the selected application did not expose a readable PID and WM_CLASS, so it cannot be scoped safely",
                      }),
                    )
                  const binding = ComputerControlTarget.encodeWindow({ display, windowID, processID, wmClass })
                  yield* components.put({
                    sessionID: context.sessionID,
                    kind: "control_binding",
                    value: binding,
                  })
                  return {
                    action: input.action,
                    ok: true,
                    detail:
                      `Connected this session to the human-selected ${wmClass} window only ` +
                      `(pid ${processID}, window ${windowID}). Other applications and the ambient desktop remain outside scope.`,
                  }
                }
                const resolvedTarget = yield* resolveControlTarget(context.sessionID, settings?.display, sessions.get)
                if (!resolvedTarget) return yield* Effect.fail(new ToolFailure({ message: UNCONFIGURED }))
                if (!resolvedTarget.ok)
                  return yield* Effect.fail(new ToolFailure({ message: `computer: ${resolvedTarget.reason}` }))
                const target = resolvedTarget.target
                const offlineRefusal =
                  target.kind !== "sandbox-x11"
                    ? ComputerControlTarget.offlineRealDesktopRefusal(offline.policy.enabled)
                    : undefined
                if (offlineRefusal)
                  return yield* Effect.fail(
                    new ToolFailure({
                      message: `computer: ${offlineRefusal}`,
                    }),
                  )
                const screenshotPath = settings?.screenshotPath ?? ConfigComputer.DEFAULT_SCREENSHOT_PATH

                const action = toAction(input)
                if ("error" in action) return yield* Effect.fail(new ToolFailure({ message: action.error }))
                const attempt = action.kind === "screenshot" ? yield* SessionExecutionAttempt.currentFence() : undefined
                if (action.kind === "screenshot" && attempt === undefined)
                  return yield* Effect.fail(
                    new ToolFailure({
                      message: "computer: no current execution attempt is available for this capture",
                    }),
                  )

                let windowArg: string | undefined
                if (target.kind === "x11-window") {
                  windowArg = ComputerControlTarget.xWindowArg(target.windowID)
                  const [pidResult, classResult] = yield* Effect.all([
                    runArgv(["xdotool", "getwindowpid", windowArg], { DISPLAY: target.display }, false, "caller-inspects"),
                    runArgv(["xprop", "-id", windowArg, "WM_CLASS"], { DISPLAY: target.display }, false, "caller-inspects"),
                  ])
                  const identity = ComputerControlTarget.verifyWindowIdentity(
                    target,
                    pidResult.stdout.toString(),
                    classResult.stdout.toString(),
                  )
                  if (!identity.ok)
                    return yield* Effect.fail(
                      new ToolFailure({
                        message:
                          `computer: the human-granted ${target.wmClass} window is no longer the same application ` +
                          `(expected pid ${target.processID} / WM_CLASS ${JSON.stringify(target.wmClass)}, found ` +
                          `${identity.actualPID ?? "unreadable"} / ` +
                          `${JSON.stringify(identity.actualClass ?? "unreadable")}). ` +
                          "The grant is stale; ask the user to select the application again.",
                      }),
                    )
                }

                let windowsHelper: string | undefined
                let windowsInspection: WindowsComputer.Inspection | undefined
                if (target.kind === "windows-window") {
                  windowsHelper = yield* Effect.tryPromise({
                    try: () => WindowsComputer.ensureHelper(),
                    catch: (error) =>
                      new ToolFailure({ message: `computer: cannot prepare Windows helper — ${String(error)}` }),
                  })
                  const inspected = yield* runArgv(
                    WindowsComputer.inspectArgv(windowsHelper, target.windowHandle),
                    {},
                    false,
                    "caller-inspects",
                  )
                  const inspection = WindowsComputer.parseInspection(inspected.stdout.toString())
                  if (!inspection)
                    return yield* Effect.fail(
                      new ToolFailure({
                        message:
                          `computer: the approved ${target.executable} window can no longer be read ` +
                          `(${failedCommandReason(windowsHelper, inspected)}). It was probably closed; bind again.`,
                      }),
                    )
                  const identity = WindowsComputer.verifyIdentity(target, inspection)
                  if (!identity.ok)
                    return yield* Effect.fail(
                      new ToolFailure({
                        message:
                          `computer: the approved ${target.executable} window is unavailable (${identity.reason}). ` +
                          "Bind it again; Nova will not redirect input to another application.",
                      }),
                    )
                  windowsInspection = inspection
                }

                if (action.kind === "assist" || action.kind === "unassist") {
                  if (target.kind !== "windows-window")
                    return yield* Effect.fail(
                      new ToolFailure({
                        message: "computer: assist and unassist are available for a bound native Windows window only",
                      }),
                    )
                  if (action.kind === "assist") {
                    const allowed = (settings?.assist ?? []).map((value) => value.trim().toLowerCase())
                    if (!allowed.includes(target.executable.toLowerCase()))
                      return yield* Effect.fail(
                        new ToolFailure({
                          message:
                            `computer: assist is not enabled for ${target.executable}. Only the human can enable it, ` +
                            "by adding that executable to computer.assist in settings.",
                        }),
                      )
                  }
                }

                const built =
                  target.kind === "windows-window"
                    ? WindowsComputer.build(
                        action,
                        target,
                        windowsInspection!,
                        windowsHelper!,
                        screenshotPath,
                        "normalized-1000",
                      )
                    : ComputerActions.build(action, {
                        display: target.display,
                        screenshotPath,
                        ...(windowArg === undefined ? {} : { windowID: windowArg }),
                      })
                if (!built.ok) return yield* Effect.fail(new ToolFailure({ message: built.reason }))

                const permissionResource = ComputerControlTarget.permissionResource(target, input.action)

                const outputs: string[] = []
                for (const argv of built.argv) {
                  const result = yield* runArgv(argv, built.env)
                  const text = result.stdout.toString().trim()
                  if (text) outputs.push(text)
                }

                const capture =
                  action.kind === "screenshot" ? yield* readCapture(images, screenshotPath, action.region) : {}
                if (capture.observation && attempt)
                  yield* components.put({
                    sessionID: context.sessionID,
                    kind: "observation",
                    value: capture.observation,
                    attempt,
                  })

                const detail =
                  action.kind === "screenshot"
                    ?
                      (target.kind !== "sandbox-x11"
                        ? `Only the approved ${target.kind === "x11-window" ? target.wmClass : target.executable} application window is attached; ` +
                          "coordinates are relative to that window. "
                        : "") +
                      (action.region
                        ? `screenshot attached below — a CROP with its origin at ` +
                          `(${action.region.x},${action.region.y}) and up to ` +
                          `${action.region.width}x${action.region.height} (clipped at the screen edge). ` +
                          `Coordinates read off it are relative to that origin: add it back before clicking. ` +
                          `Also written to ${screenshotPath}.`
                        : `screenshot attached below — look at the image in this result rather than ` +
                          `reading ${screenshotPath}, which is the same capture.`) +
                      (windowsInspection?.covered === true ? WindowsComputer.COVERED_CAPTURE_WARNING : "") +
                      (capture.note ?? "")
                    : outputs.length === 0
                      ? `${input.action} done`
                      : (action.kind === "copy_text" || action.kind === "elements") && target.kind === "windows-window"
                        ? SessionOrigin.externalContentFrame(
                            `${action.kind === "elements" ? "elements" : "text"} read from the ${target.executable} window`,
                          ) + outputs.join("\n")
                        : outputs.join("\n")
                return {
                  action: input.action,
                  ok: true,
                  detail,
                  ...(action.kind === "screenshot" ? { screenshotPath } : {}),
                  ...(capture.image === undefined ? {} : { image: capture.image }),
                }
              }).pipe(
                Effect.mapError(Tool.absorb((error) => `computer: ${String(error)}`)),
              ),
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
    AppProcess.node,
    Location.node,
    Config.node,
    Image.node,
    SessionStore.node,
    SessionComponentRegistry.node,
    Offline.node,
  ],
})

export const toPixels = ComputerCoordinates.toPixels
