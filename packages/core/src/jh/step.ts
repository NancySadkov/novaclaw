export * as JhStep from "./step"


import { Schema } from "effect"

export const StepID = Schema.String.pipe(Schema.brand("Jh.StepID"))
export type StepID = typeof StepID.Type

export const ArtifactType = Schema.Literals(["file", "text", "note", "command_output"])
export type ArtifactType = typeof ArtifactType.Type

export const ArtifactRef = Schema.Struct({
  id: Schema.String,
  type: ArtifactType,
})
export type ArtifactRef = typeof ArtifactRef.Type

export const Check = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("compile"),
    command: Schema.String,
    timeoutMs: Schema.optional(Schema.Number),
  }),
  Schema.Struct({
    type: Schema.Literal("run"),
    command: Schema.String,
    expect: Schema.optional(Schema.String),
    timeoutMs: Schema.optional(Schema.Number),
  }),
  Schema.Struct({
    type: Schema.Literal("output_equals"),
    command: Schema.String,
    expected: Schema.String,
    timeoutMs: Schema.optional(Schema.Number),
  }),
  Schema.Struct({ type: Schema.Literal("file_exists"), path: Schema.String }),
  Schema.Struct({ type: Schema.Literal("artifact_present") }),
]).pipe(Schema.toTaggedUnion("type"))
export type Check = typeof Check.Type

export const Size = Schema.Literals(["atomic", "needs_decomposition"])
export type Size = typeof Size.Type

export const DifficultyPrior = Schema.Literals(["trivial", "moderate", "hard"])
export type DifficultyPrior = typeof DifficultyPrior.Type

export interface StepDraft {
  readonly goal: string
  readonly research_needed?: boolean | null
  readonly consumes?: ReadonlyArray<ArtifactRef> | null
  readonly produces?: ReadonlyArray<ArtifactRef> | null
  readonly tool?: string | null
  readonly args?: Readonly<Record<string, unknown>> | null
  readonly size: "atomic" | "needs_decomposition"
  readonly difficulty_prior?: DifficultyPrior | null
  readonly success?: string | null
  readonly check?: Check | null
  readonly assumptions?: ReadonlyArray<string> | null
  readonly substeps?: ReadonlyArray<StepDraft> | null
  readonly kind?: "analyze" | null
}
export const StepDraft = Schema.Struct({
  goal: Schema.String,
  research_needed: Schema.optional(Schema.NullOr(Schema.Boolean)),
  consumes: Schema.optional(Schema.NullOr(Schema.Array(ArtifactRef))),
  produces: Schema.optional(Schema.NullOr(Schema.Array(ArtifactRef))),
  tool: Schema.optional(Schema.NullOr(Schema.String)),
  args: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
  size: Size,
  difficulty_prior: Schema.optional(Schema.NullOr(DifficultyPrior)),
  success: Schema.optional(Schema.NullOr(Schema.String)),
  check: Schema.optional(Schema.NullOr(Check)),
  assumptions: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  substeps: Schema.optional(Schema.NullOr(Schema.Array(Schema.suspend((): Schema.Codec<StepDraft> => StepDraft)))),
  kind: Schema.optional(Schema.NullOr(Schema.Literal("analyze"))),
})

export const ARTIFACT_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/

export interface StructuralIssue {
  readonly severity: "error" | "warning"
  readonly code:
    | "empty_goal"
    | "atomic_with_substeps"
    | "compound_without_substeps"
    | "atomic_missing_tool"
    | "compound_with_tool"
    | "atomic_missing_args"
    | "atomic_missing_check"
    | "bad_artifact_id"
  readonly path: string
  readonly detail?: string
}

export function coerceDraftShape(value: unknown, fallbackGoal?: string, inSubstep = false): unknown {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map((v) => coerceDraftShape(v, fallbackGoal, inSubstep))
  const out: Record<string, unknown> = { ...(value as Record<string, unknown>) }
  for (const key of ["consumes", "produces", "assumptions"]) {
    if (out[key] != null && !Array.isArray(out[key])) out[key] = [out[key]]
  }
  if (out.substeps != null && !Array.isArray(out.substeps)) out.substeps = [out.substeps]
  if (Array.isArray(out.substeps)) {
    out.substeps = out.substeps.map((s) =>
      typeof s === "string" && s.trim() !== ""
        ? { goal: s.trim(), size: "atomic" }
        : coerceDraftShape(s, fallbackGoal, true),
    )
  }
  if (typeof out.name === "string" && out.tool === undefined) {
    out.tool = out.name
    delete out.name
    if (out.arguments !== undefined && out.args === undefined) {
      out.args = out.arguments
      delete out.arguments
    }
  }
  if (
    (out.goal === undefined || out.goal === null || out.goal === "") &&
    fallbackGoal !== undefined &&
    !inSubstep &&
    (out.tool !== undefined || out.substeps !== undefined)
  ) {
    out.goal = fallbackGoal
  }
  if (out.size === undefined || out.size === null) {
    if (Array.isArray(out.substeps) && out.substeps.length > 0) out.size = "needs_decomposition"
    else if (out.tool !== undefined) out.size = "atomic"
    else if (inSubstep && typeof out.goal === "string" && out.goal !== "") out.size = "atomic"
  }
  return out
}

const join = (base: string, seg: string): string => (base === "" ? seg : `${base}.${seg}`)

const hasTool = (draft: StepDraft): boolean => typeof draft.tool === "string" && draft.tool.trim() !== ""

export function structuralIssues(draft: StepDraft, path: string = ""): ReadonlyArray<StructuralIssue> {
  const issues: StructuralIssue[] = []
  const atomic = draft.size === "atomic"
  const substeps = draft.substeps ?? []

  if (draft.goal.trim() === "") {
    issues.push({ severity: "error", code: "empty_goal", path })
  }

  if (atomic) {
    if (substeps.length > 0) {
      issues.push({ severity: "error", code: "atomic_with_substeps", path })
    }
    if (!hasTool(draft)) {
      issues.push({ severity: "error", code: "atomic_missing_tool", path })
    }
    if (draft.args == null) {
      issues.push({ severity: "error", code: "atomic_missing_args", path })
    }
    if (draft.check == null) {
      issues.push({ severity: "warning", code: "atomic_missing_check", path })
    }
  } else {
    if (substeps.length === 0) {
      issues.push({ severity: "error", code: "compound_without_substeps", path })
    }
    if (hasTool(draft)) {
      issues.push({ severity: "error", code: "compound_with_tool", path })
    }
  }

  const checkRefs = (refs: ReadonlyArray<ArtifactRef> | null | undefined, which: "consumes" | "produces") => {
    refs?.forEach((ref, i) => {
      if (!ARTIFACT_ID_PATTERN.test(ref.id)) {
        issues.push({
          severity: "error",
          code: "bad_artifact_id",
          path: join(path, `${which}[${i}]`),
          detail: ref.id,
        })
      }
    })
  }
  checkRefs(draft.consumes, "consumes")
  checkRefs(draft.produces, "produces")

  substeps.forEach((sub, i) => {
    issues.push(...structuralIssues(sub, join(path, `substeps[${i}]`)))
  })

  return issues
}
