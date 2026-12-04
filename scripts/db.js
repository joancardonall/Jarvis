import { readFile, mkdir, readdir } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { Client } from 'pg';
import { databaseTargets, runSafely, writePrivate } from './ops-config.js';
import { migrate, grantRuntime, RUNTIME_PRIVILEGE_CHECK, snapshotData, restoreData, snapshotRows, purgeDiscarded, purgeArguments,
  listConnections, revokeConnections } from './database-ops.js';
import { DOCUMENT_VERSIONS_KEPT } from '../src/documents.js';

await runSafely(async () => {
  const config = parseEnv(await readFile('.env.database', 'utf8'));
  const command = process.argv[2];
  if (!['migrate', 'backup', 'restore', 'verify', 'purge', 'connections', 'revoke'].includes(command)) throw new Error('invalid_command');
  const { sourceUrl, runtimeUrl, restoreUrl } = databaseTargets(config);
  const client = new Client({ connectionString: command === 'restore' ? restoreUrl : sourceUrl,
    statement_timeout: 15000, connectionTimeoutMillis: 15000 });
  try {
    await client.connect();
    if (command === 'migrate') {
      await migrate(client);
      await grantRuntime(client);
      console.log('Migrations 001-008 and runtime table grants verified.');
    } else if (command === 'backup') {
      const snapshot = await snapshotData(client);
      await mkdir('backups', { recursive: true, mode: 0o700 });
      // A new dated file each time: earlier backups are never overwritten.
      const file = `backups/jarvis-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
      await writePrivate(file, JSON.stringify(snapshot));
      console.log(`Logical snapshot of projects, courses, tasks, notes, gym data and documents saved privately to ${file}.`);
    } else if (command === 'restore') {
      // Restores the most recent backup file (names sort by date).
      const latest = (await readdir('backups')).filter(name => /^jarvis-[0-9TZ-]+\.json$/.test(name)).sort().at(-1);
      if (!latest) throw new Error('no_backup_found');
      const snapshot = JSON.parse(await readFile(`backups/${latest}`, 'utf8'));
      await restoreData(client, snapshot);
      // Compared row by row, so a backup taken in an earlier format still verifies.
      const actual = await snapshotData(client);
      if (JSON.stringify(snapshotRows(actual.payload)) !== JSON.stringify(snapshotRows(snapshot.payload))) {
        throw new Error('restored_snapshot_mismatch');
      }
      console.log('Restore into empty jarvis_restore verified against snapshot checksum.');
    } else if (command === 'purge') {
      // npm run data:purge -- --days 30 [--confirm]. Without --confirm nothing is erased.
      // Arguments are parsed strictly: a typo stops the command instead of erasing with a default.
      const { days, confirm } = purgeArguments(process.argv.slice(3));
      const outcome = await purgeDiscarded(client, { days, confirm });
      console.log(outcome.confirmed ? `Permanently erased (discarded more than ${days} days ago):`
        : `PREVIEW, nothing erased. Would erase (discarded more than ${days} days ago):`);
      for (const [table, rows] of Object.entries(outcome.erased)) {
        console.log(table === 'document_versions_trimmed'
          ? `  ${table}: ${rows} (versions older than ${days} days, beyond the newest ${DOCUMENT_VERSIONS_KEPT} of each kept document)`
          : `  ${table}: ${rows}`);
      }
      console.log(`Kept because they also belong to something live (only unlinked): tasks ${outcome.unlinked.tasks}, notes ${outcome.unlinked.notes}, ` +
        `documents ${outcome.unlinked.documents}`);
      console.log(`Kept because something kept still uses them (archived but in use): gym_exercises ${outcome.kept.gym_exercises}, ` +
        `gym_templates ${outcome.kept.gym_templates}`);
      if (!outcome.confirmed) console.log('Repeat with --confirm to erase. Backup files are not touched.');
    } else if (command === 'connections') {
      const connections = await listConnections(client);
      if (!connections.length) console.log('No client connections.');
      for (const item of connections) {
        console.log(`${item.id}  ${item.status.padEnd(15)}  ${item.client}  created ${item.created_at.slice(0, 16)}  renewed ${item.last_renewed_at?.slice(0, 16) ?? '-'}`);
      }
    } else if (command === 'revoke') {
      // npm run oauth:revoke -- <connection id> | --all
      const target = process.argv.includes('--all') ? 'all' : process.argv[3];
      console.log(`Connections revoked: ${await revokeConnections(client, target)}. Those clients must log in again.`);
    } else {
      const runtime = new Client({ connectionString: runtimeUrl, connectionTimeoutMillis: 15000 });
      try {
        await runtime.connect();
        const privileges = (await runtime.query(RUNTIME_PRIVILEGE_CHECK)).rows[0];
        if (!privileges || !Object.values(privileges).every(Boolean)) throw new Error('privileges_too_broad');
        await runtime.query('SELECT id FROM public.projects LIMIT 1');
        await runtime.query('SELECT id FROM public.oauth_grants LIMIT 1');
        await runtime.query('SELECT id FROM public.gym_workouts LIMIT 1');
        await runtime.query('SELECT id FROM public.documents LIMIT 1');
        console.log('Runtime connection and minimum permissions verified.');
      } finally { await runtime.end(); }
    }
  } finally { await client.end(); }
});
