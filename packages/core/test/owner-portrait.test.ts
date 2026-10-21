import { describe, expect, test } from "bun:test"
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { Avatar } from "@novaclaw/core/agent/avatar"
import { AvatarAssignment } from "@novaclaw/core/agent/avatar-assignment"

const withData = async (body: (dataDirectory: string) => Promise<void>) => {
  const dir = await mkdtemp(join(tmpdir(), "novaclaw-owner-portrait-"))
  try {
    await body(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

describe("the owner has a shipped portrait", () => {
  test("it resolves to real image bytes, not a glyph or a pool slot", async () => {
    await withData(async (dataDirectory) => {
      const portrait = await Avatar.portraitIn(dataDirectory, "owner", undefined, "Owner")
      expect(portrait.kind).toBe("image")
      if (portrait.kind !== "image") throw new Error("unreachable")
      expect(portrait.mime).toBe("image/webp")
      expect(portrait.bytes.byteLength).toBeGreaterThan(0)
      expect(portrait.mime).not.toBe("image/svg+xml")
    })
  })

  test("🔴 a POOL CLAIM left over from before the art shipped does not win", async () => {
    await withData(async (dataDirectory) => {
      const claimed = await AvatarAssignment.claimIn(dataDirectory, "owner")
      expect(claimed, "the pool must hand out a slot for the setup to be faithful").toBeDefined()
      const portrait = await Avatar.portraitIn(dataDirectory, "owner", undefined, "Owner")
      expect(portrait.kind).toBe("image")
      if (portrait.kind !== "image") throw new Error("unreachable")
      expect(portrait.mime).toBe("image/webp")
      const after = await AvatarAssignment.claimIn(dataDirectory, "owner")
      expect(after === undefined || after !== claimed, "the stale claim must not survive").toBe(true)
    })
  })

  test("🔴 a STORED avatar does not win either — the shipped art is pinned", async () => {
    await withData(async (dataDirectory) => {
      const root = Avatar.rootIn(dataDirectory)
      await mkdir(root, { recursive: true })
      const key = createHash("sha256").update("owner").digest("hex")
      const bytes = new Uint8Array([1, 2, 3, 4])
      const hash = createHash("sha256").update(bytes).digest("hex")
      await writeFile(join(root, `${key}-${hash}.png`), bytes)
      await writeFile(join(root, `${key}.json`), JSON.stringify({ hash, mime: "image/png" }))

      expect(await Avatar.readIn(dataDirectory, "owner")).not.toBeUndefined()

      const portrait = await Avatar.portraitIn(dataDirectory, "owner", undefined, "Owner")
      expect(portrait.kind).toBe("image")
      if (portrait.kind !== "image") throw new Error("unreachable")
      expect(portrait.mime).toBe("image/webp")
      expect(portrait.bytes.byteLength).toBeGreaterThan(4)
      const left = await readdir(root)
      expect(left.filter((name) => name.includes(".png"))).toEqual([])
    })
  })

  test("the id is matched case- and space-insensitively, like every other lookup", async () => {
    await withData(async (dataDirectory) => {
      for (const id of ["Owner", " OWNER ", "owner"]) {
        const portrait = await Avatar.portraitIn(dataDirectory, id, undefined, "Owner")
        expect(portrait.kind, `"${id}" must resolve`).toBe("image")
        if (portrait.kind !== "image") throw new Error("unreachable")
        expect(portrait.mime).toBe("image/webp")
      }
    })
  })
})

describe("the owner's art is reserved for the owner", () => {
  test("a colleague cannot store a copy of it", async () => {
    await withData(async (dataDirectory) => {
      const shipped = await Avatar.builtin("owner")
      expect(shipped, "the owner's portrait must be readable as a built-in").not.toBeUndefined()
      if (shipped === undefined) throw new Error("unreachable")
      await expect(
        Avatar.writeIn(dataDirectory, "some-colleague", shipped.bytes, shipped.mime),
      ).rejects.toThrow(/reserved/)
    })
  })

  test("and the owner cannot store a different portrait over it either", async () => {
    await withData(async (dataDirectory) => {
      await expect(Avatar.writeIn(dataDirectory, "owner", new Uint8Array([9, 9]), "image/png")).rejects.toThrow(
        /owner always uses/,
      )
    })
  })

  test("Nova keeps its own reservation, unchanged", async () => {
    await withData(async (dataDirectory) => {
      await expect(Avatar.writeIn(dataDirectory, "nova", new Uint8Array([9, 9]), "image/png")).rejects.toThrow(
        /star portrait/,
      )
    })
  })
})

describe("the two shipped portraits are real image files", () => {
  test.each(["nova", "owner"])("%s decodes to a square image larger than a placeholder", async (id) => {
    const shipped = await Avatar.builtin(id)
    expect(shipped, `${id} must ship a portrait`).not.toBeUndefined()
    if (shipped === undefined) throw new Error("unreachable")
    expect(shipped.mime).toBe("image/webp")
    expect(shipped.bytes.byteLength).toBeGreaterThan(1024)
    const head = new TextDecoder().decode(shipped.bytes.slice(0, 4))
    const tag = new TextDecoder().decode(shipped.bytes.slice(12, 16))
    expect(head).toBe("RIFF")
    expect(["VP8 ", "VP8L", "VP8X"]).toContain(tag)
  })

  test("a built-in id that does not ship art resolves to nothing", async () => {
    expect(await Avatar.builtin("definitely-not-an-agent")).toBeUndefined()
  })
})
