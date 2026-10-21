
export type SourceAudit = {
  readonly ok: boolean
  readonly problems: readonly string[]
  readonly entries: number
}

export const REQUIRED_ENTRIES = ["NOTICE", "package.json", "licenses/portable-git-NOTICE.md"] as const

export const FORBIDDEN_MARKERS = ["/node_modules/", "/.git/", "/tmp/"] as const

export function auditSourceListing(listing: string, root: string): SourceAudit {
  const entries = listing
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/\/$/, ""))
    .filter((line) => line.length > 0)

  if (entries.length === 0) {
    return {
      ok: false,
      entries: 0,
      problems: [
        "the archive listing is EMPTY — the archive was never read, so nothing about its contents is verified",
      ],
    }
  }

  const problems: string[] = []
  for (const required of REQUIRED_ENTRIES) {
    if (!entries.includes(`${root}/${required}`)) problems.push(`missing required entry: ${root}/${required}`)
  }
  for (const marker of FORBIDDEN_MARKERS) {
    const hit = entries.find((entry) => entry.includes(marker))
    if (hit !== undefined) problems.push(`forbidden content (${marker}) in a source drop: ${hit}`)
  }
  return { ok: problems.length === 0, problems, entries: entries.length }
}
