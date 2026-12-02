/**
 * The offline migration page: it asks who is signed in, reads the stores only then, groups by owner, and offers
 * deletion only after the saved file was picked again and the person confirmed.
 */
import 'fake-indexeddb/auto';
import { screen } from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { answer } from '../test/api-fakes';
import { renderWithI18n } from '../test/render';
import { OfflineMigrationPage } from './offline-migration-page';

function putDraft(record: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('kb-editor', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('drafts', { keyPath: 'id' });
    req.onerror = () => reject(req.error ?? new Error('open failed'));
    req.onsuccess = () => {
      const tx = req.result.transaction('drafts', 'readwrite');
      tx.objectStore('drafts').put(record);
      tx.oncomplete = () => {
        req.result.close();
        resolve();
      };
    };
  });
}

const draft = (id: string, userId?: string): Record<string, unknown> => ({ id, title: 'T', body: 'B', baseRev: '1', editedAt: 1, doc: { id }, userId });

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OfflineMigrationPage', () => {
  it('says nothing is in a clean browser only after reading it, and offers sign-in back to this page', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => answer(200, { signedIn: false, signInAvailable: true })));
    renderWithI18n(<OfflineMigrationPage />);
    expect(await screen.findByText('Everything was read. No copies in this browser.')).toBeTruthy();
    const signIn = screen.getByRole('link', { name: 'Sign in' });
    expect(signIn.getAttribute('href')).toContain('/auth/login?return=%2Foffline-migration.html');
    expect(screen.getByRole('button', { name: 'Delete the old copies' }).hasAttribute('disabled')).toBe(true);
  });

  it('groups by the signed-in account and keeps records without an owner apart', async () => {
    await putDraft(draft('1', 'me'));
    await putDraft(draft('2', 'other'));
    await putDraft(draft('3'));
    vi.stubGlobal('fetch', vi.fn(async () => answer(200, { signedIn: true, signInAvailable: true, user: { id: 'me', name: 'Me', email: null, picture: null } })));
    renderWithI18n(<OfflineMigrationPage />);
    expect(await screen.findByText('Everything was read: 3 copies.')).toBeTruthy();
    expect(screen.getByText('Signed in as Me.')).toBeTruthy();
    for (const group of ['This account’s', 'Other accounts’', 'No known owner']) expect(screen.getByText(group)).toBeTruthy();
  });

  it('counts every record as having no known owner when the account cannot be checked', async () => {
    await putDraft(draft('1', 'me'));
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new Error('offline'))));
    renderWithI18n(<OfflineMigrationPage />);
    expect(await screen.findByText('Everything was read: 1 copies.')).toBeTruthy();
    expect(screen.getByText('No known owner')).toBeTruthy();
    expect(screen.queryByText('This account’s')).toBeNull();
  });
});
