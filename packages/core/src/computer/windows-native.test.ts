import { describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import { ComputerActions } from "./actions"
import { ComputerControlTarget } from "./control-target"
import { WindowsComputer } from "./windows-native"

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
  visible: true,
  minimized: false,
  foreground: false,
  covered: true,
  x: 10,
  y: 20,
  width: 1280,
  height: 800,
}

const helperSource = fs.readFileSync(path.join(import.meta.dir, "windows-helper.ps1"), "utf8")

describe("native Windows computer actions", () => {
  test("parses a string HWND without losing 64-bit precision", () => {
    expect(WindowsComputer.parseInspection(JSON.stringify(inspection))).toMatchObject({
      handle: target.windowHandle,
      executable: "dosbox-x.exe",
      covered: true,
    })
    expect(WindowsComputer.parseInspection('{"handle":1844674407370955}')).toBeUndefined()
  })

  test("an inspection without the coverage fact is refused rather than assumed uncovered", () => {
    const { covered: _covered, ...withoutCoverage } = inspection
    expect(WindowsComputer.parseInspection(JSON.stringify(withoutCoverage))).toBeUndefined()
  })

  test("bind is an argv-only executable grant", () => {
    expect(WindowsComputer.bindArgv("C:\\Temp\\nova helper.ps1", "dosbox-x.exe")).toEqual([
      "powershell.exe",
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      "C:\\Temp\\nova helper.ps1",
      "-Operation",
      "bind",
      "-Executable",
      "dosbox-x.exe",
    ])
  })

  test("a bind title picks one window and travels as base64 data, never PowerShell syntax", () => {
    const title = 'Inbox"; Remove-Item C:\\ #'
    const argv = WindowsComputer.bindArgv("helper.ps1", "firefox.exe", title)
    expect(argv).not.toContain(title)
    expect(argv.at(-2)).toBe("-Title")
    expect(Buffer.from(argv.at(-1)!, "base64").toString("utf8")).toBe(title)
    expect(WindowsComputer.bindArgv("helper.ps1", "firefox.exe", "")).not.toContain("-Title")
  })

  test("hostile typed text is base64 data and never PowerShell syntax", () => {
    const text = '"; Remove-Item -Recurse C:\\\\ #'
    const built = WindowsComputer.build({ kind: "type", text }, target, inspection, "helper.ps1", "shot.png", "normalized-1000")
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const argv = built.argv[0]!
    expect(argv).not.toContain(text)
    expect(Buffer.from(argv.at(-1)!, "base64").toString("utf8")).toBe(text)
  })

  test("a click by target sends the name, never a converted point", () => {
    const built = WindowsComputer.build(
      { kind: "click", button: "left", target: "Back to Inbox" },
      target,
      inspection,
      "helper.ps1",
      "shot.png",
      "normalized-1000",
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.argv).toHaveLength(1)
    expect(built.argv[0]).toEqual(
      expect.arrayContaining(["-TargetBase64", Buffer.from("Back to Inbox", "utf8").toString("base64")]),
    )
    expect(built.argv[0]).not.toContain("-X")
  })

  test("a pointed click is ONE helper call carrying its own point, so no real pointer is moved first", () => {
    const built = WindowsComputer.build(
      { kind: "click", button: "left", point: { x: 12, y: 34 } },
      target,
      inspection,
      "helper.ps1",
      "shot.png",
      "normalized-1000",
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.argv).toHaveLength(1)
    expect(built.argv[0]).toContain("click")
    expect(built.argv[0]).not.toContain("move")
    expect(built.argv[0]).toContain(target.windowHandle)
    expect(built.argv[0]).toEqual(expect.arrayContaining(["-X", "15", "-Y", "27", "-Button", "left"]))
  })

  test("an accessibility click says so; a mouse click never does", () => {
    const accessible = WindowsComputer.build(
      { kind: "click", button: "left", point: { x: 12, y: 34 }, method: "accessibility" },
      target,
      inspection,
      "helper.ps1",
      "shot.png",
      "normalized-1000",
    )
    expect(accessible.ok).toBe(true)
    if (!accessible.ok) return
    expect(accessible.argv[0]).toEqual(expect.arrayContaining(["-Method", "accessibility"]))

    const mouse = WindowsComputer.build(
      { kind: "click", button: "left", point: { x: 12, y: 34 } },
      target,
      inspection,
      "helper.ps1",
      "shot.png",
      "normalized-1000",
    )
    expect(mouse.ok).toBe(true)
    if (!mouse.ok) return
    expect(mouse.argv[0]).not.toContain("-Method")
  })

  test("a pointless click carries no point and lets the helper reuse the window's last one", () => {
    const built = WindowsComputer.build(
      { kind: "click", button: "right" },
      target,
      inspection,
      "helper.ps1",
      "shot.png",
      "normalized-1000",
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.argv).toHaveLength(1)
    expect(built.argv[0]).not.toContain("-X")
  })

  test("a fraction is converted when the caller DECLARES a fractional space", () => {
    const built = WindowsComputer.build(
      { kind: "move", point: { x: 0.15, y: 0.55 } },
      target,
      inspection,
      "helper.ps1",
      "shot.png",
      "normalized-1",
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.argv[0]).toEqual(expect.arrayContaining(["-X", "192", "-Y", "440"]))
  })

  test("maps Holo's measured 0-1000 vision grid to the approved window", () => {
    const built = WindowsComputer.build(
      { kind: "move", point: { x: 540, y: 445 } },
      target,
      inspection,
      "helper.ps1",
      "shot.png",
      "normalized-1000",
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.argv[0]).toEqual(expect.arrayContaining(["-X", "691", "-Y", "356"]))
  })

  test("identity is revalidated before every action", () => {
    expect(WindowsComputer.verifyIdentity(target, inspection)).toEqual({ ok: true })
    expect(WindowsComputer.verifyIdentity(target, { ...inspection, processID: 43 })).toEqual({
      ok: false,
      reason: "process changed to pid 43",
    })
    expect(WindowsComputer.verifyIdentity(target, { ...inspection, executable: "other.exe" })).toEqual({
      ok: false,
      reason: "application changed to other.exe",
    })
    expect(WindowsComputer.verifyIdentity(target, { ...inspection, visible: false })).toEqual({
      ok: false,
      reason: "approved window is no longer visible",
    })
  })

  test("🔴 a background, covered or minimized window is still the approved window", () => {
    for (const state of [
      { foreground: false, covered: true, minimized: false },
      { foreground: false, covered: false, minimized: true },
      { foreground: true, covered: false, minimized: false },
    ])
      expect(WindowsComputer.verifyIdentity(target, { ...inspection, ...state })).toEqual({ ok: true })
  })

  test("an element filter travels as base64 data", () => {
    const built = WindowsComputer.build(
      { kind: "elements", match: 'Inbox" -Operation bind' },
      target,
      inspection,
      "helper.ps1",
      "shot.png",
      "normalized-1000",
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const argv = built.argv[0]!
    expect(argv.at(-2)).toBe("-MatchBase64")
    expect(Buffer.from(argv.at(-1)!, "base64").toString("utf8")).toBe('Inbox" -Operation bind')
  })

  test("all action kinds lower to the native helper", () => {
    const actions: ComputerActions.Action[] = [
      { kind: "screenshot" },
      { kind: "move", point: { x: 1, y: 2 } },
      { kind: "click", button: "right" },
      { kind: "double_click" },
      { kind: "type", text: "hello" },
      { kind: "type_submit", text: "hello" },
      { kind: "key", keys: "ctrl+s" },
      { kind: "copy_text" },
      { kind: "elements" },
      { kind: "assist" },
      { kind: "unassist" },
      { kind: "scroll", direction: "down", amount: 3 },
      { kind: "cursor" },
    ]
    for (const action of actions) {
      const built = WindowsComputer.build(action, target, inspection, "helper.ps1", "shot.png", "normalized-1000")
      expect(built.ok).toBe(true)
      if (!built.ok) continue
      expect(helperSource).toContain(`"${action.kind}" {`)
    }
  })
})

describe("the helper never takes the human's desktop away", () => {
  const STEALS = [
    "BringWindowToTop",
    "SwitchToThisWindow",
    "SetActiveWindow",
    "ShowWindow",
    "EnableWindow",
    "SetWindowPos",
    "SetCursorPos",
    "SendInput",
    "mouse_event",
    "keybd_event",
    "Clipboard",
  ]

  test("🔴 it names no API that raises a window, moves the real pointer, types globally or uses the clipboard", () => {
    expect(STEALS.filter((api) => helperSource.includes(api))).toEqual([])
  })

  test("NEGATIVE CONTROL: the probe would catch each of them", () => {
    for (const api of STEALS)
      expect(`[DllImport("user32.dll")] static extern bool ${api}(IntPtr hwnd);`.includes(api)).toBe(true)
  })

  test("🔴 the one SetForegroundWindow is the hand-back, never a raise", () => {
    expect(helperSource.split("SetForegroundWindow").length - 1).toBe(2)
    expect(helperSource).toContain("static void RestoreForeground(IntPtr user, IntPtr target)")
    expect(helperSource).toContain("if (GetForegroundWindow() != target) return;")
  })

  test("🔴 every input path hands the foreground back after acting, through the one seam", () => {
    expect(helperSource.split("HandBack(user, hwnd)").length - 1).toBeGreaterThanOrEqual(4)
    expect(helperSource.split("RestoreForeground(user, target)").length - 1).toBe(2)
  })

  test("🔴 the helper is pure ASCII, because Windows PowerShell reads a BOM-less script in the ANSI code page", () => {
    const offenders = [...helperSource].filter((character) => character.charCodeAt(0) > 127)
    expect(offenders).toEqual([])
  })

  test("🔴 it never tells a window it is active: Firefox activates itself for real when told", () => {
    expect(helperSource).not.toContain("WM_ACTIVATE")
    expect(helperSource).not.toContain("WM_SETFOCUS")
  })

  test("a helper failure is reported on stderr with a failing exit code, never as empty stdout", () => {
    expect(helperSource).toContain("[Console]::Error.WriteLine($failure.Message)")
    expect(helperSource).toContain("exit 1")
  })

  test("🔴 the helper keeps its runtime state in a stable temp folder, never beside itself", () => {
    expect(helperSource).not.toContain("$PSScriptRoot")
    expect(helperSource).toContain('[IO.Path]::GetTempPath()')
    expect(helperSource).toContain('Join-Path $folder "pointer-$Value.txt"')
  })
})
