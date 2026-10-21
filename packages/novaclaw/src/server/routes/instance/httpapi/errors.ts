import { Schema } from "effect"

export { InvalidRequestError } from "@novaclaw/protocol/errors"

export class McpServerNotFoundError extends Schema.TaggedErrorClass<McpServerNotFoundError>()(
  "McpServerNotFoundError",
  {
    name: Schema.String,
    message: Schema.String,
  },
  { httpApiStatus: 404 },
) {}

export class FilePreviewTooLargeError extends Schema.TaggedErrorClass<FilePreviewTooLargeError>()(
  "FilePreviewTooLargeError",
  {
    message: Schema.String,
    bytes: Schema.Number,
    limit: Schema.Number,
  },
  { httpApiStatus: 413 },
) {}

export class ApiNotFoundError extends Schema.ErrorClass<ApiNotFoundError>("NotFoundError")(
  {
    name: Schema.Literal("NotFoundError"),
    data: Schema.Struct({
      message: Schema.String,
    }),
  },
  { httpApiStatus: 404 },
) {}

export function notFound(message: string) {
  return new ApiNotFoundError({
    name: "NotFoundError",
    data: { message },
  })
}
