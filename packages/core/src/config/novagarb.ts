export * as ConfigNovaGarb from "./novagarb"

import { Schema } from "effect"
import { ConfigAnnotation } from "@novaclaw/schema/config-annotation"

export class Info extends Schema.Class<Info>("ConfigV2.NovaGarb")({
  enabled: Schema.Boolean.pipe(Schema.optional).annotate({
    description:
      "Use a NovaGarb media studio when one is reachable: agents can then make pictures, video, music, sound and speech, listen to recordings and train LoRAs and voices. Off until the user turns it on",
  }),
  url: Schema.String.pipe(Schema.optional).annotate({
    description:
      "Address of a NovaGarb service (e.g. http://192.168.1.20:7862). Unset: the NovaGarb running on this computer is found through its advert file, with nothing to type",
  }),
  token: ConfigAnnotation.secret(
    Schema.String.pipe(Schema.optional).annotate({
      description: "Token of the NovaGarb at `url` (from ~/.local/share/novagarb/service.json on that computer). Not needed for this computer's own NovaGarb",
    }),
  ),
}) {}
