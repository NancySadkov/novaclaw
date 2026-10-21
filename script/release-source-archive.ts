#!/usr/bin/env bun

import { spawnSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"
import { resolveSevenZipArchiver } from "./lib/build-tools"
import { auditSourceListing } from "./lib/source-audit"

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

const [tarFile, outFile] = process.argv.slice(2)
if (!tarFile || !outFile) fail("usage: release-source-archive.ts <source.tar> <source.zip|source.7z>")
if (!fs.existsSync(tarFile)) fail(`input tar does not exist: ${tarFile}`)
if (fs.existsSync(outFile)) fail(`output already exists, refusing to overwrite: ${outFile}`)

const repoRoot = path.resolve(import.meta.dir, "..")
const archiver = resolveSevenZipArchiver(repoRoot)
console.log(`archiver: ${archiver.path}`)
for (const item of archiver.considered) console.log(`  ${item.ok ? "ok  " : "no  "} ${item.path} — ${item.why}`)

const result = spawnSync(
  archiver.path,
  ["-a", "-c", "-f", outFile, `@${tarFile}`],
  { encoding: "utf8", windowsHide: true },
)
if (result.status !== 0) {
  fail(`${archiver.path} exited ${result.status ?? "null"}\n${result.stdout ?? ""}${result.stderr ?? ""}`)
}
const size = fs.statSync(outFile, { throwIfNoEntry: false })?.size ?? 0
if (size === 0) fail(`${outFile} is empty after archiving; refusing to publish it`)
console.log(`wrote ${outFile} (${size} bytes)`)

const listed = spawnSync(archiver.path, ["-tf", outFile], { encoding: "utf8", windowsHide: true })
const archivePath: string = outFile
function refuse(message: string): never {
  fs.rmSync(archivePath, { force: true })
  fail(`${message}\n(refused archive deleted: ${archivePath})`)
}
if (listed.status !== 0) {
  refuse(
    `${archiver.path} could not list the archive it just wrote (exit ${listed.status ?? "null"}):\n${listed.stdout ?? ""}${listed.stderr ?? ""}`,
  )
}
const rootName = path.basename(outFile, path.extname(outFile))
const audit = auditSourceListing(listed.stdout ?? "", rootName)
if (!audit.ok) refuse(`the source drop is not releasable:\n${audit.problems.map((p) => `  - ${p}`).join("\n")}`)
console.log(`audited ${audit.entries} entries: obligations present, no node_modules, no .git, no tmp`)

fs.rmSync(tarFile, { force: true })
