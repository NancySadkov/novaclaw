import type { RecipeOfficer } from "@novaclaw/schema/recipe-officer"
import type { ServerConnection } from "@/context/server"
import { instanceFetch, instanceFetchResponse } from "@/utils/instance-fetch"


export interface Recipe {
  readonly officers?: readonly RecipeOfficer[]
  readonly slug: string
  readonly name: string
  readonly description?: string
  readonly prompt: string
  readonly assets: readonly string[]
  readonly builtin: boolean
  readonly updatedAt: number
}

export interface SaveRecipeInput {
  readonly officers?: readonly RecipeOfficer[]
  readonly slug?: string
  readonly name: string
  readonly description?: string
  readonly prompt: string
}

export interface RecipeNeedCheck {
  readonly fact: string
  readonly status: "present" | "absent" | "unknown"
  readonly looked: readonly string[]
  readonly found?: string
}

export interface RecipeSource {
  readonly slug: string
  readonly name: string
  readonly source: string
  readonly needs: readonly RecipeNeedCheck[]
  readonly produces: readonly string[]
  readonly collection: { readonly id: "examples" | "mine"; readonly title: string; readonly note: string }
}

export interface RecipeAsset {
  readonly path: string
  readonly bytes: number
}

export interface RecipeAssetContent {
  readonly path: string
  readonly content: string
  readonly encoding: "utf8" | "base64"
}

export interface RecipeDeployment {
  readonly projectID: string
  readonly directory: string
  readonly manager: string
  readonly slug: string
  readonly name: string
  readonly description?: string
  readonly state: "deploying" | "ready"
  readonly sessionID?: string
  readonly launch?: { readonly kind: "html" | "executable"; readonly path: string }
}

export interface RecipeLaunch {
  readonly kind: "chat" | "html" | "console"
  readonly sessionID?: string
  readonly url?: string
  readonly ptyID?: string
}

export interface RecipeArchivePreview {
  readonly officers: readonly RecipeOfficer[]
  readonly name: string
  readonly description?: string
  readonly prompt: string
  readonly assets: readonly string[]
}

export interface UpdateRecipeInput {
  readonly officers?: readonly RecipeOfficer[]
  readonly name?: string
  readonly description?: string | null
  readonly prompt?: string
  readonly needs?: readonly string[]
  readonly produces?: readonly string[]
}

export interface VerifyCheck {
  readonly declared: string
  readonly outcome: "met" | "unmet" | "unknown"
  readonly reason?: "not-applicable" | "not-measured" | "measurement-failed" | "incomplete"
  readonly path?: string
  readonly checked: string
  readonly bytes?: number
}

export interface VerifyResult {
  readonly slug: string
  readonly name: string
  readonly directory: string
  readonly verdict: "working" | "not-working" | "not-available" | "unknown"
  readonly checks: readonly VerifyCheck[]
  readonly summary: string
  readonly at: number
  readonly cookState?: "ran" | "blocked" | "stopped"
}

const call = <T>(server: ServerConnection.HttpBase, method: string, route: string, body?: unknown): Promise<T> =>
  instanceFetch<T>(server, { method, route, body })

export const MAX_RECIPE_ARCHIVE_BYTES = 32 * 1024 * 1024
export const RECIPE_ARCHIVE_TIMEOUT_MS = 60_000

export interface RecipeArchiveTransferOptions {
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
}

export type RecipeArchiveFault =
  | "empty"
  /** Bytes arrived, but they are not a ZIP (a proxy's HTML notice, a JSON fault page). */
  | "not-a-zip"

export class RecipeArchiveError extends Error {
  readonly slug: string
  readonly fault: RecipeArchiveFault
  readonly direction: "download" | "upload"

  constructor(slug: string, fault: RecipeArchiveFault, direction: "download" | "upload" = "download") {
    const named = slug === "" ? "" : ` for “${slug}”`
    super(
      direction === "download"
        ? fault === "empty"
          ? `The instance sent no ZIP${named} — nothing was saved.`
          : `The instance sent something that is not a ZIP${named} — nothing was saved.`
        : fault === "empty"
          ? "That file is empty, so it carries no recipe."
          : "That file is not a ZIP, so it carries no recipe folder.",
    )
    this.name = "RecipeArchiveError"
    this.slug = slug
    this.fault = fault
    this.direction = direction
  }
}

const looksLikeZip = (bytes: Uint8Array): boolean => bytes[0] === 0x50 && bytes[1] === 0x4b

const readBoundedArchive =
  (slug: string) =>
  async (response: Response): Promise<Uint8Array<ArrayBuffer>> => {
    const declared = Number(response.headers.get("content-length"))
    if (Number.isFinite(declared) && declared > MAX_RECIPE_ARCHIVE_BYTES) {
      await response.body?.cancel("recipe archive exceeded its byte budget")
      throw new Error(`That recipe ZIP is over ${MAX_RECIPE_ARCHIVE_BYTES / 1024 / 1024} MB`)
    }
    const reader = response.body?.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    while (reader) {
      const next = await reader.read()
      if (next.done) break
      total += next.value.byteLength
      if (total > MAX_RECIPE_ARCHIVE_BYTES) {
        await reader.cancel("recipe archive exceeded its byte budget")
        throw new Error(`That recipe ZIP is over ${MAX_RECIPE_ARCHIVE_BYTES / 1024 / 1024} MB`)
      }
      chunks.push(next.value)
    }
    if (total === 0) throw new RecipeArchiveError(slug, "empty")
    const archive = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      archive.set(chunk, offset)
      offset += chunk.byteLength
    }
    if (!looksLikeZip(archive)) throw new RecipeArchiveError(slug, "not-a-zip")
    return archive
  }

export const listRecipes = (server: ServerConnection.HttpBase) => call<Recipe[]>(server, "GET", "api/recipe")

export const saveRecipe = (server: ServerConnection.HttpBase, input: SaveRecipeInput) =>
  call<Recipe>(server, "POST", "api/recipe", input)

export const recipeSource = (server: ServerConnection.HttpBase, slug: string) =>
  call<RecipeSource>(server, "GET", `api/recipe/${encodeURIComponent(slug)}/source`)

export const replaceRecipeSource = (server: ServerConnection.HttpBase, slug: string, source: string) =>
  call<Recipe>(server, "PUT", `api/recipe/${encodeURIComponent(slug)}/source`, { source })

export const listRecipeAssets = (server: ServerConnection.HttpBase, slug: string) =>
  call<RecipeAsset[]>(server, "GET", `api/recipe/${encodeURIComponent(slug)}/assets`)

export const readRecipeAsset = (server: ServerConnection.HttpBase, slug: string, path: string) =>
  instanceFetch<RecipeAssetContent>(server, {
    method: "GET",
    route: `api/recipe/${encodeURIComponent(slug)}/asset`,
    query: { path },
  })

export const writeRecipeAsset = (server: ServerConnection.HttpBase, slug: string, asset: RecipeAssetContent) =>
  call<RecipeAssetContent>(server, "PUT", `api/recipe/${encodeURIComponent(slug)}/asset`, asset)

export const deleteRecipeAsset = (server: ServerConnection.HttpBase, slug: string, path: string) =>
  instanceFetch<void>(server, {
    method: "DELETE",
    route: `api/recipe/${encodeURIComponent(slug)}/asset`,
    query: { path },
  })

export const listDeployedRecipes = (server: ServerConnection.HttpBase) =>
  call<unknown>(server, "GET", "api/recipe/deployed").then((value) => {
    if (!Array.isArray(value)) throw new Error("Deployed recipes returned an invalid list")
    return value as RecipeDeployment[]
  })

export const deployRecipe = (
  server: ServerConnection.HttpBase,
  slug: string,
  options: { directory?: string; model?: string } = {},
) => call<RecipeDeployment>(server, "POST", `api/recipe/${encodeURIComponent(slug)}/deploy`, options)

export const undeployRecipe = (server: ServerConnection.HttpBase, slug: string) =>
  call<void>(server, "DELETE", `api/recipe/deployed/${encodeURIComponent(slug)}`)

export const launchRecipe = (server: ServerConnection.HttpBase, slug: string) =>
  call<RecipeLaunch>(server, "POST", `api/recipe/deployed/${encodeURIComponent(slug)}/launch`, {})

export const updateRecipe = (server: ServerConnection.HttpBase, slug: string, patch: UpdateRecipeInput) =>
  call<Recipe>(server, "PATCH", `api/recipe/${encodeURIComponent(slug)}`, patch)

export const importRecipe = (server: ServerConnection.HttpBase, input: { source: string; slug?: string }) =>
  call<Recipe>(server, "POST", "api/recipe/import", input)

export const recipeArchive = async (
  server: ServerConnection.HttpBase,
  slug: string,
  options: RecipeArchiveTransferOptions = {},
): Promise<Uint8Array<ArrayBuffer>> => {
  return instanceFetchResponse(
    server,
    {
      method: "GET",
      route: `api/recipe/${encodeURIComponent(slug)}/archive`,
      headers: { accept: "application/zip" },
      signal: options.signal,
      timeoutMs: options.timeoutMs ?? RECIPE_ARCHIVE_TIMEOUT_MS,
    },
    readBoundedArchive(slug),
  )
}

export const importRecipeArchive = (
  server: ServerConnection.HttpBase,
  archive: Uint8Array<ArrayBuffer>,
  options: RecipeArchiveTransferOptions & { readonly slug?: string } = {},
) => {
  if (archive.byteLength > MAX_RECIPE_ARCHIVE_BYTES)
    return Promise.reject(new Error(`That recipe ZIP is over ${MAX_RECIPE_ARCHIVE_BYTES / 1024 / 1024} MB`))
  if (archive.byteLength === 0) return Promise.reject(new RecipeArchiveError(options.slug ?? "", "empty", "upload"))
  if (!looksLikeZip(archive)) return Promise.reject(new RecipeArchiveError(options.slug ?? "", "not-a-zip", "upload"))
  return instanceFetch<Recipe>(server, {
    method: "POST",
    route: "api/recipe/archive",
    query: { slug: options.slug },
    headers: { "content-type": "application/zip", accept: "application/json" },
    rawBody: archive,
    signal: options.signal,
    timeoutMs: options.timeoutMs ?? RECIPE_ARCHIVE_TIMEOUT_MS,
  })
}

export const previewRecipeArchive = (server: ServerConnection.HttpBase, archive: Uint8Array<ArrayBuffer>) => {
  if (archive.byteLength === 0) return Promise.reject(new RecipeArchiveError("", "empty", "upload"))
  if (archive.byteLength > MAX_RECIPE_ARCHIVE_BYTES)
    return Promise.reject(new Error(`That recipe ZIP is over ${MAX_RECIPE_ARCHIVE_BYTES / 1024 / 1024} MB`))
  if (!looksLikeZip(archive)) return Promise.reject(new RecipeArchiveError("", "not-a-zip", "upload"))
  return instanceFetch<RecipeArchivePreview>(server, {
    method: "POST",
    route: "api/recipe/archive/preview",
    headers: { "content-type": "application/zip", accept: "application/json" },
    rawBody: archive,
    timeoutMs: RECIPE_ARCHIVE_TIMEOUT_MS,
  })
}

export const duplicateRecipe = (server: ServerConnection.HttpBase, slug: string) =>
  call<Recipe>(server, "POST", `api/recipe/${encodeURIComponent(slug)}/duplicate`, {})

export const removeRecipe = (server: ServerConnection.HttpBase, slug: string) =>
  call<void>(server, "DELETE", `api/recipe/${encodeURIComponent(slug)}`)

export const verifyRecipe = (
  server: ServerConnection.HttpBase,
  slug: string,
  input: { directory: string; model?: string; sessionID?: string },
) => call<VerifyResult>(server, "POST", `api/recipe/${encodeURIComponent(slug)}/verify`, input)
