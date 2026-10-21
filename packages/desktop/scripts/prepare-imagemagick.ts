#!/usr/bin/env bun

import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { cp, mkdir, readFile, readdir, rename, rm, stat } from "node:fs/promises"
import path from "node:path"
import { resolveSevenZipArchiver } from "../../../script/lib/build-tools"

export const IMAGEMAGICK_VERSION = "7.1.2-29"
export const IMAGEMAGICK_ARCHIVE = `ImageMagick-${IMAGEMAGICK_VERSION}-portable-Q16-x64.7z`
export const IMAGEMAGICK_SHA256 = "4715072c158c46bbdc3e6971817e92ed43fca7c93142cad142ee42c603baaac1"

const packageDir = path.resolve(import.meta.dir, "..")
export const IMAGEMAGICK_SUPPLY_ARCHIVE = path.resolve(packageDir, "..", "..", "supply", IMAGEMAGICK_ARCHIVE)
export function resolveImageMagickArchive(override: string | undefined) {
  return override ? path.resolve(override) : IMAGEMAGICK_SUPPLY_ARCHIVE
}
export const IMAGEMAGICK_RESOURCE = path.join(packageDir, "resources", "third-party", "imagemagick")
const marker = path.join(IMAGEMAGICK_RESOURCE, ".novaclaw-imagemagick.json")

const KEEP_FILE = /\.(xml|icc|txt)$/i
const KEEP_EXE = new Set(["magick.exe"])

const required = ["magick.exe", "configure.xml", "delegates.xml", "policy.xml", "type.xml", "LICENSE.txt"] as const

export async function prepareImageMagick() {
  if (process.platform !== "win32") return
  if (await validResource()) return

  const archive = resolveImageMagickArchive(process.env["NOVACLAW_IMAGEMAGICK_ARCHIVE"])
  await mkdir(path.dirname(archive), { recursive: true })
  await ensureArchive(archive, IMAGEMAGICK_SHA256)

  const stage = path.join(path.dirname(IMAGEMAGICK_RESOURCE), `.imagemagick-stage-${process.pid}`)
  await rm(stage, { recursive: true, force: true })
  await mkdir(stage, { recursive: true })

  const archiver = resolveSevenZipArchiver(path.resolve(packageDir, "..", ".."))
  const extract = Bun.spawn([archiver.path, "-xf", archive, "-C", stage], {
    stdout: "ignore",
    stderr: "pipe",
    windowsHide: true,
  })
  const stderr = await new Response(extract.stderr).text()
  const code = await extract.exited
  if (code !== 0) throw new Error(`${archiver.path} exited ${code} extracting ImageMagick: ${stderr.trim()}`)

  const root = (await stat(path.join(stage, "magick.exe")).catch(() => undefined))?.isFile()
    ? stage
    : await findRoot(stage)
  if (!root) throw new Error(`ImageMagick archive did not contain magick.exe`)

  const build = path.join(stage, ".kept")
  await mkdir(build, { recursive: true })
  let kept = 0
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const name = entry.name
    const wanted = KEEP_EXE.has(name.toLowerCase()) || (KEEP_FILE.test(name) && !name.toLowerCase().endsWith(".exe"))
    if (!wanted) continue
    await cp(path.join(root, name), path.join(build, name))
    kept += 1
  }
  await validateTree(build)
  await Bun.write(
    marker.replace(IMAGEMAGICK_RESOURCE, build),
    JSON.stringify({ version: IMAGEMAGICK_VERSION, archive: IMAGEMAGICK_ARCHIVE, sha256: IMAGEMAGICK_SHA256 }, null, 2),
  )
  await rm(IMAGEMAGICK_RESOURCE, { recursive: true, force: true })
  await mkdir(path.dirname(IMAGEMAGICK_RESOURCE), { recursive: true })
  await rename(build, IMAGEMAGICK_RESOURCE)
  await rm(stage, { recursive: true, force: true })
  console.log(`Prepared embedded ImageMagick ${IMAGEMAGICK_VERSION} (${kept} files) at ${IMAGEMAGICK_RESOURCE}`)
}

async function findRoot(dir: string): Promise<string | undefined> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const candidate = path.join(dir, entry.name)
    if ((await stat(path.join(candidate, "magick.exe")).catch(() => undefined))?.isFile()) return candidate
  }
  return undefined
}

async function validResource() {
  const value = await readFile(marker, "utf8")
    .then(JSON.parse)
    .catch(() => undefined)
  if (value?.version !== IMAGEMAGICK_VERSION || value?.sha256 !== IMAGEMAGICK_SHA256) return false
  return validateTree(IMAGEMAGICK_RESOURCE).then(
    () => true,
    () => false,
  )
}

async function validateTree(root: string) {
  const missing = (
    await Promise.all(
      required.map(async (name) => ({
        name,
        found: (await stat(path.join(root, name)).catch(() => undefined))?.isFile(),
      })),
    )
  ).filter((item) => !item.found)
  if (missing.length)
    throw new Error(`ImageMagick is incomplete; missing ${missing.map((item) => item.name).join(", ")}`)
}

async function ensureArchive(file: string, expected: string) {
  const digest = await sha256(file)
  if (digest === expected) return
  if (digest === undefined)
    throw new Error(
      `ImageMagick archive is not available locally: ${file}. Restore supply with git lfs pull, or set NOVACLAW_IMAGEMAGICK_ARCHIVE to a verified override.`,
    )
  throw new Error(`ImageMagick SHA-256 mismatch: expected ${expected}, got ${digest}`)
}

async function sha256(file: string) {
  if (!(await stat(file).catch(() => undefined))?.isFile()) return
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest("hex")
}

if (import.meta.main) {
  await prepareImageMagick()
}
