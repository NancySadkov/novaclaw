export * as X11Host from "./x11-host"

import { execFile } from "node:child_process"
import { readFile, readlink } from "node:fs/promises"
import path from "node:path"
import type { DesktopProtocol } from "./protocol"
import { DesktopProtocol as Protocol } from "./protocol"

const BUTTON: Record<DesktopProtocol.Button, string> = { left: "1", middle: "2", right: "3" }
const WHEEL: Record<DesktopProtocol.ScrollDirection, string> = { up: "4", down: "5", left: "6", right: "7" }
const KEYSYM = /^[A-Za-z0-9_]+(\+[A-Za-z0-9_]+)*$/

export const parseClientList = (text: string): string[] => {
  const ids = text.slice(text.indexOf("#") + 1).match(/0x[0-9a-f]+/gi) ?? []
  return ids.map((id) => String(BigInt(id)))
}

export const parseGeometry = (text: string): DesktopProtocol.Rect | undefined => {
  const number = (label: string) => {
    const found = new RegExp(`${label}:\\s+(-?\\d+)`).exec(text)
    return found ? Number(found[1]) : undefined
  }
  const x = number("Absolute upper-left X")
  const y = number("Absolute upper-left Y")
  const width = number("Width")
  const height = number("Height")
  return x === undefined || y === undefined || width === undefined || height === undefined ? undefined : { x, y, width, height }
}

export const parseProperties = (text: string): { pid?: number; title: string; hidden: boolean } => {
  const pid = /_NET_WM_PID\(CARDINAL\) = (\d+)/.exec(text)
  const title = /_NET_WM_NAME\(UTF8_STRING\) = "(.*)"/.exec(text) ?? /WM_NAME\(\w+\) = "(.*)"/.exec(text)
  return {
    ...(pid ? { pid: Number(pid[1]) } : {}),
    title: title ? title[1]!.replace(/\\"/g, '"') : "",
    hidden: /_NET_WM_STATE_HIDDEN/.test(text),
  }
}

export const pngSize = (bytes: Buffer): { width: number; height: number } => {
  if (bytes.length < 24 || bytes.toString("ascii", 1, 4) !== "PNG") throw new Error("the capture is not a PNG image")
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
}

export const make = (display: string): DesktopProtocol.Host => {
  const run = (file: string, args: ReadonlyArray<string>, binary = false) =>
    new Promise<Buffer>((resolve, reject) =>
      execFile(
        file,
        [...args],
        { env: { ...process.env, DISPLAY: display }, encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: 30_000 },
        (error, stdout, stderr) => {
          if (error) {
            const said = Buffer.from(stderr).toString("utf8").trim()
            return reject(new Error(said || `${file} failed: ${error.message}`))
          }
          resolve(binary ? stdout : Buffer.from(stdout))
        },
      ),
    )
  const text = async (file: string, ...args: string[]) => (await run(file, args)).toString("utf8")
  const hex = (handle: string) => `0x${BigInt(handle).toString(16)}`

  const stacking = async () => parseClientList(await text("xprop", "-root", "_NET_CLIENT_LIST_STACKING"))

  const describe = async (handle: string, order: ReadonlyArray<string>, active: string | undefined): Promise<DesktopProtocol.WindowInfo> => {
    const properties = parseProperties(await text("xprop", "-id", hex(handle), "_NET_WM_PID", "_NET_WM_NAME", "WM_NAME", "_NET_WM_STATE"))
    const geometry = parseGeometry(await text("xwininfo", "-id", hex(handle)))
    if (!geometry) throw new Error(`window ${handle} has no readable geometry`)
    const pid = properties.pid ?? 0
    const facts = pid > 0
      ? await Promise.all([
          readFile(`/proc/${pid}/cmdline`, "utf8").then((raw) => raw.split("\0").filter(Boolean).join(" "), () => ""),
          readlink(`/proc/${pid}/cwd`).catch(() => ""),
          readlink(`/proc/${pid}/exe`).then((exe) => path.basename(exe), () => ""),
        ])
      : ["", "", ""]
    const index = order.indexOf(handle)
    const above = index < 0 ? [] : order.slice(index + 1)
    return {
      handle,
      pid,
      executable: facts[2],
      commandLine: facts[0],
      cwd: facts[1],
      title: properties.title,
      ...geometry,
      minimized: properties.hidden,
      covered: above.length > 0,
      foreground: active === handle,
    }
  }

  const activeWindow = async () => {
    const found = /0x[0-9a-f]+/i.exec(await text("xprop", "-root", "_NET_ACTIVE_WINDOW").catch(() => ""))
    return found ? String(BigInt(found[0])) : undefined
  }

  const capture = async (handle: string | undefined, region: DesktopProtocol.Rect | undefined): Promise<DesktopProtocol.Capture> => {
    const crop = region ? ["-crop", `${region.width}x${region.height}+${region.x}+${region.y}`, "+repage"] : []
    if (handle === undefined) {
      const png = await run("import", ["-window", "root", ...crop, "png:-"], true)
      return { ...pngSize(png), flashed: false, flashMs: 0, png: png.toString("base64") }
    }
    const order = await stacking()
    const above = order.slice(order.indexOf(handle) + 1)
    const raisedAt = Date.now()
    if (above.length > 0) await run("xdotool", ["windowraise", hex(handle)])
    try {
      if (above.length > 0) await new Promise((resolve) => setTimeout(resolve, 150))
      const png = await run("import", ["-window", hex(handle), ...crop, "png:-"], true)
      return { ...pngSize(png), flashed: above.length > 0, flashMs: above.length > 0 ? Date.now() - raisedAt : 0, png: png.toString("base64") }
    } finally {
      for (const window of above) await run("xdotool", ["windowraise", hex(window)]).catch(() => undefined)
    }
  }

  const input = async (handle: string, spec: DesktopProtocol.Input): Promise<string> => {
    const window = ["--window", hex(handle)]
    switch (spec.kind) {
      case "move":
        await run("xdotool", ["mousemove", ...window, String(Math.round(spec.x)), String(Math.round(spec.y))])
        return "moved"
      case "click": {
        if (spec.x !== undefined && spec.y !== undefined)
          await run("xdotool", ["mousemove", ...window, String(Math.round(spec.x)), String(Math.round(spec.y))])
        await run("xdotool", ["click", ...window, ...(spec.count === 2 ? ["--repeat", "2"] : []), BUTTON[spec.button]])
        return "clicked"
      }
      case "type":
        await run("xdotool", ["type", ...window, "--delay", "12", "--", spec.text])
        if (spec.submit) await run("xdotool", ["key", ...window, "--", "Return"])
        return `typed ${spec.text.length} characters`
      case "key":
        if (!KEYSYM.test(spec.keys)) throw new Error(`not a key combination: ${spec.keys}`)
        await run("xdotool", ["key", ...window, "--", spec.keys])
        return "pressed"
      case "scroll":
        await run("xdotool", ["click", ...window, "--repeat", String(spec.amount), WHEEL[spec.direction]])
        return "scrolled"
      case "close":
        await run("xdotool", ["windowclose", hex(handle)])
        return "asked the window to close"
      case "invoke":
        throw new Error("clicking a control by name needs the accessibility tree, which this X11 desktop does not offer; use x and y")
    }
  }

  const perform = async <K extends DesktopProtocol.Op>(request: DesktopProtocol.RequestOf<K>): Promise<DesktopProtocol.ReplyOf<K>> => {
    const asked = request as DesktopProtocol.Request
    const reply = async (): Promise<unknown> => {
      switch (asked.op) {
        case "screen": {
          const [width, height] = (await text("xdotool", "getdisplaygeometry")).trim().split(/\s+/).map(Number)
          return { x: 0, y: 0, width, height }
        }
        case "windows": {
          const [order, active] = await Promise.all([stacking(), activeWindow()])
          const rows = await Promise.all(order.map((handle) => describe(handle, order, active).catch(() => undefined)))
          return rows.filter((row) => row !== undefined && row.title !== "")
        }
        case "inspect": {
          const [order, active] = await Promise.all([stacking(), activeWindow()])
          if (!order.includes(asked.handle)) throw new Error("window no longer exists")
          return describe(asked.handle, order, active)
        }
        case "at": {
          const order = await stacking()
          for (const handle of [...order].reverse()) {
            const geometry = parseGeometry(await text("xwininfo", "-id", hex(handle)).catch(() => ""))
            if (
              geometry &&
              asked.x >= geometry.x &&
              asked.y >= geometry.y &&
              asked.x < geometry.x + geometry.width &&
              asked.y < geometry.y + geometry.height
            )
              return { handle }
          }
          throw new Error("no window is at that point of the screen")
        }
        case "capture":
          return capture(asked.handle, asked.region)
        case "input":
          return input(asked.handle, asked.input)
        case "read_text":
        case "elements":
          throw new Error(`${asked.op} needs the accessibility tree, which this X11 desktop does not offer; take a screenshot instead`)
        case "assist":
        case "unassist":
          throw new Error(`${asked.op} exists only on Windows`)
      }
    }
    return Protocol.checkReply(request.op, await reply())
  }
  return { platform: "x11", perform: perform as DesktopProtocol.Host["perform"] }
}
