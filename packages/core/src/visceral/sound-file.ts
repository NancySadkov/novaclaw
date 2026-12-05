export * as VisceralSoundFile from "./sound-file"

import fs from "node:fs"
import path from "node:path"
import { Global } from "../global"
import { Directory } from "../util/directory"
import { Presence } from "../presence"
import { AUDIO_EXTENSIONS, DEFAULTS, DEFAULT_LIST, wav, type Default } from "./sound"

export const folder = (): string => path.join(Global.Path.data, "sounds")

export const defaultFile = (sound: Default, root: string = folder()): string => {
  const file = path.join(root, `${sound.name}.wav`)
  const made = wav(sound.samples())
  if (Presence.probe(file) === "present" && Buffer.from(made).equals(fs.readFileSync(file))) return file
  Directory.ensureSync(root)
  const partial = `${file}.${process.pid}.part`
  fs.writeFileSync(partial, made)
  fs.renameSync(partial, file)
  return file
}

export type Found = { readonly path: string; readonly name: string } | { readonly problem: string }

const offer = `Default sounds: ${DEFAULT_LIST}`

export const find = (written: string, directory: string | undefined, root: string = folder()): Found => {
  const asked = written.trim()
  if (asked === "") return { problem: `name a sound file or a default sound. ${offer}` }
  const named = DEFAULTS.find((sound) => sound.name === asked.toLowerCase().replace(/\.wav$/, ""))
  if (named !== undefined) {
    const file = defaultFile(named, root)
    return { path: file, name: path.basename(file) }
  }
  const full = path.isAbsolute(asked) ? asked : directory === undefined ? undefined : path.resolve(directory, asked)
  const stat = full === undefined ? undefined : fs.statSync(full, { throwIfNoEntry: false })
  if (full === undefined || stat === undefined || !stat.isFile()) return { problem: `there is no file \`${asked}\`. ${offer}` }
  const extension = path.extname(full).slice(1).toLowerCase()
  if (!(AUDIO_EXTENSIONS as readonly string[]).includes(extension))
    return { problem: `\`${path.basename(full)}\` is not a sound; it plays ${AUDIO_EXTENSIONS.join(", ")}. ${offer}` }
  return { path: full, name: path.basename(full) }
}
