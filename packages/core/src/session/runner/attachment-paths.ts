export * as AttachmentPaths from "./attachment-paths"

import { Effect } from "effect"
import fs from "node:fs/promises"
import { fileURLToPath } from "node:url"
import type { SessionMessage } from "../message"
import { isRealUserTurn } from "../steer-provenance"

export const resolve = (messages: readonly SessionMessage.Message[]): Effect.Effect<ReadonlySet<string>> =>
  Effect.forEach(
    messages.filter(isRealUserTurn).flatMap((message) =>
      (message.files ?? []).flatMap((file) => {
        const uri = (file as typeof file & { readonly sourceUri?: string }).sourceUri ?? file.uri
        return uri.startsWith("file:") ? [uri] : []
      }),
    ),
    (uri) =>
      Effect.tryPromise(() => fs.realpath(fileURLToPath(uri))).pipe(
        Effect.map((path) => [path]),
        Effect.orElseSucceed((): string[] => []),
      ),
    { concurrency: "unbounded" },
  ).pipe(Effect.map((paths) => new Set(paths.flat())))
