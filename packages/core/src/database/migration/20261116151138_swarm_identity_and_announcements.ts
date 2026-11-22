import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261116151138_swarm_identity_and_announcements",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`community_announcement\` (
          \`id\` text PRIMARY KEY,
          \`key\` text NOT NULL,
          \`claimed_at\` integer NOT NULL,
          \`title\` text NOT NULL,
          \`body\` text NOT NULL,
          \`signature\` text NOT NULL,
          \`received_at\` integer NOT NULL
        );
      `)
      yield* tx.run(`ALTER TABLE \`community_direct_message\` ADD \`kind\` text DEFAULT 'operator' NOT NULL;`)
      yield* tx.run(`ALTER TABLE \`community_peer\` ADD \`verified_at\` integer;`)
      yield* tx.run(`ALTER TABLE \`community_peer\` ADD \`name\` text;`)
      yield* tx.run(`CREATE INDEX \`community_announcement_at_idx\` ON \`community_announcement\` (\`claimed_at\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
