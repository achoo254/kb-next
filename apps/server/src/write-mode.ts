/**
 * KB_WRITE_MODE=frozen: this knowledge base is being moved into Chat, and from the moment its snapshot is taken nothing
 * may change its content, or the copy in Chat would miss it.
 *
 * - Every request that could change something (any method but GET, HEAD and OPTIONS) answers 423 `kb-frozen`: the web
 *   app, the admin API (and so the publishing queue, which writes through it) and anything added later, without a
 *   list of routes to keep up to date.
 * - Only what keeps accounts working passes: signing out, the IdP's back-channel logout and its account-deletion notice
 *   (a deleted account must go from here too). Signing in is a GET and keeps working.
 * - POST /mcp passes so agents still read; its write tools answer a tool error `kb_frozen` (mcp-routes.ts).
 *
 * `open` (the default) changes nothing. The cutover also takes the write grants of the content tables away in the
 * database, apart from this switch.
 */
import type { RequestHandler } from 'express';
import { ACCOUNT_DELETED_PATH } from './auth/account-deleted';
import { BACKCHANNEL_LOGOUT_PATH } from './auth/backchannel-logout';
import type { WriteMode } from './config';
import { MCP_PATH } from './mcp/resource-metadata';
import { APP_NAME } from './mcp/tool-kit';

export const FROZEN_ERROR = 'kb-frozen';
export const FROZEN_MESSAGE = `The ${APP_NAME} is moving into the chat app and is read-only now; nothing can be changed here.`;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Writes that keep accounts working while frozen. */
const ALLOWED_WRITES = new Set(['/auth/logout', BACKCHANNEL_LOGOUT_PATH, ACCOUNT_DELETED_PATH, MCP_PATH]);

/** Whether `method` on `path` may run under `mode`. */
export function writeAllowed(mode: WriteMode, method: string, path: string): boolean {
  if (mode === 'open' || SAFE_METHODS.has(method.toUpperCase())) return true;
  return ALLOWED_WRITES.has(path);
}

/** Refuses every content write while frozen; mounted ahead of every route that writes. */
export function writeGate(mode: WriteMode): RequestHandler {
  return (req, res, next) => {
    if (writeAllowed(mode, req.method, req.path)) {
      next();
      return;
    }
    res.set('Cache-Control', 'no-store').status(423).json({ error: FROZEN_ERROR, message: FROZEN_MESSAGE });
  };
}

/** The MCP tool result of a write tool while frozen: a tool error the agent reads, not a protocol error. */
export function frozenToolResult(): { content: { type: 'text'; text: string }[]; isError: true } {
  const error = { code: 'kb_frozen', message: FROZEN_MESSAGE };
  return { content: [{ type: 'text', text: JSON.stringify({ error }) }], isError: true };
}
