import { FileSystem } from "@novaclaw/schema/filesystem"
import { Location } from "@novaclaw/schema/location"
import { Ticket, TICKET_QUERY } from "@novaclaw/schema/ticket"
import { PositiveInt, RelativePath } from "@novaclaw/schema/schema"
import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/unstable/httpapi"
import { ForbiddenError, InvalidRequestError } from "../errors"
import { LocationQuery, locationQueryOpenApi } from "./location"

export const FS_READ_PATH_PREFIX = "/api/fs/read/"

const FS_READ_PATH = /^\/api\/fs\/read\/./

export function fileReadPath(url: URL): string | undefined {
  if (!FS_READ_PATH.test(url.pathname)) return undefined
  try {
    return decodeURIComponent(url.pathname.slice(FS_READ_PATH_PREFIX.length))
  } catch {
    return undefined
  }
}

export function hasFileReadTicketURL(url: URL) {
  return fileReadPath(url) !== undefined && !!url.searchParams.get(TICKET_QUERY)
}

const ListQuery = Schema.Struct({
  ...LocationQuery.fields,
  path: RelativePath.pipe(Schema.optional),
})

const FindQuery = Schema.Struct({
  ...LocationQuery.fields,
  query: FileSystem.FindInput.fields.query,
  type: FileSystem.FindInput.fields.type,
  limit: Schema.NumberFromString.pipe(Schema.decodeTo(PositiveInt), Schema.optional),
})

const SnapshotReadQuery = Schema.Struct({
  ...LocationQuery.fields,
  snapshot: Schema.String,
  path: RelativePath,
})

const ReadTokenQuery = Schema.Struct({
  ...LocationQuery.fields,
  path: RelativePath,
})

export const DirectoryBrowseEntry = Schema.Struct({
  name: Schema.String,
  type: Schema.Literals(["file", "directory"]),
})

export const DirectoryBrowseGroup = HttpApiGroup.make("server.directory-browse")
  .add(
    HttpApiEndpoint.get("directory.browse", "/api/directory/browse", {
      query: Schema.Struct({ directory: Schema.String }),
      success: Schema.Array(DirectoryBrowseEntry),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "v2.directory.browse",
        summary: "Browse a host directory",
        description: "List direct file and folder names without booting a project or agent location for the directory.",
      }),
    ),
  )
  .annotateMerge(OpenApi.annotations({ title: "directory", description: "Host directory browsing." }))

export const FileSystemGroup = HttpApiGroup.make("server.fs")
  .add(
    HttpApiEndpoint.get("fs.read", "/api/fs/read/*", {
      query: LocationQuery,
      success: Schema.Uint8Array.pipe(HttpApiSchema.asUint8Array()),
      error: ForbiddenError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.fs.read",
          summary: "Read file",
          description:
            "Serve one file relative to the requested location. A browser download presents a `ticket` " +
            "from `fs.readToken` in place of the `Authorization` header it cannot set.",
          transform: (operation) => ({
            ...operation,
            parameters: [
              ...(operation.parameters ?? []),
              { in: "query", name: TICKET_QUERY, schema: { type: "string" } },
            ],
          }),
        }),
      ),
  )
  .add(
    HttpApiEndpoint.post("fs.readToken", "/api/fs/read-token", {
      query: ReadTokenQuery,
      success: Location.response(Ticket.AccessToken),
      error: ForbiddenError,
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.fs.readToken",
          summary: "Create file read ticket",
          description: "Create a short-lived single-use ticket authorizing one browser download of one file.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("fs.snapshotRead", "/api/fs/snapshot/read", {
      query: SnapshotReadQuery,
      success: Location.response(FileSystem.SnapshotContent),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.fs.snapshotRead",
          summary: "Read snapshot file",
          description: "Read one file exactly as it existed in a captured session revision.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("fs.list", "/api/fs/list", {
      query: ListQuery,
      success: Location.response(Schema.Array(FileSystem.Entry)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.fs.list",
          summary: "List directory",
          description: "List direct children of one directory relative to the requested location.",
        }),
      ),
  )
  .add(
    HttpApiEndpoint.get("fs.find", "/api/fs/find", {
      query: FindQuery,
      success: Location.response(Schema.Array(FileSystem.Entry)),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.fs.find",
          summary: "Find files",
          description: "Find recursively ranked filesystem entries relative to the requested location.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "filesystem",
      description: "Experimental location-scoped filesystem routes.",
    }),
  )
