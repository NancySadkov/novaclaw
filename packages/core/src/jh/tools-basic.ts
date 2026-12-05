export * as JhBasicTools from "./tools-basic"


import { Directory } from "../util/directory"
import { Effect } from "effect"
import fs from "node:fs"
import path from "node:path"
import type { JhStep } from "./step"
import type { JhProcessRunner } from "./process-runner"

export interface Observation {
  readonly ok: boolean
  readonly output: string
  readonly artifacts: ReadonlyMap<string, string>
}

export interface Executor {
  readonly run: (input: {
    readonly tool: string
    readonly args: Readonly<Record<string, unknown>>
    readonly produces: ReadonlyArray<JhStep.ArtifactRef>
    readonly cwd: string
  }) => Effect.Effect<Observation>
}

export const TOOL_NAMES: ReadonlyArray<string> = [
  "write_file",
  "append_file",
  "edit_file",
  "replace_lines",
  "read_file",
  "run",
  "note",
  "git_revert",
]

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const noArtifacts: ReadonlyMap<string, string> = new Map()
const obs = (ok: boolean, output: string, artifacts: ReadonlyMap<string, string> = noArtifacts): Observation => ({
  ok,
  output,
  artifacts,
})
const badArgs = (tool: string, shape: string): Observation => obs(false, `${tool} expects ${shape}`)

const BINARY_SAMPLE_BYTES = 8 * 1024
function isBinaryFile(target: string): boolean {
  let fd: number | undefined
  try {
    fd = fs.openSync(target, "r")
    const sample = Buffer.allocUnsafe(BINARY_SAMPLE_BYTES)
    const read = fs.readSync(fd, sample, 0, sample.length, 0)
    if (read === 0) return false
    const bytes = sample.subarray(0, read)
    if (bytes.includes(0)) return true
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(bytes)
    } catch {
      return true
    }
    let controls = 0
    for (const byte of bytes) if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) controls += 1
    return controls / read > 0.1
  } catch {
    return false
  } finally {
    if (fd !== undefined)
      try {
        fs.closeSync(fd)
      } catch {}
  }
}

const shellQuote = (value: string): string => `'${value.replaceAll("'", `'"'"'`)}'`
function binaryHint(tool: string, p: string): Observation {
  const quoted = shellQuote(p)
  return obs(
    false,
    `${tool} refused ${p}: this is binary data, so decoding it as text could corrupt it. Use run with \`file --brief -- ${quoted}\` to identify the format and \`hexdump -C -n 4096 -- ${quoted}\` to inspect a bounded slice (add \`-s OFFSET\`; never dump an entire large image). To patch bytes without loading or rewriting the whole file, pipe exact bytes to \`dd of=${quoted} bs=1 seek=OFFSET conv=notrunc\`, then verify the same bounded slice.`,
  )
}

function safePath(cwd: string, rel: string): string | undefined {
  if (path.isAbsolute(rel)) return undefined
  if (rel.split(/[\\/]/).includes("..")) return undefined
  const target = path.resolve(cwd, rel)
  return target.startsWith(path.resolve(cwd)) ? target : undefined
}

function assignFirst(
  produces: ReadonlyArray<JhStep.ArtifactRef>,
  pred: (r: JhStep.ArtifactRef) => boolean,
  content: string,
): ReadonlyMap<string, string> {
  const ref = produces.find(pred)
  return ref ? new Map([[ref.id, content]]) : noArtifacts
}

function writeFile(input: {
  args: Readonly<Record<string, unknown>>
  produces: ReadonlyArray<JhStep.ArtifactRef>
  cwd: string
}): Observation {
  const { path: p, content } = input.args
  if (typeof p !== "string" || typeof content !== "string")
    return badArgs("write_file", "{path: string, content: string}")
  const target = safePath(input.cwd, p)
  if (!target) return obs(false, `write_file refused unsafe path "${p}" (absolute or contains "..")`)
  if (isBinaryFile(target)) return binaryHint("write_file", p)
  try {
    Directory.ensureSync(path.dirname(target))
    fs.writeFileSync(target, content, "utf8")
  } catch (e) {
    return obs(false, `write_file failed: ${messageOf(e)}`)
  }
  return obs(
    true,
    `wrote ${Buffer.byteLength(content, "utf8")} bytes to ${p}`,
    assignFirst(input.produces, (r) => r.type === "file", content),
  )
}

function appendFile(input: {
  args: Readonly<Record<string, unknown>>
  produces: ReadonlyArray<JhStep.ArtifactRef>
  cwd: string
}): Observation {
  const { path: p, content } = input.args
  if (typeof p !== "string" || typeof content !== "string")
    return badArgs("append_file", "{path: string, content: string}")
  if (content === "") return obs(false, "append_file: content is empty — nothing to append")
  const target = safePath(input.cwd, p)
  if (!target) return obs(false, `append_file refused unsafe path "${p}" (absolute or contains "..")`)
  if (isBinaryFile(target)) return binaryHint("append_file", p)
  try {
    Directory.ensureSync(path.dirname(target))
    let existing = ""
    try {
      existing = fs.readFileSync(target, "utf8")
    } catch {}
    const glue = existing === "" ? "" : existing.endsWith("\n\n") ? "" : existing.endsWith("\n") ? "\n" : "\n\n"
    const updated = existing + glue + content
    fs.writeFileSync(target, updated, "utf8")
    return obs(
      true,
      `appended ${Buffer.byteLength(content, "utf8")} bytes to ${p} (file is now ${updated.split("\n").length} lines)`,
      assignFirst(input.produces, (r) => r.type === "file", updated),
    )
  } catch (e) {
    return obs(false, `append_file failed: ${messageOf(e)}`)
  }
}

const normLine = (l: string, tier: number): string => {
  let x = l.replace(/\r$/, "").replace(/[ \t]+$/, "")
  if (tier >= 2) x = x.replace(/^[ \t]+/, "")
  if (tier >= 3) x = x.replace(/\s+/g, " ").trim()
  return x
}
type EditMatch =
  | { readonly kind: "ok"; readonly updated: string; readonly tier: number }
  | { readonly kind: "multi"; readonly count: number; readonly tier: number }
  | { readonly kind: "miss" }
function matchEdit(content: string, oldStr: string, newStr: string): EditMatch {
  if (oldStr === "") return { kind: "miss" }
  const exact = content.split(oldStr).length - 1
  if (exact === 1) return { kind: "ok", updated: content.replace(oldStr, newStr), tier: 0 }
  if (exact > 1) return { kind: "multi", count: exact, tier: 0 }
  const cLines = content.split("\n")
  const oLines = oldStr.split("\n")
  for (const tier of [1, 2, 3]) {
    const cn = cLines.map((l) => normLine(l, tier))
    const on = oLines.map((l) => normLine(l, tier))
    const k = on.length
    const at: number[] = []
    for (let i = 0; i + k <= cn.length; i++) {
      let hit = true
      for (let j = 0; j < k; j++)
        if (cn[i + j] !== on[j]) {
          hit = false
          break
        }
      if (hit) at.push(i)
    }
    if (at.length === 1) {
      const i = at[0]!
      const updated = [...cLines.slice(0, i), ...newStr.split("\n"), ...cLines.slice(i + k)].join("\n")
      return { kind: "ok", updated, tier }
    }
    if (at.length > 1) return { kind: "multi", count: at.length, tier }
  }
  return { kind: "miss" }
}
function nearestLine(content: string, oldStr: string): string {
  const target = (oldStr.split("\n")[0] ?? "").trim()
  if (target === "") return ""
  const commonPrefix = (a: string, b: string): number => {
    let n = 0
    while (n < a.length && n < b.length && a[n] === b[n]) n++
    return n
  }
  let best = ""
  let bestScore = -1
  for (const l of content.split("\n")) {
    const t = l.trim()
    if (t === "") continue
    const score = commonPrefix(t, target) + (t.includes(target) || target.includes(t) ? 1000 : 0)
    if (score > bestScore) {
      bestScore = score
      best = t
    }
  }
  return best
}

function editFile(input: {
  args: Readonly<Record<string, unknown>>
  produces: ReadonlyArray<JhStep.ArtifactRef>
  cwd: string
}): Observation {
  const { path: p, old_string: oldStr, new_string: newStr } = input.args
  if (typeof p !== "string" || typeof oldStr !== "string" || typeof newStr !== "string")
    return badArgs("edit_file", "{path: string, old_string: string, new_string: string}")
  const target = safePath(input.cwd, p)
  if (!target) return obs(false, `edit_file refused unsafe path "${p}" (absolute or contains "..")`)
  if (isBinaryFile(target)) return binaryHint("edit_file", p)
  let content: string
  try {
    content = fs.readFileSync(target, "utf8")
  } catch {
    let present = ""
    try {
      present = fs.readdirSync(input.cwd).join(", ")
    } catch {}
    return obs(false, `file not found: ${p} — files present: ${present}`)
  }
  const m = matchEdit(content, oldStr, newStr)
  if (m.kind === "multi")
    return obs(
      false,
      `old_string occurs ${m.count} times in ${p} — provide a longer, UNIQUE snippet so exactly one match is edited`,
    )
  if (m.kind === "miss") {
    const near = nearestLine(content, oldStr)
    const hint = near ? ` The nearest line in the file is: '${near}' — copy it EXACTLY (including indentation).` : ""
    return obs(
      false,
      `old_string not found in ${p} — the file's ACTUAL current content is shown in the context above; copy the exact text to replace.${hint}`,
    )
  }
  try {
    fs.writeFileSync(target, m.updated, "utf8")
  } catch (e) {
    return obs(false, `edit_file failed: ${messageOf(e)}`)
  }
  const note =
    m.tier > 0
      ? ` (matched with ${m.tier === 1 ? "whitespace" : m.tier === 2 ? "indentation" : "whitespace-collapsed"} normalization)`
      : ""
  return obs(
    true,
    `edited ${p}: -${oldStr.length} +${newStr.length} chars${note}`,
    assignFirst(input.produces, (r) => r.type === "file", m.updated),
  )
}

function replaceLines(input: {
  args: Readonly<Record<string, unknown>>
  produces: ReadonlyArray<JhStep.ArtifactRef>
  cwd: string
}): Observation {
  const { path: p, first_line: first, last_line: last, new_content: repl } = input.args
  if (typeof p !== "string" || typeof first !== "number" || typeof last !== "number" || typeof repl !== "string")
    return badArgs("replace_lines", "{path: string, first_line: number, last_line: number, new_content: string}")
  if (!Number.isInteger(first) || !Number.isInteger(last))
    return obs(false, "replace_lines: first_line and last_line must be integers")
  const target = safePath(input.cwd, p)
  if (!target) return obs(false, `replace_lines refused unsafe path "${p}" (absolute or contains "..")`)
  if (isBinaryFile(target)) return binaryHint("replace_lines", p)
  let content: string
  try {
    content = fs.readFileSync(target, "utf8")
  } catch {
    return obs(false, `file not found: ${p} — use write_file to create it first`)
  }
  const lines = content.split("\n")
  const n = lines.length
  if (first < 1 || last < first || last > n)
    return obs(
      false,
      `replace_lines out of range: ${p} has ${n} lines; you gave first_line=${first} last_line=${last} (need 1 ≤ first_line ≤ last_line ≤ ${n}). The workspace listing shows the current line numbers.`,
    )
  const removed = lines.slice(first - 1, last).join("\n")
  const updated = [...lines.slice(0, first - 1), ...repl.split("\n"), ...lines.slice(last)].join("\n")
  try {
    fs.writeFileSync(target, updated, "utf8")
  } catch (e) {
    return obs(false, `replace_lines failed: ${messageOf(e)}`)
  }
  const echo = removed.length > 240 ? removed.slice(0, 240) + "…" : removed
  return obs(
    true,
    `replaced lines ${first}-${last} in ${p} (was: ${JSON.stringify(echo)})`,
    assignFirst(input.produces, (r) => r.type === "file", updated),
  )
}

function readFile(input: {
  args: Readonly<Record<string, unknown>>
  produces: ReadonlyArray<JhStep.ArtifactRef>
  cwd: string
}): Observation {
  const { path: p } = input.args
  if (typeof p !== "string") return badArgs("read_file", "{path: string}")
  const target = safePath(input.cwd, p)
  if (!target) return obs(false, `read_file refused unsafe path "${p}"`)
  if (isBinaryFile(target)) return binaryHint("read_file", p)
  try {
    let content = fs.readFileSync(target, "utf8")
    if (content.length > 65_536) content = content.slice(0, 65_536) + "…[truncated]"
    return obs(
      true,
      content,
      assignFirst(input.produces, () => true, content),
    )
  } catch (e) {
    return obs(false, `read_file failed: ${messageOf(e)}`)
  }
}

function note(input: {
  args: Readonly<Record<string, unknown>>
  produces: ReadonlyArray<JhStep.ArtifactRef>
}): Observation {
  const { text } = input.args
  if (typeof text !== "string") return badArgs("note", "{text: string}")
  return obs(
    true,
    text,
    assignFirst(input.produces, (r) => r.type === "note" || r.type === "text", text),
  )
}

export function basicExecutor(runner: JhProcessRunner.Runner, opts?: { readonly runTimeoutMs?: number }): Executor {
  const runTimeoutMs = opts?.runTimeoutMs ?? 60_000
  return {
    run: (input) => {
      switch (input.tool) {
        case "write_file":
          return Effect.succeed(writeFile(input))
        case "append_file":
          return Effect.succeed(appendFile(input))
        case "edit_file":
          return Effect.succeed(editFile(input))
        case "replace_lines":
          return Effect.succeed(replaceLines(input))
        case "read_file":
          return Effect.succeed(readFile(input))
        case "note":
          return Effect.succeed(note(input))
        case "run": {
          const command = input.args.command
          if (typeof command !== "string") return Effect.succeed(badArgs("run", "{command: string}"))
          return runner.run({ command, cwd: input.cwd, timeoutMs: runTimeoutMs }).pipe(
            Effect.map((r) =>
              obs(
                r.exitCode === 0 && !r.timedOut,
                r.timedOut
                  ?
                    `command timed out after ${runTimeoutMs}ms and was KILLED — your program did not terminate. If this command RUNS a program, that program most likely has an INFINITE LOOP (or reads input it never gets): add an iteration BOUND to every loop, print progress, recompile, and re-run.${r.output.trim() ? `\n${r.output}` : ""}`
                  : r.exitCode === 0
                    ? r.output
                    :
                      `command exited with non-zero code ${r.exitCode}${r.output.trim() ? `\n${r.output}` : " and produced NO output — this is a runtime CRASH (a bug in the program's logic: out-of-bounds array, integer overflow, or a bad pointer). Fix the SOURCE code and recompile; do NOT just re-run the same binary."}`,
                assignFirst(input.produces, (ref) => ref.type === "command_output", r.output),
              ),
            ),
          )
        }
        default:
          return Effect.succeed(obs(false, `unknown tool "${input.tool}"; available: ${TOOL_NAMES.join(", ")}`))
      }
    },
  }
}
