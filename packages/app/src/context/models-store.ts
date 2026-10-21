import { Persist } from "@/utils/persist"
import type { ServerScope } from "@/utils/server-scope"

export const modelStoreTarget = (scope: ServerScope) => Persist.serverGlobal(scope, "model", ["model.v1"])
