export * as JhVerifier from "./verifier"


import { Effect } from "effect"
import type { Presence } from "../presence"
import type { JhStep } from "./step"
import type { JhProcessRunner } from "./process-runner"
import { displayPath } from "../util/path"

export interface VerifyResult {
  readonly ok: boolean
  readonly detail: string
  readonly inconclusive?: boolean
  readonly runOutput?: string
}

export type Produced = "none_declared" | "present" | "missing"

export const DEFAULT_TIMEOUT_MS = 60_000
const DETAIL_CAP = 2_000

const normalizeCRLF = (s: string): string => s.replace(/\r\n/g, "\n")
const tail = (s: string, max = DETAIL_CAP): string => (s.length <= max ? s : s.slice(s.length - max))
const clip = (s: string, max: number): string => (s.length <= max ? s : s.slice(0, max) + "…")
const timeoutDetail = (ms: number): string =>
  `timed out after ${ms}ms and was KILLED — the command did not terminate. If it RUNS a program, that program most likely has an INFINITE LOOP (or reads input it never gets): add an iteration BOUND to every loop, print progress, recompile, and re-run.`

export function verify(input: {
  readonly check: JhStep.Check
  readonly cwd: string
  readonly runner: JhProcessRunner.Runner
  readonly fileExists: (relPath: string) => boolean
  readonly filePresence?: (relPath: string) => Presence.Answer
  readonly produced: Produced
  readonly defaultTimeoutMs?: number
}): Effect.Effect<VerifyResult> {
  const check = input.check
  switch (check.type) {
    case "artifact_present": {
      if (input.produced === "present") return Effect.succeed({ ok: true, detail: "" })
      if (input.produced === "missing")
        return Effect.succeed({ ok: false, detail: "declared produces missing or empty" })
      return Effect.succeed({
        ok: false,
        inconclusive: true,
        detail:
          "this step declared no `produces`, so an `artifact_present` check had NOTHING to check — passing " +
          "it would certify the step on zero evidence, and this says NOTHING about whether the work was " +
          "done. Make the step checkable: either declare in `produces` the artifact this step writes, or " +
          "give a `check` that RUNS something (`compile`, `run`, `output_equals`) or names a file " +
          "(`file_exists`).",
      })
    }
    case "file_exists": {
      const answer: Presence.Answer =
        input.filePresence?.(check.path) ?? (input.fileExists(check.path) ? "present" : "absent")
      if (answer === "present") return Effect.succeed({ ok: true, detail: "" })
      if (answer === "absent") return Effect.succeed({ ok: false, detail: `file not found: ${displayPath(check.path)}` })
      return Effect.succeed({
        ok: false,
        inconclusive: true,
        detail:
          `could not check ${displayPath(check.path)} — the check itself failed (the path could not be read: permissions, ` +
          `a symlink loop, or a drive that is not answering). This says NOTHING about whether the file is ` +
          `there. Fix the read, or write the file to a path you can read, then re-run this step.`,
      })
    }
    case "compile":
    case "run": {
      const timeoutMs = check.timeoutMs ?? input.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS
      return input.runner.run({ command: check.command, cwd: input.cwd, timeoutMs }).pipe(
        Effect.map((r): VerifyResult => {
          if (r.timedOut) return { ok: false, detail: timeoutDetail(timeoutMs) }
          const ran: { runOutput?: string } = check.type === "run" ? { runOutput: r.output } : {}
          if (r.exitCode !== 0) return { ok: false, detail: tail(r.output), ...ran }
          if (check.type === "run" && check.expect !== undefined && !r.output.includes(check.expect)) {
            return { ok: false, detail: tail(`expected output to contain "${check.expect}"; got: ${r.output}`), ...ran }
          }
          return { ok: true, detail: "", ...ran }
        }),
      )
    }
    case "output_equals": {
      const timeoutMs = check.timeoutMs ?? input.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS
      return input.runner.run({ command: check.command, cwd: input.cwd, timeoutMs }).pipe(
        Effect.map((r): VerifyResult => {
          if (r.timedOut) return { ok: false, detail: timeoutDetail(timeoutMs) }
          const got = normalizeCRLF(r.output).trim()
          const want = normalizeCRLF(check.expected).trim()
          if (r.exitCode !== 0)
            return {
              ok: false,
              runOutput: r.output,
              detail: tail(
                `the command FAILED — it exited ${r.exitCode ?? "non-zero"} instead of 0, so it did not run to ` +
                  `completion and its output is not a result` +
                  (got === want
                    ? ". The text it printed before failing DID match the expected output, so the computation is " +
                      "close: find why it exits non-zero (a crash, an abort, an uncaught error, or an explicit " +
                      "non-zero exit AFTER printing), fix that, and re-run."
                    : ".") +
                  `\n${r.output}`,
              ),
            }
          return got === want
            ? { ok: true, detail: "", runOutput: r.output }
            : { ok: false, detail: `expected ${clip(want, 200)}, got ${clip(got, 200)}`, runOutput: r.output }
        }),
      )
    }
  }
}
