#!/usr/bin/env bun
import path from "path"

const root = path.resolve(import.meta.dir, "..")
const rootPkgPath = path.join(root, "package.json")

const version = (await Bun.file(rootPkgPath).json()).version
if (typeof version !== "string" || version.length === 0)
  throw new Error(`the root package.json has no "version" — it is the single source of truth`)

const write = async (file: string, next: string) => {
  const before = await Bun.file(file)
    .text()
    .catch(() => "")
  const crlf = before.includes("\r\n")
  const body = crlf ? next.replaceAll("\n", "\r\n") : next
  if (body === before) return false
  await Bun.write(file, body)
  return true
}

const generated = `// GENERATED — do not edit. Run \`bun run version:sync\` from the repo root after changing the
// canonical version in the root package.json. \`version-single-source.test.ts\` fails if this drifts.
export const VERSION = "${version}"
`

const genPath = path.join(root, "packages", "core", "src", "installation", "version.gen.ts")
const genChanged = await write(genPath, generated)

const desktopPath = path.join(root, "packages", "desktop", "package.json")
const desktopBefore = await Bun.file(desktopPath).text()
const versionField = /("version"\s*:\s*)"[^"]*"/
if (!versionField.test(desktopBefore))
  throw new Error(`${desktopPath} has no "version" field — electron-builder requires one`)
const desktopChanged = await write(
  desktopPath,
  desktopBefore.replaceAll("\r\n", "\n").replace(versionField, `$1"${version}"`),
)

console.log(`version ${version}`)
console.log(`  ${genChanged ? "updated" : "unchanged"}  packages/core/src/installation/version.gen.ts`)
console.log(`  ${desktopChanged ? "updated" : "unchanged"}  packages/desktop/package.json`)
