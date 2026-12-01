import { createApp, jevWithUsage } from './app';
import { loadConfig } from './config';
import { purgeExpiredSessions } from './auth/session-store';
import { prunePresentViews } from './access/present-views';
import { pruneShareOpenings } from './access/share-links';
import { openConfiguredDatabase } from './db/client';
import { seedMockCaptions } from './captions/seed-captions';
import { seedDatabase } from './db/seed-database';
import { startExtraction } from './extract';
import { safeErrorText } from './log-error';
import { startSearch } from './search/search-service';
import { startTrashPurge } from './authoring/trash-purge';
import { startStaleCheck } from './notifications/stale-job';
import { readUserKeysSecret } from './user-keys/crypto';

const config = loadConfig();
const database = await openConfiguredDatabase(config);
console.log(`database: ${database.description}`);
console.log(`sign-in: ${config.auth ? `on (${config.auth.clientId} at ${config.auth.issuer})` : 'off (AUTH_CLIENT_SECRET unset)'}`);
console.log(`admins: ${config.adminSubs.size}`);
console.log(`jev: ${config.typesafeApiKey ? 'on (TYPESAFE_API_KEY)' : 'off (TYPESAFE_API_KEY unset, plain captions)'}`);
if (config.startupSeed) {
  // KB_SEED=mock (dev/E2E only, refused in production by loadConfig): the mock's Spaces and documents.
  const seeded = await seedDatabase(database.db, config.startupSeed.ownerSub);
  const captions = await seedMockCaptions(database.db, config.adminSubs, seeded.ownerId);
  console.log(`seeded ${seeded.spaces} Spaces, ${seeded.documents} documents and ${captions} board captions (KB_SEED=mock)`);
}
const search = config.meili ? startSearch(database.db, config.meili) : null;
console.log(`search: ${search ? 'Meilisearch (MEILI_URL)' : 'off (MEILI_URL unset)'}`);
// Never fatal: without a readable secret the Copilot and own keys answer 503 and everything else runs.
const userKeys = readUserKeysSecret(config.userKeysSecretPath);
if (config.userKeysSecretPath && !userKeys.secret) console.error(`own AI keys: ${userKeys.status}`);
else console.log(`own AI keys: ${userKeys.status}`);

/**
 * Expired sessions are deleted at start and every hour (a session is otherwise only deleted when used again), and
 * share-link openings past their keeping time (access-history of C18), and slide viewings past theirs (C21).
 */
const HOUSEKEEPING_INTERVAL_MS = 60 * 60 * 1000;
async function housekeeping(): Promise<void> {
  try {
    const removed = await purgeExpiredSessions(database.db, new Date());
    if (removed > 0) console.log(`purged ${removed} expired session(s)`);
  } catch (error) {
    console.error('session purge failed', safeErrorText(error));
  }
  try {
    const forgotten = await pruneShareOpenings(database.db, new Date());
    if (forgotten > 0) console.log(`forgot ${forgotten} share link opening(s)`);
  } catch (error) {
    console.error('share link history prune failed', safeErrorText(error));
  }
  try {
    const forgotten = await prunePresentViews(database.db, new Date());
    if (forgotten > 0) console.log(`forgot ${forgotten} slide viewing(s)`);
  } catch (error) {
    console.error('slide viewings prune failed', safeErrorText(error));
  }
}
await housekeeping();
// unref: the timer never keeps the process alive on its own (shutdown clears it too).
const housekeepingTimer = setInterval(() => void housekeeping(), HOUSEKEEPING_INTERVAL_MS);
housekeepingTimer.unref();

// Text extraction of uploaded files: one file at a time through Tika, resuming what a restart interrupted. Tika being
// down does not stop the server: jobs wait and retry.
const extraction = await startExtraction({
  config,
  db: database.db,
  jev: config.typesafeApiKey ? jevWithUsage(config.typesafeApiKey, database.db, () => new Date()) : null,
  sync: search?.sync ?? null,
});
console.log(`text extraction: Tika at ${config.tikaUrl}, files in ${config.filesDir}`);

// The trash keeps a deleted document 30 days (C08): purged at start, then daily. Not on the mock seed (dev/E2E): its
// trash is dated on the boards' fixed day (03/11/2026), which the real clock would purge out from under them.
// Frozen (KB_WRITE_MODE): nothing deletes content either, or the copy moving into the chat app would miss it.
const frozen = config.writeMode === 'frozen';
console.log(`write mode: ${config.writeMode}`);
const trashPurge = config.startupSeed || frozen ? null : startTrashPurge(database.db, search?.sync ?? null, config.filesDir);
console.log(`trash purge: ${trashPurge ? 'daily' : frozen ? 'off (KB_WRITE_MODE=frozen)' : 'off (KB_SEED=mock keeps the boards’ trash)'}`);

// Authors of approved texts unchanged for 180 days are told (C20), at start and then daily. Not on the mock seed:
// the boards' inbox is the seed's own.
const staleCheck = config.startupSeed || frozen ? null : startStaleCheck(database.db);
console.log(`stale check: ${staleCheck ? 'daily' : frozen ? 'off (KB_WRITE_MODE=frozen)' : 'off (KB_SEED=mock keeps the boards’ inbox)'}`);

// Loopback only: nginx (production) and the web dev server proxy to it.
const server = createApp({ config, db: database.db, search, userKeysSecret: userKeys.secret, extraction }).listen(config.port, '127.0.0.1', () => {
  console.log(`kb server listening on 127.0.0.1:${config.port} (${config.nodeEnv})`);
});
// A taken port must stop the process (systemd restarts it), not leave it running without a listener.
server.on('error', (error) => {
  console.error('listen failed', safeErrorText(error));
  process.exit(1);
});

let stopping = false;
async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (stopping) process.exit(1);
  stopping = true;
  console.log(`${signal}: closing`);
  clearInterval(housekeepingTimer);
  trashPurge?.stop();
  staleCheck?.stop();
  extraction.close();
  search?.close();
  server.close();
  try {
    await database.close();
    process.exit(0);
  } catch (error) {
    console.error('shutdown failed', safeErrorText(error));
    process.exit(1);
  }
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => void shutdown(signal));
