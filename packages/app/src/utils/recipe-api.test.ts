import { afterEach, describe, expect, test } from "bun:test"
import fs from "node:fs"
import path from "node:path"
import type { ServerConnection } from "@/context/server"
import { InstanceFetchError } from "@/utils/instance-fetch"
import { importRecipeArchive, listDeployedRecipes, RecipeArchiveError, recipeArchive } from "@/utils/recipe-api"


const server: ServerConnection.HttpBase = { url: "http://instance.test:4096", password: "hunter2" }

const ZIP = Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 0x14, 0x00)

const original = globalThis.fetch
afterEach(() => {
  globalThis.fetch = original
})

const answering = (response: Response) => {
  globalThis.fetch = (() => Promise.resolve(response)) as unknown as typeof globalThis.fetch
}

describe("deployed recipe list", () => {
  test("accepts an empty list", async () => {
    answering(new Response("[]", { status: 200, headers: { "content-type": "application/json" } }))
    expect(await listDeployedRecipes(server)).toEqual([])
  })

  test("refuses an object where a list is required", async () => {
    answering(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }))
    await expect(listDeployedRecipes(server)).rejects.toThrow("invalid list")
  })
})

describe("downloading a recipe archive — an archive, or nothing at all", () => {
  test("a real body still produces the bytes, verbatim", async () => {
    answering(new Response(ZIP, { status: 200, headers: { "content-type": "application/zip" } }))
    expect(await recipeArchive(server, "hello-c")).toEqual(ZIP)
  })

  test("🔴 a 200 with NO BODY is a named failure and produces no bytes", async () => {
    answering(new Response(null, { status: 200, headers: { "content-type": "application/zip" } }))
    const error = await recipeArchive(server, "hello-c").then(
      () => undefined,
      (thrown: unknown) => thrown,
    )
    expect(error).toBeInstanceOf(RecipeArchiveError)
    expect((error as RecipeArchiveError).fault).toBe("empty")
    expect((error as RecipeArchiveError).slug).toBe("hello-c")
    expect((error as RecipeArchiveError).message).toMatch(/nothing was saved/i)
  })

  test("a 200 whose body reads ZERO BYTES is the same failure", async () => {
    answering(new Response("", { status: 200, headers: { "content-type": "application/zip" } }))
    await expect(recipeArchive(server, "hello-c")).rejects.toBeInstanceOf(RecipeArchiveError)
  })

  test("🔴 a 200 carrying something that is NOT a ZIP never reaches the disk either", async () => {
    answering(
      new Response("<!doctype html><title>Sign in</title>", { status: 200, headers: { "content-type": "text/html" } }),
    )
    const error = await recipeArchive(server, "hello-c").then(
      () => undefined,
      (thrown: unknown) => thrown,
    )
    expect(error).toBeInstanceOf(RecipeArchiveError)
    expect((error as RecipeArchiveError).fault).toBe("not-a-zip")
  })

  test("a non-2xx is the seam's own fault, not a silent empty file", async () => {
    answering(new Response("no such recipe", { status: 404 }))
    await expect(recipeArchive(server, "gone")).rejects.toBeInstanceOf(InstanceFetchError)
  })

  test("negative control — the pre-fix reader would have passed every assertion above", async () => {
    const preFix = async (response: Response): Promise<Uint8Array<ArrayBuffer>> => {
      const reader = response.body?.getReader()
      if (!reader) return new Uint8Array()
      const chunks: Uint8Array[] = []
      let total = 0
      for (;;) {
        const next = await reader.read()
        if (next.done) break
        total += next.value.byteLength
        chunks.push(next.value)
      }
      const out = new Uint8Array(new ArrayBuffer(total))
      let at = 0
      for (const chunk of chunks) {
        out.set(chunk, at)
        at += chunk.byteLength
      }
      return out
    }
    const bodyless = await preFix(new Response(null, { status: 200 }))
    expect(bodyless.byteLength).toBe(0)
    expect(new Blob([bodyless], { type: "application/zip" }).size).toBe(0)
  })
})

describe("uploading one — the same refusal, facing the other way", () => {
  test("an empty file is refused here rather than posted for the server to refuse", async () => {
    globalThis.fetch = (() => {
      throw new Error("importRecipeArchive must not reach the network with an empty file")
    }) as unknown as typeof globalThis.fetch
    await expect(importRecipeArchive(server, new Uint8Array())).rejects.toBeInstanceOf(RecipeArchiveError)
  })

  test("a file that is not a ZIP is refused, and a real one is sent", async () => {
    globalThis.fetch = (() => {
      throw new Error("importRecipeArchive must not reach the network with a non-ZIP file")
    }) as unknown as typeof globalThis.fetch
    await expect(importRecipeArchive(server, Uint8Array.of(0x7b, 0x22, 0x61))).rejects.toBeInstanceOf(
      RecipeArchiveError,
    )
    answering(new Response(JSON.stringify({ slug: "arrived" }), { status: 200 }))
    expect((await importRecipeArchive(server, ZIP)).slug).toBe("arrived")
  })
})

const ROOT = path.resolve(import.meta.dir, "..")

function code(file: string): string {
  return fs
    .readFileSync(path.join(ROOT, file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1")
}

function callSites(): string[] {
  const out: string[] = []
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.tsx?$/.test(entry.name) && !entry.name.includes(".test.")) {
        const relative = path.relative(ROOT, full).split(path.sep).join("/")
        if (relative === "utils/instance-fetch.ts") continue
        if (code(relative).includes("instanceFetchResponse(")) out.push(relative)
      }
    }
  }
  walk(ROOT)
  return out.sort()
}

const CUSTOM_READERS: Record<string, string> = {
  "apps/agent-portrait.ts":
    "Reads an authenticated image Blob. An empty or non-image body THROWS before an object URL is made.",
  "apps/persisted.ts":
    "DELETE answers `true` from `res.ok` and reads no body at all — a 204 (or a proxy's 200) is the " +
    "success, and nothing is written anywhere.",
  "utils/diagnostic-export.ts":
    "Bounded text read for Export logs. An absent body THROWS; the one caller degrades to " +
    "\"exporting desktop records only\", so no file claims an instance section it never received.",
  "utils/emotion-faces.ts":
    "Reads an agent's emotion set as a zip Blob to save: an empty one is saved as an empty file the user sees. " +
    "Reads an agent's avatar and its emotion pictures as image Blobs for object URLs. An empty avatar " +
    "fails to decode and THROWS, so no emotion set is drawn from nothing; an empty emotion picture is " +
    "an image that does not load, and the capsule shows the emotion as a word.",
  "utils/recipe-api.ts": "Refuses an empty or non-ZIP body outright — the tests above.",
  "components/settings-v2/dialog-pipeline.tsx":
    "Saves an adapter's tar archive from the GPU box. An empty body THROWS, so no empty file is saved and reported as saved; " +
    "the caller shows the download as failed.",
  "utils/novagarb-api.ts":
    "Reads the speech for a chat reply as a WAV Blob. An empty body THROWS (`readSpeech`), so nothing " +
    "silent is ever played as if it were the reply.",
}

describe("no second reader may quietly decide that no body means empty", () => {
  test("every instanceFetchResponse caller is pinned with its no-body answer", () => {
    const found = callSites()
    expect(found.length).toBeGreaterThanOrEqual(3)
    expect(found).toContain("utils/recipe-api.ts")
    expect(
      { unpinned: found.filter((file) => CUSTOM_READERS[file] === undefined) },
      [
        "A file passes its own reader to `instanceFetchResponse`, so it does NOT inherit the seam's",
        "empty-body guard and decides for itself what an absent body means.",
        "Say what it does when the body is missing, and add it here — or make it throw.",
      ].join("\n"),
    ).toEqual({ unpinned: [] })
    expect(
      { stale: Object.keys(CUSTOM_READERS).filter((file) => !found.includes(file)) },
      "A pinned file no longer calls `instanceFetchResponse`. Delete its line.",
    ).toEqual({ stale: [] })
  })

  test("the reader actually bites (negative control)", () => {
    expect(code("utils/recipe-api.ts")).not.toContain("This file's old")
    expect(code("apps/persisted.ts").match(/instanceFetchResponse\(/g)).toHaveLength(1)
    expect(callSites()).not.toContain("utils/instance-fetch.ts")
  })
})
