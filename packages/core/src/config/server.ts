export * as ConfigServer from "./server"

import { Schema } from "effect"
import { PositiveInt } from "../schema"
import { ConfigAnnotation } from "@novaclaw/schema/config-annotation"

export class Info extends Schema.Class<Info>("ConfigV2.Server")({
  port: PositiveInt.pipe(Schema.optional).annotate({ description: "Port to listen on" }),
  hostname: Schema.String.pipe(Schema.optional).annotate({ description: "Hostname to listen on" }),
  password: ConfigAnnotation.secret(
    Schema.String.pipe(Schema.optional).annotate({
      description:
        "Incoming API token (HTTP Basic password; username stays 'novaclaw'). Empty/unset = open server. This store is the runtime authority: a token passed with `serve --password` is only a bootstrap default and never overrides what is set here. The environment is never a source — an exported NOVACLAW_SERVER_PASSWORD is ignored, and the server says so at boot.",
    }),
  ),
  mdns: Schema.Boolean.pipe(Schema.optional).annotate({ description: "Enable mDNS service discovery" }),
  mdnsDomain: ConfigAnnotation.depends(
    Schema.String.pipe(Schema.optional).annotate({
      description: "Custom domain name for mDNS service (default: novaclaw.local)",
    }),
    [
      {
        path: ["server", "mdns"],
        when: "set",
        effect: "nothing is advertised, so the domain is never used",
        source: "packages/novaclaw/src/cli/cmd/web.ts:69",
      },
    ],
  ),
  cors: Schema.String.pipe(Schema.Array, Schema.optional).annotate({
    description: "Additional domains to allow for CORS",
  }),
}) {}
