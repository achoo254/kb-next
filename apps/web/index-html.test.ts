// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { robotsAllows } from './e2e/robots-rules';

/*
 * The page has no inline script, so the CSP of the nginx site can allow scripts from the site only, with no hash to
 * keep in step. The theme is picked from the stylesheet (prefers-color-scheme) before the first paint.
 */
const file = (relative: string): string => fileURLToPath(new URL(relative, import.meta.url).href);

describe('index.html', () => {
  it('has no inline script, only the module entry', () => {
    const html = readFileSync(file('./index.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html).toContain('<script type="module" src="/src/main.tsx"></script>');
  });

  it('has its own page for offline copies, with no inline script and not indexed', () => {
    const html = readFileSync(file('./offline-migration.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(html).toContain('<script type="module" src="/src/offline-migration/main.tsx"></script>');
    expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(html).toContain('<meta name="referrer" content="no-referrer" />');
  });

  it('sends no Referer (share links carry their token in the address)', () => {
    expect(readFileSync(file('./index.html'), 'utf8')).toContain('<meta name="referrer" content="no-referrer" />');
  });
});

describe('robots.txt', () => {
  const robots = (): string => readFileSync(file('./public/robots.txt'), 'utf8');

  it('lets search engines load what the public pages show', () => {
    for (const path of ['/', '/s/linux', '/d/x', '/assets/a.js', '/api/session', '/api/spaces', '/api/spaces/linux?lang=vi', '/api/documents/x?lang=vi', '/api/recent']) {
      expect(robotsAllows(robots(), path), path).toBe(true);
    }
  });

  it('keeps every other API, sign-in and share links out', () => {
    for (const path of ['/api/me', '/api/files/x', '/api/admin/stats', '/api/l/token', '/api/invites/token', '/api/search?q=x', '/auth/login', '/l/token']) {
      expect(robotsAllows(robots(), path), path).toBe(false);
    }
  });
});

describe('nginx site', () => {
  const conf = (): string => readFileSync(file('../../infra/nginx/kb.hoandat.com.conf'), 'utf8');

  it('sends one CSP where it serves the app, with scripts from the site and Cloudflare Web Analytics only', () => {
    // The share-link page comes from the server, which sends the same CSP (apps/server/src/share/og-page.test.ts).
    const app = conf().slice(conf().indexOf('    location / {'));
    const policies = app.match(/add_header Content-Security-Policy "[^"]*"/g) ?? [];
    expect(policies.length).toBe(1);
    expect(policies[0]).toContain("script-src 'self' https://static.cloudflareinsights.com;");
    expect(conf().match(/add_header Content-Security-Policy "[^"]*"/g)).toHaveLength(2);
  });

  it('serves the offline migration page alone, never framed, scripts and requests to this site only', () => {
    const block = /location = \/offline-migration\.html \{([^}]*)\}/.exec(conf())?.[1] ?? '';
    const csp = /Content-Security-Policy "([^"]*)"/.exec(block)?.[1] ?? '';
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain("connect-src 'self';");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('cloudflareinsights');
    expect(block).toContain('add_header X-Frame-Options "DENY" always;');
    expect(block).toContain('add_header Cross-Origin-Opener-Policy "same-origin" always;');
    expect(block).toContain('try_files $uri =404;');
  });

  it('keeps share links (the page and the API that opens one) out of the access log and logs no Referer or query string', () => {
    const block = /location ~ \^\/\(api\/\)\?l\/ \{([^}]*)\}/.exec(conf())?.[1] ?? '';
    expect(block).toContain('access_log off;');
    expect(block).toMatch(/error_log \S+ crit;/);
    expect(block).toContain('proxy_pass http://127.0.0.1:5320;');
    // Ahead of the /api/ block, which logs: nginx takes the first regex location that matches.
    expect(conf().indexOf('location ~ ^/(api/)?l/')).toBeLessThan(conf().indexOf('location ~ ^/(api|auth)/'));
    const format = /log_format kb_notoken ([^;]*);/.exec(conf())?.[1] ?? '';
    for (const leak of ['$http_referer', '$request ', '$request_uri', '$args', '$query_string']) expect(format).not.toContain(leak);
    for (const line of conf().match(/access_log [^;]*;/g) ?? []) expect(line).toMatch(/^access_log (off|\S+ kb_notoken);$/);
  });

  it('sends the public pages, and nothing below a text, to the server, with the static page when it is down', () => {
    const [, source = '', block = ''] = /location ~ (\^\/\(u\|spaces\S*) \{([^}]*)\}/.exec(conf()) ?? [];
    const pages = new RegExp(source);
    for (const path of ['/', '/u', '/spaces', '/s/linux', '/d/55f274c5-f433-46b4-ab54-fb1dd6393957']) expect(pages.test(path), path).toBe(true);
    for (const path of ['/index.html', '/d/x/edit', '/l/token', '/i/token', '/login', '/assets/a.js', '/sitemap.xml', '/me']) expect(pages.test(path), path).toBe(false);
    expect(block).toContain('proxy_pass http://127.0.0.1:5320;');
    expect(block).toContain('error_page 500 502 503 504 =200 /index.html;');
  });

  it('names no canonical page in the static index.html: each public page names its own', () => {
    expect(readFileSync(file('./vite-brand.ts'), 'utf8')).not.toContain('canonical');
  });

  it('lets the routes that take long texts through up to the server limit (1 MB)', () => {
    const block = /location ~ \^\/api\/\(documents\|admin\|journeys\|canvases\|write\)\(\/\|\$\) \{([^}]*)\}/.exec(conf())?.[1] ?? '';
    const size = /client_max_body_size (\d+)k;/.exec(block)?.[1];
    expect(Number(size)).toBeGreaterThanOrEqual(1024);
    expect(block).toContain('proxy_pass http://127.0.0.1:5320;');
    expect(conf()).toMatch(/^ {4}client_max_body_size 48k;$/m);
  });

  it('never lets the internal API through (services on the host call the server directly)', () => {
    // ^~ beats every regex location, so no /api/ block can reach it first.
    const block = /location \^~ \/api\/internal\/ \{([^}]*)\}/.exec(conf())?.[1] ?? '';
    expect(block).toContain('return 404;');
    expect(block).not.toContain('proxy_pass');
  });
});
