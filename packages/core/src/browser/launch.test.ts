import { describe, expect, test } from "bun:test"
import { BrowserLaunch } from "./launch"

describe("finding a browser to drive", () => {
  test("Windows looks where Edge and Chrome install, and not for Firefox", () => {
    const found = BrowserLaunch.candidates("win32")
    expect(found.some((file) => file.toLowerCase().includes("msedge.exe"))).toBe(true)
    expect(found.some((file) => file.toLowerCase().includes("chrome.exe"))).toBe(true)
    expect(found.some((file) => file.toLowerCase().includes("firefox"))).toBe(false)
  })

  test("Linux and macOS each have their own list", () => {
    expect(BrowserLaunch.candidates("linux")).toContain("/usr/bin/chromium")
    expect(BrowserLaunch.candidates("darwin").some((file) => file.includes("Google Chrome.app"))).toBe(true)
  })

  test("the first candidate that exists wins, and none means none", () => {
    const seen: string[] = []
    const chosen = BrowserLaunch.findExecutable(
      (file) => {
        seen.push(file)
        return file.endsWith("chrome.exe")
      },
      "win32",
    )
    expect(chosen?.endsWith("chrome.exe")).toBe(true)
    expect(seen.length).toBe(3)
    expect(BrowserLaunch.findExecutable(() => false, "win32")).toBeUndefined()
  })

  test("the browser is reached only over loopback", () => {
    expect(BrowserLaunch.address(9222)).toBe("http://127.0.0.1:9222")
  })
})
