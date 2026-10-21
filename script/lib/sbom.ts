
export type LockEntry = readonly [string, string, unknown, string?]

export interface Component {
  readonly name: string
  readonly version: string
  readonly purl: string
  readonly sha512?: string
}

export function parseIdent(ident: string): { readonly name: string; readonly version: string } | undefined {
  const from = ident.startsWith("@") ? ident.indexOf("/") + 1 : 0
  if (from === 0 && ident.startsWith("@")) return undefined
  const at = ident.indexOf("@", from)
  if (at <= 0) return undefined
  const name = ident.slice(0, at)
  const version = ident.slice(at + 1)
  if (name.length === 0 || version.length === 0) return undefined
  return { name, version }
}

const GIT_SPEC = /^(?:github:([^/]+)\/([^#]+)|git\+[^#]+)(?:#(.*))?$/

export function purlOf(name: string, version: string): string {
  const git = GIT_SPEC.exec(version)
  if (git) {
    const [, owner, repo, ref] = git
    if (owner && repo) return `pkg:github/${owner}/${repo.replace(/\.git$/, "")}${ref ? `@${ref}` : ""}`
    return `pkg:generic/${encodeURIComponent(name)}@${encodeURIComponent(version)}`
  }
  return `pkg:npm/${name.replace("/", "%2F")}@${encodeURIComponent(version)}`
}

export function componentsFrom(packages: Readonly<Record<string, LockEntry>>): Component[] {
  const out: Component[] = []
  for (const entry of Object.values(packages)) {
    const parsed = parseIdent(entry[0])
    if (!parsed) continue
    if (entry[0].includes("@workspace:")) continue
    const sha512 = entry[3]?.startsWith("sha512-") ? entry[3].slice("sha512-".length) : undefined
    out.push({ ...parsed, purl: purlOf(parsed.name, parsed.version), ...(sha512 ? { sha512 } : {}) })
  }
  return out.sort((a, b) => (a.purl < b.purl ? -1 : a.purl > b.purl ? 1 : 0))
}

export interface SbomInput {
  readonly version: string
  readonly components: readonly Component[]
  readonly timestamp: string
}

export function emitSbom(input: SbomInput): string {
  if (input.components.length === 0)
    throw new Error("refusing to emit an SBOM with no components — an empty inventory asserts nothing")
  return (
    JSON.stringify(
      {
        bomFormat: "CycloneDX",
        specVersion: "1.5",
        version: 1,
        metadata: {
          timestamp: input.timestamp,
          component: { type: "application", name: "novaclaw", version: input.version },
          properties: [
            {
              name: "novaclaw:scope",
              value:
                "npm dependency tree from bun.lock ONLY. Electron, w64devkit (bundled on Windows), " +
                "and runtime-downloaded binaries such as ripgrep and the backend pack are NOT " +
                "described here — see NOTICE and licenses/.",
            },
          ],
        },
        components: input.components.map((c) => ({
          type: "library",
          name: c.name,
          version: c.version,
          purl: c.purl,
          ...(c.sha512 ? { hashes: [{ alg: "SHA-512", content: c.sha512 }] } : {}),
        })),
      },
      null,
      2,
    ) + "\n"
  )
}

export function parseLock<T>(text: string): T {
  let out = ""
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!
    if (inString) {
      out += ch
      if (ch === "\\") {
        out += text[++i] ?? ""
      } else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
      continue
    }
    if (ch === ",") {
      let j = i + 1
      while (j < text.length && /\s/.test(text[j]!)) j++
      if (text[j] === "}" || text[j] === "]") continue
    }
    out += ch
  }
  return JSON.parse(out) as T
}
