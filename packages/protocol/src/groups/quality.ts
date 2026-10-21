import { Location } from "@novaclaw/schema/location"
import { Quality } from "@novaclaw/schema/quality"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { LocationQuery, locationQueryOpenApi } from "./location"

export const QualityGroup = HttpApiGroup.make("server.quality")
  .add(
    HttpApiEndpoint.get("quality.detect", "/api/quality/detect", {
      query: LocationQuery,
      success: Location.response(Quality.Detection),
    })
      .annotateMerge(locationQueryOpenApi)
      .annotateMerge(
        OpenApi.annotations({
          identifier: "v2.quality.detect",
          summary: "Detect quality commands",
          description:
            "Scan the location's own manifests and propose check, typecheck, test and lint commands, with the evidence for each. Proposes only: nothing is run and nothing is saved.",
        }),
      ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "quality",
      description: "Quality-command detection for a location.",
    }),
  )
