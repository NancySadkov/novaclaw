import { sqliteTable, text } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../database/schema.sql"

export const InstanceIdentityTable = sqliteTable("instance_identity", {
  id: text().primaryKey(),
  public_key: text(),
  secret_key: text(),
  sealing_public_key: text(),
  sealing_secret_key: text(),
  ...Timestamps,
})
