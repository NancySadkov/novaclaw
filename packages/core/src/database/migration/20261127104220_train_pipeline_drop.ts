import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261127104220_train_pipeline_drop",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`PRAGMA foreign_keys=OFF;`)
      yield* tx.run(`
        CREATE TABLE \`__new_train_plan\` (
          \`agent\` text PRIMARY KEY,
          \`model\` text NOT NULL,
          \`sleep_at\` text,
          \`enabled\` integer DEFAULT true NOT NULL,
          \`adapter\` text,
          \`served_model\` text,
          \`trained_through\` text,
          \`last_sleep_day\` text,
          \`experienced_until\` integer,
          \`identity\` text,
          \`memory_budget\` integer,
          \`hold\` integer DEFAULT false NOT NULL,
          \`candidate\` text,
          \`self_access\` integer DEFAULT true NOT NULL,
          \`baked\` text,
          \`updated\` integer NOT NULL
        );
      `)
      yield* tx.run(
        `INSERT INTO \`__new_train_plan\`(\`agent\`, \`model\`, \`sleep_at\`, \`enabled\`, \`adapter\`, \`served_model\`, \`trained_through\`, \`last_sleep_day\`, \`experienced_until\`, \`identity\`, \`memory_budget\`, \`hold\`, \`candidate\`, \`self_access\`, \`baked\`, \`updated\`) SELECT \`agent\`, \`model\`, \`sleep_at\`, \`enabled\`, \`adapter\`, \`served_model\`, \`trained_through\`, \`last_sleep_day\`, \`experienced_until\`, \`identity\`, \`memory_budget\`, \`hold\`, \`candidate\`, \`self_access\`, \`baked\`, \`updated\` FROM \`train_plan\`;`,
      )
      yield* tx.run(`DROP TABLE \`train_plan\`;`)
      yield* tx.run(`ALTER TABLE \`__new_train_plan\` RENAME TO \`train_plan\`;`)
      yield* tx.run(`PRAGMA foreign_keys=ON;`)
      yield* tx.run(`PRAGMA foreign_keys=OFF;`)
      yield* tx.run(`
        CREATE TABLE \`__new_train_run\` (
          \`id\` text PRIMARY KEY,
          \`agent\` text NOT NULL,
          \`model\` text NOT NULL,
          \`kind\` text NOT NULL,
          \`state\` text NOT NULL,
          \`step\` text,
          \`progress\` real,
          \`loss\` real,
          \`message\` text,
          \`dataset\` text,
          \`examples\` integer,
          \`adapter\` text,
          \`previous_adapter\` text,
          \`covers_from\` text,
          \`covers_to\` text,
          \`log\` text DEFAULT '' NOT NULL,
          \`materials\` text,
          \`probe\` text,
          \`cancel_requested\` integer DEFAULT false NOT NULL,
          \`attempt\` integer DEFAULT 1 NOT NULL,
          \`started\` integer NOT NULL,
          \`finished\` integer
        );
      `)
      yield* tx.run(
        `INSERT INTO \`__new_train_run\`(\`id\`, \`agent\`, \`model\`, \`kind\`, \`state\`, \`step\`, \`progress\`, \`loss\`, \`message\`, \`dataset\`, \`examples\`, \`adapter\`, \`previous_adapter\`, \`covers_from\`, \`covers_to\`, \`log\`, \`materials\`, \`probe\`, \`cancel_requested\`, \`attempt\`, \`started\`, \`finished\`) SELECT \`id\`, \`agent\`, \`model\`, \`kind\`, \`state\`, \`step\`, \`progress\`, \`loss\`, \`message\`, \`dataset\`, \`examples\`, \`adapter\`, \`previous_adapter\`, \`covers_from\`, \`covers_to\`, \`log\`, \`materials\`, \`probe\`, \`cancel_requested\`, \`attempt\`, \`started\`, \`finished\` FROM \`train_run\`;`,
      )
      yield* tx.run(`DROP TABLE \`train_run\`;`)
      yield* tx.run(`ALTER TABLE \`__new_train_run\` RENAME TO \`train_run\`;`)
      yield* tx.run(`PRAGMA foreign_keys=ON;`)
      yield* tx.run(`CREATE INDEX \`train_run_agent_idx\` ON \`train_run\` (\`agent\`,\`started\`);`)
      yield* tx.run(`CREATE INDEX \`train_run_state_idx\` ON \`train_run\` (\`state\`);`)
      yield* tx.run(`DROP TABLE \`train_rig\`;`)
      yield* tx.run(`DROP TABLE \`train_switch\`;`)
    })
  },
} satisfies DatabaseMigration.Migration
