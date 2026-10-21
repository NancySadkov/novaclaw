export * as JhStaleness from "./staleness"


import { Hash } from "../util/hash"
import type { JhController } from "./controller"

export interface FileSnap {
  readonly name: string
  readonly hash: string
}

export interface StaleProduct {
  readonly file: string
  readonly rebuild: string
}

export interface Tracker {
  readonly snapshot: () => JhController.Products
  readonly snap: (files: ReadonlyArray<{ readonly name: string; readonly content: string }>) => ReadonlyArray<FileSnap>
  readonly recordAction: (input: {
    readonly tool: string
    readonly ok: boolean
    readonly command?: string
    readonly before: ReadonlyArray<FileSnap>
    readonly after: ReadonlyArray<FileSnap>
  }) => void
  readonly staleProducts: (command: string, current: ReadonlyArray<FileSnap>) => ReadonlyArray<StaleProduct>
  readonly allStale: (current: ReadonlyArray<FileSnap>) => ReadonlyArray<StaleProduct>
  readonly staleChainFor: (command: string, current: ReadonlyArray<FileSnap>) => ReadonlyArray<StaleProduct>
  readonly checkDigest: (check: unknown, current: ReadonlyArray<FileSnap>) => string
  readonly sourceDigestNow: (current: ReadonlyArray<FileSnap>) => string
  readonly referencesProduct: (command: string) => boolean
  readonly productPresent: (command: string, current: ReadonlyArray<FileSnap>) => boolean
  readonly deepestSource: (command: string, current: ReadonlyArray<FileSnap>) => string | undefined
  readonly objectCompileFor: (file: string) => string | undefined
}

const PRODUCT_EXT = new Set(["exe", "o", "out", "obj", "dll", "so", "a", "lib", "dylib", "class"])
const extOf = (name: string): string => {
  const dot = name.lastIndexOf(".")
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase()
}
const isProductExt = (name: string): boolean => PRODUCT_EXT.has(extOf(name))

const baseName = (name: string): string => {
  const parts = name.replace(/^\.[/\\]/, "").split(/[/\\]/)
  return (parts[parts.length - 1] ?? name).toLowerCase()
}

const refsOfCommand = (command: string): Set<string> =>
  new Set(
    command
      .split(/[\s"'=]+/)
      .filter(Boolean)
      .map(baseName),
  )

export const compileSegment = (command: string, baseFile: string): string | undefined => {
  const base = baseName(baseFile)
  const env: string[] = []
  for (const raw of command.split("&&")) {
    const seg = raw.trim()
    if (seg === "") continue
    if (/^set\s+\w+=/i.test(seg) || /^export\s+\w+/.test(seg)) {
      env.push(seg)
      continue
    }
    if (/(^|\s)-c(\s|$)/.test(seg) && refsOfCommand(seg).has(base)) return [...env, seg].join(" && ")
  }
  return undefined
}

export function tracker(saved?: JhController.Products): Tracker {
  const products = new Map<string, { command: string; sourceDigest: string }>(
    saved?.products.map(([name, value]) => [name, { ...value }]),
  )
  const sources = new Set<string>(saved?.sources)

  const snap: Tracker["snap"] = (files) =>
    files
      .map((f) => ({ name: f.name, hash: Hash.sha256(`${f.name}|${f.content}`) }))
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  const sourceDigest = (files: ReadonlyArray<FileSnap>): string =>
    Hash.sha256(
      files
        .filter((f) => !products.has(f.name))
        .map((f) => `${f.name}:${f.hash}`)
        .sort()
        .join("\n"),
    )

  const recordAction: Tracker["recordAction"] = ({ tool, command, before, after }) => {
    const beforeHash = new Map(before.map((f) => [f.name, f.hash]))
    const changed = after.filter((f) => beforeHash.get(f.name) !== f.hash)
    const changedNames = new Set(changed.map((f) => f.name))
    if (tool !== "run") {
      for (const f of changed) {
        sources.add(f.name)
        products.delete(f.name)
      }
    } else if (typeof command === "string" && command.trim() !== "") {
      const src = sourceDigest(before)
      for (const f of changed) if (!sources.has(f.name)) products.set(f.name, { command, sourceDigest: src })
    }
    const orphans = before.filter(
      (f) => isProductExt(f.name) && !products.has(f.name) && !sources.has(f.name) && !changedNames.has(f.name),
    )
    if (orphans.length > 0) {
      for (const f of orphans) products.set(f.name, { command: "", sourceDigest: "" })
      const src = sourceDigest(before)
      for (const f of orphans) products.set(f.name, { command: "", sourceDigest: src })
    }
  }

  const staleProducts: Tracker["staleProducts"] = (command, current) => {
    const tokens = new Set(
      command
        .split(/[\s"'=]+/)
        .filter(Boolean)
        .map(baseName),
    )
    const curDigest = sourceDigest(current)
    const out: StaleProduct[] = []
    for (const [file, rec] of products) {
      if (tokens.has(baseName(file)) && rec.sourceDigest !== curDigest) out.push({ file, rebuild: rec.command })
    }
    return out
  }

  const allStale: Tracker["allStale"] = (current) => {
    const curDigest = sourceDigest(current)
    const out: StaleProduct[] = []
    for (const [file, rec] of products) if (rec.sourceDigest !== curDigest) out.push({ file, rebuild: rec.command })
    return out
  }

  const refsOf = (command: string): Set<string> =>
    new Set(
      command
        .split(/[\s"'=]+/)
        .filter(Boolean)
        .map(baseName),
    )

  const staleChainFor: Tracker["staleChainFor"] = (command, current) => {
    const curDigest = sourceDigest(current)
    const isStale = (rec: { sourceDigest: string }): boolean => rec.sourceDigest !== curDigest
    const want = new Set<string>()
    let frontier = refsOf(command)
    for (let hops = 0; hops < 32 && frontier.size > 0; hops++) {
      const next = new Set<string>()
      for (const [file, rec] of products) {
        if (want.has(file) || !frontier.has(baseName(file)) || !isStale(rec)) continue
        want.add(file)
        for (const t of refsOf(rec.command)) next.add(t)
      }
      frontier = next
    }
    const out: StaleProduct[] = []
    for (const [file, rec] of products) if (want.has(file) && isStale(rec)) out.push({ file, rebuild: rec.command })
    return out
  }

  const checkDigest: Tracker["checkDigest"] = (check, current) =>
    Hash.sha256(
      `${JSON.stringify(check ?? null)}|${current
        .map((f) => `${f.name}:${f.hash}`)
        .slice()
        .sort()
        .join("\n")}`,
    )

  const sourceDigestNow: Tracker["sourceDigestNow"] = (current) => sourceDigest(current)

  const referencesProduct: Tracker["referencesProduct"] = (command) => {
    const refs = refsOf(command)
    for (const file of products.keys()) if (refs.has(baseName(file))) return true
    return false
  }

  const productPresent: Tracker["productPresent"] = (command, current) => {
    const refs = refsOf(command)
    const present = new Set(current.map((f) => baseName(f.name)))
    for (const file of products.keys()) if (refs.has(baseName(file)) && present.has(baseName(file))) return true
    return false
  }

  const deepestSource: Tracker["deepestSource"] = (command, current) => {
    const nameByBase = new Map(current.map((f) => [baseName(f.name), f.name]))
    const isSourceBase = (b: string): boolean => nameByBase.has(b) && !isProductExt(b)
    const chainSources = new Set<string>()
    for (const r of refsOf(command)) if (isSourceBase(r)) chainSources.add(r)
    const seen = new Set<string>()
    let frontier = refsOf(command)
    for (let hops = 0; hops < 32 && frontier.size > 0; hops++) {
      const next = new Set<string>()
      for (const [file, rec] of products) {
        if (seen.has(file) || !frontier.has(baseName(file))) continue
        seen.add(file)
        for (const r of refsOf(rec.command)) {
          if (isSourceBase(r)) chainSources.add(r)
          else next.add(r)
        }
      }
      frontier = next
    }
    if (chainSources.size === 0) return undefined
    let best: string | undefined
    let bestScore = -1
    for (const src of chainSources) {
      let score = 0
      for (const [, rec] of products) if (refsOf(rec.command).has(src)) score++
      if (score > bestScore) {
        bestScore = score
        best = src
      }
    }
    return best !== undefined ? (nameByBase.get(best) ?? best) : undefined
  }

  const objectCompileFor: Tracker["objectCompileFor"] = (file) => {
    for (const [, rec] of products) {
      if (rec.command === "") continue
      const seg = compileSegment(rec.command, file)
      if (seg !== undefined) return seg
    }
    return undefined
  }

  return {
    snapshot: () => ({ products: [...products].map(([name, value]) => [name, { ...value }]), sources: [...sources] }),
    snap,
    recordAction,
    staleProducts,
    allStale,
    staleChainFor,
    checkDigest,
    sourceDigestNow,
    referencesProduct,
    productPresent,
    deepestSource,
    objectCompileFor,
  }
}
