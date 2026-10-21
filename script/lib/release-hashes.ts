import { createHash } from "node:crypto"
import { createReadStream } from "node:fs"
import { basename } from "node:path"

export interface Digest {
  readonly name: string
  readonly sha256: string
  readonly bytes: number
}

export async function digestOf(path: string): Promise<Digest> {
  const hash = createHash("sha256")
  let bytes = 0
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(path)
    stream.on("data", (chunk) => {
      bytes += chunk.length
      hash.update(chunk)
    })
    stream.on("error", reject)
    stream.on("end", resolve)
  })
  return { name: basename(path), sha256: hash.digest("hex"), bytes }
}

export function renderManifest(digests: readonly Digest[]): string {
  if (digests.length === 0)
    throw new Error("refusing to write an empty SHA256SUMS — a manifest of nothing verifies vacuously")
  const seen = new Set<string>()
  for (const digest of digests) {
    if (seen.has(digest.name)) throw new Error(`duplicate artifact name in the drop: ${digest.name}`)
    seen.add(digest.name)
  }
  return (
    [...digests]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map((d) => `${d.sha256}  ${d.name}`)
      .join("\n") + "\n"
  )
}

export function parseArgs(argv: readonly string[]): { readonly out?: string; readonly inputs: string[] } {
  const inputs: string[] = []
  let out: string | undefined
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--out") {
      out = argv[++i]
      continue
    }
    inputs.push(argv[i]!)
  }
  return out === undefined ? { inputs } : { out, inputs }
}

export function splitManifestArg(argv: readonly string[]): {
  readonly manifest?: string
  readonly rest: readonly string[]
} {
  const flag = argv.indexOf("--manifest")
  if (flag < 0) return { rest: argv }
  const manifest = argv[flag + 1]
  const rest = argv.filter((_, index) => index !== flag && index !== flag + 1)
  return manifest === undefined ? { rest } : { manifest, rest }
}
