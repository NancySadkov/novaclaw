import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { DeviceLink } from "@novaclaw/core/device-link/device-link"
import { Ticket, TICKET_QUERY } from "@novaclaw/schema/ticket"
import { InvalidRequestError } from "../errors"
import { Authorization } from "../middleware/authorization"
import { described } from "./metadata"

export const DeviceLinkPaths = {
  list: "/api/device",
  consent: "/api/device/:deviceID",
  token: "/api/device/connect-token",
  connect: "/api/device/connect",
} as const

const Capability = Schema.Literals(DeviceLink.CAPABILITIES)

export const DeviceEntry = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  platform: Schema.String,
  connected: Schema.Boolean,
  offered: Schema.Array(Capability),
  disabled: Schema.Array(Capability),
  disclosed: Schema.Boolean,
  seenAt: Schema.Number,
})

const ConsentChange = Schema.Struct({
  disabled: Schema.optional(Schema.Array(Capability)),
  disclosed: Schema.optional(Schema.Boolean),
})

export const DeviceLinkApi = HttpApi.make("deviceLink")
  .add(
    HttpApiGroup.make("deviceLink")
      .add(
        HttpApiEndpoint.get("deviceList", DeviceLinkPaths.list, {
          success: described(Schema.Array(DeviceEntry), "Every device that has connected to this server, newest first"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "device.list",
            summary: "Devices lent to this server",
            description:
              "A NovaClaw client connected from another box lends that box to this server's agents: a desktop its shell and files, a browser file upload and download. This lists them with what each owner allows.",
          }),
        ),
        HttpApiEndpoint.patch("deviceConsent", DeviceLinkPaths.consent, {
          params: Schema.Struct({ deviceID: Schema.String }),
          payload: ConsentChange,
          success: described(DeviceEntry, "The device after the change"),
          error: InvalidRequestError,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "device.consent",
            summary: "Switch what a device allows",
            description:
              "Turns capabilities off or back on for one device, or records that its owner has read the first-connection notice. A connected device is told at once.",
          }),
        ),
        HttpApiEndpoint.delete("deviceForget", DeviceLinkPaths.consent, {
          params: Schema.Struct({ deviceID: Schema.String }),
          success: described(Schema.Boolean, "Forgotten"),
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "device.forget",
            summary: "Forget a device",
            description: "Removes a device's switches. If it connects again it starts over, with the notice.",
          }),
        ),
        HttpApiEndpoint.post("deviceConnectToken", DeviceLinkPaths.token, {
          success: Ticket.AccessToken,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "device.connectToken",
            summary: "Ticket for the device socket",
            description: "A short-lived single-use ticket for opening the device WebSocket, so no password travels in a URL.",
          }),
        ),
      )
      .annotateMerge(OpenApi.annotations({ title: "deviceLink", description: "Devices lent to this server's agents." }))
      .middleware(Authorization),
  )
  .add(
    HttpApiGroup.make("deviceSocket")
      .add(
        HttpApiEndpoint.get("deviceConnect", DeviceLinkPaths.connect, {
          success: Schema.Boolean,
        }).annotateMerge(
          OpenApi.annotations({
            identifier: "device.connect",
            summary: "Lend this device",
            description:
              "WebSocket a client opens to offer its own box to this server's agents. Authenticated by a ticket from device.connectToken.",
            transform: (operation) => ({
              ...operation,
              parameters: [...(operation.parameters ?? []), { in: "query", name: TICKET_QUERY, schema: { type: "string" } }],
            }),
          }),
        ),
      )
      .annotateMerge(OpenApi.annotations({ title: "deviceSocket", description: "The device socket itself." })),
  )
