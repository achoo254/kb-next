/**
 * The public pages as a search engine renders them: the server's page, then the app with only the requests
 * robots.txt allows, in an English browser that never picked a language. A page it may index must never end on an
 * error screen. The web server of the run is Vite, so the page itself is asked from the API server, as nginx does.
 */
import { readFileSync } from 'node:fs';
import { type Browser, type Page, expect, test } from '@playwright/test';
import { API_PORT } from './e2e-env';
import { robotsAllows } from './robots-rules';
import { signInAt } from './sign-in';

const API = `http://127.0.0.1:${API_PORT}`;
const ROBOTS = readFileSync(new URL('../public/robots.txt', import.meta.url), 'utf8');

test.use({ locale: 'en-US', reducedMotion: 'reduce' });

/** Opens `path` with the API requests `allowed` lets through; answers the ones it blocked. */
async function openPage(page: Page, path: string, allowed: (path: string) => boolean): Promise<string[]> {
  const blocked: string[] = [];
  await page.route(
    (url) => url.pathname === path,
    async (route) => {
      if (route.request().resourceType() !== 'document') return route.continue();
      const answer = await route.fetch({ url: `${API}${path}` });
      return route.fulfill({ response: answer });
    },
  );
  // Only the API: Vite also serves the app's own modules under /src/api/.
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const { pathname, search } = new URL(route.request().url());
    if (allowed(`${pathname}${search}`)) return route.continue();
    blocked.push(pathname);
    return route.abort('blockedbyclient');
  });
  await page.goto(path);
  return blocked;
}

/**
 * A Vietnamese text of the seed and an English one, published here (the seed has none): through the API, as its own
 * account, in a context of its own so the pages under test stay a guest's.
 */
async function texts(browser: Browser): Promise<{ vi: string; en: string }> {
  const sitemap = await (await fetch(`${API}/sitemap.xml`)).text();
  const vi = /\/d\/[0-9a-f-]{36}(?=<)/.exec(sitemap)?.[0];
  if (!vi) throw new Error('the seed has no public text');
  const context = await browser.newContext();
  const page = await context.newPage();
  await signInAt(page, '/spaces');
  const headers = { Origin: new URL(page.url()).origin };
  const post = async (path: string, data: object): Promise<unknown> => {
    const answer = await page.request.post(path, { headers, data });
    expect(answer.ok(), `${path}: ${await answer.text()}`).toBe(true);
    return answer.json();
  };
  const created = (await post('/api/documents', { lang: 'en', title: 'How a lease works', body: 'An address is lent for a while, then asked for again.' })) as { id?: string; document?: { id: string } };
  const id = created.id ?? created.document?.id;
  expect(id).toBeTruthy();
  await post(`/api/documents/${id}/submit`, { space: 'networking' });
  await context.close();
  return { vi, en: `/d/${id}` };
}

const byRobots = (path: string): boolean => robotsAllows(ROBOTS, path);

test('a text renders in the language of its address, with nothing it needs blocked', async ({ browser, context }) => {
  for (const [lang, path] of Object.entries(await texts(browser))) {
    const tab = await context.newPage();
    const title = /<h1>([^<]+)<\/h1>/.exec(await (await fetch(`${API}${path}`)).text())?.[1] ?? '';
    const blocked = await openPage(tab, path, byRobots);
    await expect(tab.locator('[data-screen="C11"] h1', { hasText: title })).toBeVisible();
    await expect(tab.locator('html')).toHaveAttribute('lang', lang);
    expect(blocked.filter((p) => /^\/api\/(session|documents\/[^/]+)$/.test(p))).toEqual([]);
    await expect(tab.locator('link[rel="canonical"]')).toHaveAttribute('href', new RegExp(`${path}$`));
  }
});

test('the home page, the list of Spaces and a Space render, with nothing they need blocked', async ({ context }) => {
  for (const [path, shown] of [
    ['/', 'h1'],
    ['/spaces', '[data-id="spaces-item-networking"]'],
    ['/s/networking', '[data-screen="C10"] h1'],
  ] as const) {
    const tab = await context.newPage();
    const blocked = await openPage(tab, path, byRobots);
    await expect(tab.locator(shown).first()).toBeVisible();
    await expect(tab.locator('.first-page')).toHaveCount(0);
    expect(blocked.filter((p) => /^\/api\/(session|spaces)/.test(p))).toEqual([]);
  }
});

test('a text, a Space and the list keep what the server sent when no API answers', async ({ browser, context }) => {
  for (const path of [(await texts(browser)).vi, '/s/networking', '/spaces']) {
    const tab = await context.newPage();
    const serverTitle = /<title>([^<]+)<\/title>/.exec(await (await fetch(`${API}${path}`)).text())?.[1] ?? '';
    const blocked = await openPage(tab, path, () => false);
    await expect(tab.locator('[data-id="kept-first-page"] .first-page h1')).toBeVisible();
    await expect(tab).toHaveTitle(serverTitle.replaceAll('&amp;', '&'));
    expect(blocked.length).toBeGreaterThan(0);
    await expect(tab.locator('html')).not.toContainText('500');
  }
});
