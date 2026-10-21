#!/usr/bin/env bun
import { statSync } from "node:fs"
import { dirname, join } from "node:path"
import { digestOf, parseArgs, renderManifest } from "./lib/release-hashes"

const { out, inputs } = parseArgs(process.argv.slice(2))

if (inputs.length === 0) {
  console.error("usage: bun script/release-hashes.ts [--out <file>] <artifact> [<artifact> ...]")
  process.exit(2)
}

for (const input of inputs) {
  if (!statSync(input, { throwIfNoEntry: false })?.isFile()) {
    console.error(`not a file: ${input}`)
    process.exit(1)
  }
}

const digests = await Promise.all(inputs.map(digestOf))
const manifest = renderManifest(digests)
const target = out ?? join(dirname(inputs[0]!), "SHA256SUMS")
await Bun.write(target, manifest)

const mb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`
for (const d of [...digests].sort((a, b) => (a.name < b.name ? -1 : 1)))
  console.log(`  ${d.sha256.slice(0, 16)}…  ${mb(d.bytes).padStart(10)}  ${d.name}`)
console.log(`\n${digests.length} artifact(s) -> ${target}`)
console.log(`verify with:  sha256sum -c ${target}`)
