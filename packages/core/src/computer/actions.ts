export * as ComputerActions from "./actions"

import type { ComputerCoordinates } from "./coordinates"


export type Point = ComputerCoordinates.Point

export type Button = "left" | "middle" | "right"

const BUTTON_CODE: Record<Button, string> = { left: "1", middle: "2", right: "3" }

export type ScrollDirection = "up" | "down" | "left" | "right"

const SCROLL_CODE: Record<ScrollDirection, string> = { up: "4", down: "5", left: "6", right: "7" }

export interface Region {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type Action =
  | { readonly kind: "screenshot"; readonly region?: Region }
  /** Move the pointer. Coordinates are PIXELS — convert with `ComputerCoordinates.toPixels` first. */
  | { readonly kind: "move"; readonly point: Point }
  | {
      readonly kind: "click"
      readonly button: Button
      readonly point?: Point
      /** `accessibility` performs the control's action through the accessibility tree and briefly activates
       * the window (the helper restores the previous foreground); `mouse` posts messages and never activates. */
      readonly method?: "mouse" | "accessibility"
      /** A control name from `elements`, invoked by identity instead of by position. */
      readonly target?: string
    }
  | { readonly kind: "double_click"; readonly point?: Point }
  /** Type literal text. The text is never parsed by a shell — see the module note. */
  | { readonly kind: "type"; readonly text: string }
  /** Type literal text and submit it with Return as one semantic action. */
  | { readonly kind: "type_submit"; readonly text: string }
  /** Press a key combination, e.g. `ctrl+s`, `Return`, `alt+Tab`. */
  | { readonly kind: "key"; readonly keys: string }
  /** Read the bound window's text through the accessibility tree, without focus or clipboard. Windows only. */
  | { readonly kind: "copy_text" }
  /** List the bound window's clickable elements with their grid positions. Windows only. */
  | { readonly kind: "elements"; readonly match?: string }
  /** Redirect the bound program's window-state imports so it accepts input while it stays in the background. Windows only. */
  | { readonly kind: "assist" }
  /** Write the recorded original imports back. Windows only. */
  | { readonly kind: "unassist" }
  | { readonly kind: "scroll"; readonly direction: ScrollDirection; readonly amount: number }
  /** Where the pointer is. Useful as a cheap liveness probe on the substrate. */
  | { readonly kind: "cursor" }

export interface Options {
  readonly display: string
  readonly screenshotPath: string
  readonly windowID?: string
  readonly typeDelayMs?: number
}

export type Invalid = { readonly ok: false; readonly reason: string }
export type Valid = {
  readonly ok: true
  readonly argv: ReadonlyArray<ReadonlyArray<string>>
  readonly env: Readonly<Record<string, string>>
}
export type Built = Valid | Invalid

const KEYSYM = /^[A-Za-z0-9_]+(\+[A-Za-z0-9_]+)*$/

export const MAX_SCROLL = 25

const point = (p: Point): Invalid | undefined => {
  for (const axis of ["x", "y"] as const) {
    const v = p[axis]
    if (!Number.isFinite(v)) return { ok: false, reason: `${axis} is not finite` }
    if (!Number.isInteger(v)) return { ok: false, reason: `${axis} must be a whole pixel, got ${v}` }
    if (v < 0) return { ok: false, reason: `${axis} is negative` }
  }
  return undefined
}

export const build = (action: Action, options: Options): Built => {
  const env = { DISPLAY: options.display } as const
  const xdotool = (...args: string[]) => ["xdotool", ...args]
  const windowArgs = options.windowID === undefined ? [] : ["--window", options.windowID]

  switch (action.kind) {
    case "copy_text":
      return { ok: false, reason: "read_text is available only for an exact native Windows application binding" }
    case "elements":
      return { ok: false, reason: "elements is available only for an exact native Windows application binding" }
    case "assist":
    case "unassist":
      return { ok: false, reason: `${action.kind} is available only for an exact native Windows application binding` }
    case "screenshot": {
      const validateRegion = (r: Region): Invalid | undefined => {
        for (const [name, value] of [
          ["x", r.x],
          ["y", r.y],
          ["width", r.width],
          ["height", r.height],
        ] as const) {
          if (!Number.isInteger(value))
            return { ok: false, reason: `region ${name} must be a whole pixel, got ${value}` }
          if (name === "x" || name === "y" ? value < 0 : value < 1)
            return { ok: false, reason: `region ${name} is out of range: ${value}` }
        }
      }
      if (action.region) {
        const invalid = validateRegion(action.region)
        if (invalid) return invalid
      }
      if (options.windowID !== undefined) {
        const crop = action.region
          ? ["-crop", `${action.region.width}x${action.region.height}+${action.region.x}+${action.region.y}`, "+repage"]
          : []
        return {
          ok: true,
          env,
          argv: [["import", "-window", options.windowID, ...crop, options.screenshotPath]],
        }
      }
      if (!action.region) return { ok: true, env, argv: [["scrot", "-o", options.screenshotPath]] }
      const r = action.region
      return {
        ok: true,
        env,
        argv: [["scrot", "-o", "-a", `${r.x},${r.y},${r.width},${r.height}`, options.screenshotPath]],
      }
    }

    case "cursor":
      if (options.windowID !== undefined)
        return { ok: false, reason: "cursor is unavailable in a window scope; capture the window instead" }
      return { ok: true, env, argv: [xdotool("getmouselocation")] }

    case "move": {
      const bad = point(action.point)
      if (bad) return bad
      return {
        ok: true,
        env,
        argv: [xdotool("mousemove", ...windowArgs, String(action.point.x), String(action.point.y))],
      }
    }

    case "click":
    case "double_click": {
      if (action.kind === "click" && action.target !== undefined)
        return { ok: false, reason: "a click by `target` is available only for an exact native Windows application binding" }
      const code = action.kind === "click" ? BUTTON_CODE[action.button] : BUTTON_CODE.left
      if (code === undefined) return { ok: false, reason: `unknown button` }
      const commands: string[][] = []
      if (action.point) {
        const bad = point(action.point)
        if (bad) return bad
        commands.push(xdotool("mousemove", ...windowArgs, String(action.point.x), String(action.point.y)))
      }
      commands.push(
        action.kind === "double_click"
          ? xdotool("click", ...windowArgs, "--repeat", "2", code)
          : xdotool("click", ...windowArgs, code),
      )
      return { ok: true, env, argv: commands }
    }

    case "type":
    case "type_submit": {
      if (action.text.length === 0) return { ok: false, reason: "nothing to type" }
      const argv = [xdotool("type", ...windowArgs, "--delay", String(options.typeDelayMs ?? 12), "--", action.text)]
      if (action.kind === "type_submit") argv.push(xdotool("key", ...windowArgs, "--", "Return"))
      return {
        ok: true,
        env,
        argv,
      }
    }

    case "key": {
      if (!KEYSYM.test(action.keys)) return { ok: false, reason: `not a keysym spec: ${action.keys}` }
      return { ok: true, env, argv: [xdotool("key", ...windowArgs, "--", action.keys)] }
    }

    case "scroll": {
      const code = SCROLL_CODE[action.direction]
      if (code === undefined) return { ok: false, reason: `unknown direction` }
      if (!Number.isInteger(action.amount) || action.amount < 1)
        return { ok: false, reason: `amount must be a positive whole number, got ${action.amount}` }
      if (action.amount > MAX_SCROLL) return { ok: false, reason: `amount exceeds ${MAX_SCROLL}` }
      return {
        ok: true,
        env,
        argv: [xdotool("click", ...windowArgs, "--repeat", String(action.amount), code)],
      }
    }
  }
}

