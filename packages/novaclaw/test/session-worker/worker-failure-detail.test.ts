import { expect, test } from "bun:test"
import { failureDetail } from "../../src/session-worker/execution"
import { failureOf } from "../../src/session-worker/entrypoint"
import type * as SessionWorkerSupervisor from "../../src/session-worker/supervisor"


const outcomes: readonly SessionWorkerSupervisor.Outcome[] = [
  { type: "settled" },
  { type: "failed", classification: "worker-start", detail: "spawn ENOENT" },
  { type: "start-timeout" },
  { type: "memory-limit", heldBytes: 3000 * 1024 * 1024, limitBytes: 2048 * 1024 * 1024, metric: "commit" },
  { type: "protocol-error", detail: "worker message is not valid JSON" },
  { type: "stale-message" },
  { type: "exited", code: 42 },
  { type: "signaled", signal: "SIGKILL" },
  { type: "interrupted" },
]

test("a worker that exits non-zero and one killed by a signal say WHICH, and do not say the same thing", () => {
  const exited = failureDetail({ type: "exited", code: 42 })
  const signaled = failureDetail({ type: "signaled", signal: "SIGKILL" })

  expect(exited).toContain("42")
  expect(signaled).toContain("SIGKILL")
  expect(exited).not.toBe(signaled)

  expect(failureDetail({ type: "exited", code: 1 })).not.toBe(exited)
  expect(failureDetail({ type: "signaled", signal: "SIGTERM" })).not.toBe(signaled)
})

test("control: the arms that already carried their own detail are unchanged", () => {
  expect(failureDetail({ type: "failed", classification: "worker-start", detail: "spawn ENOENT" })).toBe(
    "worker-start: spawn ENOENT",
  )
  expect(failureDetail({ type: "failed", classification: "worker-start" })).toBe("worker-start")
  expect(
    failureDetail({ type: "memory-limit", heldBytes: 3000 * 1024 * 1024, limitBytes: 2048 * 1024 * 1024, metric: "commit" }),
  ).toContain("3000 MiB committed")
  expect(
    failureDetail({ type: "memory-limit", heldBytes: 3000 * 1024 * 1024, limitBytes: 2048 * 1024 * 1024, metric: "rss" }),
  ).toContain("3000 MiB resident")
  expect(failureDetail({ type: "protocol-error", detail: "worker message is not valid JSON" })).toContain(
    "worker message is not valid JSON",
  )
})

test("no two worker outcomes share a description, and none renders an empty one", () => {
  const rendered = outcomes.map(failureDetail)
  expect(rendered.filter((line) => line.length === 0)).toEqual([])
  expect(new Set(rendered).size).toBe(rendered.length)
  for (const outcome of outcomes) expect(failureDetail(outcome)).not.toBe(`session worker ${outcome.type}`)
})

test("a worker failure the model layer wrapped still names the layer that actually failed", () => {
  const wrapped = new Error(
    'Failed query: select count(*), sum("time_updated"), max("time_updated") from "session_message"\nparams: ses_geryon,384522',
    { cause: new Error("Value is too large to be represented as a JavaScript number: 9165175376700875") },
  )

  expect(failureOf(wrapped).detail).toContain("Value is too large to be represented as a JavaScript number")
  expect(failureDetail({ type: "failed", ...failureOf(wrapped) })).toContain("9165175376700875")
  expect(failureOf(new Error("Failed query: select 1")).classification).toBe("worker-failure")
  expect(failureOf(undefined).detail).toBe("unknown worker failure")
})
