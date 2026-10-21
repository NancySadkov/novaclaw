
import { Bytes } from "@novaclaw/core/util/bytes"
import type { InstanceResources, ResourceLevel } from "@/utils/resource-api"

export const formatResourceBytes = Bytes.binary

export const memoryPressureLevel = (
  resources: Pick<InstanceResources, "memoryLevel"> | undefined,
): ResourceLevel | "…" => resources?.memoryLevel ?? "…"
