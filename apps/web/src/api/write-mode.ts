/**
 * Whether this page may touch the drafts the browser keeps (IndexedDB `kb-office` and `kb-editor`).
 *
 * While the server runs with KB_WRITE_MODE=frozen (the knowledge base is moving into Chat), those stores hold the only
 * copy of work that has to be rescued on /offline-migration.html, so the app must not open, upgrade, change or delete
 * them: opening `kb-office` with the store's own version would even delete an older one. The mode comes from
 * GET /api/session, asked once per page. Anything but a clear `open` (no answer, an error, a server that does not
 * say) counts as frozen.
 */
import { type WriteMode, fetchSession } from './session-api';

let known: Promise<WriteMode> | null = null;

async function ask(): Promise<WriteMode> {
  try {
    return (await fetchSession()).writeMode ?? 'frozen';
  } catch {
    return 'frozen';
  }
}

/** The server's write mode for this page: `frozen` unless the server said `open`. */
export function writeMode(): Promise<WriteMode> {
  known ??= ask();
  return known;
}

/** Whether the app may open the drafts kept in this browser. */
export async function localStoresAllowed(): Promise<boolean> {
  return (await writeMode()) === 'open';
}

/**
 * Sets the mode without asking the server: test setup (src/test/setup.ts) opens it, so a test of the stores does not
 * depend on a session answer. `null` forgets it, so the next call asks again.
 */
export function setKnownWriteMode(mode: WriteMode | null): void {
  known = mode === null ? null : Promise.resolve(mode);
}
