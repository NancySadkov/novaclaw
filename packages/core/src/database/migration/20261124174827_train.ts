import { Effect } from "effect"
import type { DatabaseMigration } from "../migration"

export default {
  id: "20261124174827_train",
  up(tx) {
    return Effect.gen(function* () {
      yield* tx.run(`
        CREATE TABLE \`train_plan\` (
          \`agent\` text PRIMARY KEY,
          \`rig\` text NOT NULL,
          \`sleep_at\` text,
          \`enabled\` integer DEFAULT true NOT NULL,
          \`adapter\` text,
          \`served_model\` text,
          \`trained_through\` text,
          \`last_sleep_day\` text,
          \`experienced_until\` integer,
          \`identity\` text,
          \`updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`train_rig\` (
          \`name\` text PRIMARY KEY,
          \`definition\` text NOT NULL,
          \`updated\` integer NOT NULL
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`train_run\` (
          \`id\` text PRIMARY KEY,
          \`agent\` text NOT NULL,
          \`rig\` text NOT NULL,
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
          \`started\` integer NOT NULL,
          \`finished\` integer
        );
      `)
      yield* tx.run(`
        CREATE TABLE \`train_switch\` (
          \`id\` integer PRIMARY KEY,
          \`enabled\` integer DEFAULT false NOT NULL
        );
      `)
      yield* tx.run(`CREATE INDEX \`train_run_agent_idx\` ON \`train_run\` (\`agent\`,\`started\`);`)
    })
  },
} satisfies DatabaseMigration.Migration
