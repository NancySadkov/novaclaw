import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import type { DeviceLink } from "../device-link/device-link"
import { Desktop } from "./desktop"
import { DesktopProtocol } from "./protocol"
import { X11Host } from "./x11-host"

const caller: Desktop.Caller = { sessionID: "ses_test", agent: "agt_test" }

const row = (handle: string, title: string): DesktopProtocol.WindowInfo => ({
  handle,
  pid: 7,
  executable: "app.exe",
  commandLine: "app.exe --flag",
  cwd: "C:\\work",
  title,
  x: 0,
  y: 0,
  width: 800,
  height: 600,
  minimized: false,
  covered: false,
  foreground: false,
})

const device = (id: string, enabled: ReadonlyArray<DeviceLink.Capability> = ["desktop"]): DeviceLink.Device => ({
  id,
  label: `box-${id}`,
  platform: "desktop",
  offered: ["shell", "files", "desktop"],
  enabled,
})

const fakeLink = (
  devices: ReadonlyArray<DeviceLink.Device>,
  answer: (request: DeviceLink.CallRequest) => Promise<DeviceLink.CallOutcome>,
): DeviceLink.Interface => ({
  devices: () => Effect.succeed(devices),
  call: (request) => Effect.promise(() => answer(request)),
})

const remoteOnly = (link: DeviceLink.Interface) =>
  Desktop.make({ local: () => Effect.succeed(undefined), link })

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

describe("window ids name the machine and the handle", () => {
  test("they round-trip, including a device id that contains no colon", () => {
    expect(Desktop.parseWindowID(Desktop.windowID("server", "3409162"))).toEqual({ machine: "server", handle: "3409162" })
    expect(Desktop.parseWindowID("dev_ab12cd34:77")).toEqual({ machine: "dev_ab12cd34", handle: "77" })
  })

  test("anything else is refused rather than guessed", () => {
    for (const bad of ["", "3409162", ":12", "server:", "server:abc", "firefox.exe"]) expect(Desktop.parseWindowID(bad)).toBeUndefined()
  })
})

describe("🔴 actions on one screen are queued, never interleaved", () => {
  test("two chats driving the same screen at once run one after the other, in order", async () => {
    let inside = 0
    let most = 0
    const order: string[] = []
    const link = fakeLink([device("dev_one")], async (request) => {
      const asked = (request.args["request"] as DesktopProtocol.Request)
      inside++
      most = Math.max(most, inside)
      order.push(`start ${asked.op === "input" && asked.input.kind === "type" ? asked.input.text : asked.op}`)
      await pause(30)
      order.push(`end ${asked.op === "input" && asked.input.kind === "type" ? asked.input.text : asked.op}`)
      inside--
      return { ok: true, output: JSON.stringify("typed") }
    })
    const desktop = remoteOnly(link)
    await Promise.all(
      ["first", "second", "third"].map((text) =>
        Effect.runPromise(desktop.send(caller, "dev_one:5", { kind: "type", text })),
      ),
    )
    expect(most).toBe(1)
    expect(order).toEqual(["start first", "end first", "start second", "end second", "start third", "end third"])
  })

  test("NEGATIVE CONTROL: different screens are not held up by each other", async () => {
    let inside = 0
    let most = 0
    const link = fakeLink([device("dev_one"), device("dev_two")], async () => {
      inside++
      most = Math.max(most, inside)
      await pause(30)
      inside--
      return { ok: true, output: JSON.stringify("pressed") }
    })
    const desktop = remoteOnly(link)
    await Promise.all(
      ["dev_one:1", "dev_two:1"].map((id) => Effect.runPromise(desktop.send(caller, id, { kind: "key", keys: "Return" }))),
    )
    expect(most).toBe(2)
  })

  test("a failed action releases the screen for the next one", async () => {
    let calls = 0
    const link = fakeLink([device("dev_one")], async () => {
      calls++
      return calls === 1 ? { ok: false, error: "the window refused the input" } : { ok: true, output: JSON.stringify("clicked") }
    })
    const desktop = remoteOnly(link)
    const first = await Effect.runPromise(Effect.flip(desktop.send(caller, "dev_one:1", { kind: "close" })))
    expect(first.message).toBe("the window refused the input")
    expect(await Effect.runPromise(desktop.send(caller, "dev_one:1", { kind: "close" }))).toBe("clicked")
  })
})

describe("the window list spans every reachable screen", () => {
  test("windows come back named by machine, and a device that fails is reported, not dropped", async () => {
    const link = fakeLink([device("dev_one"), device("dev_two")], async (request) =>
      request.device === "dev_one"
        ? { ok: true, output: JSON.stringify([row("11", "Inbox"), row("12", "Notes")]) }
        : { ok: false, error: "The client disconnected." },
    )
    const listing = await Effect.runPromise(remoteOnly(link).windows(caller))
    expect(listing.windows.map((window) => window.id)).toEqual(["dev_one:11", "dev_one:12"])
    expect(listing.windows[0]).toMatchObject({ machine: "dev_one", pid: 7, cwd: "C:\\work", commandLine: "app.exe --flag" })
    expect(listing.unreachable).toEqual([{ machine: "dev_two", reason: "The client disconnected." }])
  })

  test("a device whose owner switched the screen off is not a machine at all", async () => {
    const link = fakeLink([device("dev_one", ["shell"])], async () => ({ ok: true, output: "[]" }))
    expect(await Effect.runPromise(remoteOnly(link).machines(caller))).toEqual([])
    const refused = await Effect.runPromise(Effect.flip(remoteOnly(link).window(caller, "dev_one:5")))
    expect(refused.message).toContain("no desktop called dev_one is reachable")
  })

  test("🔴 a malformed answer from a device is refused, not trusted", async () => {
    const link = fakeLink([device("dev_one")], async () => ({ ok: true, output: JSON.stringify([{ handle: "1", title: "no pid" }]) }))
    const listing = await Effect.runPromise(remoteOnly(link).windows(caller))
    expect(listing.windows).toEqual([])
    expect(listing.unreachable[0]?.reason).toContain("malformed")
  })

  test("the request reaches the device as the desktop capability, with the caller attached", async () => {
    let seen: DeviceLink.CallRequest | undefined
    const link = fakeLink([device("dev_one")], async (request) => {
      seen = request
      return { ok: true, output: JSON.stringify("asked the window to close") }
    })
    await Effect.runPromise(remoteOnly(link).send(caller, "dev_one:9", { kind: "close" }))
    expect(seen).toMatchObject({
      sessionID: "ses_test",
      agent: "agt_test",
      device: "dev_one",
      capability: "desktop",
      args: { request: { op: "input", handle: "9", input: { kind: "close" } } },
    })
  })
})

describe("requests from the server are checked before a client acts on them", () => {
  test("only known operations parse", () => {
    expect(DesktopProtocol.parseRequest({ op: "windows" })).toEqual({ op: "windows" })
    expect(DesktopProtocol.parseRequest({ op: "format_disk" })).toBeUndefined()
    expect(DesktopProtocol.parseRequest("windows")).toBeUndefined()
  })
})

describe("X11 tool output is read without a shell", () => {
  test("client list, geometry and properties", () => {
    expect(X11Host.parseClientList("_NET_CLIENT_LIST_STACKING(WINDOW): window id # 0x1a00003, 0x2200007")).toEqual(["27262979", "35651591"])
    expect(
      X11Host.parseGeometry("  Absolute upper-left X:  10\n  Absolute upper-left Y:  -4\n  Width: 800\n  Height: 600\n"),
    ).toEqual({ x: 10, y: -4, width: 800, height: 600 })
    expect(
      X11Host.parseProperties('_NET_WM_PID(CARDINAL) = 4242\n_NET_WM_NAME(UTF8_STRING) = "Inbox \\"new\\""\n_NET_WM_STATE(ATOM) = _NET_WM_STATE_HIDDEN'),
    ).toEqual({ pid: 4242, title: 'Inbox "new"', hidden: true })
  })

  test("a PNG's size comes from its header, and anything else is refused", () => {
    const header = Buffer.alloc(24)
    header.write("\x89PNG", 0, "latin1")
    header.writeUInt32BE(640, 16)
    header.writeUInt32BE(480, 20)
    expect(X11Host.pngSize(header)).toEqual({ width: 640, height: 480 })
    expect(() => X11Host.pngSize(Buffer.from("GIF89a................."))).toThrow("not a PNG")
  })
})
