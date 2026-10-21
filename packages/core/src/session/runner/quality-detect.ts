export * as QualityDetect from "./quality-detect"

import { Effect } from "effect"
import fs from "node:fs/promises"
import path from "node:path"
import { QualityProvision } from "./quality-provision"

export const detect = (directory: string): Effect.Effect<QualityProvision.Proposal> =>
  Effect.gen(function* () {
    const entries = yield* Effect.tryPromise(() => fs.readdir(directory)).pipe(
      Effect.catch(() => Effect.succeed([] as string[])),
    )
    const contents = new Map<string, string | undefined>()
    for (const manifest of QualityProvision.MANIFEST_READS.filter((name) => entries.includes(name)))
      contents.set(
        manifest,
        yield* Effect.tryPromise(() => fs.readFile(path.join(directory, manifest), "utf8")).pipe(
          Effect.catch(() => Effect.succeed(undefined)),
        ),
      )
    return QualityProvision.scan({
      files: entries,
      read: (file) => contents.get(file),
      shell: "posix",
    })
  })
