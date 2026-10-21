export * as RecipeVerify from "./recipe-verify"

import fs from "node:fs/promises"
import path from "node:path"
import { UnknownReason } from "@novaclaw/schema/unknown-reason"
import { displayPath } from "./util/path"


export type Outcome = "met" | "unmet" | "unknown"

export interface Check {
  readonly declared: string
  readonly outcome: Outcome
  readonly reason?: UnknownReason.Reason
  readonly looked?: string
  readonly checked: string
  readonly bytes?: number
}

export type Verdict = "working" | "not-working" | "not-available" | "unknown"

export interface Receipt {
  readonly recipe: string
  readonly directory: string
  readonly verdict: Verdict
  readonly checks: readonly Check[]
  readonly at: number
  readonly cook?: CookOutcome
}

export interface CookOutcome {
  readonly state: "ran" | "blocked" | "stopped"
  readonly why?: string
}

export interface CookingModel {
  readonly label: string
  readonly tools: boolean
}


export const READ_CAP = 4 * 1024 * 1024

export const relativeInside = (entry: string): string | undefined => {
  const trimmed = entry.trim()
  if (trimmed === "" || trimmed.length > 200) return undefined
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return undefined
  if (/^[a-zA-Z]:/.test(trimmed)) return undefined
  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) return undefined
  const segments = trimmed
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".")
  if (segments.length === 0 || segments.length > 8) return undefined
  if (segments.some((segment) => segment === "..")) return undefined
  return segments.join("/")
}


interface Shape {
  readonly describe: string
  readonly ok: (bytes: Buffer) => boolean
}

const startsWith = (bytes: Buffer, magic: readonly number[]) =>
  bytes.length >= magic.length && magic.every((byte, index) => bytes[index] === byte)

const text = (bytes: Buffer) => bytes.subarray(0, 64 * 1024).toString("utf8")

const html: Shape = {
  describe: "exists and is an HTML document",
  ok: (bytes) => /<html\b|<!doctype\s+html/i.test(text(bytes)),
}

const rows = (bytes: Buffer, delimiter: string): boolean => {
  const lines = text(bytes)
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
  return lines.length >= 2 && lines[0]!.includes(delimiter)
}

const SHAPES: Readonly<Record<string, Shape>> = {
  html,
  htm: html,
  svg: { describe: "exists and is an SVG image", ok: (bytes) => /<svg[\s>]/i.test(text(bytes)) },
  json: {
    describe: "exists and parses as JSON",
    ok: (bytes) => {
      try {
        JSON.parse(bytes.toString("utf8"))
        return true
      } catch {
        return false
      }
    },
  },
  csv: { describe: "exists and has a header row and at least one data row", ok: (bytes) => rows(bytes, ",") },
  tsv: { describe: "exists and has a header row and at least one data row", ok: (bytes) => rows(bytes, "\t") },
  md: { describe: "exists and is not blank", ok: (bytes) => text(bytes).trim().length > 0 },
  txt: { describe: "exists and is not blank", ok: (bytes) => text(bytes).trim().length > 0 },
  png: { describe: "exists and begins with a PNG header", ok: (b) => startsWith(b, [0x89, 0x50, 0x4e, 0x47]) },
  jpg: { describe: "exists and begins with a JPEG header", ok: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  jpeg: { describe: "exists and begins with a JPEG header", ok: (b) => startsWith(b, [0xff, 0xd8, 0xff]) },
  gif: { describe: "exists and begins with a GIF header", ok: (b) => startsWith(b, [0x47, 0x49, 0x46, 0x38]) },
  webp: {
    describe: "exists and begins with a WebP header",
    ok: (b) => startsWith(b, [0x52, 0x49, 0x46, 0x46]) && b.subarray(8, 12).toString("latin1") === "WEBP",
  },
  bmp: { describe: "exists and begins with a BMP header", ok: (b) => startsWith(b, [0x42, 0x4d]) },
}

const ANY: Shape = { describe: "exists and is not empty", ok: () => true }

const shapeFor = (relative: string): Shape => {
  const extension = path.extname(relative).slice(1).toLowerCase()
  return SHAPES[extension] ?? ANY
}


const unknown = (declared: string, reason: UnknownReason.Reason, checked: string): Check => ({
  declared,
  outcome: "unknown",
  reason,
  checked,
})

const checkOne = async (directory: string, declared: string): Promise<Check> => {
  const relative = relativeInside(declared)
  if (relative === undefined)
    return unknown(
      declared,
      "not-measured",
      "I did not look: that is not a plain file name inside the folder this recipe cooked in",
    )
  const full = path.join(directory, relative)
  const stat = await fs.stat(full).then(
    (value) => ({ value }),
    (error: NodeJS.ErrnoException) => ({ error }),
  )
  if ("error" in stat) {
    if (stat.error.code === "ENOENT" || stat.error.code === "ENOTDIR")
      return { declared, outcome: "unmet", looked: relative, checked: "there is nothing at that name" }
    return unknown(declared, "measurement-failed", `I could not read that path (${stat.error.code ?? "unknown error"})`)
  }
  if (!stat.value.isFile())
    return { declared, outcome: "unmet", looked: relative, checked: "there is a folder, not a file, at that name" }
  const bytes = stat.value.size
  if (bytes === 0) return { declared, outcome: "unmet", looked: relative, checked: "the file is there but it is empty" }

  const shape = shapeFor(relative)
  if (shape === ANY || bytes > READ_CAP)
    return { declared, outcome: "met", looked: relative, checked: ANY.describe, bytes }
  const content = await fs.readFile(full).catch(() => undefined)
  if (content === undefined)
    return unknown(declared, "measurement-failed", "the file is there, but I could not read it back")
  return {
    declared,
    outcome: shape.ok(content) ? "met" : "unmet",
    looked: relative,
    checked: shape.ok(content) ? shape.describe : `it is there, but it is not what \`${relative}\` should be`,
    bytes,
  }
}

export interface Input {
  readonly recipeName: string
  readonly directory: string
  readonly declares: readonly string[]
  readonly model?: CookingModel
  readonly cook?: CookOutcome
  readonly now?: () => number
}


const REASON_FOR: Readonly<Record<"blocked" | "stopped", UnknownReason.Reason>> = {
  blocked: "measurement-failed",
  stopped: "incomplete",
}

const HOUSE_REASON: Readonly<Record<"blocked" | "stopped", string>> = {
  blocked: "The model never answered.",
  stopped: "It was stopped before it finished.",
}

const period = (text: string) => (/[.!?…]$/.test(text) ? text : `${text}.`)

const soften = (checks: readonly Check[], cook: CookOutcome | undefined): readonly Check[] => {
  if (cook === undefined || cook.state === "ran") return checks
  const reason = REASON_FOR[cook.state]
  const why = period(cook.why?.trim() || HOUSE_REASON[cook.state])
  return checks.map((check) =>
    check.outcome === "unmet"
      ? {
          declared: check.declared,
          outcome: "unknown" as const,
          reason,
          ...(check.looked ? { looked: check.looked } : {}),
          checked: why,
        }
      : check,
  )
}

export const verify = async (input: Input): Promise<Receipt> => {
  const at = (input.now ?? Date.now)()
  const base = { recipe: input.recipeName, directory: input.directory, at, ...(input.cook ? { cook: input.cook } : {}) }

  if (input.model !== undefined && !input.model.tools)
    return {
      ...base,
      verdict: input.declares.length === 0 ? "unknown" : "not-available",
      checks: input.declares.map((declared) =>
        unknown(declared, "not-applicable", `${input.model!.label} cannot call tools, so it cannot write a file`),
      ),
    }

  const reachable = await fs.stat(input.directory).then(
    (stat) => stat.isDirectory(),
    () => false,
  )
  if (!reachable)
    return {
      ...base,
      verdict: "unknown",
      checks: input.declares.map((declared) =>
        unknown(declared, "not-measured", "there is no folder to look in — nothing has cooked here"),
      ),
    }

  const checks: Check[] = []
  for (const declared of input.declares) checks.push(await checkOne(input.directory, declared))
  const softened = soften(checks, input.cook)
  return { ...base, verdict: verdictOf(softened), checks: softened }
}

export const verdictOf = (checks: readonly Check[]): Verdict => {
  if (checks.some((check) => check.outcome === "unmet")) return "not-working"
  if (checks.some((check) => check.outcome === "met")) return "working"
  if (checks.some((check) => check.reason === "not-applicable")) return "not-available"
  return "unknown"
}


const clip = (value: string) => (value.length > 60 ? `${value.slice(0, 59)}…` : value)

const list = (values: readonly string[]) =>
  values.length <= 1 ? (values[0] ?? "") : `${values.slice(0, -1).join(", ")} and ${values[values.length - 1]}`

const findings = (checks: readonly Check[]): string => {
  const distinct = [...new Set(checks.map((check) => check.checked))]
  if (distinct.length === 1) return distinct[0]!
  return checks.map((check) => `${check.looked ?? clip(check.declared)} — ${check.checked}`).join("; ")
}

export const summary = (receipt: Receipt): string => {
  const unmet = receipt.checks.filter((check) => check.outcome === "unmet")
  const met = receipt.checks.filter((check) => check.outcome === "met")
  const unsure = receipt.checks.filter((check) => check.outcome === "unknown")
  const notApplicable = unsure.filter((check) => check.reason === "not-applicable")
  const name = `“${receipt.recipe}”`

  if (receipt.verdict === "not-available")
    return (
      `${name} — NOT AVAILABLE. ${notApplicable[0]?.checked ?? "This model cannot produce files"}, so there ` +
      `is nothing here for me to check. That is a limit of the model you cooked with, not a fault in this ` +
      `NovaClaw — run it again with a model that can use tools.`
    )

  const declaresNothing = receipt.checks.length === 0
  const hint =
    ` (This recipe also names no files a finished cook leaves behind, so add a “produces:” line and I ` +
    `can check it properly next time.)`
  if (receipt.cook?.state === "blocked" && receipt.verdict === "unknown")
    return (
      `${name} — I could not check this cook. ${period(receipt.cook.why?.trim() || HOUSE_REASON.blocked)} ` +
      `The recipe never got to run on this computer, so there is nothing here for me to judge — and ` +
      `nothing here says anything is wrong with this NovaClaw. Start the model server again, or pick a ` +
      `model that is running, and cook it once more.` +
      (declaresNothing ? hint : "")
    )

  if (receipt.cook?.state === "stopped" && receipt.verdict === "unknown")
    return (
      `${name} — I could not check this cook. ${period(receipt.cook.why?.trim() || HOUSE_REASON.stopped)} ` +
      `Anything missing from ${displayPath(receipt.directory)} is work that never happened rather than work that ` +
      `failed, so this tells us nothing about this NovaClaw either way. Run it again and let it finish.` +
      (declaresNothing ? hint : "")
    )

  if (receipt.verdict === "unknown")
    return declaresNothing
      ? `${name} — I cannot say whether this cook worked: the recipe does not name anything it produces. ` +
          `Add a “produces:” line naming the files a finished cook leaves behind (for example ` +
          `“produces: report.md”) and I can check it for you next time.`
      : `${name} — I could not check this cook: ${findings(unsure)}.`

  const verified = met.map((check) => `${check.looked} (${check.checked})`)
  const couldNot = unsure.length > 0 ? ` I could not check: ${list(unsure.map((check) => clip(check.declared)))}.` : ""

  if (receipt.verdict === "working")
    return (
      `${name} — WORKING. I checked ${met.length === 1 ? "the artifact" : `all ${met.length} artifacts`} ` +
      `it says it produces: ${list(verified)}.${couldNot}`
    )

  return (
    `${name} — NOT WORKING. It says it produces ${list(unmet.map((check) => clip(check.declared)))}, and in ` +
    `${displayPath(receipt.directory)} ${findings(unmet)}.` +
    (met.length > 0 ? ` (${list(verified)} did arrive.)` : "") +
    couldNot +
    ` Run the “Install health check” recipe to see what this machine can do, or open that folder and read ` +
    `the chat to see where the cook stopped.`
  )
}
