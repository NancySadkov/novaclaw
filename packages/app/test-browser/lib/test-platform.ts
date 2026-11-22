import type { Platform } from "@/context/platform"
import { memoryStorage } from "@/utils/server-storage"

export const testPlatform = (overrides: Partial<Platform> = {}): Platform =>
  ({
    platform: "web",
    storage: memoryStorage(),
    ...overrides,
  }) as Platform
