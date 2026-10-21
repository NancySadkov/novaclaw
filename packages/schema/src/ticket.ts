export * as Ticket from "./ticket"

import { Schema } from "effect"
import { PositiveInt } from "./schema"

export const AccessToken = Schema.Struct({
  ticket: Schema.String,
  expires_in: PositiveInt,
}).annotate({ identifier: "Ticket.AccessToken" })
export interface AccessToken extends Schema.Schema.Type<typeof AccessToken> {}

export const TICKET_QUERY = "ticket"

export const TICKET_REQUEST_HEADER = "x-novaclaw-ticket"

export const TICKET_REQUEST_HEADER_VALUE = "1"
