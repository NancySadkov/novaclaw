import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20260927201500_retire_the_anonymous_agents",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`DELETE FROM agent_config WHERE name IN ('build', 'plan');`)

      yield* tx.run(`
        UPDATE session
        SET time_archived = coalesce(time_archived, unixepoch() * 1000)
        WHERE agent IN ('build', 'plan')
          AND parent_id IS NULL
          AND time_archived IS NULL;
      `)

      yield* tx.run(`
        INSERT INTO agent_retirement (agent, retired_at)
        SELECT history.agent, max(history.time_created)
        FROM (
          SELECT agent, time_created FROM session WHERE agent IN ('build', 'plan')
          UNION ALL
          SELECT json_extract(data, '$.sender') AS agent, time_created
          FROM session_message
          WHERE type = 'colleague'
            AND json_extract(data, '$.sender') IN ('build', 'plan')
        ) AS history
        WHERE NOT EXISTS (SELECT 1 FROM agent_retirement WHERE agent = history.agent)
        GROUP BY history.agent;
      `)

      yield* tx.run(`DROP INDEX IF EXISTS session_agent_live_root_idx;`)
      yield* tx.run(`
        CREATE UNIQUE INDEX session_agent_live_root_idx
        ON session (agent)
        WHERE parent_id IS NULL AND time_archived IS NULL AND agent IS NOT NULL;
      `)
    })
  },
} satisfies DatabaseMigration.Migration
