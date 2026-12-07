import { readFile } from 'node:fs/promises';

const directory = new URL(import.meta.url.includes('/dist/server/') ? '../../migrations/' : '../migrations/', import.meta.url);
export const migrations = ['001_initial.sql', '002_new_conversation.sql', '003_agent_seed_overrides.sql', '004_dispatch_lease.sql', '005_threads_actors_sessions.sql', '006_widgets_and_notifications.sql', '007_mcp_inbox_multiplayer.sql', '008_surfaces_and_voice.sql', '009_commitments_brain_workers.sql', '010_events_subscriptions.sql', '011_run_voice_context.sql'];

/** @param {import('pg').Client | import('pg').PoolClient} client */
export async function migrate(client) {
  await client.query('BEGIN');
  try {
    await client.query('SELECT pg_advisory_xact_lock(48723001)');
    await client.query('CREATE TABLE IF NOT EXISTS personal_agent_migrations (version integer PRIMARY KEY)');
    const applied = await client.query('SELECT version FROM personal_agent_migrations');
    const versions = new Set(applied.rows.map(row => row.version));
    for (const [index, file] of migrations.entries()) {
      const version = index + 1;
      if (versions.has(version)) continue;
      await client.query(await readFile(new URL(file, directory), 'utf8'));
      await client.query('INSERT INTO personal_agent_migrations (version) VALUES ($1)', [version]);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
