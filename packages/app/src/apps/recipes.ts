
import { parseRecipeDocument, RECIPE_DOCUMENT_CAP } from "@novaclaw/schema/recipe-document"
import { authorBody, authorText, containsInvisible } from "./author-text"

export { authorBody, authorText, containsInvisible }


export interface RecipeInfo {
  readonly slug: string
  readonly name: string
  readonly description?: string
  readonly prompt: string
  readonly assets: readonly string[]
  readonly builtin: boolean
  readonly updatedAt: number
}

export interface NeedCheckInfo {
  readonly fact: string
  readonly status: "present" | "absent" | "unknown" | "unreadable"
  readonly looked: readonly string[]
  readonly found?: string
}

export interface SourceInfo {
  readonly slug: string
  readonly name: string
  readonly source: string
  readonly needs: readonly NeedCheckInfo[]
  readonly produces: readonly string[]
  readonly collection: { readonly id: CollectionId; readonly title: string; readonly note: string }
}

export type Outcome = "met" | "unmet" | "unknown"
export type UnknownReason = "not-applicable" | "not-measured" | "measurement-failed" | "incomplete"

export interface VerifyCheckInfo {
  readonly declared: string
  readonly outcome: Outcome
  readonly reason?: UnknownReason
  readonly path?: string
  readonly checked: string
  readonly bytes?: number
}

export type Verdict = "working" | "not-working" | "not-available" | "unknown"

export type CookState = "ran" | "blocked" | "stopped"

export interface VerifyResultInfo {
  readonly slug: string
  readonly name: string
  readonly directory: string
  readonly verdict: Verdict
  readonly checks: readonly VerifyCheckInfo[]
  readonly summary: string
  readonly at: number
  readonly cookState?: CookState
}


export type CollectionId = "examples" | "mine"

export interface CollectionInfo {
  readonly id: CollectionId
  readonly title: string
  readonly note: string
}

export const COLLECTIONS: readonly CollectionInfo[] = [
  {
    id: "examples",
    title: "Examples",
    note: "Recipes NovaClaw brought with it. Run one to see what this install can do — or copy one and make it yours.",
  },
  { id: "mine", title: "My recipes", note: "Everything you wrote, imported, or copied." },
]

export const collectionOf = (recipe: { readonly builtin: boolean }): CollectionId =>
  recipe.builtin ? "examples" : "mine"


export interface RecipeView {
  readonly key: string
  readonly name: string
  readonly rawName: string
  readonly description: string
  readonly hasDescription: boolean
  readonly rawPrompt: string
  readonly body: string
  readonly assets: readonly string[]
  readonly shipped: boolean
  readonly collection: CollectionId
  readonly updatedAt: number
  readonly hiddenCharacters: boolean
}

export function displayName(recipe: { readonly name: string; readonly slug: string }): string {
  return authorText(recipe.name, 80) || authorText(recipe.slug, 80) || "(unnamed recipe)"
}

export function toView(recipe: RecipeInfo): RecipeView {
  const description = authorText(recipe.description, 400)
  return {
    key: recipe.slug,
    name: displayName(recipe),
    rawName: recipe.name,
    description,
    hasDescription: description !== "",
    rawPrompt: recipe.prompt,
    body: authorBody(recipe.prompt),
    assets: recipe.assets.map((asset) => authorText(asset, 120)).filter((asset) => asset !== ""),
    shipped: recipe.builtin,
    collection: collectionOf(recipe),
    updatedAt: recipe.updatedAt,
    hiddenCharacters:
      containsInvisible(recipe.name) || containsInvisible(recipe.description) || containsInvisible(recipe.prompt),
  }
}

export function groupViews(
  views: readonly RecipeView[],
): readonly { readonly collection: CollectionInfo; readonly recipes: readonly RecipeView[] }[] {
  return COLLECTIONS.map((collection) => ({
    collection,
    recipes: views.filter((view) => view.collection === collection.id),
  })).filter((group) => group.recipes.length > 0)
}

export function filterViews(views: readonly RecipeView[], query: string): RecipeView[] {
  const needle = authorText(query, 120).toLowerCase()
  if (needle === "") return [...views]
  return views.filter(
    (view) => view.name.toLowerCase().includes(needle) || view.description.toLowerCase().includes(needle),
  )
}

export const sortViews = (views: readonly RecipeView[]): RecipeView[] =>
  [...views].sort((a, b) => a.name.localeCompare(b.name))


export const REPRODUCIBILITY = {
  headline: "Every run is cooked fresh, so you can get a different — but working — result each time.",
  gain:
    "A recipe stores what you wanted, not the finished thing. NovaClaw builds it again from scratch with " +
    "today's tools, which is why a recipe still works years after the program that did the same job " +
    "stopped building.",
  price:
    "The price is exact repeatability: two runs of the same recipe are not identical down to the byte. " +
    "If you need a file that must match exactly — something signed, audited, or checked against a " +
    "checksum — keep the real source too, and use the recipe for everything else.",
  reassurance:
    "Running a recipe never changes it. NovaClaw copies it into a work folder and cooks there, so you can " +
    "run the same recipe as many times as you like.",
} as const


export type NeedsState = "unreadable" | "none" | "ready" | "missing" | "unsure"

export interface NeedsView {
  readonly state: NeedsState
  readonly sentence: string
  readonly looked: readonly string[]
  readonly facts: readonly NeedCheckInfo[]
  readonly blocksRun: boolean
}

const list = (values: readonly string[]) =>
  values.length <= 1 ? (values[0] ?? "") : `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`

const quoted = (values: readonly string[]) => list(values.map((value) => `“${value}”`))

export function describeNeeds(source: SourceInfo | undefined): NeedsView {
  if (!source)
    return {
      state: "unreadable",
      sentence: "I could not read this recipe's file, so I cannot tell you what it needs from your computer.",
      looked: [],
      facts: [],
      blocksRun: false,
    }
  const facts = source.needs.map((need) => ({ ...need, fact: authorText(need.fact, 120) }))
  if (facts.length === 0)
    return {
      state: "none",
      sentence: "This recipe does not ask for anything special from your computer.",
      looked: [],
      facts,
      blocksRun: false,
    }
  const absent = facts.filter((need) => need.status === "absent")
  const unsure = facts.filter((need) => need.status === "unknown")
  const blocked = facts.filter((need) => need.status === "unreadable")
  const present = facts.filter((need) => need.status === "present")
  const cannotCheck =
    (unsure.length > 0
      ? ` It also says it needs ${quoted(unsure.map((need) => need.fact))}, which I have no way to check.`
      : "") +
    (blocked.length > 0
      ? ` I tried to check ${quoted(blocked.map((need) => need.fact))} and could not — something on this ` +
        `computer blocked the look, which is not the same as it being missing.`
      : "")

  if (absent.length > 0)
    return {
      state: "missing",
      sentence:
        `This recipe says it needs ${quoted(absent.map((need) => need.fact))}, and I did not find ` +
        `${absent.length > 1 ? "them" : "it"} where I looked on this computer. NovaClaw will not start the ` +
        `cook until it is there.${cannotCheck}`,
      looked: [...new Set(absent.flatMap((need) => need.looked))],
      facts,
      blocksRun: true,
    }
  if (present.length > 0)
    return {
      state: "ready",
      sentence:
        `This recipe says it needs ${quoted(present.map((need) => need.fact))}, and I found ` +
        `${present.length > 1 ? "them" : "it"} on this computer.${cannotCheck}`,
      looked: [],
      facts,
      blocksRun: false,
    }
  if (unsure.length === 0 && blocked.length > 0)
    return {
      state: "unsure",
      sentence:
        `This recipe says it needs ${quoted(blocked.map((need) => need.fact))}, and I could not check — ` +
        `something on this computer blocked me from looking (a locked file, or a folder I am not allowed ` +
        `to read). That is not the same as it being missing, so I will not stand in the way of the cook.`,
      looked: [...new Set(blocked.flatMap((need) => need.looked))],
      facts,
      blocksRun: false,
    }
  return {
    state: "unsure",
    sentence:
      `This recipe says it needs ${quoted(unsure.map((need) => need.fact))}. I have no way to check that, so ` +
      `I will not stand in the way — if it turns out not to be there, the run itself will say so.` +
      (blocked.length > 0
        ? ` It also names ${quoted(blocked.map((need) => need.fact))}, which I tried to check and could not.`
        : ""),
    looked: [],
    facts,
    blocksRun: false,
  }
}

export type DeclaredState = "unreadable" | "none" | "declared"

export interface DeclaredView {
  readonly state: DeclaredState
  readonly files: readonly string[]
  readonly sentence: string
  readonly advice: string
}

export function describeDeclared(source: SourceInfo | undefined): DeclaredView {
  if (!source)
    return {
      state: "unreadable",
      files: [],
      sentence: "I could not read this recipe's file, so I cannot tell you what a finished run should leave behind.",
      advice: "",
    }
  const files = source.produces.map((entry) => authorText(entry, 120)).filter((entry) => entry !== "")
  if (files.length === 0)
    return {
      state: "none",
      files,
      sentence:
        "This recipe does not name any file a finished run should leave behind, so afterwards I will not be " +
        "able to tell you whether it worked.",
      advice:
        "Add the file names below — for example report.md — and NovaClaw will check them for you every time " +
        "you run this recipe.",
    }
  return {
    state: "declared",
    files,
    sentence: `When this finishes, NovaClaw will look for ${quoted(files)} in the work folder and tell you what it found.`,
    advice: "",
  }
}


export interface VerdictRow {
  readonly declared: string
  readonly path: string
  readonly outcome: Outcome
  readonly reason?: UnknownReason
  readonly checked: string
  readonly size: string
}

export interface VerdictView {
  readonly verdict: Verdict
  readonly label: string
  readonly subject: "this run" | "this NovaClaw" | "the model" | "nothing we could see"
  readonly isFault: boolean
  readonly tone: "good" | "bad" | "neutral" | "unsure"
  readonly meaning: string
  readonly advice: string
  readonly summary: string
  readonly rows: readonly VerdictRow[]
  readonly directory: string
  readonly at: number
}

const bytes = (value: number | undefined): string => {
  if (value === undefined) return ""
  if (value < 1024) return `${value} bytes`
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

const toRow = (check: VerifyCheckInfo): VerdictRow => ({
  declared: authorText(check.declared, 120),
  path: authorText(check.path, 120),
  outcome: check.outcome,
  ...(check.reason ? { reason: check.reason } : {}),
  checked: authorText(check.checked, 200),
  size: bytes(check.bytes),
})

export function describeVerdict(result: VerifyResultInfo): VerdictView {
  const rows = result.checks.map(toRow)
  const base = {
    verdict: result.verdict,
    summary: authorText(result.summary, 1000),
    rows,
    directory: result.directory,
    at: result.at,
  }
  switch (result.verdict) {
    case "working":
      return {
        ...base,
        label: "Worked",
        subject: "this run",
        isFault: false,
        tone: "good",
        meaning: `Everything this recipe said it would leave behind is there: ${quoted(
          rows.filter((row) => row.outcome === "met").map((row) => row.path || row.declared),
        )}.`,
        advice: "Open the work folder to use what it made.",
      }
    case "not-working":
      return {
        ...base,
        label: "Did not work",
        subject: "this NovaClaw",
        isFault: true,
        tone: "bad",
        meaning: `This recipe should have left ${quoted(
          rows.filter((row) => row.outcome === "unmet").map((row) => row.declared),
        )} behind, and I looked in the work folder and did not find what it promised.`,
        advice:
          "Run the “Install health check” recipe to see what this computer can actually do, or open the " +
          "chat for this run and read where it stopped.",
      }
    case "not-available":
      return {
        ...base,
        label: "Not available here",
        subject: "the model",
        isFault: false,
        tone: "neutral",
        meaning:
          "The AI model you ran this with cannot do this at all — it cannot use tools, so it could never " +
          "have written a file. Nothing is broken on this computer.",
        advice: "Run it again with a model that can use tools, and this check will mean something.",
      }
    default: {
      const noPostcondition = rows.length === 0
      if (result.cookState === "blocked")
        return {
          ...base,
          label: "Couldn't run",
          subject: "the model",
          isFault: false,
          tone: "unsure",
          meaning:
            "This run never reached the AI model, so it never actually did anything on this computer — " +
            (rows[0]?.checked ?? "the model did not answer.") +
            " There is nothing here for me to check, and nothing here points at a problem with this " +
            "computer or with your NovaClaw.",
          advice:
            "Start your model server again, or pick a model that is running, and cook this recipe once " +
            "more. Everything else is still fine.",
        }
      if (result.cookState === "stopped")
        return {
          ...base,
          label: "Stopped early",
          subject: "this run",
          isFault: false,
          tone: "unsure",
          meaning:
            "This run was stopped before it finished, so anything missing is work that never happened " +
            "rather than work that failed. That tells us nothing about this computer either way.",
          advice: "Run it again and let it finish, and I will be able to tell you what it made.",
        }
      return {
        ...base,
        label: "Can't tell",
        subject: "nothing we could see",
        isFault: false,
        tone: "unsure",
        meaning: noPostcondition
          ? "This recipe does not name any file a finished run leaves behind, so there was nothing for me to " +
            "check. That is not a pass and not a failure — I simply have no way to know."
          : "I could not check this run, so I am not going to guess. That is not a pass and not a failure.",
        advice: noPostcondition
          ? "Add the names of the files this recipe should produce, and I can check them for you next time."
          : "Read the chat for this run to see what happened, or run it again into a folder you can open.",
      }
    }
  }
}


export interface CookRecord {
  readonly slug: string
  readonly directory: string
  readonly sessionID: string
  readonly at: number
  readonly model?: string
}

const cooks = new Map<string, CookRecord>()

export const rememberCook = (record: CookRecord): void => {
  cooks.set(record.slug, record)
}

export const lastCook = (slug: string): CookRecord | undefined => cooks.get(slug)

export const forgetCook = (slug?: string): void => {
  if (slug === undefined) cooks.clear()
  else cooks.delete(slug)
}


export interface ImportPreview {
  readonly ok: boolean
  readonly problem: string
  readonly name: string
  readonly description: string
  readonly needs: readonly string[]
  readonly produces: readonly string[]
  readonly body: string
  readonly bytes: number

  readonly unmodelled: readonly string[]
}

export const IMPORT_CAP = RECIPE_DOCUMENT_CAP

export function previewImport(source: string): ImportPreview {
  const empty = {
    name: "",
    description: "",
    needs: [] as string[],
    produces: [] as string[],
    body: "",
    bytes: new TextEncoder().encode(source).length,
    unmodelled: [] as string[],
  }
  try {
    const document = parseRecipeDocument(source)
    const known = new Set(["version", "name", "description", "prompt", "needs", "produces", "officers"])
    return {
      ok: true,
      problem: "",
      bytes: empty.bytes,
      name: authorText(document.name, 160),
      description: authorText(document.description, 800),
      needs: (document.needs ?? []).map((value) => authorText(value, 160)),
      produces: (document.produces ?? []).map((value) => authorText(value, 160)),
      body: authorBody(document.prompt),
      unmodelled: Object.keys(document)
        .filter((key) => !known.has(key))
        .map((key) => authorText(key, 160)),
    }
  } catch (cause) {
    return { ...empty, ok: false, problem: cause instanceof Error ? cause.message : String(cause) }
  }
}

export function exportFilename(slug: string): string {
  const safe = slug
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
  return `${safe || "recipe"}.nova`
}

export function describeExport(view: RecipeView): string {
  const carried =
    view.assets.length === 0
      ? "its recipe.json"
      : `its recipe.json and ${view.assets.length} asset${view.assets.length === 1 ? "" : "s"}`
  return `This ZIP carries the complete recipe folder — ${carried}, with every byte preserved. Anybody can import it into their own NovaClaw.`
}
