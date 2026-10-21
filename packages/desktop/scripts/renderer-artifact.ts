import { readFileSync } from "node:fs"
import path from "node:path"

export function i18nKeys(source: string): string[] {
  const keys = new Set<string>()
  for (const match of source.matchAll(/^\s*["']([^"']+)["']\s*:/gm)) keys.add(match[1]!)
  return [...keys].sort()
}

export type RendererI18nResult = {
  readonly expected: number
  readonly missing: readonly string[]
  readonly controlKey: string
  readonly controlPresent: boolean
}

export function checkRendererI18n(
  sources: readonly string[],
  bundle: string,
  controlKey = "files.title",
): RendererI18nResult {
  const expected = [...new Set(sources.flatMap(i18nKeys))].sort()
  const expectedSet = new Set(expected)
  const present = new Set<string>()
  for (const match of bundle.matchAll(/[A-Za-z0-9]+(?:[_.-][A-Za-z0-9]+)*/g)) {
    const key = match[0]
    if (key !== undefined && expectedSet.has(key)) present.add(key)
  }
  const missing = expected.filter((key) => !present.has(key))
  return {
    expected: expected.length,
    missing,
    controlKey,
    controlPresent: present.has(controlKey),
  }
}

export function readPackagedRenderer(executable: string): string {
  const archive = path.join(path.dirname(executable), "resources", "app.asar")
  return readFileSync(archive, "utf8")
}
