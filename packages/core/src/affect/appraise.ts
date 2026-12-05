export * as AffectAppraise from "./appraise"

import type { NovaGarbClient } from "../novagarb/client"
import { AffectDictionary } from "./dictionary"
import type { AffectEngine } from "./engine"
import { AffectSensitivity } from "./sensitivity"

export const RELEVANT = 0.5
export const MAX_PICKED = 3
export const FALLBACK_GRADE: AffectSensitivity.Grade = "clear"

export interface Picked {
  readonly entry: AffectDictionary.Entry
  readonly relevance: number
  readonly grade: AffectSensitivity.Grade
}

type Classifier = Pick<NovaGarbClient.Client, "classify">

export type Perspective = "felt" | "written"

export const RELEVANCE_QUESTION: Record<Perspective, string> = {
  felt: "You feel {label} because of this.",
  written: "The author feels {label}.",
}
export const gradeQuestion = (word: string, perspective: Perspective = "felt") =>
  perspective === "felt" ? `How strongly do you feel ${word} here?` : `How strongly does the author feel ${word}?`

export const appraise = async (
  client: Classifier,
  input: {
    readonly text: string
    readonly entries: readonly AffectDictionary.Entry[]
    readonly perspective?: Perspective
    readonly signal?: AbortSignal
  },
): Promise<Picked[]> => {
  const perspective = input.perspective ?? "felt"
  const byWord = new Map(input.entries.map((entry) => [entry.word, entry]))
  if (byWord.size < 2 || input.text.trim() === "") return []
  const first = await client.classify(input.text, {
    labels: [...byWord.keys()],
    mode: "each",
    question: RELEVANCE_QUESTION[perspective],
    ...(input.signal === undefined ? {} : { signal: input.signal }),
  })
  const chosen = first.scores
    .filter((score) => score.score >= RELEVANT && byWord.has(score.label))
    .sort((left, right) => right.score - left.score)
    .slice(0, MAX_PICKED)
  const picked: Picked[] = []
  for (const score of chosen) {
    const second = await client.classify(input.text, {
      labels: [...AffectSensitivity.GRADES],
      mode: "one",
      question: gradeQuestion(score.label, perspective),
      model: first.model,
      ...(input.signal === undefined ? {} : { signal: input.signal }),
    })
    const top = second.scores[0]?.label
    picked.push({ entry: byWord.get(score.label)!, relevance: score.score, grade: AffectSensitivity.isGrade(top) ? top : FALLBACK_GRADE })
  }
  return picked
}

export const stimuliOf = (picked: readonly Picked[], input: { readonly subject?: string; readonly source: string }): AffectEngine.Stimulus[] =>
  picked.map((item) => AffectDictionary.stimulusOf(item.entry, item.grade, input))
