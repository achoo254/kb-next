/**
 * The write mode the app learns from GET /api/session: only a clear `open` lets it touch the drafts kept in the
 * browser; frozen, an error or a server that does not say leaves IndexedDB exactly as it is, and the notice shows.
 */
import 'fake-indexeddb/auto';
import { screen } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithI18n } from '../test/render';
import { answer } from '../test/api-fakes';
import { FrozenNotice } from '../layout/frozen-notice';
import type { EditableDocument } from './authoring-api';
import { type EditorDraft, listDrafts, resetDraftStore, writeDraft } from '../pages/editor-drafts';
import { listEntries, resetOfficeStore } from '../pages/office-store';
import { localStoresAllowed, setKnownWriteMode, writeMode } from './write-mode';

const DOC: EditableDocument = {
  id: 'd',
  title: 'T',
  body: 'B',
  type: 'note',
  lang: 'vi',
  origin: 'own',
  status: 'draft',
  planet: 'violet',
  rev: '2026-12-02T00:00:00.000Z',
  version: 1,
  savedAt: '2026-12-02T00:00:00.000Z',
  space: { slug: 'personal-x', nameVi: 'Vũ trụ', nameEn: 'Universe', tint: '#F9A8D4', glow: '#EC4899', kind: 'personal' },
  collection: null,
};
const DRAFT: EditorDraft = { id: 'd', title: 'T', body: 'B', planet: null, baseRev: '1', editedAt: 1, doc: DOC, userId: 'me' };

const session = (extra: Record<string, unknown>): Response => answer(200, { signedIn: true, signInAvailable: true, user: { id: 'me', name: null, email: null, picture: null }, ...extra });

beforeEach(async () => {
  await resetOfficeStore();
  await resetDraftStore();
  globalThis.indexedDB = new IDBFactory();
  setKnownWriteMode(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function databaseNames(): Promise<string[]> {
  return (await indexedDB.databases()).map((info) => info.name ?? '');
}

describe('writeMode', () => {
  it('follows the server and asks it once', async () => {
    const fetch = vi.fn(async () => session({ writeMode: 'open' }));
    vi.stubGlobal('fetch', fetch);
    expect(await writeMode()).toBe('open');
    expect(await localStoresAllowed()).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['frozen', async () => session({ writeMode: 'frozen' })],
    ['a server that does not say', async () => session({})],
    ['an unknown mode', async () => session({ writeMode: 'readonly' })],
    ['an error answer', async () => answer(500, { error: 'boom' })],
    ['no connection', async () => Promise.reject(new TypeError('offline'))],
  ])('counts %s as frozen', async (_name, reply) => {
    vi.stubGlobal('fetch', vi.fn(reply));
    expect(await writeMode()).toBe('frozen');
    expect(await localStoresAllowed()).toBe(false);
  });
});

describe('the stores while frozen', () => {
  it('never opens or creates kb-office or kb-editor, and keeps nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => session({ writeMode: 'frozen' })));
    expect(await listEntries('me')).toEqual([]);
    expect(await listDrafts('me')).toEqual([]);
    await writeDraft(DRAFT);
    expect(await databaseNames()).toEqual([]);
  });

  it('leaves an existing kb-office v1 as it is (the store code would upgrade and empty it)', async () => {
    await new Promise<void>((resolve) => {
      const req = indexedDB.open('kb-office', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('files', { keyPath: 'documentId' }).put({ documentId: 'old', bytes: new ArrayBuffer(4) });
      req.onsuccess = () => {
        req.result.close();
        resolve();
      };
    });
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))));
    expect(await listEntries('me')).toEqual([]);
    expect((await indexedDB.databases()).find((info) => info.name === 'kb-office')?.version).toBe(1);
  });

  it('opens them as before when the server says open', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => session({ writeMode: 'open' })));
    await writeDraft(DRAFT);
    expect((await listDrafts('me')).map((draft) => draft.id)).toEqual(['d']);
    expect(await databaseNames()).toContain('kb-editor');
  });
});

describe('FrozenNotice', () => {
  it('points to the offline migration page while frozen', async () => {
    setKnownWriteMode('frozen');
    renderWithI18n(<FrozenNotice />);
    const link = await screen.findByRole('link', { name: 'Rescue drafts' });
    expect(link.getAttribute('href')).toBe('/offline-migration.html');
    expect(link.getAttribute('rel')).toBe('external');
  });

  it('shows nothing while open', async () => {
    setKnownWriteMode('open');
    renderWithI18n(<FrozenNotice />);
    await localStoresAllowed();
    await Promise.resolve();
    expect(screen.queryByRole('complementary')).toBeNull();
  });
});
