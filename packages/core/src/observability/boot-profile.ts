import { Effect, Layer } from "effect"


export type Mark = {
  readonly name: string
  readonly at: number
  readonly repeat: number
}

export const MAX_MARKS = 1024

const buffer: Mark[] = []
const firstIndex = new Map<string, number>()
let dropped = 0
let consumed = 0

export function enabled(): boolean {
  const value = process.env["NOVACLAW_BOOT_PROFILE"]?.toLowerCase()
  return value === "1" || value === "true"
}

export function mark(name: string): void {
  const index = firstIndex.get(name)
  if (index !== undefined && index >= consumed) {
    const existing = buffer[index]!
    buffer[index] = { name: existing.name, at: existing.at, repeat: existing.repeat + 1 }
    return
  }
  if (buffer.length >= MAX_MARKS) {
    dropped++
    return
  }
  firstIndex.set(name, buffer.length)
  buffer.push({ name, at: performance.now(), repeat: 1 })
}

export function marks(): readonly Mark[] {
  return buffer
}

export function droppedMarks(): number {
  return dropped
}

export function reset(): void {
  buffer.length = 0
  firstIndex.clear()
  dropped = 0
  consumed = 0
}


export const PHASES = {
  serve: [
    "cli:modules-loaded",
    "cli:command-loaded",
    "cli:args-parsed",
    "server:module-loaded",
    "server:listen-start",
    "server:http-bound",
    "server:services-built",
    "server:tcp-address",
    "server:mdns",
    "server:listening",
  ],
  sidecar: [
    "server:module-loaded",
    "server:listen-start",
    "server:http-bound",
    "server:services-built",
    "server:tcp-address",
    "server:mdns",
    "server:listening",
  ],
  location: ["location:boot-start", "location:globals-built", "location:booted"],
} as const

export type Segment = keyof typeof PHASES

export function entryPoint(): Segment {
  return firstIndex.has("cli:modules-loaded") ? "serve" : "sidecar"
}


export type Row =
  | {
      readonly kind: "measured"
      readonly name: string
      readonly at: number
      readonly delta: number
      readonly repeat: number
    }
  | { readonly kind: "missing"; readonly name: string }

export type Timeline = {
  readonly label: string
  readonly origin: number
  readonly total: number
  readonly rows: readonly Row[]
  readonly dropped: number
}

export function timeline(input: {
  readonly label: string
  readonly marks: readonly Mark[]
  readonly expected: readonly string[]
  readonly origin: number
  readonly dropped?: number
}): Timeline {
  const measured = [...input.marks].sort((a, b) => a.at - b.at)
  const seen = new Set(measured.map((entry) => entry.name))
  const rows: Row[] = []
  let previous = input.origin
  for (const entry of measured) {
    rows.push({ kind: "measured", name: entry.name, at: entry.at, delta: entry.at - previous, repeat: entry.repeat })
    previous = entry.at
  }
  for (const name of input.expected) if (!seen.has(name)) rows.push({ kind: "missing", name })
  return {
    label: input.label,
    origin: input.origin,
    total: measured.length === 0 ? 0 : measured[measured.length - 1]!.at - input.origin,
    rows,
    dropped: input.dropped ?? 0,
  }
}

const BAR_WIDTH = 24

export function format(view: Timeline): string {
  const width = Math.max(24, ...view.rows.map((row) => row.name.length))
  const lines = [
    `[boot-profile] ${view.label} — ${view.total.toFixed(1)} ms` +
      (view.origin === 0 ? " since process start" : ` (from ${view.origin.toFixed(1)} ms)`),
  ]
  for (const row of view.rows) {
    if (row.kind === "missing") {
      lines.push(`  ${row.name.padEnd(width)}  ${"not measured".padStart(28)}`)
      continue
    }
    const share = view.total > 0 ? (row.delta / view.total) * 100 : 0
    const bar = "#".repeat(Math.min(BAR_WIDTH, Math.round((share / 100) * BAR_WIDTH)))
    lines.push(
      `  ${row.name.padEnd(width)}  ${row.at.toFixed(1).padStart(9)} ms  ` +
        `+${row.delta.toFixed(1).padStart(8)} ms  ${share.toFixed(1).padStart(5)}%  ${bar}` +
        (row.repeat > 1 ? ` x${row.repeat}` : ""),
    )
  }
  if (view.dropped > 0) lines.push(`  ⚠ ${view.dropped} mark(s) dropped at the ${MAX_MARKS}-mark cap`)
  return lines.join("\n")
}

export function report(
  label: string,
  expected: readonly string[],
  options?: { readonly origin?: "process" | "segment" },
): Timeline {
  const segment = buffer.slice(consumed)
  const previousEnd = consumed === 0 ? 0 : (buffer[consumed - 1]?.at ?? 0)
  const origin =
    options?.origin === "segment" && segment.length > 0
      ? segment.reduce((earliest, entry) => Math.min(earliest, entry.at), Infinity)
      : previousEnd
  const view = timeline({ label, marks: segment, expected, origin, dropped })
  consumed = buffer.length
  if (enabled()) process.stderr.write(format(view) + "\n")
  return view
}


type NodeLike = {
  readonly name: string
  readonly implementation?: unknown
  readonly dependencies: readonly NodeLike[]
}

const nodeCache = new Map<NodeLike, NodeLike>()

export function instrumentNodeTree<N>(root: N): N {
  const cache = nodeCache
  const recur = (node: NodeLike): NodeLike => {
    const cached = cache.get(node)
    if (cached !== undefined) return cached
    const dependencies = node.dependencies.map(recur)
    const rewritten: NodeLike =
      node.implementation === undefined
        ? { ...node, dependencies }
        : {
            ...node,
            dependencies,
            implementation: Layer.tap(node.implementation as Layer.Layer<unknown, unknown, unknown>, () =>
              Effect.sync(() => mark(`node:${node.name}`)),
            ),
          }
    cache.set(node, rewritten)
    return rewritten
  }
  return recur(root as NodeLike) as N
}

export function instrumentReplacement<R>(replacement: R): R {
  const candidate = replacement as { kind?: unknown; dependencies?: unknown } | null | undefined
  if (typeof candidate?.kind !== "string" || !Array.isArray(candidate.dependencies)) return replacement
  return instrumentNodeTree(replacement)
}

export * as BootProfile from "./boot-profile"
