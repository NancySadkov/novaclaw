import { describe, expect, test } from "bun:test"
import path from "path"
import { dedupePlaces, driveRoots, parseGtkBookmarks, parseXdgUserDirs, rootsFromDriveMask } from "@/server/os-places"


describe("parseXdgUserDirs", () => {
  test("resolves $HOME entries and skips the disabled ($HOME-only) convention", () => {
    const text = [
      "# comment",
      'XDG_DESKTOP_DIR="$HOME/Desktop"',
      'XDG_DOWNLOAD_DIR="$HOME/dl"',
      'XDG_MUSIC_DIR="$HOME"',
      "not a dir line",
    ].join("\n")
    expect(parseXdgUserDirs(text, "/home/nancy")).toEqual([
      { name: "Desktop", path: "/home/nancy/Desktop" },
      { name: "Download", path: "/home/nancy/dl" },
    ])
  })
})

describe("parseGtkBookmarks", () => {
  test("parses file URIs with optional labels and percent-encoding", () => {
    const text = [
      "file:///home/nancy/projects",
      "file:///home/nancy/my%20docs Work Docs",
      "sftp://remote/ignored",
      "",
    ].join("\n")
    expect(parseGtkBookmarks(text)).toEqual([
      { name: "projects", path: "/home/nancy/projects" },
      { name: "Work Docs", path: "/home/nancy/my docs" },
    ])
  })
})

describe("dedupePlaces", () => {
  test("keeps first occurrence, case-insensitive on win32", () => {
    const places = [
      { name: "Documents", path: "C:\\Users\\n\\Documents" },
      { name: "docs", path: "c:\\users\\n\\documents" },
      { name: "Downloads", path: "C:\\Users\\n\\Downloads" },
    ]
    expect(dedupePlaces(places, "win32").map((p) => p.name)).toEqual(["Documents", "Downloads"])
    expect(dedupePlaces(places, "linux")).toHaveLength(3)
  })
})

describe("rootsFromDriveMask", () => {
  test("maps GetLogicalDrives bits to drive roots, A at bit 0 through Z at bit 25", () => {
    expect(rootsFromDriveMask(0)).toEqual([])
    expect(rootsFromDriveMask((1 << 2) | (1 << 25))).toEqual(["C:\\", "Z:\\"])
    expect(rootsFromDriveMask(0x3ffffff)).toHaveLength(26)
    expect(rootsFromDriveMask(0xffffffff)).toHaveLength(26)
  })
})

describe("driveRoots", () => {
  test("is a single root on POSIX", () => {
    expect(driveRoots("/home/nancy", "linux")).toEqual(["/"])
  })

  test.skipIf(process.platform !== "win32")("lists the drive of home without touching any volume", () => {
    const started = performance.now()
    const roots = driveRoots(process.cwd())
    expect(performance.now() - started).toBeLessThan(250)
    expect(roots).toContain(path.win32.parse(process.cwd()).root.toUpperCase())
  })
})
