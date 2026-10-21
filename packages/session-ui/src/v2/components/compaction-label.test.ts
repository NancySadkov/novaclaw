import { expect, test } from "bun:test"
import { unsummarizedFold } from "./compaction-label"

test("a fold that found no free slot says so instead of passing as an ordinary compaction", () => {
  expect(
    unsummarizedFold({ "compaction.mode": "deterministic", "compaction.summary.failure": "no-free-slot" }),
  ).toBe("no-slot")
  expect(unsummarizedFold({ "compaction.mode": "deterministic", "compaction.summary.failure": "slice-ended" })).toBe(
    "slice-ended",
  )
  expect(
    unsummarizedFold({ "compaction.mode": "deterministic", "compaction.summary.failure": "provider-error" }),
  ).toBe("unsummarized")
})

test("a summarized fold, a planned summary-less fold and a loop break keep their own labels", () => {
  expect(unsummarizedFold({ "compaction.mode": "semantic", "compaction.summary.failure": null })).toBeUndefined()
  expect(
    unsummarizedFold({ "compaction.mode": "deterministic", "compaction.summary.failure": "not-attempted" }),
  ).toBeUndefined()
  expect(
    unsummarizedFold({
      "compaction.mode": "deterministic",
      "compaction.break": true,
      "compaction.summary.failure": "no-free-slot",
    }),
  ).toBeUndefined()
  expect(unsummarizedFold(undefined)).toBeUndefined()
})
