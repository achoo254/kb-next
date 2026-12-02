/**
 * KB_WRITE_MODE=frozen: content writes are refused on the web, the admin API and MCP, while reading, signing in and out
 * still work; `open` (the default) changes nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDocument, createSpace, createUser } from '../test/content-fixtures';
import { type FakeIdp, startFakeIdp } from '../test/fake-idp';
import { api, signIn } from '../test/sign-in';
import { type TestServer, startTestServer } from '../test/test-server';
import { ACCOUNT_DELETED_PATH } from './auth/account-deleted';
import { BACKCHANNEL_LOGOUT_PATH } from './auth/backchannel-logout';
import { loadConfig } from './config';
import { writeAllowed } from './write-mode';

const SECRET = 'test-secret-'.padEnd(40, 'x');

describe('writeAllowed', () => {
  it('lets everything through when open', () => {
    expect(writeAllowed('open', 'DELETE', '/api/documents/x')).toBe(true);
  });

  it('lets only reads and the account paths through when frozen', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'get']) expect(writeAllowed('frozen', method, '/api/documents/x')).toBe(true);
    for (const path of ['/auth/logout', BACKCHANNEL_LOGOUT_PATH, ACCOUNT_DELETED_PATH, '/mcp']) expect(writeAllowed('frozen', 'POST', path)).toBe(true);
    for (const [method, path] of [
      ['POST', '/api/documents'],
      ['PUT', '/api/documents/x'],
      ['DELETE', '/api/me/trash'],
      ['POST', '/api/admin/posts'],
      ['PATCH', '/api/admin/spaces/x'],
      ['PUT', '/api/files/x'],
      ['POST', '/api/documents/x/share'],
      ['POST', '/auth/logout/x'],
    ]) {
      expect(writeAllowed('frozen', method as string, path as string)).toBe(false);
    }
  });

  it('defaults to open and refuses another mode', () => {
    expect(loadConfig({}).writeMode).toBe('open');
    expect(loadConfig({ KB_WRITE_MODE: 'frozen' }).writeMode).toBe('frozen');
    expect(() => loadConfig({ KB_WRITE_MODE: 'closed' })).toThrow(/KB_WRITE_MODE/);
  });
});

describe('a frozen server', () => {
  let idp: FakeIdp;
  let server: TestServer;
  let publicDoc = '';

  beforeAll(async () => {
    idp = await startFakeIdp({ clientId: 'kb-web', clientSecret: SECRET, sub: 'frozen-sub' });
    server = await startTestServer({ AUTH_ISSUER: idp.issuer, AUTH_CLIENT_SECRET: SECRET, KB_WRITE_MODE: 'frozen' });
    const db = server.database.db;
    const author = await createUser(db, 'frozen-sub');
    publicDoc = await createDocument(db, { spaceId: await createSpace(db), authorId: author, title: 'Frozen routing', texts: ['Routing text.'] });
  });
  afterAll(async () => {
    await server?.close();
    await idp?.close();
  });

  it('signs in, reads, refuses writes, and signs out', async () => {
    const session = await signIn(server);
    const info = await api(server, '/api/session', { cookie: session });
    expect(info.status).toBe(200);
    // The web app reads it to leave the drafts kept in the browser alone.
    expect(await info.json()).toMatchObject({ signedIn: true, writeMode: 'frozen' });
    expect((await api(server, `/api/documents/${publicDoc}`, { cookie: session })).status).toBe(200);
    const writes: Array<[string, string, unknown]> = [
      ['POST', '/api/documents', { title: 'x', body: 'y' }],
      ['PUT', `/api/documents/${publicDoc}`, { title: 'x', body: 'y' }],
      ['DELETE', `/api/documents/${publicDoc}`, undefined],
      ['PUT', `/api/documents/${publicDoc}/favorite`, undefined],
      ['POST', `/api/documents/${publicDoc}/share`, { expiry: 'none' }],
      ['PUT', '/api/memory/settings', { paused: true }],
    ];
    for (const [method, path, body] of writes) {
      const res = await api(server, path, { method, cookie: session, ...(body ? { body: JSON.stringify(body) } : {}) });
      expect(res.status, `${method} ${path}`).toBe(423);
      expect(await res.json()).toMatchObject({ error: 'kb-frozen' });
    }
    const out = await api(server, '/auth/logout', { method: 'POST', cookie: session });
    expect(out.status).not.toBe(423);
    expect((await (await api(server, '/api/session', { cookie: session })).json()) as { signedIn: boolean }).toMatchObject({ signedIn: false });
  });

  it('refuses the admin API (and so the publishing queue)', async () => {
    const res = await fetch(`${server.origin}/api/admin/posts`, {
      method: 'POST',
      headers: { authorization: `Bearer kf_admin_${'x'.repeat(43)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'x', lang: 'vi', markdown: 'y', space: 'z' }),
    });
    expect(res.status).toBe(423);
  });

  it('answers MCP reads and refuses its write tools with a clear tool error', async () => {
    const token = idp.accessToken('frozen-sub', { aud: `${server.origin}/mcp`, scope: 'kb:read kb:write' });
    const call = async (name: string, args: Record<string, unknown>) => {
      const res = await fetch(`${server.origin}/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      expect(res.status).toBe(200);
      return ((await res.json()) as { result: { isError: boolean; content: Array<{ text: string }> } }).result;
    };
    expect((await call('get_document', { id: publicDoc })).isError).toBe(false);
    for (const [name, args] of [
      ['save_note', { title: 'x', body: 'y' }],
      ['update_note', { id: publicDoc, mode: 'append', body: 'y' }],
      ['remember', { topic: 'x', fact: 'y' }],
    ] as const) {
      const result = await call(name, args);
      expect(result.isError, name).toBe(true);
      expect(JSON.parse(result.content[0]?.text ?? '{}')).toMatchObject({ error: { code: 'kb_frozen' } });
    }
  });
});
