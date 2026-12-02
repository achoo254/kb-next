// @vitest-environment node
/**
 * The offline migration page's store access: every record is read and grouped without guessing an owner, a database
 * is never created or upgraded (kb-office v1 survives), anything not fully read answers "unknown", the export keeps
 * the raw records and is checked when picked again, and a store is cleared only when it holds exactly the file's
 * records.
 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  type RecordGroup,
  STORES,
  type StoreInventory,
  buildExport,
  classify,
  deleteIfUnchanged,
  diffStore,
  encodeValue,
  inventory,
  inventoryAll,
  liveRecords,
  readExportFile,
  recordId,
  verdict,
} from './offline-stores';

const ME = 'user-me';
const META = { exportedAt: '2026-12-02T00:00:00.000Z', origin: 'https://example.test', account: ME };
const [EDITOR, OFFICE] = STORES as [(typeof STORES)[number], (typeof STORES)[number]];

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

function put(name: string, version: number, store: string, keyPath: string | null, records: readonly unknown[], keys?: readonly IDBValidKey[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, version);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(store)) req.result.createObjectStore(store, keyPath === null ? undefined : { keyPath });
    };
    req.onerror = () => reject(req.error ?? new Error('open failed'));
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction(store, 'readwrite');
      records.forEach((record, i) => tx.objectStore(store).put(record, keys?.[i]));
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error ?? new Error('write failed'));
    };
  });
}

const draft = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  title: `T ${id}`,
  body: `nội dung ${id}`,
  planet: null,
  baseRev: '1',
  editedAt: 5,
  doc: { id },
  ...extra,
});

const entry = (userId: string | undefined, documentId: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  key: `${userId ?? ''}|${documentId}`,
  userId,
  documentId,
  fileId: 'f',
  name: 'a.docx',
  kind: 'docx',
  bytes: new Uint8Array([80, 75, 3, 4, 250]).buffer,
  state: 'draft',
  revision: 1,
  editedAt: 1,
  usedAt: 1,
  error: null,
  conflict: null,
  ...extra,
});

function groups(inventories: readonly StoreInventory[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const inv of inventories) for (const record of inv.records) out[record.group] = (out[record.group] ?? 0) + 1;
  return out;
}

async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).map((info) => info.name ?? '');
}

async function exportedText(inventories: readonly StoreInventory[], chosen: readonly RecordGroup[] = ['mine', 'other-account', 'no-owner', 'corrupt']): Promise<string> {
  return (await buildExport(inventories, chosen, META)).file.text();
}

describe('reading', () => {
  it('in a clean browser says nothing was found and creates no database', async () => {
    const all = await inventoryAll(ME);
    expect(verdict(all)).toEqual({ kind: 'none' });
    expect(await databaseNames()).toEqual([]);
  });

  it('creates no database even when the browser cannot list them', async () => {
    // An own property hides the prototype's method; deleting it brings the method back.
    Object.defineProperty(indexedDB, 'databases', { value: undefined, configurable: true });
    const all = await inventoryAll(ME);
    Reflect.deleteProperty(indexedDB, 'databases');
    expect(verdict(all)).toEqual({ kind: 'none' });
    expect(await databaseNames()).toEqual([]);
  });

  it('reads every record before grouping it: mine, other accounts, no owner, corrupt', async () => {
    await put('kb-editor', 1, 'drafts', 'id', [draft('1', { userId: ME }), draft('2'), draft('3', { userId: 'other' }), draft('4', { userId: '' }), { id: '5', title: 7 }]);
    await put('kb-office', 2, 'files', 'key', [
      entry(ME, 'a'),
      entry('other', 'b'),
      entry(ME, 'c', { state: 'synced' }),
      entry(ME, 'd', { bytes: new ArrayBuffer(0) }),
      entry(ME, 'e', { bytes: 'x' }),
      entry(undefined, 'f'),
    ]);
    const all = await inventoryAll(ME);
    expect(groups(all)).toEqual({ mine: 3, 'no-owner': 3, 'other-account': 2, corrupt: 3 });
    expect(verdict(all)).toEqual({ kind: 'some', total: 11 });
    const synced = all[1]?.records.find((r) => r.key === `${ME}|c`);
    expect(synced?.pending).toBe(false);
  });

  it('never guesses an owner when nobody is signed in', async () => {
    await put('kb-editor', 1, 'drafts', 'id', [draft('1', { userId: ME }), draft('2')]);
    expect(groups(await inventoryAll(null))).toEqual({ 'no-owner': 2 });
    expect(classify('kb-editor', draft('1', { userId: ME }), null)).toBe('no-owner');
  });

  it('reads kb-office v1 and leaves it as it was (the old store code would delete it)', async () => {
    await put('kb-office', 1, 'files', 'documentId', [{ documentId: 'old', name: 'x.docx', bytes: new ArrayBuffer(4), state: 'draft' }]);
    const first = await inventory(OFFICE, ME);
    expect(first.status).toBe('complete');
    expect(first.version).toBe(1);
    expect(first.records.map((r) => r.group)).toEqual(['corrupt']);
    const again = await inventory(OFFICE, ME);
    expect(again.version).toBe(1);
    expect(again.records).toHaveLength(1);
  });

  it('reads a newer version than the editor knew', async () => {
    await put('kb-office', 9, 'files', 'key', [entry(ME, 'a')]);
    expect(groups([await inventory(OFFICE, ME)])).toEqual({ mine: 1 });
  });

  it('answers unknown when the store is missing or another store is there', async () => {
    await put('kb-office', 2, 'other', 'key', [entry(ME, 'a')]);
    expect((await inventory(OFFICE, ME)).status).toBe('unknown');
    await new Promise<void>((resolve) => {
      const req = indexedDB.open('kb-editor', 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('drafts', { keyPath: 'id' });
        req.result.createObjectStore('extra');
      };
      req.onsuccess = () => {
        req.result.close();
        resolve();
      };
    });
    const all = await inventoryAll(ME);
    expect(all.map((i) => i.status)).toEqual(['unknown', 'unknown']);
    expect(verdict(all)).toEqual({ kind: 'unknown' });
  });

  it('answers unknown when IndexedDB is missing or open fails', async () => {
    const real = globalThis.indexedDB;
    Object.defineProperty(globalThis, 'indexedDB', { value: undefined, configurable: true, writable: true });
    expect(verdict(await inventoryAll(ME))).toEqual({ kind: 'unknown' });
    globalThis.indexedDB = real;
    vi.spyOn(indexedDB, 'databases').mockRejectedValueOnce(new DOMException('denied', 'SecurityError')).mockRejectedValueOnce(new DOMException('denied', 'SecurityError'));
    const all = await inventoryAll(ME);
    expect(verdict(all)).toEqual({ kind: 'unknown' });
    expect(all[0]?.reason).toContain('SecurityError');
  });

  it('keeps the other records when one cannot be read, and says unknown', async () => {
    await put('kb-editor', 1, 'drafts', 'id', [draft('1', { userId: ME }), draft('2', { userId: ME })]);
    const get = IDBObjectStore.prototype.get;
    const spy = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      if (key === '2') throw new DOMException('bad blob', 'DataError');
      return get.call(this, key);
    });
    const inv = await inventory(EDITOR, ME);
    spy.mockRestore();
    expect(inv.status).toBe('unknown');
    expect(groups([inv])).toEqual({ mine: 1, unreadable: 1 });
    expect(verdict([inv])).toEqual({ kind: 'unknown' });
  });
});

describe('encoding', () => {
  it('keeps what JSON alone would lose', () => {
    const encoded = JSON.stringify(encodeValue({ b: undefined, a: NaN, d: new Date(5), bytes: new Uint8Array([1, 2]).buffer, view: new Uint8Array([3]), n: -0 }));
    expect(encoded).toBe(
      '{"$":"object","v":[["a",{"$":"number","v":"NaN"}],["b",{"$":"undefined"}],["bytes",{"$":"bytes","v":"AQI="}],["d",{"$":"date","v":"5"}],["n",{"$":"number","v":"0"}],["view",{"$":"view","t":"Uint8Array","v":"Aw=="}]]}',
    );
  });

  it('refuses what it cannot encode instead of changing it', () => {
    expect(() => encodeValue(new Blob(['x']))).toThrow(/cannot encode/);
  });
});

describe('export and the saved file', () => {
  it('exports only the chosen groups with their raw owner, and reports unreadable records', async () => {
    await put('kb-editor', 1, 'drafts', 'id', [draft('1', { userId: ME }), draft('2', { userId: 'other' }), draft('3')]);
    const [editor, office] = await inventoryAll(ME);
    if (!editor || !office) throw new Error('two stores expected');
    const unreadable: StoreInventory = { ...editor, records: [...editor.records, { key: '9', group: 'unreadable', reason: 'broken', pending: true }] };
    const result = await buildExport([unreadable, office], ['mine', 'unreadable'], META);
    expect(result.count).toBe(1);
    expect(result.skipped).toEqual([{ db: 'kb-editor', key: '9', group: 'unreadable', reason: 'broken' }]);
    const file = JSON.parse(await result.file.text()) as { items: { owner: string; group: string }[]; account: string; stores: unknown[]; count: number };
    expect(file.count).toBe(1);
    expect(file.items.map((i) => [i.group, i.owner])).toEqual([['mine', ME]]);
    expect(file.account).toBe(ME);
    expect(file.stores).toHaveLength(2);
  });

  it('reads a good file back and matches the stores', async () => {
    await put('kb-editor', 1, 'drafts', 'id', [draft('1', { userId: ME })]);
    await put('kb-office', 2, 'files', 'key', [entry(ME, 'a', { bytes: crypto.getRandomValues(new Uint8Array(60_000)).buffer })]);
    const all = await inventoryAll(ME);
    const read = await readExportFile(await exportedText(all));
    if (!read.ok) throw new Error(read.reason);
    expect(read.count).toBe(2);
    for (const inv of all) expect(diffStore(inv.db, liveRecords(inv) ?? new Map(), read.saved)).toEqual({ notSaved: 0, gone: 0 });
  });

  it('refuses a cut, edited or shortened file', async () => {
    await put('kb-editor', 1, 'drafts', 'id', [draft('1', { userId: ME }), draft('2', { userId: ME })]);
    const text = await exportedText(await inventoryAll(ME));
    expect(await readExportFile(text.slice(0, -20))).toEqual({ ok: false, reason: 'unreadable' });
    expect(await readExportFile(text.replace('nội dung 1', 'noi dung 1'))).toEqual({ ok: false, reason: 'hash' });
    const shorter = JSON.parse(text) as { items: unknown[] };
    shorter.items.pop();
    expect(await readExportFile(JSON.stringify(shorter))).toEqual({ ok: false, reason: 'count' });
    expect(await readExportFile('{"format":"other"}')).toEqual({ ok: false, reason: 'format' });
  });

  it('sees a record that changed or arrived after the export', async () => {
    await put('kb-editor', 1, 'drafts', 'id', [draft('1', { userId: ME })]);
    const read = await readExportFile(await exportedText(await inventoryAll(ME)));
    if (!read.ok) throw new Error(read.reason);
    await put('kb-editor', 1, 'drafts', 'id', [draft('1', { userId: ME, body: 'sửa sau' }), draft('2')]);
    const inv = await inventory(EDITOR, ME);
    expect(diffStore('kb-editor', liveRecords(inv) ?? new Map(), read.saved)).toEqual({ notSaved: 2, gone: 0 });
  });
});

describe('deleting', () => {
  async function savedFile(): Promise<Map<string, string>> {
    const read = await readExportFile(await exportedText(await inventoryAll(ME)));
    if (!read.ok) throw new Error(read.reason);
    return new Map(read.saved);
  }

  it('clears a store that holds exactly the saved records, and keeps the database as it was', async () => {
    await put('kb-editor', 1, 'drafts', 'id', [draft('1', { userId: ME }), draft('2')]);
    await put('kb-office', 1, 'files', 'documentId', [{ documentId: 'old', bytes: new ArrayBuffer(4) }]);
    const saved = await savedFile();
    expect(await deleteIfUnchanged(EDITOR, saved)).toEqual({ kind: 'deleted', count: 2 });
    expect(await deleteIfUnchanged(OFFICE, saved)).toEqual({ kind: 'deleted', count: 1 });
    const all = await inventoryAll(ME);
    expect(verdict(all)).toEqual({ kind: 'none' });
    expect(all[1]?.version).toBe(1);
  });

  it('deletes nothing when a record changed, arrived or left after the export', async () => {
    await put('kb-editor', 1, 'drafts', 'id', [draft('1', { userId: ME })]);
    const saved = await savedFile();
    await put('kb-editor', 1, 'drafts', 'id', [draft('2')]);
    expect(await deleteIfUnchanged(EDITOR, saved)).toEqual({ kind: 'changed', diff: { notSaved: 1, gone: 0 } });
    expect((await inventory(EDITOR, ME)).total).toBe(2);

    const both = await savedFile();
    both.set(recordId('kb-editor', 'gone'), '"x"');
    expect(await deleteIfUnchanged(EDITOR, both)).toEqual({ kind: 'changed', diff: { notSaved: 0, gone: 1 } });
    expect((await inventory(EDITOR, ME)).total).toBe(2);
  });

  it('deletes nothing when only some groups were exported', async () => {
    await put('kb-editor', 1, 'drafts', 'id', [draft('1', { userId: ME }), draft('2', { userId: 'other' })]);
    const read = await readExportFile(await exportedText(await inventoryAll(ME), ['mine']));
    if (!read.ok) throw new Error(read.reason);
    expect(await deleteIfUnchanged(EDITOR, read.saved)).toMatchObject({ kind: 'changed' });
    expect((await inventory(EDITOR, ME)).total).toBe(2);
  });

  it('answers absent for a database that does not exist, without creating it', async () => {
    expect(await deleteIfUnchanged(EDITOR, new Map())).toEqual({ kind: 'absent' });
    expect(await databaseNames()).toEqual([]);
  });

  it('deletes nothing from a database with an unexpected store', async () => {
    await put('kb-editor', 1, 'drafts', 'id', [draft('1')]);
    const saved = await savedFile();
    await new Promise<void>((resolve) => {
      const req = indexedDB.open('kb-editor', 2);
      req.onupgradeneeded = () => req.result.createObjectStore('extra');
      req.onsuccess = () => {
        req.result.close();
        resolve();
      };
    });
    expect(await deleteIfUnchanged(EDITOR, saved)).toMatchObject({ kind: 'unknown' });
  });
});
