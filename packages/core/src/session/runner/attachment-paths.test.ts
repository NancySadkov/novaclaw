import { afterEach, describe, expect, test } from "bun:test"
import { DateTime, Effect } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import type { SessionMessage } from "../message"
import { AttachmentPaths } from "./attachment-paths"
import { STEER_PROVENANCE_PREFIX } from "../steer-provenance"


const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true })
})

const tmp = () => {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-attachment-")))
  directories.push(directory)
  return directory
}

const canSymlink = (() => {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), "novaclaw-symlink-probe-"))
  try {
    fs.writeFileSync(path.join(probe, "t"), "t")
    fs.symlinkSync(path.join(probe, "t"), path.join(probe, "l"))
    return true
  } catch {
    return false
  } finally {
    fs.rmSync(probe, { recursive: true, force: true })
  }
})()

const attached = (uri: string, sourceUri?: string) =>
  ({
    id: "msg_attachment",
    type: "user",
    text: "Use the attached task specification.",
    files: [{ uri, ...(sourceUri === undefined ? {} : { sourceUri }), mime: "text/markdown", name: "task spec.md" }],
    time: { created: DateTime.makeUnsafe(1) },
  }) as unknown as SessionMessage.Message

const resolve = (messages: readonly SessionMessage.Message[]) =>
  Effect.runPromise(AttachmentPaths.resolve(messages)).then((set) => [...set])

describe("AttachmentPaths.resolve", () => {
  test("percent-decodes a file URI, and resolves a symlink to the same identity as its target", async () => {
    const directory = tmp()
    const target = path.join(directory, "task spec.md")
    fs.writeFileSync(target, "task")
    expect(await resolve([attached(pathToFileURL(target).href)])).toEqual([target])

    if (!canSymlink) return
    const alias = path.join(directory, "alias.md")
    fs.symlinkSync(target, alias)
    expect(await resolve([attached(pathToFileURL(alias).href)])).toEqual([target])
  })

  test("a `..` segment resolves to the same identity as the direct path", async () => {
    const directory = tmp()
    const target = path.join(directory, "task.md")
    fs.writeFileSync(target, "task")
    const indirect = path.join(directory, "sub", "..", "task.md")
    fs.mkdirSync(path.join(directory, "sub"))

    expect(await resolve([attached(pathToFileURL(indirect).href)])).toEqual([target])
  })

  test("uses sourceUri when the uri carries materialized bytes", async () => {
    const directory = tmp()
    const target = path.join(directory, "task.md")
    fs.writeFileSync(target, "task")

    expect(await resolve([attached("data:text/markdown;base64,dGFzaw==", pathToFileURL(target).href)])).toEqual([
      target,
    ])
  })

  test("ignores attachments with no local identity, and paths that no longer exist", async () => {
    expect(await resolve([attached("data:text/plain,task")])).toEqual([])
    expect(await resolve([attached("file:///definitely/missing/novaclaw-task.md")])).toEqual([])
  })

  test("a harness STEER does not contribute attachments, even though it rides the user role", async () => {
    const directory = tmp()
    const target = path.join(directory, "task.md")
    fs.writeFileSync(target, "task")
    const uri = pathToFileURL(target).href
    const steer = {
      ...attached(uri),
      text: `${STEER_PROVENANCE_PREFIX}Stop repeating the same bash call.`,
    } as unknown as SessionMessage.Message

    expect(await resolve([attached(uri)])).toEqual([target])
    expect(await resolve([steer])).toEqual([])
  })

  test("reads only USER messages — an assistant cannot enlarge its own protected set", async () => {
    const directory = tmp()
    const target = path.join(directory, "task.md")
    fs.writeFileSync(target, "task")
    const assistant = {
      ...attached(pathToFileURL(target).href),
      type: "assistant",
    } as unknown as SessionMessage.Message

    expect(await resolve([attached(pathToFileURL(target).href)])).toEqual([target])
    expect(await resolve([assistant])).toEqual([])
  })
})
