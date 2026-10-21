
import fs from "node:fs"
import path from "node:path"
import { spawnSync } from "node:child_process"

export const shippedW64devkitBin = (repoRoot: string): string =>
  path.join(repoRoot, "packages", "desktop", "resources", "third-party", "w64devkit", "bin")

export function candidateDirs(repoRoot: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const dirs = [shippedW64devkitBin(repoRoot)]
  const local = env["W64DEVKIT_HOME"]
  if (local) dirs.push(path.join(local, "bin"))
  dirs.push("C:\\soft\\w64devkit\\bin")
  const systemRoot = env["SystemRoot"] ?? env["SYSTEMROOT"]
  if (systemRoot) dirs.push(path.join(systemRoot, "System32"))
  return dirs
}

export interface ToolProbe {
  readonly args: readonly string[]
  readonly expect?: RegExp
}

export interface Resolution {
  readonly path: string
  readonly considered: ReadonlyArray<{ readonly path: string; readonly ok: boolean; readonly why: string }>
}

export class ToolNotFoundError extends Error {
  override readonly name = "BuildTools.ToolNotFoundError"
  constructor(
    readonly tool: string,
    readonly considered: Resolution["considered"],
  ) {
    super(
      `no ${tool} on this machine can do what the build needs.\n` +
        considered.map((item) => `  ${item.ok ? "ok  " : "no  "} ${item.path} — ${item.why}`).join("\n") +
        `\nPATH is deliberately not searched: a bare tool name resolves to whichever ${tool} a ` +
        `developer happens to have installed, and that is what broke the 0.1.66 release.`,
    )
  }
}

export type Runner = (file: string, args: readonly string[]) => { status: number | null; output: string }

const defaultRunner: Runner = (file, args) => {
  const result = spawnSync(file, [...args], { encoding: "utf8", windowsHide: true })
  return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` }
}

export function resolveTool(input: {
  readonly name: string
  readonly repoRoot: string
  readonly probe: ToolProbe
  readonly env?: NodeJS.ProcessEnv
  readonly run?: Runner
  readonly exists?: (file: string) => boolean
}): Resolution {
  const run = input.run ?? defaultRunner
  const exists = input.exists ?? ((file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true)
  const considered: Array<{ path: string; ok: boolean; why: string }> = []

  for (const dir of candidateDirs(input.repoRoot, input.env)) {
    const file = path.join(dir, input.name)
    if (!exists(file)) {
      considered.push({ path: file, ok: false, why: "not present" })
      continue
    }
    let result: { status: number | null; output: string }
    try {
      result = run(file, input.probe.args)
    } catch (error) {
      considered.push({ path: file, ok: false, why: `probe threw: ${String(error)}` })
      continue
    }
    if (result.status !== 0) {
      considered.push({ path: file, ok: false, why: `probe exited ${result.status ?? "null"}` })
      continue
    }
    if (input.probe.expect && !input.probe.expect.test(result.output)) {
      considered.push({ path: file, ok: false, why: `probe output did not match ${String(input.probe.expect)}` })
      continue
    }
    considered.push({ path: file, ok: true, why: "probe passed" })
    return { path: file, considered }
  }
  throw new ToolNotFoundError(input.name, considered)
}

export function resolveSevenZipArchiver(repoRoot: string, options?: { env?: NodeJS.ProcessEnv; run?: Runner }) {
  return resolveTool({
    name: "tar.exe",
    repoRoot,
    probe: { args: ["--version"], expect: /bsdtar|libarchive/i },
    ...(options?.env ? { env: options.env } : {}),
    ...(options?.run ? { run: options.run } : {}),
  })
}
