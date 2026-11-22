import { describe, expect, test } from "bun:test"
import { rendererPermissionAllowed } from "./renderer-permissions"

describe("what the app's own window may ask the system for", () => {
  test("the clipboard and notifications, as before", () => {
    expect(rendererPermissionAllowed("clipboard-sanitized-write")).toBe(true)
    expect(rendererPermissionAllowed("notifications")).toBe(true)
  })

  test("the microphone, for speaking a chat message", () => {
    expect(rendererPermissionAllowed("media", { mediaTypes: ["audio"] })).toBe(true)
    expect(rendererPermissionAllowed("media", { mediaType: "audio" })).toBe(true)
  })

  test("never the camera, the screen, or anything else", () => {
    expect(rendererPermissionAllowed("media", { mediaTypes: ["video"] })).toBe(false)
    expect(rendererPermissionAllowed("media", { mediaTypes: ["audio", "video"] })).toBe(false)
    expect(rendererPermissionAllowed("media", { mediaTypes: [] })).toBe(false)
    expect(rendererPermissionAllowed("media", { mediaType: "video" })).toBe(false)
    expect(rendererPermissionAllowed("media")).toBe(false)
    for (const other of ["geolocation", "display-capture", "midi", "hid", "serial", "openExternal", "fullscreen"])
      expect(rendererPermissionAllowed(other, { mediaTypes: ["audio"] })).toBe(false)
  })
})
