import { afterEach, describe, expect, test } from "bun:test"
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { stripComments } from "@/utils/strip-comments"
import { JSON_FILE, PLAIN_TEXT, saveFile } from "./save-file"

const nativeCreateObjectURL = URL.createObjectURL
const nativeRevokeObjectURL = URL.revokeObjectURL
const nativeAnchorClick = HTMLAnchorElement.prototype.click

afterEach(() => {
  URL.createObjectURL = nativeCreateObjectURL
  URL.revokeObjectURL = nativeRevokeObjectURL
  HTMLAnchorElement.prototype.click = nativeAnchorClick
  document.body.innerHTML = ""
})

const capture = () => {
  const seen: { blob?: Blob; clicked?: { href: string; download: string; attached: boolean } } = {}
  URL.createObjectURL = (value) => {
    seen.blob = value as Blob
    return "blob:save-file"
  }
  URL.revokeObjectURL = () => {}
  HTMLAnchorElement.prototype.click = function () {
    seen.clicked = { href: this.href, download: this.download, attached: this.isConnected }
  }
  return seen
}

describe("saveFile", () => {
  test("saves text under the requested filename and type, and leaves no anchor behind", async () => {
    const seen = capture()
    saveFile("nova-transcript.txt", "raw session log", PLAIN_TEXT)
    expect(seen.clicked).toEqual({ href: "blob:save-file", download: "nova-transcript.txt", attached: true })
    expect(seen.blob?.type).toBe(PLAIN_TEXT)
    expect(await seen.blob?.text()).toBe("raw session log")
    expect(document.querySelector("a")).toBeNull()
  })

  test("saves bytes", async () => {
    const seen = capture()
    saveFile("photo.bin", new Uint8Array([1, 2, 3]))
    expect(seen.clicked?.download).toBe("photo.bin")
    expect([...new Uint8Array(await seen.blob!.arrayBuffer())]).toEqual([1, 2, 3])
  })

  test("hands a ready blob over as it is, keeping its own type", () => {
    const seen = capture()
    const zip = new Blob(["PK"], { type: "application/zip" })
    saveFile("faces.zip", zip, JSON_FILE)
    expect(seen.blob).toBe(zip)
    expect(seen.blob?.type).toBe("application/zip")
  })
})

describe("in-memory downloads go through saveFile", () => {
  const ROOT = resolve(import.meta.dir, "..")
  const HOST_URL_DOWNLOAD = "apps/agent-file-link.ts"
  const sources = (): { name: string; text: string }[] => {
    const out: { name: string; text: string }[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry)
        if (statSync(full).isDirectory()) walk(full)
        else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry))
          out.push({ name: relative(ROOT, full).split("\\").join("/"), text: stripComments(readFileSync(full, "utf8")) })
      }
    }
    walk(ROOT)
    return out
  }

  test("only the helper and the host-URL save set an anchor's download name", () => {
    const found = sources()
      .filter((source) => /\.download\s*=(?!=)/.test(source.text))
      .map((source) => source.name)
      .sort()
    expect(found).toEqual([HOST_URL_DOWNLOAD, "utils/save-file.ts"])
  })

  test("the host-URL save never downloads an object URL", () => {
    const host = sources().find((source) => source.name === HOST_URL_DOWNLOAD)!
    const save = host.text.slice(host.text.indexOf("const save = "))
    expect(save.slice(0, save.indexOf("\n}\n"))).not.toContain("createObjectURL")
  })
})
