/** The public pages: their own head and text, always what a guest may read, and one 404 for everything else. */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadKbBrand, renderIndexHtml } from '../../../web/vite-brand';
import { createDocument, createLink, createSpace, createUser, updateDocument } from '../../test/content-fixtures';
import { type FakeIdp, startFakeIdp } from '../../test/fake-idp';
import { signIn } from '../../test/sign-in';
import { type TestServer, startTestServer } from '../../test/test-server';
import { PAGE_CSP } from '../share/og-page';

const SECRET = 'test-secret-'.padEnd(40, 'x');
const TEMPLATE = renderIndexHtml(readFileSync(new URL('../../../web/index.html', import.meta.url), 'utf8'), loadKbBrand());
const HIDDEN_WORDS = 'only-the-author-may-read-this';

let idp: FakeIdp;
let server: TestServer;
let adminCookie = '';
let spaceId = '';
let vi = '';
let en = '';
let templateFails = false;
const closed: Record<string, string> = {};

beforeAll(async () => {
  idp = await startFakeIdp({ clientId: 'kb-web', clientSecret: SECRET, sub: 'admin-sub' });
  server = await startTestServer({ AUTH_ISSUER: idp.issuer, AUTH_CLIENT_SECRET: SECRET, ADMIN_SUBS: 'admin-sub' }, {}, () => new Date(), null, () => ({
    loadTemplate: async () => {
      if (templateFails) throw new Error('ENOENT: no index.html');
      return TEMPLATE;
    },
  }));
  const { db } = server.database;
  adminCookie = await signIn(server);
  const authorId = await createUser(db);
  spaceId = await createSpace(db, 'linux');
  const group = randomUUID();
  const text = { spaceId, authorId, translationGroupId: group };
  vi = await createDocument(db, { ...text, title: 'Ổ đĩa <script>x</script> & "co"', texts: ['Mở đầu về ổ đĩa. [[Private one]]', 'Phần hai'] });
  en = await createDocument(db, { ...text, lang: 'en', title: 'Disks', texts: ['An opening about disks.'] });
  closed.private = await createDocument(db, { spaceId, authorId, title: 'Private one', status: 'private', texts: [HIDDEN_WORDS] });
  closed.draft = await createDocument(db, { spaceId, authorId, title: 'Draft one', status: 'draft', texts: [HIDDEN_WORDS] });
  closed.hidden = await createDocument(db, { spaceId, authorId, title: 'Hidden one', hidden: true, texts: [HIDDEN_WORDS] });
  closed.trashed = await createDocument(db, { spaceId, authorId, title: 'Trashed one', deletedAt: new Date(), texts: [HIDDEN_WORDS] });
  closed.journey = await createDocument(db, { spaceId, authorId, title: 'Journey one', type: 'journey', texts: [HIDDEN_WORDS] });
  closed.unknown = randomUUID();
  closed.invalid = 'not-an-id';
  if (closed.private) await createLink(db, vi, closed.private);
});

afterAll(async () => {
  await server?.close();
  await idp?.close();
});

async function page(path: string, cookie?: string): Promise<{ status: number; html: string; res: Response }> {
  const res = await fetch(`${server.origin}${path}`, cookie ? { headers: { cookie } } : {});
  return { status: res.status, html: await res.text(), res };
}
const canonicals = (html: string): string[] => [...html.matchAll(/<link rel="canonical" href="([^"]*)"/g)].map((m) => m[1]?.replace(/^https?:\/\/[^/]+/, '') ?? '');
const alternates = (html: string): string[] => [...html.matchAll(/hreflang="(\w+)" href="[^"]*?(\/d\/[^"]+)" \/>/g)].map((m) => `${m[1]} ${m[2]}`);

describe('a text page', () => {
  it('is its own canonical page, in its own language, with its title, description and text', async () => {
    const { status, html } = await page(`/d/${vi}?utm_source=x`);
    expect(status).toBe(200);
    expect(canonicals(html)).toEqual([`/d/${vi}`]);
    expect(html).toContain(`<html lang="vi" data-text-lang="vi">`);
    expect(html).toContain('<title>Ổ đĩa &lt;script&gt;x&lt;/script&gt; &amp; &quot;co&quot; · ');
    expect(html).toContain('<meta name="description" content="Mở đầu về ổ đĩa.');
    expect(html).toContain('Phần hai');
    expect(html).not.toContain('<script>x');
    expect(html).not.toContain('noindex');
  });

  it('names its translation both ways, itself included', async () => {
    const pair = [`en /d/${en}`, `vi /d/${vi}`];
    expect(alternates((await page(`/d/${vi}`)).html).sort()).toEqual(pair);
    const english = (await page(`/d/${en}`)).html;
    expect(alternates(english).sort()).toEqual(pair);
    expect(english).toContain('<html lang="en" data-text-lang="en">');
    expect(canonicals(english)).toEqual([`/d/${en}`]);
  });

  it('never links a text a guest may not read, even one written as a wikilink', async () => {
    const { html } = await page(`/d/${vi}`);
    for (const id of Object.values(closed)) expect(html).not.toContain(id);
  });

  it('leaves a translation that stopped being public out of the alternates', async () => {
    await updateDocument(server.database.db, en, { status: 'private' });
    expect((await page(`/d/${vi}`)).html).not.toContain(en);
    await updateDocument(server.database.db, en, { status: 'approved' });
  });
});

describe('what a guest may not read', () => {
  it('is the same 404 page as an address with nothing behind it', async () => {
    const unknown = await page(`/d/${closed.unknown}`);
    expect(unknown.status).toBe(404);
    expect(unknown.html).toContain('<meta name="robots" content="noindex" />');
    expect(unknown.html).toContain('<div id="root"></div>');
    for (const [kind, id] of Object.entries(closed)) {
      const other = await page(`/d/${id}`);
      expect(other.status, kind).toBe(404);
      expect(other.html, kind).toBe(unknown.html);
    }
  });

  it('never reaches the HTML for a signed-in account either, admins included: it gets the app\'s page', async () => {
    for (const [kind, id] of Object.entries(closed)) {
      const { status, html } = await page(`/d/${id}`, adminCookie);
      expect(status, kind).toBe(200);
      expect(html, kind).toContain('noindex');
      expect(html, kind).not.toMatch(new RegExp(`${HIDDEN_WORDS}|\\bone\\b`));
    }
    expect((await page('/s/linux', adminCookie)).html).not.toMatch(/Private one|Draft one|Hidden one|Trashed one|Journey one/);
  });

  it('covers a Space an admin hid, someone\'s personal Space and its name on a published text', async () => {
    const { db } = server.database;
    const owner = await createUser(db);
    const personal = await createSpace(db, 'personal-of-someone', owner);
    const published = await createDocument(db, { spaceId: personal, authorId: owner, title: 'Published from home', texts: ['Hello'] });
    expect((await page('/s/personal-of-someone')).status).toBe(404);
    const text = await page(`/d/${published}`);
    expect(text.status).toBe(200);
    expect(text.html).not.toContain('personal-of-someone');
    expect((await page('/spaces')).html).not.toContain('personal-of-someone');
  });
});

describe('Spaces and the home page', () => {
  it('a Space links every public text in both languages', async () => {
    const { status, html } = await page('/s/linux');
    expect(status).toBe(200);
    expect(canonicals(html)).toEqual(['/s/linux']);
    expect(html).toContain(`<a href="/d/${vi}">`);
    expect(html).toContain(`<a href="/d/${en}">`);
    for (const id of Object.values(closed)) expect(html).not.toContain(`/d/${id}`);
    expect(html).not.toContain('data-text-lang');
  });

  it('the home page, the Universe and the list of Spaces link the Spaces, each its own canonical page', async () => {
    for (const path of ['/', '/u', '/spaces']) {
      const { status, html } = await page(path);
      expect(status).toBe(200);
      expect(canonicals(html)).toEqual([path]);
      expect(html).toContain('<a href="/s/linux">');
    }
    expect((await page('/s/no-such-space')).status).toBe(404);
  });
});

describe('the answer', () => {
  it('keeps the app to start, and the site\'s headers', async () => {
    const { html, res } = await page(`/d/${vi}`);
    expect(html).toContain('<script type="module" src="/src/main.tsx"></script>');
    expect(res.headers.get('cache-control')).toBe('no-cache');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(PAGE_CSP).not.toMatch(/script-src[^;]*unsafe-inline/);
  });

  it('is the only one search engines may keep: every API answer is noindex, errors included', async () => {
    for (const path of ['/api/session', '/api/spaces', `/api/documents/${vi}`, `/api/documents/${closed.private}`, '/api/no-such-route']) {
      expect((await fetch(`${server.origin}${path}`)).headers.get('x-robots-tag'), path).toBe('noindex');
    }
    expect((await page(`/d/${vi}`)).res.headers.get('x-robots-tag')).toBeNull();
  });

  it('is a 503 without the page template, which nginx turns into the static page', async () => {
    templateFails = true;
    expect((await page('/')).status).toBe(503);
    templateFails = false;
  });

  it('is not given for the screens below a text', async () => {
    expect((await page(`/d/${vi}/edit`)).html).not.toContain('first-page');
  });
});
