import { execFile } from "child_process"
import { createHash } from "crypto"
import fsSync from "fs"
import fs from "fs/promises"
import { tmpdir as osTmpdir } from "os"
import path from "path"
import { promisify } from "util"
import { pathToFileURL } from "url"
import { Effect } from "effect"
import { Repository } from "@novaclaw/core/repository"
import { tmpdir } from "./tmpdir"


const exec = promisify(execFile)

const TEMPLATE_PREFIX = "novaclaw-core-git-template-"
let templateHome: string | undefined
const templates = new Map<string, Promise<string>>()

function home(): string {
  if (templateHome !== undefined) return templateHome
  reapAbandonedTemplateRoots()
  const root = path.join(osTmpdir(), `${TEMPLATE_PREFIX}${process.pid}`)
  fsSync.rmSync(root, { recursive: true, force: true })
  fsSync.mkdirSync(root, { recursive: true })
  templateHome = root
  process.on("exit", () => {
    try {
      fsSync.rmSync(root, { recursive: true, force: true })
    } catch {
      // A teardown failure must never turn a green suite red — the reap above is the real mechanism.
    }
  })
  return root
}

function reapAbandonedTemplateRoots() {
  let entries: string[]
  try {
    entries = fsSync.readdirSync(osTmpdir())
  } catch {
    return
  }
  for (const entry of entries) {
    if (!entry.startsWith(TEMPLATE_PREFIX)) continue
    const pid = Number(entry.slice(TEMPLATE_PREFIX.length))
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue
    try {
      process.kill(pid, 0)
      continue
    } catch (error) {
      if ((error as { code?: string } | undefined)?.code === "EPERM") continue
    }
    try {
      fsSync.rmSync(path.join(osTmpdir(), entry), { recursive: true, force: true })
    } catch {
      // Another process may be reaping the same root; losing the race is fine.
    }
  }
}

function template(key: string, build: (directory: string) => Promise<void>) {
  let pending = templates.get(key)
  if (pending === undefined) {
    pending = (async () => {
      const directory = path.join(home(), key)
      await fs.mkdir(directory, { recursive: true })
      await build(directory)
      return directory
    })()
    templates.set(key, pending)
  }
  return pending
}

function digestOf(value: unknown) {
  return createHash("sha1").update(JSON.stringify(value)).digest("hex").slice(0, 12)
}

function copyTree(source: string, destination: string) {
  return fs.cp(source, destination, { recursive: true, preserveTimestamps: true })
}

async function configure(directory: string) {
  await git(directory, "config", "core.autocrlf", "false")
  await git(directory, "config", "core.fsmonitor", "false")
  await git(directory, "config", "commit.gpgsign", "false")
  await git(directory, "config", "user.email", "test@novaclaw.test")
  await git(directory, "config", "user.name", "Test")
}

function baseRepo() {
  return template("base", async (directory) => {
    await git(directory, "init")
    await configure(directory)
  })
}

export async function repo(
  destination: string,
  files: Readonly<Record<string, string>> = {},
  options: Readonly<{ commit?: boolean; origin?: string }> = {},
) {
  const entries = Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  if (options.commit === false && entries.length > 0)
    throw new Error("repo(): `commit: false` builds a repository with no commits, so it cannot carry files")
  const source =
    options.commit === false
      ? await baseRepo()
      : await template(`repo-${digestOf(entries)}`, async (directory) => {
          await copyTree(await baseRepo(), directory)
          for (const [file, content] of entries) {
            const target = path.join(directory, file)
            await fs.mkdir(path.dirname(target), { recursive: true })
            await fs.writeFile(target, content)
          }
          if (entries.length === 0) await git(directory, "commit", "--allow-empty", "-m", "root")
          else {
            await git(directory, "add", ".")
            await git(directory, "commit", "-m", "root")
          }
        })
  await fs.mkdir(destination, { recursive: true })
  await copyTree(source, destination)
  if (options.origin !== undefined) await git(destination, "remote", "add", "origin", options.origin)
  return destination
}

export async function gitRemote(root: string) {
  const source = await template(`remote-${digestOf("one\n")}`, async (directory) => {
    const origin = path.join(directory, "origin.git")
    const work = path.join(directory, "source")
    await git(directory, "init", "--bare", origin)
    await copyTree(await baseRepo(), work)
    await fs.writeFile(path.join(work, "README.md"), "one\n")
    await git(work, "add", "README.md")
    await git(work, "commit", "-m", "initial")
    await git(work, "branch", "-M", "main")
    await git(work, "remote", "add", "origin", pathToFileURL(origin).href)
    await git(work, "push", "-u", "origin", "main")
    await git(directory, "--git-dir", origin, "symbolic-ref", "HEAD", "refs/heads/main")
  })
  await fs.mkdir(root, { recursive: true })
  await copyTree(source, root)
  const origin = path.join(root, "origin.git")
  const work = path.join(root, "source")
  await git(work, "remote", "set-url", "origin", pathToFileURL(origin).href)
  return {
    root,
    source: work,
    remote: pathToFileURL(origin).href,
    reference: { ...Repository.parseRemote("git.example.test/owner/repo"), remote: pathToFileURL(origin).href },
  }
}

export function withRemote<A, E, R>(body: (fixture: Awaited<ReturnType<typeof gitRemote>>) => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.promise(async () => {
      const root = await tmpdir()
      return { root, fixture: await gitRemote(root.path) }
    }),
    (input) => body(input.fixture),
    (input) => Effect.promise(() => input.root[Symbol.asyncDispose]()),
  )
}

export async function commit(source: string, content: string, message: string) {
  await fs.writeFile(path.join(source, "README.md"), content)
  await git(source, "add", "README.md")
  await git(source, "commit", "-m", message)
  await git(source, "push")
}

export async function branch(source: string, name: string, content: string) {
  await git(source, "checkout", "-b", name)
  await fs.writeFile(path.join(source, "README.md"), content)
  await git(source, "add", "README.md")
  await git(source, "commit", "-m", name)
  await git(source, "push", "-u", "origin", name)
}

export async function git(cwd: string, ...args: string[]) {
  await exec("git", args, { cwd })
}

export async function gitText(cwd: string, ...args: string[]) {
  return (await exec("git", args, { cwd })).stdout
}
