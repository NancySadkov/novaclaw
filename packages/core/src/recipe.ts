export * as Recipe from "./recipe"

import { Directory } from "./util/directory"
import { constants, statSync } from "node:fs"
import fs from "node:fs/promises"
import path from "node:path"
import { ProcessClaim } from "./util/process-claim"
import { randomUUID } from "node:crypto"
import { Zip } from "./util/zip"
import { Global } from "./global"
import { which } from "./util/which"
import { Shell } from "./shell"
import { Slug } from "./util/slug"
import {
  parseRecipeDocument,
  RecipeFormatError,
  RECIPE_DOCUMENT_CAP,
  type RecipeDocument,
} from "@novaclaw/schema/recipe-document"
import { decodeRecipeOfficers, type RecipeOfficer } from "@novaclaw/schema/recipe-officer"

export interface RecipeRecord {
  readonly version: 1
  readonly officers: readonly RecipeOfficer[]
  readonly slug: string
  readonly name: string
  readonly description?: string
  readonly prompt: string
  readonly assets: readonly string[]
  readonly builtin: boolean
  readonly updatedAt: number
}

export type Recipe = RecipeRecord

export interface SaveInput {
  readonly officers?: readonly RecipeOfficer[]
  readonly slug?: string
  readonly name: string
  readonly description?: string
  readonly prompt: string
  readonly builtin?: boolean
  readonly needs?: readonly string[]
  readonly produces?: readonly string[]
}

export interface Options {
  readonly root?: string
  readonly now?: () => number
}

export const RECIPE_FILE = "recipe.json"

export const rootIn = (dataDirectory: string) => path.join(dataDirectory, "recipes")

const recipesRoot = (options?: Options) => options?.root ?? rootIn(Global.Path.data)

const acquireSlugLease = async (root: string, slug: string): Promise<() => Promise<void>> => {
  await Directory.ensure(root)
  const lock = path.join(root, `.${slug}.recipe-write`)
  const owner = JSON.stringify({ ...ProcessClaim.mine(), token: randomUUID() })
  while (true) {
    const handle = await fs.open(lock, "wx").catch(async (error) => {
      if (error instanceof Error && "code" in error && error.code === "EEXIST") return undefined
      if (error instanceof Error && "code" in error && error.code === "EPERM") {
        const occupied = await fs.lstat(lock).then(
          () => true,
          () => false,
        )
        if (occupied) return undefined
      }
      throw error
    })
    if (handle) {
      try {
        await handle.writeFile(owner, "utf8")
      } catch (error) {
        await handle.close().catch(() => undefined)
        await fs.rm(lock, { force: true }).catch(() => undefined)
        throw error
      }
      await handle.close()
      const heartbeat = setInterval(() => {
        const now = new Date()
        void fs.utimes(lock, now, now).catch(() => undefined)
      }, 5_000)
      heartbeat.unref()
      let released = false
      return async () => {
        if (released) return
        released = true
        clearInterval(heartbeat)
        const current = await fs.readFile(lock, "utf8").catch(() => undefined)
        if (current === owner) await fs.rm(lock, { force: true, maxRetries: 3, retryDelay: 10 })
      }
    }

    const ownerState: "live" | "dead" | "invalid" = await fs.readFile(lock, "utf8").then(
      (raw): "live" | "dead" | "invalid" => {
        try {
          const parsed: unknown = JSON.parse(raw)
          if (typeof parsed !== "object" || parsed === null || !("pid" in parsed)) return "invalid"
          const pid = parsed.pid
          if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return "invalid"
          const startedAt = "startedAt" in parsed && typeof parsed.startedAt === "number" ? parsed.startedAt : undefined
          const live = startedAt === undefined ? ProcessClaim.pidAlive(pid) : ProcessClaim.held({ pid, startedAt })
          return live ? "live" : "dead"
        } catch {
          return "invalid"
        }
      },
      (): "invalid" => "invalid",
    )
    const heartbeatExpired = await fs.stat(lock).then(
      (stat) => Date.now() - stat.mtimeMs > 30_000,
      () => false,
    )
    const stale = ownerState === "dead" || heartbeatExpired
    if (stale) {
      const quarantine = `${lock}.stale-${randomUUID()}`
      const moved = await fs.rename(lock, quarantine).then(
        () => true,
        () => false,
      )
      if (moved) await fs.rm(quarantine, { force: true }).catch(() => undefined)
      continue
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-_]{0,63}$/
export const isValidSlug = (slug: string) => SLUG_PATTERN.test(slug)

export const slugify = Slug.from

const suffixedSlug = (base: string, index: number): string => {
  const suffix = `-${index}`
  return `${base.slice(0, Slug.MAX - suffix.length)}${suffix}`
}

export { RecipeFormatError }
export type Parsed = RecipeDocument
export const parse = parseRecipeDocument

export const render = (input: Omit<Parsed, "version"> & { name: string; prompt: string; version?: 1 }): string => {
  const { version = 1, ...fields } = input
  const source = JSON.stringify({ version, ...fields }, null, 2) + "\n"
  parse(source)
  return source
}

export interface Patch {
  readonly officers?: readonly RecipeOfficer[]
  readonly name?: string
  readonly description?: string | null
  readonly prompt?: string
  readonly needs?: readonly string[]
  readonly produces?: readonly string[]
}

export const edit = (source: string, patch: Patch): string => {
  const document = parse(source)
  const updated: Record<string, unknown> = { ...document }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue
    if (key === "description" && value === null) delete updated[key]
    else updated[key] = value
  }
  if (JSON.stringify(updated) === JSON.stringify(document)) return source
  return render(updated as Parsed)
}

const writeIfChanged = async (file: string, before: string | undefined, after: string): Promise<boolean> => {
  if (before === after) return false
  await fs.writeFile(file, after, "utf8")
  return true
}

export async function update(
  slug: string,
  patch: Patch,
  options?: Options & { builtinSlugs?: ReadonlySet<string> },
): Promise<RecipeRecord> {
  if (!isValidSlug(slug)) throw new Error(`Invalid recipe id: ${slug}`)
  if (patch.name !== undefined && patch.name.trim() === "") throw new Error("A recipe needs a name")
  if (patch.prompt !== undefined && patch.prompt.trim() === "")
    throw new Error("A recipe needs a prompt — that is the whole recipe")
  const root = recipesRoot(options)
  const release = await acquireSlugLease(root, slug)
  try {
    const file = path.join(root, slug, RECIPE_FILE)
    const raw = await fs.readFile(file, "utf8").catch(() => undefined)
    if (raw === undefined) throw new Error(`No recipe named "${slug}"`)
    await writeIfChanged(file, raw, edit(raw, patch))
    const updated = await readOne(root, slug, options?.builtinSlugs ?? new Set())
    if (!updated) throw new Error(`Recipe "${slug}" could not be read back after updating`)
    return updated
  } finally {
    await release()
  }
}

export const UNREADABLE: unique symbol = Symbol.for("novaclaw.recipe.needs.unreadable")

export type ResolveCommand = (candidate: string) => string | null | typeof UNREADABLE

export type NeedStatus =
  | "present"
  /** Probed, and every candidate came back empty. */
  | "absent"
  /**
   * No probe exists for this fact — so we know NOTHING about it.
   *
   * ⚠️ Ruling 2 lives in this arm: *a fault is never described falsely*. A check that cannot verify a
   * claim must say "I could not check this", never "missing". A false "you are missing gcc" on a machine
   * that has it is worse than no check at all, so `unknown` never blocks a cook and never appears in a
   * sentence that says something is absent.
   */
  | "unknown"
  /**
   * A probe EXISTS and it failed — the instrument, not the fact.
   *
   * ⚠️ Kept apart from `unknown` because the two prescribe different actions, which is
   * `@novaclaw/schema/unknown-reason`'s entire thesis: `unknown` here is *not-measured* (nothing to do
   * — we have no probe for that), while this is *measurement-failed* (**investigate the instrument** —
   * a path we could not read, and one you may well be able to fix). Folding it into `absent` would be
   * the defect this whole vocabulary exists to stop: an instrument failure reported as a fact about the
   * subject's machine, complete with an imperative to go and install something.
   *
   * Like `unknown`, it NEVER blocks a cook.
   */
  | "unreadable"

export interface NeedCheck {
  readonly fact: string
  readonly status: NeedStatus
  readonly looked: readonly string[]
  readonly found?: string
}

const shippedGcc = (): string[] => {
  try {
    const root = Shell.w64devkitRoot()
    return root ? [path.join(root, "bin", "gcc.exe")] : []
  } catch {
    return []
  }
}

const CAPABILITIES: readonly { readonly match: RegExp; readonly candidates: () => readonly string[] }[] = [
  {
    match: /\bc\s?(?:99|11|17)?\s*compiler\b|\b(?:gcc|clang|cc)\b/i,
    candidates: () => ["cc", "gcc", "clang", "cl", ...shippedGcc()],
  },
  { match: /\bpython\s?3?\b/i, candidates: () => ["python3", "python"] },
  { match: /\bnode(?:\.?js)?\b/i, candidates: () => ["node"] },
  { match: /\bgit\b/i, candidates: () => ["git"] },
]

export const resolveCommand: ResolveCommand = (candidate) => {
  if (!/[\\/]/.test(candidate)) return which(candidate)
  try {
    statSync(candidate)
    return candidate
  } catch (error) {
    return fromStatError((error as NodeJS.ErrnoException).code)
  }
}

export const fromStatError = (code: string | undefined): null | typeof UNREADABLE =>
  code === "ENOENT" || code === "ENOTDIR" ? null : UNREADABLE

export const checkNeed = (fact: string, resolve: ResolveCommand = resolveCommand): NeedCheck => {
  const matched = CAPABILITIES.filter((capability) => capability.match.test(fact))
  if (matched.length === 0) return { fact, status: "unknown", looked: [] }
  const looked: string[] = []
  const found: string[] = []
  let missing = false
  let unreadable = false
  for (const capability of matched) {
    let hit: string | undefined
    let blocked = false
    for (const candidate of capability.candidates()) {
      looked.push(candidate)
      const resolved = resolve(candidate)
      if (resolved === UNREADABLE) {
        blocked = true
        continue
      }
      if (resolved !== null) {
        hit = resolved
        break
      }
    }
    if (hit !== undefined) found.push(hit)
    // 🔴 The ordering that fixes the defect: a capability whose search was BLOCKED is unmeasured, never
    // missing. Reporting `absent` here would refuse the cook and tell the user to install something we
    // never actually failed to find — an instrument failure dressed as a fact about their machine.
    else if (blocked) unreadable = true
    else missing = true
  }
  if (missing) return { fact, status: "absent", looked }
  if (unreadable) return { fact, status: "unreadable", looked }
  return { fact, status: "present", looked, found: found.join(", ") }
}

export const checkNeeds = (facts: readonly string[], resolve?: ResolveCommand): NeedCheck[] =>
  facts.map((fact) => checkNeed(fact, resolve))

const clip = (fact: string) => (fact.length > 60 ? `${fact.slice(0, 59)}…` : fact)

export const unmetMessage = (recipeName: string, checks: readonly NeedCheck[]): string | undefined => {
  const absent = checks.filter((check) => check.status === "absent")
  if (absent.length === 0) return undefined
  const unchecked = checks.filter((check) => check.status === "unknown" || check.status === "unreadable")
  const looked = [...new Set(absent.flatMap((check) => check.looked))]
  return (
    `Not cooking “${recipeName}”: it says it needs ${absent.map((check) => clip(check.fact)).join(" and ")}, ` +
    `and I could not find ${absent.length > 1 ? "them" : "it"} on this machine — I looked for ` +
    `${looked.join(", ")}. ` +
    (unchecked.length > 0 ? `(I could not check: ${unchecked.map((check) => clip(check.fact)).join("; ")}.) ` : "") +
    `Install what is missing and try again, or run the “Install health check” recipe to see what this ` +
    `machine has. If it is installed somewhere I did not look, delete this recipe's “needs:” line and ` +
    `cook anyway — the recipe is yours.`
  )
}


interface AssetInventory {
  readonly assets: readonly string[]
  readonly rejected: readonly string[]
}

const missing = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"

const childPath = (parent: string, name: string): string => {
  const base = path.resolve(parent)
  const child = path.resolve(base, name)
  const relative = path.relative(base, child)
  if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative))
    throw new Error(`Asset entry escapes its folder: ${name}`)
  return child
}

const containsCanonical = (root: string, candidate: string): boolean => {
  const relative = path.relative(root, candidate)
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

const assetInventory = async (dir: string): Promise<AssetInventory | undefined> => {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => undefined)
  if (entries === undefined) return undefined
  const assets: string[] = []
  const rejected: string[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === RECIPE_FILE) continue
    const stat = await fs.lstat(childPath(dir, entry.name)).catch(() => undefined)
    if (stat?.isFile() || stat?.isDirectory()) assets.push(entry.name)
    else rejected.push(entry.name)
  }
  return { assets, rejected }
}

const copyTreeEntry = async (source: string, target: string, sourceBoundary: string): Promise<void> => {
  const stat = await fs.lstat(source)
  const canonical = await fs.realpath(source)
  if (!containsCanonical(sourceBoundary, canonical)) throw new Error(`Asset leaves its recipe folder: ${source}`)
  if (stat.isFile()) {
    await fs.copyFile(source, target, constants.COPYFILE_EXCL)
    return
  }
  if (!stat.isDirectory()) throw new Error(`Unsupported recipe asset entry: ${source}`)
  await fs.mkdir(target)
  const entries = await fs.readdir(source, { withFileTypes: true })
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)))
    await copyTreeEntry(childPath(source, entry.name), childPath(target, entry.name), sourceBoundary)
}

type CopyOutcome = "copied" | "skipped" | "failed"

const copyTopLevelAsset = async (
  recipeDir: string,
  sourceBoundary: string,
  into: string,
  asset: string,
): Promise<CopyOutcome> => {
  let source: string
  let target: string
  try {
    source = childPath(recipeDir, asset)
    target = childPath(into, asset)
  } catch {
    return "failed"
  }

  const targetExists = await fs.lstat(target).then(
    () => true,
    (error) => {
      if (missing(error)) return false
      throw error
    },
  )
  if (targetExists) return "skipped"

  const sourceStat = await fs.lstat(source).catch(() => undefined)
  if (sourceStat === undefined || (!sourceStat.isFile() && !sourceStat.isDirectory())) return "failed"
  const sourceCanonical = await fs.realpath(source).catch(() => undefined)
  if (sourceCanonical === undefined || !containsCanonical(sourceBoundary, sourceCanonical)) return "failed"

  if (sourceStat.isFile()) {
    return fs.copyFile(source, target, constants.COPYFILE_EXCL).then(
      () => "copied" as const,
      (error) =>
        missing(error)
          ? "failed"
          : error instanceof Error && "code" in error && error.code === "EEXIST"
            ? "skipped"
            : "failed",
    )
  }

  try {
    await fs.mkdir(target)
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EEXIST" ? "skipped" : "failed"
  }
  try {
    const entries = await fs.readdir(source, { withFileTypes: true })
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name)))
      await copyTreeEntry(childPath(source, entry.name), childPath(target, entry.name), sourceBoundary)
    return "copied"
  } catch {
    await fs.rm(target, { recursive: true, force: true }).catch(() => undefined)
    return "failed"
  }
}

const readOne = async (
  root: string,
  slug: string,
  builtinSlugs: ReadonlySet<string>,
): Promise<RecipeRecord | undefined> => {
  if (!isValidSlug(slug)) return undefined
  const dir = path.join(root, slug)
  const file = path.join(dir, RECIPE_FILE)
  const dirStat = await fs.lstat(dir).catch(() => undefined)
  const stat = await fs.lstat(file).catch(() => undefined)
  if (!dirStat?.isDirectory() || !stat?.isFile()) return undefined
  const raw = await fs.readFile(file, "utf8").catch(() => undefined)
  if (raw === undefined) return undefined
  const parsed = parse(raw)
  const inventory = await assetInventory(dir)
  if (inventory === undefined) return undefined
  return {
    slug,
    version: parsed.version,
    officers: parsed.officers ?? [],
    name: parsed.name,
    ...(parsed.description ? { description: parsed.description } : {}),
    prompt: parsed.prompt,
    assets: inventory.assets,
    builtin: builtinSlugs.has(slug),
    updatedAt: stat.mtimeMs,
  }
}

export async function list(options?: Options & { builtinSlugs?: ReadonlySet<string> }): Promise<RecipeRecord[]> {
  const root = recipesRoot(options)
  const builtin = options?.builtinSlugs ?? new Set<string>()
  const names = await fs.readdir(root, { withFileTypes: true }).catch(() => [])
  const out: RecipeRecord[] = []
  for (const entry of names) {
    if (!entry.isDirectory()) continue
    const recipe = await readOne(root, entry.name, builtin).catch((cause) => {
      if (cause instanceof RecipeFormatError) return undefined
      throw cause
    })
    if (recipe) out.push(recipe)
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

export async function read(slug: string, options?: Options & { builtinSlugs?: ReadonlySet<string> }) {
  return readOne(recipesRoot(options), slug, options?.builtinSlugs ?? new Set())
}

export async function needsOf(slug: string, options?: Options): Promise<string[]> {
  return declarationsOf(slug, "needs", options)
}

export async function producesOf(slug: string, options?: Options): Promise<string[]> {
  return declarationsOf(slug, "produces", options)
}

export async function sourceOf(slug: string, options?: Options): Promise<string | undefined> {
  if (!isValidSlug(slug)) return undefined
  return fs.readFile(path.join(recipesRoot(options), slug, RECIPE_FILE), "utf8").catch(() => undefined)
}

export async function replaceSource(slug: string, source: string, options?: Options): Promise<RecipeRecord> {
  parse(source)
  if (!isValidSlug(slug)) throw new Error(`Invalid recipe id: ${slug}`)
  const root = recipesRoot(options)
  const release = await acquireSlugLease(root, slug)
  try {
    if (!(await readOne(root, slug, new Set()))) throw new Error(`No recipe named "${slug}"`)
    const file = path.join(root, slug, RECIPE_FILE)
    const staging = `${file}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(staging, source, { flag: "wx" })
      await fs.rename(staging, file)
    } finally {
      await fs.rm(staging, { force: true }).catch(() => undefined)
    }
    const result = await readOne(root, slug, new Set())
    if (!result) throw new Error(`Recipe "${slug}" could not be read back`)
    return result
  } finally {
    await release()
  }
}

const assetParts = (relative: string): string[] => {
  if (relative.includes("\\") || relative.includes("\0") || relative.startsWith("/") || /^[A-Za-z]:/.test(relative))
    throw new Error("Asset path must be relative")
  const parts = relative.split("/")
  if (
    parts.length > 32 ||
    Buffer.byteLength(relative, "utf8") > 1024 ||
    parts.some((part) => !part || part === "." || part === "..") ||
    parts[0] === RECIPE_FILE
  )
    throw new Error("Invalid asset path")
  return parts
}

const assetRoot = async (slug: string, options?: Options): Promise<string> => {
  const root = recipesRoot(options)
  if (!(await readOne(root, slug, new Set()))) throw new Error(`No recipe named "${slug}"`)
  return path.join(root, slug)
}

const assetFile = async (dir: string, relative: string, creating: boolean): Promise<string> => {
  const parts = assetParts(relative)
  let current = dir
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part)
    const stat = await fs.lstat(current).catch(() => undefined)
    if (!stat && creating) await fs.mkdir(current)
    else if (!stat?.isDirectory()) throw new Error("Asset parent is not a regular directory")
  }
  const file = path.join(current, parts.at(-1)!)
  const stat = await fs.lstat(file).catch(() => undefined)
  if (stat && !stat.isFile()) throw new Error("Asset is not a regular file")
  return file
}

export interface AssetFile {
  readonly path: string
  readonly bytes: number
}

export async function listAssets(slug: string, options?: Options): Promise<AssetFile[]> {
  const dir = await assetRoot(slug, options)
  const files: AssetFile[] = []
  const visit = async (parent: string, prefix: string): Promise<void> => {
    for (const entry of await fs.readdir(parent, { withFileTypes: true })) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name
      if (relative === RECIPE_FILE) continue
      assetParts(relative)
      const file = path.join(parent, entry.name)
      const stat = await fs.lstat(file)
      if (stat.isDirectory()) await visit(file, relative)
      else if (stat.isFile()) files.push({ path: relative, bytes: stat.size })
    }
  }
  await visit(dir, "")
  return files.sort((a, b) => a.path.localeCompare(b.path))
}

export async function readAsset(slug: string, relative: string, options?: Options): Promise<Uint8Array> {
  const file = await assetFile(await assetRoot(slug, options), relative, false)
  return fs.readFile(file)
}

export async function writeAsset(slug: string, relative: string, bytes: Uint8Array, options?: Options): Promise<void> {
  if (bytes.byteLength > ARCHIVE_FILE_CAP) throw new Error("Asset exceeds the per-file limit")
  if (!isValidSlug(slug)) throw new Error(`Invalid recipe id: ${slug}`)
  const release = await acquireSlugLease(recipesRoot(options), slug)
  try {
    const file = await assetFile(await assetRoot(slug, options), relative, true)
    const staging = `${file}.${randomUUID()}.tmp`
    try {
      await fs.writeFile(staging, bytes, { flag: "wx" })
      await fs.rename(staging, file)
    } finally {
      await fs.rm(staging, { force: true }).catch(() => undefined)
    }
  } finally {
    await release()
  }
}

export async function removeAsset(slug: string, relative: string, options?: Options): Promise<void> {
  if (!isValidSlug(slug)) throw new Error(`Invalid recipe id: ${slug}`)
  const release = await acquireSlugLease(recipesRoot(options), slug)
  try {
    const file = await assetFile(await assetRoot(slug, options), relative, false)
    await fs.rm(file)
  } finally {
    await release()
  }
}

const declarationsOf = async (slug: string, field: "needs" | "produces", options?: Options): Promise<string[]> => {
  if (!isValidSlug(slug)) return []
  const file = path.join(recipesRoot(options), slug, RECIPE_FILE)
  const raw = await fs.readFile(file, "utf8").catch(() => undefined)
  return raw === undefined ? [] : [...(parse(raw)[field] ?? [])]
}

export async function save(input: SaveInput, options?: Options): Promise<RecipeRecord> {
  if (input.officers !== undefined) decodeRecipeOfficers(input.officers)
  const slug = input.slug?.trim() || slugify(input.name)
  if (!isValidSlug(slug)) throw new Error(`Invalid recipe name "${input.name}": use letters, numbers, - or _`)
  if (!input.name.trim()) throw new Error("A recipe needs a name")
  if (!input.prompt.trim()) throw new Error("A recipe needs a prompt — that is the whole recipe")
  const fields = {
    name: input.name.trim(),
    description: input.description?.trim() || null,
    prompt: input.prompt,
    ...(input.needs === undefined ? {} : { needs: input.needs }),
    ...(input.produces === undefined ? {} : { produces: input.produces }),
    ...(input.officers === undefined ? {} : { officers: input.officers }),
  }
  const initialSource = render({ ...fields, description: fields.description ?? undefined })
  const root = recipesRoot(options)
  const existingFile = path.join(root, slug, RECIPE_FILE)
  const wasExisting = await fs.lstat(existingFile).then(
    () => true,
    (error) => {
      if (missing(error)) return false
      throw error
    },
  )
  const claim = wasExisting ? undefined : await requireClaimedSlug(root, slug)
  const savedSlug = claim?.slug ?? slug
  const release = claim?.release ?? (await acquireSlugLease(root, slug))
  try {
    const dir = path.join(root, savedSlug)
    await Directory.ensure(dir)
    const file = path.join(dir, RECIPE_FILE)
    const existing = await fs.readFile(file, "utf8").catch(() => undefined)
    const source = existing === undefined ? initialSource : edit(existing, fields)
    await writeIfChanged(file, existing, source)
    const saved = await readOne(root, savedSlug, input.builtin ? new Set([savedSlug]) : new Set())
    if (!saved) throw new Error(`Recipe "${savedSlug}" could not be read back after saving`)
    return saved
  } finally {
    await release()
  }
}

export const IMPORT_CAP = RECIPE_DOCUMENT_CAP

export const ARCHIVE_COMPRESSED_CAP = Zip.COMPRESSED_CAP
export const ARCHIVE_EXPANDED_CAP = Zip.EXPANDED_CAP
export const ARCHIVE_FILE_CAP = Zip.FILE_CAP
export const ARCHIVE_ENTRY_CAP = Zip.ENTRY_CAP

export function previewArchive(archive: Uint8Array): {
  version: 1
  officers: readonly RecipeOfficer[]
  name: string
  description?: string
  prompt: string
  assets: string[]
} {
  const entries = Zip.decode(archive)
  const manifest = entries.find((entry) => entry.name === RECIPE_FILE && !entry.directory)
  if (!manifest) throw Zip.zipError(`it must contain ${RECIPE_FILE} at the folder root`)
  let source: string
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(manifest.bytes)
  } catch {
    throw Zip.zipError(`${RECIPE_FILE} is not valid UTF-8 text`)
  }
  const parsed = parse(source)
  return {
    name: parsed.name,
    version: parsed.version,
    officers: parsed.officers ?? [],
    ...(parsed.description ? { description: parsed.description } : {}),
    prompt: parsed.prompt,
    assets: entries.filter((entry) => !entry.directory && entry.name !== RECIPE_FILE).map((entry) => entry.name),
  }
}

const collectArchiveEntries = async (root: string): Promise<Zip.Dated[]> => {
  const boundary = await fs.realpath(root)
  const out: Zip.Dated[] = []
  let expanded = 0
  const visit = async (dir: string, prefix: string): Promise<void> => {
    const children = await fs.readdir(dir, { withFileTypes: true })
    for (const child of children.sort((a, b) => a.name.localeCompare(b.name))) {
      const source = childPath(dir, child.name)
      const relative = prefix ? `${prefix}/${child.name}` : child.name
      const stat = await fs.lstat(source)
      const canonical = await fs.realpath(source)
      if (!containsCanonical(boundary, canonical) || (!stat.isFile() && !stat.isDirectory()))
        throw new Error(`Recipe entry cannot travel because it is a link or special file: ${relative}`)
      Zip.safeName(relative + (stat.isDirectory() ? "/" : ""), stat.isDirectory())
      if (out.length + 1 > ARCHIVE_ENTRY_CAP)
        throw new Error(`That recipe has more than ${ARCHIVE_ENTRY_CAP} files and folders`)
      if (stat.isDirectory()) {
        out.push({ name: relative, directory: true, bytes: new Uint8Array(), mtimeMs: stat.mtimeMs })
        await visit(source, relative)
      } else {
        if (stat.size > ARCHIVE_FILE_CAP)
          throw new Error(`${relative} is over the ${ARCHIVE_FILE_CAP / 1024 / 1024} MB per-file limit`)
        expanded += stat.size
        if (expanded > ARCHIVE_EXPANDED_CAP)
          throw new Error(`That recipe is over the ${ARCHIVE_EXPANDED_CAP / 1024 / 1024} MB expanded limit`)
        out.push({ name: relative, directory: false, bytes: await fs.readFile(source), mtimeMs: stat.mtimeMs })
      }
    }
  }
  await visit(root, "")
  return out
}

export async function exportArchive(slug: string, options?: Options): Promise<Uint8Array> {
  if (!isValidSlug(slug)) throw new Error(`Invalid recipe id: ${slug}`)
  const root = recipesRoot(options)
  const recipe = await readOne(root, slug, new Set())
  if (!recipe) throw new Error(`No recipe named "${slug}"`)
  const entries = await collectArchiveEntries(path.join(root, slug))
  if (!entries.some((entry) => entry.name === RECIPE_FILE && !entry.directory))
    throw new Error(`Recipe "${slug}" has no ${RECIPE_FILE}`)
  return Zip.encode(entries)
}

interface SlugClaim {
  readonly slug: string
  readonly release: () => Promise<void>
}

const claimedSlug = async (root: string, wanted: string, firstIndex = 1): Promise<SlugClaim | undefined> => {
  const numbered = /^(.*)-([1-9][0-9]*)$/.exec(wanted)
  const ordinal = numbered ? Number(numbered[2]) : 1
  const hasOrdinal =
    numbered !== null && ordinal >= 2 && Number.isSafeInteger(ordinal) && ordinal < Number.MAX_SAFE_INTEGER - 100
  const base = hasOrdinal ? numbered![1]! : wanted
  const initialIndex = hasOrdinal ? ordinal + (firstIndex > 1 ? 1 : 0) : firstIndex
  for (let attempt = 0; attempt < 99; attempt++) {
    const index = initialIndex + attempt
    const candidate = index === 1 ? wanted : suffixedSlug(base, index)
    const target = path.join(root, candidate)
    const release = await acquireSlugLease(root, candidate)
    let taken: boolean
    try {
      taken = await fs.lstat(target).then(
        () => true,
        (error) => {
          if (missing(error)) return false
          throw error
        },
      )
    } catch (error) {
      await release()
      throw error
    }
    if (taken) {
      await release()
      continue
    }
    return { slug: candidate, release }
  }
  return undefined
}

const requireClaimedSlug = async (root: string, wanted: string): Promise<SlugClaim> => {
  const claim = await claimedSlug(root, wanted)
  if (!claim) throw new Error(`Too many recipes named like "${wanted}"`)
  return claim
}

export async function importArchive(archive: Uint8Array, options?: Options & { slug?: string }): Promise<RecipeRecord> {
  const entries = Zip.decode(archive)
  const manifest = entries.find((entry) => entry.name === RECIPE_FILE && !entry.directory)
  if (!manifest) throw Zip.zipError(`it must contain ${RECIPE_FILE} at the folder root`)
  let source: string
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(manifest.bytes)
  } catch {
    throw Zip.zipError(`${RECIPE_FILE} is not valid UTF-8 text`)
  }
  const parsed = parse(source)
  if (parsed.prompt === "") throw Zip.zipError(`${RECIPE_FILE} has no prompt`)
  const wanted = options?.slug?.trim() || slugify(parsed.name ?? "") || "imported-recipe"
  if (!isValidSlug(wanted)) throw new Error(`Invalid recipe id: ${wanted}`)
  const root = recipesRoot(options)
  await Directory.ensure(root)
  const claim = await requireClaimedSlug(root, wanted)
  const staging = path.join(root, `.${claim.slug}.recipe-stage-${randomUUID()}`)
  const target = path.join(root, claim.slug)
  let committed = false
  try {
    await fs.mkdir(staging)
    for (const entry of entries.filter((entry) => entry.directory).sort((a, b) => a.name.length - b.name.length))
      await Directory.ensure(path.join(staging, ...entry.name.split("/")))
    const files = entries.filter((entry) => !entry.directory && entry.name !== RECIPE_FILE)
    for (const entry of [...files, manifest]) {
      const destination = path.join(staging, ...entry.name.split("/"))
      await Directory.ensure(path.dirname(destination))
      await fs.writeFile(destination, entry.bytes, { flag: "wx" })
    }
    await fs.rename(staging, target)
    committed = true
    const imported = await readOne(root, claim.slug, new Set())
    if (!imported) throw new Error(`Imported recipe "${claim.slug}" could not be read back`)
    return imported
  } catch (error) {
    if (committed) await fs.rm(target, { recursive: true, force: true }).catch(() => undefined)
    throw error
  } finally {
    await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined)
    await claim.release()
  }
}

export async function importSource(source: string, options?: Options & { slug?: string }): Promise<RecipeRecord> {
  const parsed = parse(source)
  const wanted = options?.slug?.trim() || slugify(parsed.name)
  if (!isValidSlug(wanted)) throw new Error(`Invalid recipe id: ${wanted}`)
  const root = recipesRoot(options)
  await Directory.ensure(root)
  const claim = await requireClaimedSlug(root, wanted)
  const target = path.join(root, claim.slug)
  let created = false
  try {
    await fs.mkdir(target)
    created = true
    await fs.writeFile(path.join(target, RECIPE_FILE), source, "utf8")
    const imported = await readOne(root, claim.slug, new Set())
    if (!imported) throw new Error(`Imported recipe "${claim.slug}" could not be read back`)
    return imported
  } catch (error) {
    if (created) await fs.rm(target, { recursive: true, force: true }).catch(() => undefined)
    throw error
  } finally {
    await claim.release()
  }
}

export async function remove(slug: string, options?: Options): Promise<boolean> {
  if (!isValidSlug(slug)) throw new Error(`Invalid recipe id: ${slug}`)
  const root = recipesRoot(options)
  const release = await acquireSlugLease(root, slug)
  try {
    const dir = path.join(root, slug)
    const existed = await fs.stat(path.join(dir, RECIPE_FILE)).then(
      () => true,
      () => false,
    )
    if (!existed) return false
    await fs.rm(dir, { recursive: true, force: true })
    return true
  } finally {
    await release()
  }
}

export async function duplicate(slug: string, options?: Options): Promise<RecipeRecord> {
  const root = recipesRoot(options)
  const source = await readOne(root, slug, new Set())
  if (!source) throw new Error(`No recipe named "${slug}"`)
  const claim = await claimedSlug(root, slug, 2)
  if (!claim) throw new Error(`Too many copies of "${slug}"`)
  const target = path.join(root, claim.slug)
  let created = false
  try {
    await fs.cp(path.join(root, slug), target, { recursive: true, errorOnExist: true, force: false })
    created = true
    const copyFile = path.join(target, RECIPE_FILE)
    const raw = await fs.readFile(copyFile, "utf8")
    await writeIfChanged(copyFile, raw, edit(raw, { name: `${source.name} (copy)` }))
    const copied = await readOne(root, claim.slug, new Set())
    if (!copied) throw new Error(`Copy of "${slug}" could not be read back`)
    return copied
  } catch (error) {
    if (created) await fs.rm(target, { recursive: true, force: true }).catch(() => undefined)
    throw error
  } finally {
    await claim.release()
  }
}

export interface MaterializeResult {
  readonly copied: readonly string[]
  readonly skipped: readonly string[]
  readonly failed: readonly string[]
}

export async function materialize(slug: string, into: string, options?: Options): Promise<MaterializeResult> {
  const root = recipesRoot(options)
  const recipe = await readOne(root, slug, new Set())
  if (!recipe) throw new Error(`No recipe named "${slug}"`)
  const recipeDir = path.join(root, slug)
  const rootCanonical = await fs.realpath(root)
  const sourceBoundary = await fs.realpath(recipeDir)
  if (!containsCanonical(rootCanonical, sourceBoundary)) throw new Error(`Recipe "${slug}" leaves the recipe store`)
  const destination = path.resolve(into)
  if (containsCanonical(sourceBoundary, destination))
    throw new Error(`Recipe "${slug}" cannot cook inside its own source folder`)
  await Directory.ensure(destination)
  const inventory = await assetInventory(recipeDir)
  if (inventory === undefined) throw new Error(`Recipe "${slug}" assets could not be read`)

  const copied: string[] = []
  const failed: string[] = [...inventory.rejected]
  const skipped: string[] = []
  for (const asset of inventory.assets) {
    const outcome = await copyTopLevelAsset(recipeDir, sourceBoundary, destination, asset).catch(
      () => "failed" as const,
    )
    if (outcome === "copied") copied.push(asset)
    else if (outcome === "skipped") skipped.push(asset)
    else failed.push(asset)
  }

  const manifestOutcome = await copyTopLevelAsset(recipeDir, sourceBoundary, destination, RECIPE_FILE).catch(
    () => "failed" as const,
  )
  if (manifestOutcome === "copied") copied.push(RECIPE_FILE)
  else if (manifestOutcome === "skipped") skipped.push(RECIPE_FILE)
  else failed.push(RECIPE_FILE)

  if (failed.length > 0)
    console.warn(`recipe "${slug}": ${failed.length} asset(s) could not be copied: ${failed.join(", ")}`)
  if (skipped.length > 0)
    console.warn(
      `recipe "${slug}": ${skipped.length} asset(s) already existed and were left alone: ${skipped.join(", ")}`,
    )
  return { copied, skipped, failed }
}
