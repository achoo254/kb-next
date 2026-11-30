/**
 * The pages anyone may read, sent with their own head and their text already in the HTML: the landing page, the
 * Universe, the list of Spaces, a Space (/s/:slug) and a text (/d/:id). Without this every address answered the same
 * empty index.html, so to a search engine each text looked like a copy of the home page. The web app starts over it
 * as before (it replaces what is inside #root).
 *
 * Every read is a guest's, whoever asks: a private, hidden or trashed text never reaches this HTML. To a guest such a
 * text, one that does not exist and a wrong address are the same 404 page. A browser that has a session gets the
 * app's page with 200 instead, whatever the address: the app then shows what that account may open.
 *
 * nginx sends these addresses here and falls back to the static index.html when this server does not answer
 * (infra/nginx/kb.hoandat.com.conf).
 */
import express, { type Request, type Response, type Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import brandConfig from '../../../../brand.config.json';
import { type DocumentRow, type SpaceRow, findDocument, findSpaceBySlug, hasReadableContent, listChunks, listDocuments, listLinks, listSpaces } from '../access/content';
import { findDocumentsByIds, listCollectionsOf, listTranslationsOf, spacesById } from '../access/reading';
import { GUEST } from '../access/viewer';
import { writtenLinks } from '../api/content-routes';
import { foldTitle } from '../authoring/markdown-text';
import { readSessionToken } from '../auth/session-cookie';
import type { ServerConfig } from '../config';
import type { Db } from '../db/client';
import { safeErrorText } from '../log-error';
import { PAGE_CSP, PAGE_PERMISSIONS, type TemplateLoader, escapeHtml, setCanonical, setMeta } from '../share/og-page';
import { plainDescription, textHtml } from './text-html';

/** Pages a minute from one address: far above a reader or a crawler, below a scraper that would load the database. */
const PAGES_PER_MINUTE = 300;

type Lang = DocumentRow['lang'];

export interface PublicPage {
  /** Site path of this page, its own canonical address. */
  path: string;
  title: string;
  description: string | null;
  type: 'website' | 'article';
  /** A text's language: the page is in it, and the app opens in it for a reader who has not picked a language. */
  lang: Lang | null;
  /** The same text in each language it is readable in, itself included. */
  alternates: ReadonlyArray<{ lang: Lang; path: string }>;
  body: string;
}

const link = (path: string, text: string): string => `<a href="${escapeHtml(path)}">${escapeHtml(text)}</a>`;
const list = (items: readonly string[]): string => (items.length > 0 ? `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>` : '');
const documentPath = (doc: Pick<DocumentRow, 'id'>): string => `/d/${doc.id}`;
const spacePath = (space: Pick<SpaceRow, 'slug'>): string => `/s/${encodeURIComponent(space.slug)}`;
const bothNames = (names: { nameVi: string; nameEn: string }): string => (names.nameVi === names.nameEn ? names.nameVi : `${names.nameVi} / ${names.nameEn}`);

/** The page's HTML; null: the app's own page, kept out of search results. */
export function renderPublicPage(template: string, origin: string, page: PublicPage | null): string {
  if (page === null) return setMeta(template, 'name', 'robots', 'noindex');
  const url = `${origin}${page.path}`;
  let html = template.replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(page.title)}</title>`);
  if (page.description) {
    html = setMeta(html, 'name', 'description', page.description);
    html = setMeta(html, 'property', 'og:description', page.description);
  }
  html = setMeta(html, 'property', 'og:type', page.type);
  html = setMeta(html, 'property', 'og:title', page.title);
  html = setMeta(html, 'property', 'og:url', url);
  html = setCanonical(html, url);
  if (page.alternates.length > 1) {
    const tags = page.alternates.map(({ lang, path }) => `<link rel="alternate" hreflang="${lang}" href="${escapeHtml(`${origin}${path}`)}" />`);
    html = html.replace('</head>', () => `  ${tags.join('\n    ')}\n  </head>`);
  }
  const { lang } = page;
  if (lang) html = html.replace(/<html\b[^>]*>/, () => `<html lang="${lang}" data-text-lang="${lang}">`);
  return html.replace('<div id="root"></div>', () => `<div id="root"><main class="first-page">${page.body}</main></div>`);
}

export interface PublicPagesOptions {
  config: ServerConfig;
  db: Db;
  loadTemplate: TemplateLoader;
}

export function publicPageRoutes({ config, db, loadTemplate }: PublicPagesOptions): Router {
  const router = express.Router();
  const limit = rateLimit({ windowMs: 60 * 1000, limit: PAGES_PER_MINUTE, standardHeaders: 'draft-8', legacyHeaders: false, message: 'Too many requests' });
  const appName = brandConfig.appName;

  /** The public Spaces with something to read. */
  const readableSpaces = async (): Promise<SpaceRow[]> => (await listSpaces(db, GUEST)).filter(hasReadableContent);

  async function spacesPage(path: string, title: string): Promise<PublicPage> {
    const spaces = await readableSpaces();
    const body = `<h1>${escapeHtml(title)}</h1><nav>${link('/', appName)} ${link('/spaces', 'Spaces')}</nav>${list(spaces.map((space) => link(spacePath(space), bothNames(space))))}`;
    return { path, title, description: null, type: 'website', lang: null, alternates: [], body };
  }

  /** A Space with every text a guest can read in it, in both languages. */
  async function spacePage(slug: string): Promise<PublicPage | null> {
    const space = await findSpaceBySlug(db, GUEST, slug);
    if (!space) return null;
    const texts = (await listDocuments(db, GUEST, { spaceId: space.id })).filter((doc) => doc.type !== 'journey');
    if (texts.length === 0) return null;
    const collections = await listCollectionsOf(db, [space.id]);
    const known = new Set(collections.map((c) => c.id));
    const entries = (docs: readonly DocumentRow[]): string => list(docs.map((doc) => link(documentPath(doc), doc.title)));
    const sections = collections.map((c) => {
      const inside = texts.filter((doc) => doc.collectionId === c.id);
      return inside.length > 0 ? `<h2>${escapeHtml(bothNames(c))}</h2>${entries(inside)}` : '';
    });
    const about = [...new Set([space.descriptionVi, space.descriptionEn].filter((text): text is string => Boolean(text)))];
    const name = bothNames(space);
    return {
      path: spacePath(space),
      title: `${name} · ${appName}`,
      description: about.length > 0 ? about.join(' ') : null,
      type: 'website',
      lang: null,
      alternates: [],
      body: `<nav>${link('/', appName)} › ${link('/spaces', 'Spaces')}</nav><h1>${escapeHtml(name)}</h1>${about.map((text) => `<p>${escapeHtml(text)}</p>`).join('')}${sections.join('')}${entries(texts.filter((doc) => !doc.collectionId || !known.has(doc.collectionId)))}`,
    };
  }

  async function textPage(id: string): Promise<PublicPage | null> {
    const doc = await findDocument(db, GUEST, id);
    // A journey opens in its own signed-in player, so it is not in the sitemap either.
    if (!doc || doc.type === 'journey') return null;
    const [chunkRows, linkRows, group, [space], siblings] = await Promise.all([
      listChunks(db, GUEST, doc.id),
      listLinks(db, GUEST, doc.id),
      listTranslationsOf(db, GUEST, [doc.translationGroupId ?? doc.id]),
      spacesById(db, [doc.spaceId]),
      listDocuments(db, GUEST, { spaceId: doc.spaceId }),
    ]);
    const chunks = chunkRows ?? [];
    const targetIds = (linkRows ?? []).filter((l) => l.kind === 'wikilink' && l.sourceId === doc.id).map((l) => l.targetId);
    const written = writtenLinks(chunks.map((c) => c.text).join('\n\n'), await findDocumentsByIds(db, GUEST, targetIds), doc.lang);
    const wikilinks = new Map(written.map(({ title, id: target }) => [foldTitle(title), target]));
    const twin = group.find((other) => other.lang !== doc.lang);
    const alternates = (twin ? [doc, twin] : [doc]).map((d) => ({ lang: d.lang, path: documentPath(d) }));
    const isPublicSpace = space?.kind === 'public';
    const near = isPublicSpace ? siblings.filter((other) => other.id !== doc.id && other.lang === doc.lang && other.type !== 'journey' && other.collectionId === doc.collectionId) : [];
    const spaceName = space ? (doc.lang === 'vi' ? space.nameVi : space.nameEn) : '';
    const passages = chunks.map((c) => `<section>${c.heading === null ? '' : `<h2>${escapeHtml(c.heading)}</h2>`}${textHtml(c.text, wikilinks)}</section>`);
    const translation = alternates.slice(1).map(({ lang, path }) => `<p><a href="${escapeHtml(path)}" hreflang="${lang}">${lang === 'vi' ? 'Tiếng Việt' : 'English'}</a></p>`);
    // A personal Space's name can be its owner's: only a public Space is named and linked.
    const trail = space && isPublicSpace ? ` › ${link(spacePath(space), spaceName)}` : '';
    const more = near.length > 0 ? `<nav><h2>${doc.lang === 'vi' ? 'Bài cùng chủ đề' : 'More on this topic'}</h2>${list(near.map((other) => link(documentPath(other), other.title)))}</nav>` : '';
    return {
      path: documentPath(doc),
      title: `${doc.title} · ${appName}`,
      description: plainDescription(chunks.slice(0, 3).map((c) => c.text).join('\n\n')) || null,
      type: 'article',
      lang: doc.lang,
      alternates,
      body: `<nav>${link('/', appName)}${trail}</nav><article><h1>${escapeHtml(doc.title)}</h1>${translation.join('')}${passages.join('')}</article>${more}`,
    };
  }

  async function send(req: Request, res: Response, read: () => Promise<PublicPage | null>): Promise<void> {
    let template: string;
    try {
      template = await loadTemplate();
    } catch (error) {
      // nginx answers a 503 with the static page.
      console.error('public page template unavailable', safeErrorText(error));
      res.status(503).set('Cache-Control', 'no-store').type('text/plain').send('Temporarily unavailable');
      return;
    }
    const page = await read();
    const mayOpenMore = readSessionToken(req, config) !== null;
    // Production gets the site's CSP; the dev page (Vite) runs inline scripts, so it gets none.
    if (config.nodeEnv === 'production') res.set('Content-Security-Policy', PAGE_CSP);
    else res.removeHeader('Content-Security-Policy');
    res
      .status(page === null && !mayOpenMore ? 404 : 200)
      .set({ 'Cache-Control': 'no-cache', 'Referrer-Policy': 'no-referrer', 'Permissions-Policy': PAGE_PERMISSIONS })
      .type('html')
      .send(renderPublicPage(template, config.publicOrigin, page));
  }

  router.get('/', limit, (req, res) => send(req, res, () => spacesPage('/', appName)));
  router.get('/u', limit, (req, res) => send(req, res, () => spacesPage('/u', `Universe · ${appName}`)));
  router.get('/spaces', limit, (req, res) => send(req, res, () => spacesPage('/spaces', `Spaces · ${appName}`)));
  router.get('/s/:slug', limit, (req, res) => send(req, res, () => spacePage(String(req.params.slug))));
  router.get('/d/:id', limit, (req, res) => send(req, res, () => textPage(String(req.params.id))));
  return router;
}
