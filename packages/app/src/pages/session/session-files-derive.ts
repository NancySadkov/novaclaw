import type { SessionChangeDiff, VcsFileDiff } from "@novaclaw/sdk/v2"

export type RenderedDiff = (SessionChangeDiff & { file: string }) | VcsFileDiff

export type DiffKind = "add" | "del" | "mix"

export const diffPaths = (diffs: readonly RenderedDiff[]): string[] =>
  diffs.map((diff) => diff.file).filter((file): file is string => !!file)

export const diffKinds = (diffs: readonly RenderedDiff[]): Map<string, DiffKind> => {
  const merge = (a: DiffKind | undefined, b: DiffKind) => {
    if (!a) return b
    if (a === b) return a
    return "mix" as const
  }
  const normalize = (path: string) => path.replaceAll("\\", "/").replace(/\/+$/, "")

  const out = new Map<string, DiffKind>()
  for (const diff of diffs) {
    if (!diff.file) continue
    const file = normalize(diff.file)
    const kind: DiffKind = diff.status === "added" ? "add" : diff.status === "deleted" ? "del" : "mix"

    out.set(file, kind)
    const parts = file.split("/")
    for (const [index] of parts.slice(0, -1).entries()) {
      const dir = parts.slice(0, index + 1).join("/")
      if (!dir) continue
      out.set(dir, merge(out.get(dir), kind))
    }
  }
  return out
}
