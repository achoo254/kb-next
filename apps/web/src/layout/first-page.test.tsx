import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReaderScreen } from '../pages/reader-screen';
import { SpaceScreen } from '../pages/space-screen';
import { SpacesScreen } from '../pages/spaces-screen';
import { answer } from '../test/api-fakes';
import { renderWithI18n } from '../test/render';
import { hasFirstPage, keepFirstPage } from './first-page';

const SERVER_TEXT = 'The text the server sent';

function open(path: string, html = `<main class="first-page"><p>${SERVER_TEXT}</p></main>`): void {
  window.history.replaceState(null, '', path);
  document.title = 'Title from the server';
  const root = document.createElement('div');
  root.innerHTML = html;
  keepFirstPage(root);
}

const failWith = (reply: () => Promise<Response>): void => {
  vi.stubGlobal('fetch', vi.fn(reply));
};

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  open('/', '');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const SCREENS = [
  ['a text', '/d/dhcp', () => <ReaderScreen id="dhcp" />],
  ['a Space', '/s/linux', () => <SpaceScreen slug="linux" />],
  ['the list of Spaces', '/spaces', () => <SpacesScreen />],
] as const;

describe('the text the server sent', () => {
  it.each(SCREENS)('stays on %s when its data cannot be reached or the server fails, with its title and a retry', async (_name, path, element) => {
    for (const reply of [async () => Promise.reject(new TypeError('blocked')), async () => answer(500, { error: 'internal' })]) {
      open(path);
      failWith(reply);
      const { unmount } = renderWithI18n(element());
      expect(await screen.findByText(SERVER_TEXT)).toBeTruthy();
      expect(document.title).toBe('Title from the server');
      const calls = vi.mocked(fetch).mock.calls.length;
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(calls));
      expect(await screen.findByText(SERVER_TEXT)).toBeTruthy();
      unmount();
    }
  });

  it('gives way to what the server says on purpose: not found, hidden, no access', async () => {
    for (const [status, error] of [
      [404, 'not-found'],
      [403, 'hidden'],
      [403, 'no-access'],
    ] as const) {
      open('/d/dhcp');
      failWith(async () => answer(status, { error }));
      const { unmount, container } = renderWithI18n(<ReaderScreen id="dhcp" />);
      await waitFor(() => expect(container.querySelector(`[data-state="${error}"]`)).toBeTruthy());
      expect(screen.queryByText(SERVER_TEXT)).toBeNull();
      unmount();
    }
  });

  it('is never shown for another page, or when the server sent none', async () => {
    open('/d/dhcp');
    expect(hasFirstPage()).toBe(true);
    window.history.replaceState(null, '', '/d/arp');
    expect(hasFirstPage()).toBe(false);
    open('/d/dhcp', '');
    expect(hasFirstPage()).toBe(false);
    failWith(async () => Promise.reject(new TypeError('offline')));
    renderWithI18n(<ReaderScreen id="dhcp" />);
    expect(await screen.findByText('You are offline')).toBeTruthy();
  });
});
