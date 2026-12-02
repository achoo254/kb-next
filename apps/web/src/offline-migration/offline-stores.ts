/**
 * The offline migration page's access to the two stores the old editor left in this browser: `kb-editor` (store
 * `drafts`, pages/editor-drafts.ts) and `kb-office` (store `files`, pages/office-store.ts).
 *
 * Rules this file keeps, because the stores may hold the only copy of someone's work:
 * - A database is opened as it is: existence is checked with `indexedDB.databases()` first, the open names no version,
 *   and any upgrade is aborted. office-store.ts must not be reused here: opening `kb-office` v1 with its version 2
 *   deletes every record.
 * - Every raw record is read, one key at a time, before it is sorted by owner, so records without `userId` are seen
 *   and one record that cannot be read does not hide the others.
 * - A store either was read completely or its answer is "unknown"; an empty answer needs every store read completely.
 * - Nothing is guessed: without a signed-in account every record is "no owner"; records keep their raw `userId`.
 * - The export carries every record as typed JSON (`body`) with its SHA-256, so the saved file can be checked when it
 *   is picked again. A store is cleared only in one readwrite transaction that first finds in it exactly the records
 *   of that file; anything else aborts the transaction and nothing is deleted.
 */

export interface StoreSpec {
  db: string;
  store: string;
}

export const STORES: readonly StoreSpec[] = [
  { db: 'kb-editor', store: 'drafts' },
  { db: 'kb-office', store: 'files' },
];

export type RecordGroup = 'mine' | 'other-account' | 'no-owner' | 'corrupt' | 'unreadable';
export const GROUPS: readonly RecordGroup[] = ['mine', 'other-account', 'no-owner', 'corrupt', 'unreadable'];

export interface FoundRecord {
  key: IDBValidKey;
  group: RecordGroup;
  /** Absent when the record could not be read. */
  value?: unknown;
  /** Why it could not be read. */
  reason?: string;
  /** Not on the server yet: every editor draft, and every Office copy but a `synced` one. */
  pending: boolean;
}

export interface StoreInventory {
  db: string;
  store: string;
  /** `complete`: every record was read (or the database does not exist). */
  status: 'complete' | 'unknown';
  reason: string;
  version: number | null;
  /** Records the store said it holds; null when it could not be asked. */
  total: number | null;
  records: FoundRecord[];
}

export type Verdict = { kind: 'unknown' } | { kind: 'none' } | { kind: 'some'; total: number };

const OPEN_TIMEOUT_MS = 4000;
const READ_TIMEOUT_MS = 8000;

function withTimeout<T>(promise: Promise<T>, ms: number, why: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(why)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('request failed'));
  });
}

function describe(error: unknown): string {
  if (error instanceof Error) return error.name && error.name !== 'Error' ? `${error.name}: ${error.message}` : error.message;
  return String(error);
}

type Opened = { absent: true } | { absent: false; db: IDBDatabase };

/** Opens `name` as it is, never creating or upgrading it. Throws when the browser cannot tell. */
async function openAsIs(name: string): Promise<Opened> {
  if (typeof indexedDB === 'undefined' || indexedDB === null) throw new Error('IndexedDB is not available');
  if (typeof indexedDB.databases === 'function') {
    const list = await withTimeout(indexedDB.databases(), OPEN_TIMEOUT_MS, 'listing databases timed out');
    if (!list.some((info) => info.name === name)) return { absent: true };
  }
  return withTimeout(
    new Promise<Opened>((resolve, reject) => {
      const req = indexedDB.open(name);
      let absent = false;
      req.onupgradeneeded = (event) => {
        // No version was asked for, so an upgrade means the database did not exist: abort, which creates nothing.
        absent = event.oldVersion === 0;
        req.transaction?.abort();
      };
      req.onsuccess = () => resolve({ absent: false, db: req.result });
      req.onblocked = () => reject(new Error('blocked by another tab'));
      req.onerror = (event) => {
        event.preventDefault();
        if (absent) resolve({ absent: true });
        else reject(req.error ?? new Error('open failed'));
      };
    }),
    OPEN_TIMEOUT_MS,
    'open timed out',
  );
}

const isString = (value: unknown): value is string => typeof value === 'string';
const isArrayBuffer = (value: unknown): value is ArrayBuffer => Object.prototype.toString.call(value) === '[object ArrayBuffer]';
const OFFICE_STATES = new Set(['synced', 'draft', 'conflict', 'failed']);

/** Whether `value` has the shape the old editor wrote into `db`. */
function shapeOk(db: string, value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (db === 'kb-editor') return isString(v.id) && isString(v.title) && isString(v.body) && isString(v.baseRev) && typeof v.editedAt === 'number';
  return (
    isString(v.key) &&
    isString(v.documentId) &&
    isString(v.fileId) &&
    isString(v.name) &&
    isArrayBuffer(v.bytes) &&
    v.bytes.byteLength > 0 &&
    isString(v.state) &&
    OFFICE_STATES.has(v.state)
  );
}

/** The raw `userId` of a record, when it names one. */
export function ownerOf(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) return null;
  const owner = (value as { userId?: unknown }).userId;
  return isString(owner) && owner !== '' ? owner : null;
}

/** The group of a record read from `db`; `me` is the signed-in account, null when nobody is signed in. */
export function classify(db: string, value: unknown, me: string | null): Exclude<RecordGroup, 'unreadable'> {
  if (!shapeOk(db, value)) return 'corrupt';
  const owner = ownerOf(value);
  if (owner === null || me === null) return 'no-owner';
  return owner === me ? 'mine' : 'other-account';
}

function isPending(db: string, value: unknown): boolean {
  if (db === 'kb-editor') return true;
  return !(typeof value === 'object' && value !== null && (value as { state?: unknown }).state === 'synced');
}

/** Reads every record of one store, then sorts them into groups. Never changes the database. */
export async function inventory(spec: StoreSpec, me: string | null): Promise<StoreInventory> {
  const out: StoreInventory = { db: spec.db, store: spec.store, status: 'unknown', reason: '', version: null, total: null, records: [] };
  let opened: Opened;
  try {
    opened = await openAsIs(spec.db);
  } catch (error) {
    return { ...out, reason: `open: ${describe(error)}` };
  }
  if (opened.absent) return { ...out, status: 'complete', reason: 'no database', total: 0 };
  const { db } = opened;
  out.version = db.version;
  try {
    const names = Array.from(db.objectStoreNames);
    if (!names.includes(spec.store)) return { ...out, reason: `store ${spec.store} is missing (found: ${names.join(', ') || 'none'})` };
    const read = (): IDBObjectStore => db.transaction(spec.store, 'readonly').objectStore(spec.store);
    const count = await withTimeout(request(read().count()), READ_TIMEOUT_MS, 'count timed out');
    const keys = await withTimeout(request(read().getAllKeys()), READ_TIMEOUT_MS, 'reading keys timed out');
    out.total = count;
    for (const key of keys) {
      let value: unknown;
      try {
        value = await withTimeout(request(read().get(key)), READ_TIMEOUT_MS, 'read timed out');
        if (value === undefined) throw new Error('the record went away while it was read');
      } catch (error) {
        out.records.push({ key, group: 'unreadable', reason: describe(error), pending: true });
        continue;
      }
      out.records.push({ key, group: classify(spec.db, value, me), value, pending: isPending(spec.db, value) });
    }
    const others = names.filter((name) => name !== spec.store);
    if (keys.length !== count) return { ...out, reason: `the store counts ${count} records but lists ${keys.length} keys` };
    if (others.length > 0) return { ...out, reason: `unexpected stores: ${others.join(', ')}` };
    if (out.records.some((record) => record.group === 'unreadable')) return { ...out, reason: 'some records could not be read' };
    return { ...out, status: 'complete' };
  } catch (error) {
    return { ...out, reason: `read: ${describe(error)}` };
  } finally {
    db.close();
  }
}

export function inventoryAll(me: string | null): Promise<StoreInventory[]> {
  return Promise.all(STORES.map((spec) => inventory(spec, me)));
}

/** What the page may say: "none" only when every store was read completely and holds nothing. */
export function verdict(inventories: readonly StoreInventory[]): Verdict {
  if (inventories.length === 0 || inventories.some((i) => i.status !== 'complete')) return { kind: 'unknown' };
  const total = inventories.reduce((sum, i) => sum + (i.total ?? 0), 0);
  return total === 0 ? { kind: 'none' } : { kind: 'some', total };
}

// ---- Encoding: typed JSON that keeps every structured-clone value the old editor stored, bytes as base64.

export type Encoded = null | boolean | string | number | Encoded[] | { $: string; v?: Encoded | [string, Encoded][]; t?: string };

const MAX_DEPTH = 64;

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/**
 * Encodes a stored value. Synchronous on purpose: it also runs inside the readwrite transaction that compares the
 * store with the file, and an await there would let the transaction commit. A value it cannot encode (a Blob, a
 * class instance) throws, so the record is reported instead of being changed by the encoding.
 */
export function encodeValue(value: unknown, depth = 0): Encoded {
  if (depth > MAX_DEPTH) throw new Error('nested too deeply');
  if (value === undefined) return { $: 'undefined' };
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) ? value : { $: 'number', v: String(value) };
  if (typeof value === 'bigint') return { $: 'bigint', v: value.toString() };
  if (isArrayBuffer(value)) return { $: 'bytes', v: toBase64(new Uint8Array(value)) };
  if (ArrayBuffer.isView(value)) {
    return { $: 'view', t: value.constructor.name, v: toBase64(new Uint8Array(value.buffer, value.byteOffset, value.byteLength)) };
  }
  if (value instanceof Date) return { $: 'date', v: String(value.getTime()) };
  if (Array.isArray(value)) return value.map((item: unknown) => encodeValue(item, depth + 1));
  if (typeof value === 'object' && Object.prototype.toString.call(value) === '[object Object]') {
    const record = value as Record<string, unknown>;
    return { $: 'object', v: Object.keys(record).sort().map((key): [string, Encoded] => [key, encodeValue(record[key], depth + 1)]) };
  }
  throw new Error(`cannot encode ${Object.prototype.toString.call(value)}`);
}

/** The identity of a record in a file and in a store: its database and its encoded key. */
export function recordId(db: string, key: IDBValidKey): string {
  return `${db} ${JSON.stringify(encodeValue(key))}`;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// ---- Export

export const EXPORT_FORMAT = 'kb-offline-export';
export const EXPORT_VERSION = 1;

export interface ExportItem {
  db: string;
  key: Encoded;
  group: RecordGroup;
  /** The record's raw `userId`, never assigned by this page. */
  owner: string | null;
  pending: boolean;
  sha256: string;
  /** JSON text of the encoded value. */
  body: string;
}

export interface SkippedRecord {
  db: string;
  key: Encoded | string;
  group: RecordGroup;
  reason: string;
}

export interface ExportMeta {
  exportedAt: string;
  origin: string;
  account: string | null;
}

export interface ExportResult {
  file: Blob;
  count: number;
  /** Records of the chosen groups that are not in the file: unreadable, or impossible to encode. */
  skipped: SkippedRecord[];
}

function encodedKeyOrText(key: IDBValidKey): Encoded | string {
  try {
    return encodeValue(key);
  } catch {
    return String(key);
  }
}

/**
 * One JSON file with the records of the chosen groups as they are stored, plus where and when they were read. Built
 * from parts, so the records are not joined into one string first.
 */
export async function buildExport(inventories: readonly StoreInventory[], groups: readonly RecordGroup[], meta: ExportMeta): Promise<ExportResult> {
  const parts: string[] = [];
  const skipped: SkippedRecord[] = [];
  let count = 0;
  for (const inv of inventories) {
    for (const record of inv.records) {
      if (!groups.includes(record.group)) continue;
      if (!('value' in record)) {
        skipped.push({ db: inv.db, key: encodedKeyOrText(record.key), group: record.group, reason: record.reason ?? 'could not be read' });
        continue;
      }
      let item: ExportItem;
      try {
        const body = JSON.stringify(encodeValue(record.value));
        item = { db: inv.db, key: encodeValue(record.key), group: record.group, owner: ownerOf(record.value), pending: record.pending, sha256: await sha256(body), body };
      } catch (error) {
        skipped.push({ db: inv.db, key: encodedKeyOrText(record.key), group: record.group, reason: describe(error) });
        continue;
      }
      parts.push((count === 0 ? '' : ',') + JSON.stringify(item));
      count += 1;
    }
  }
  const stores = inventories.map((i) => ({ db: i.db, store: i.store, version: i.version, status: i.status, reason: i.reason, total: i.total }));
  const head = JSON.stringify({ format: EXPORT_FORMAT, version: EXPORT_VERSION, ...meta, groups, stores, skipped, count });
  // `{…,"count":n` + `,"items":[` + items + `]}`: the head object stays open for the items array.
  const file = new Blob([head.slice(0, -1), ',"items":[', ...parts, ']}'], { type: 'application/json' });
  return { file, count, skipped };
}

// ---- The saved file, picked again

/** Record id → encoded body, per database. */
export type SavedRecords = ReadonlyMap<string, string>;

export type ReadFileResult = { ok: true; count: number; saved: SavedRecords } | { ok: false; reason: 'unreadable' | 'format' | 'count' | 'hash' };

function isExportItem(value: unknown): value is ExportItem {
  if (typeof value !== 'object' || value === null) return false;
  const item = value as Partial<ExportItem>;
  return isString(item.db) && isString(item.body) && isString(item.sha256) && item.key !== undefined;
}

/** Parses a saved export and checks every record against its hash. The hash finds a damaged file, not a forged one. */
export async function readExportFile(text: string): Promise<ReadFileResult> {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'unreadable' };
  }
  if (typeof data !== 'object' || data === null) return { ok: false, reason: 'format' };
  const file = data as { format?: unknown; version?: unknown; count?: unknown; items?: unknown };
  if (file.format !== EXPORT_FORMAT || file.version !== EXPORT_VERSION || !Array.isArray(file.items)) return { ok: false, reason: 'format' };
  if (file.items.length !== file.count) return { ok: false, reason: 'count' };
  const saved = new Map<string, string>();
  for (const item of file.items) {
    if (!isExportItem(item)) return { ok: false, reason: 'format' };
    if ((await sha256(item.body)) !== item.sha256) return { ok: false, reason: 'hash' };
    saved.set(`${item.db} ${JSON.stringify(item.key)}`, item.body);
  }
  if (saved.size !== file.items.length) return { ok: false, reason: 'format' };
  return { ok: true, count: saved.size, saved };
}

export interface StoreDiff {
  /** In the store but not in the file, or different from it. */
  notSaved: number;
  /** In the file but no longer in the store. */
  gone: number;
}

/** Compares a store's records (record id → encoded body) with the saved file's records of the same database. */
export function diffStore(db: string, live: ReadonlyMap<string, string>, saved: SavedRecords): StoreDiff {
  let notSaved = 0;
  for (const [id, body] of live) if (saved.get(id) !== body) notSaved += 1;
  let gone = 0;
  const prefix = `${db} `;
  for (const id of saved.keys()) if (id.startsWith(prefix) && !live.has(id)) gone += 1;
  return { notSaved, gone };
}

/** Encodes what an inventory read, for diffStore; null when a record could not be read or encoded. */
export function liveRecords(inv: StoreInventory): Map<string, string> | null {
  const live = new Map<string, string>();
  for (const record of inv.records) {
    if (!('value' in record)) return null;
    try {
      live.set(recordId(inv.db, record.key), JSON.stringify(encodeValue(record.value)));
    } catch {
      return null;
    }
  }
  return live;
}

// ---- Deleting

export type DeleteOutcome =
  | { kind: 'deleted'; count: number }
  | { kind: 'absent' }
  /** The store does not hold exactly the file's records: nothing was deleted. */
  | { kind: 'changed'; diff: StoreDiff }
  | { kind: 'unknown'; reason: string };

/**
 * Clears `spec`'s store only if, inside one readwrite transaction, it holds exactly the saved file's records of that
 * database. The comparison runs synchronously in the request callbacks, so the transaction cannot commit between
 * the check and the clear; any difference or error aborts it.
 */
export async function deleteIfUnchanged(spec: StoreSpec, saved: SavedRecords): Promise<DeleteOutcome> {
  let opened: Opened;
  try {
    opened = await openAsIs(spec.db);
  } catch (error) {
    return { kind: 'unknown', reason: `open: ${describe(error)}` };
  }
  if (opened.absent) return { kind: 'absent' };
  const { db } = opened;
  try {
    const names = Array.from(db.objectStoreNames);
    if (!names.includes(spec.store)) return { kind: 'unknown', reason: `store ${spec.store} is missing` };
    if (names.length !== 1) return { kind: 'unknown', reason: `unexpected stores: ${names.filter((n) => n !== spec.store).join(', ')}` };
    return await withTimeout(
      new Promise<DeleteOutcome>((resolve) => {
        let outcome: DeleteOutcome = { kind: 'unknown', reason: 'the transaction ended early' };
        const tx = db.transaction(spec.store, 'readwrite');
        const store = tx.objectStore(spec.store);
        const fail = (reason: string): void => {
          outcome = { kind: 'unknown', reason };
          tx.abort();
        };
        tx.oncomplete = () => resolve(outcome);
        tx.onabort = () => resolve(outcome.kind === 'deleted' ? { kind: 'unknown', reason: 'the browser aborted the deletion' } : outcome);
        const keysReq = store.getAllKeys();
        keysReq.onerror = (event) => {
          event.preventDefault();
          fail(`reading keys: ${describe(keysReq.error)}`);
        };
        keysReq.onsuccess = () => {
          const keys = keysReq.result;
          const valuesReq = store.getAll();
          valuesReq.onerror = (event) => {
            event.preventDefault();
            fail(`reading records: ${describe(valuesReq.error)}`);
          };
          valuesReq.onsuccess = () => {
            const values = valuesReq.result;
            if (values.length !== keys.length) {
              fail('keys and records disagree');
              return;
            }
            const live = new Map<string, string>();
            try {
              keys.forEach((key, i) => live.set(recordId(spec.db, key), JSON.stringify(encodeValue(values[i]))));
            } catch (error) {
              fail(`encoding: ${describe(error)}`);
              return;
            }
            const diff = diffStore(spec.db, live, saved);
            if (diff.notSaved > 0 || diff.gone > 0) {
              outcome = { kind: 'changed', diff };
              tx.abort();
              return;
            }
            const clearReq = store.clear();
            clearReq.onsuccess = () => {
              outcome = { kind: 'deleted', count: keys.length };
            };
            clearReq.onerror = (event) => {
              event.preventDefault();
              fail(`clearing: ${describe(clearReq.error)}`);
            };
          };
        };
      }),
      READ_TIMEOUT_MS * 4,
      'deletion timed out',
    );
  } catch (error) {
    return { kind: 'unknown', reason: describe(error) };
  } finally {
    db.close();
  }
}
