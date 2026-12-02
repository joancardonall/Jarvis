import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { Client } from 'pg';
import { databaseTargets, runSafely } from './ops-config.js';
import { gymOperations } from '../src/gym-repository.js';
import { formatReport, importArguments, importHevy, parseHevy } from './hevy-import.js';

// npm run gym:import-hevy -- <file.csv> [--timezone Europe/Madrid] [--confirm]
// Without --confirm it only previews: it reads what exists and writes nothing.
//
// Connection: `.env.database`, checked exactly like `scripts/db.js`, but as the Worker's role
// (jarvis_runtime): the import goes through the same validation and SQL as POST /api/v1/gym/sync,
// so it needs exactly the Worker's privileges, and that role can never delete rows or change
// who owns them. Owner: DEV_OWNER_ID of `.dev.vars`, the same owner the Worker uses for every
// login (OAuth included). Nothing here prints credentials, row contents or database errors.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let options;
let text;
try {
  options = importArguments(process.argv.slice(2));
  text = await readFile(options.file, 'utf8');
} catch (error) {
  const known = ['invalid_import_arguments', 'invalid_timezone'].includes(error.message);
  console.error(known ? `Stopped: ${error.message}. Usage: npm run gym:import-hevy -- <file.csv> [--timezone Area/City] [--confirm]`
    : 'Stopped: the CSV file could not be read. Check the path.');
  process.exit(1);
}
// A file with problems is refused before any connection is opened.
const checked = parseHevy(text, { timeZone: options.timeZone });
if (checked.errors.length) {
  for (const line of formatReport({ ok: false, errors: checked.errors }, options)) console.error(line);
  process.exit(1);
}

await runSafely(async () => {
  const { runtimeUrl } = databaseTargets(parseEnv(await readFile('.env.database', 'utf8')));
  const owner = parseEnv(await readFile('.dev.vars', 'utf8')).DEV_OWNER_ID;
  if (!UUID.test(owner ?? '')) throw new Error('invalid_owner');
  const client = new Client({ connectionString: runtimeUrl, statement_timeout: 30000, connectionTimeoutMillis: 15000 });
  try {
    await client.connect();
    const run = async (sql, values) => (await client.query(sql, values)).rows;
    // Same contract as Neon's non-interactive transaction in production: all statements of one
    // sync body commit together or not at all.
    const transaction = async (statements, { readOnly = false } = {}) => {
      await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      try {
        const results = [];
        for (const { text: sql, values } of statements) results.push((await client.query(sql, values)).rows);
        await client.query('COMMIT');
        return results;
      } catch (error) { await client.query('ROLLBACK'); throw error; }
    };
    const result = await importHevy({ text, timeZone: options.timeZone, owner, repository: gymOperations(run, transaction),
      confirm: options.confirm });
    for (const line of formatReport(result, options)) console.log(line);
    if (!result.ok || result.written?.rejected.length) process.exitCode = 1;
  } finally { await client.end(); }
});
