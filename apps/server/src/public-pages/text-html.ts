/**
 * A public text's Markdown as HTML for the page the server sends (public-pages.ts): what a reader or a search engine
 * gets before the web app starts. The text is written by any account, so raw HTML stays text, only http(s), mailto
 * and in-site links become links (markdown-it refuses javascript: and the like), links out of the site are marked
 * as users' own (`ugc nofollow`), and images show their description only.
 */
import MarkdownIt from 'markdown-it';
import { foldTitle } from '../authoring/markdown-text';

/** The documents `[[Title]]` links lead to, by folded title; the caller lists only texts a guest can read. */
export type WikilinkTargets = ReadonlyMap<string, string>;

interface RenderEnv {
  wikilinks: WikilinkTargets;
}

const WIKILINK = /^\[\[([^\]\n|]+)(?:\|([^\]\n]*))?\]\]/;
/** `> [!TLDR]` and the other callouts: the marker is the web reader's, not part of the text. */
const CALLOUT_MARKER = /^(\s*>\s*)\[![A-Za-z]+\][ \t]*/gm;

const md = new MarkdownIt({ html: false, linkify: false });

md.inline.ruler.before('link', 'wikilink', (state, silent) => {
  const match = WIKILINK.exec(state.src.slice(state.pos, state.posMax));
  if (!match) return false;
  const title = (match[1] ?? '').trim();
  if (!silent) {
    const id = (state.env as Partial<RenderEnv>).wikilinks?.get(foldTitle(title));
    if (id) state.push('link_open', 'a', 1).attrs = [['href', `/d/${id}`]];
    state.push('text', '', 0).content = match[2]?.trim() || title;
    if (id) state.push('link_close', 'a', -1);
  }
  state.pos += match[0].length;
  return true;
});

md.renderer.rules.image = (tokens, index) => md.utils.escapeHtml(tokens[index]?.content ?? '');
md.renderer.rules.link_open = (tokens, index, options, _env, self) => {
  const token = tokens[index];
  if (token && !String(token.attrGet('href') ?? '').match(/^(\/(?!\/)|#)/)) token.attrSet('rel', 'ugc nofollow noopener');
  return self.renderToken(tokens, index, options);
};

export function textHtml(markdown: string, wikilinks: WikilinkTargets): string {
  return md.render(markdown.replace(CALLOUT_MARKER, '$1'), { wikilinks } satisfies RenderEnv);
}

/** Longest description a result page shows. */
const DESCRIPTION_CHARS = 160;

/** The opening of a text as one plain line, cut at a word. */
export function plainDescription(markdown: string): string {
  const plain: string[] = [];
  for (const block of md.parse(markdown.replace(CALLOUT_MARKER, '$1'), { wikilinks: new Map() } satisfies RenderEnv)) {
    if (block.type !== 'inline') continue;
    const line = (block.children ?? []).map((t) => (t.type === 'softbreak' || t.type === 'hardbreak' ? ' ' : t.type === 'text' || t.type === 'code_inline' ? t.content : '')).join('');
    if (line.trim()) plain.push(line.trim());
  }
  const text = plain.join(' ').replace(/\s+/g, ' ').trim();
  if (text.length <= DESCRIPTION_CHARS) return text;
  const cut = text.slice(0, DESCRIPTION_CHARS - 1);
  const word = cut.lastIndexOf(' ');
  return `${(word > 0 ? cut.slice(0, word) : cut).trimEnd()}…`;
}
