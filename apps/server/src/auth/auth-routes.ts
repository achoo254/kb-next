/**
 * Sign-in with a hoandat.com account (BFF): /auth/login sends the browser to auth-next (Code + PKCE, scope
 * `openid profile email`), /auth/callback exchanges the code server-side with client_secret_basic, reads the
 * account's name, email and picture from userinfo with the access token (then drops the token) and opens the
 * app's own session (refused, `?login=removed`, for an account an admin removed from the workspace; each sign-in is
 * written to the audit log); POST /auth/logout ends it. GET /api/session tells the web app whether it is signed in,
 * as whom (the header's account menu) and with which display settings (theme, reduced motion: H03).
 */
import express, { type Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { mayHoldSession } from '../access/workspace-members';
import type { ServerConfig } from '../config';
import type { Db } from '../db/client';
import { safeErrorText } from '../log-error';
import { AUDIT_ACTIONS, recordAudit } from '../workspace/audit';
import type { Discovery, IdpMetadata } from './idp-metadata';
import { codeChallenge, identityFromIdToken, isLoginLang, newLoginState, openState, profileFromUserinfo, safeReturnPath, sealState } from './oidc-login';
import { clearSessionCookie, readCookie, readSessionToken, setSessionCookie } from './session-cookie';
import {
  type AccountProfile,
  createSession,
  deleteSessionByToken,
  findProfile,
  findSession,
  purgeExpiredSessions,
  upsertUser,
} from './session-store';

const LOGIN_COOKIE = 'kb_login';
const IDP_TIMEOUT_MS = 10_000;
/** What the app asks the IdP for: the account, and its name, picture and email for the account menu. */
export const SIGN_IN_SCOPE = 'openid profile email';

const TokenResponseSchema = z.object({ id_token: z.string().min(1), access_token: z.string().min(1).optional() });

export interface AuthRoutesOptions {
  config: ServerConfig;
  db: Db;
  /** The IdP's discovery and keys; null when sign-in is off. */
  idp: IdpMetadata | null;
  now: () => Date;
}

/**
 * The account's profile from the userinfo endpoint, or null when there is none to read or it does not answer
 * properly: sign-in goes on, the stored profile stays as it was. Only the status is logged, never the answer.
 */
async function fetchProfile(doc: Discovery, accessToken: string | undefined, sub: string): Promise<AccountProfile | null> {
  if (!doc.userinfo_endpoint || !accessToken) return null;
  try {
    const res = await fetch(doc.userinfo_endpoint, {
      headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(IDP_TIMEOUT_MS),
    });
    const profile = res.ok ? profileFromUserinfo(await res.json().catch(() => null), sub) : null;
    if (!profile) console.warn('userinfo not used', res.status);
    return profile;
  } catch (error) {
    console.warn('userinfo failed', safeErrorText(error));
    return null;
  }
}

/** `?login=<result>` on the return path, so the page can say what happened. */
function withLoginResult(path: string, result: 'fail' | 'unavailable' | 'busy' | 'removed'): string {
  const url = new URL(path, 'http://app.invalid');
  url.searchParams.set('login', result);
  return `${url.pathname}${url.search}${url.hash}`;
}

export function authRoutes({ config, db, idp, now }: AuthRoutesOptions): Router {
  const router = express.Router();
  const { auth } = config;
  const discover = auth && idp ? idp.discover : null;
  const secure = config.nodeEnv === 'production';
  // Only the start is limited: a callback is worthless without the sealed state cookie a start hands out. Over the
  // limit the person lands back on the page with a notice, not on a bare 429.
  const signInLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: config.signInLimitPer15Min,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    handler: (req, res) => res.redirect(withLoginResult(safeReturnPath(req.query.return), 'busy')),
  });

  router.get('/api/session', async (req, res) => {
    const token = readSessionToken(req, config);
    const session = token ? await findSession(db, token, now()) : null;
    const user = session ? await findProfile(db, session.userId) : null;
    // `id`: the account's id, so the browser keeps each account's offline Office drafts apart (office-store.ts).
    // `writeMode`: while `frozen` the web app leaves the drafts kept in the browser alone (apps/web api/write-mode.ts).
    const base = { signInAvailable: auth !== null, writeMode: config.writeMode };
    res.set('Cache-Control', 'no-store').json(user && session ? { signedIn: true, ...base, user: { ...user, id: session.userId } } : { signedIn: false, ...base });
  });

  router.get('/auth/login', signInLimit, async (req, res) => {
    const returnTo = safeReturnPath(req.query.return);
    if (!auth || !discover) {
      res.redirect(withLoginResult(returnTo, 'unavailable'));
      return;
    }
    const lang = isLoginLang(req.query.lang) ? req.query.lang : 'vi';
    // `signup=1`: the person pressed a sign-up button, so the IdP opens on making an account (its screen links to
    // sign-in for people who already have one). Plain sign-in links never send it.
    const signUp = req.query.signup === '1';
    try {
      const doc = await discover();
      const state = newLoginState(returnTo, now().getTime());
      res.cookie(LOGIN_COOKIE, sealState(state, auth.clientSecret), { httpOnly: true, secure, sameSite: 'lax', path: '/auth', maxAge: 600_000 });
      const url = new URL(doc.authorization_endpoint);
      url.search = new URLSearchParams({
        client_id: auth.clientId,
        redirect_uri: auth.redirectUri,
        response_type: 'code',
        scope: SIGN_IN_SCOPE,
        state: state.state,
        nonce: state.nonce,
        code_challenge: codeChallenge(state.verifier),
        code_challenge_method: 'S256',
        ui_locales: lang,
        ...(signUp ? { prompt: 'create' } : {}),
      }).toString();
      res.redirect(url.href);
    } catch (error) {
      console.warn('sign-in start failed', safeErrorText(error));
      res.redirect(withLoginResult(returnTo, 'fail'));
    }
  });

  router.get('/auth/callback', async (req, res) => {
    const state = auth ? openState(readCookie(req, LOGIN_COOKIE), auth.clientSecret, now().getTime()) : null;
    res.clearCookie(LOGIN_COOKIE, { httpOnly: true, secure, sameSite: 'lax', path: '/auth' });
    const fail = (): void => res.redirect(withLoginResult(state?.returnTo ?? '/', 'fail'));
    const code = req.query.code;
    if (!auth || !discover || !state || req.query.state !== state.state || typeof code !== 'string' || code === '') {
      fail();
      return;
    }
    try {
      const doc = await discover();
      const basic = Buffer.from(`${encodeURIComponent(auth.clientId)}:${encodeURIComponent(auth.clientSecret)}`).toString('base64');
      const tokenRes = await fetch(doc.token_endpoint, {
        method: 'POST',
        headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: auth.redirectUri, code_verifier: state.verifier }),
        signal: AbortSignal.timeout(IDP_TIMEOUT_MS),
      });
      const body = TokenResponseSchema.safeParse(await tokenRes.json().catch(() => null));
      const identity =
        tokenRes.ok && body.success ? identityFromIdToken(body.data.id_token, { issuer: doc.issuer, clientId: auth.clientId, nonce: state.nonce }, now().getTime()) : null;
      if (!identity) {
        console.warn('sign-in rejected', tokenRes.status);
        fail();
        return;
      }
      const profile = await fetchProfile(doc, body.data?.access_token, identity.sub);
      const at = now();
      const userId = await upsertUser(db, identity.sub, profile, at);
      // An account an admin took out of the workspace (C19 "Gỡ") gets no session until it is put back: the sign-in
      // page says why (any other page would only send it back there).
      if (!(await mayHoldSession(db, userId))) {
        res.redirect(withLoginResult('/login', 'removed'));
        return;
      }
      // Signing in again replaces the browser's previous session; expired rows of anyone go too.
      const previous = readSessionToken(req, config);
      if (previous) await deleteSessionByToken(db, previous);
      await purgeExpiredSessions(db, at);
      setSessionCookie(res, config, await createSession(db, userId, at, identity.sid));
      await recordAudit(db, { actorId: userId, action: AUDIT_ACTIONS.signedIn, targetType: 'user', targetId: userId }, at).catch((error: unknown) =>
        console.error('sign-in audit failed', safeErrorText(error)),
      );
      res.redirect(state.returnTo);
    } catch (error) {
      console.warn('sign-in failed', safeErrorText(error));
      fail();
    }
  });

  // Same-origin check applies (app.ts): a cross-site page cannot sign the person out.
  router.post('/auth/logout', async (req, res) => {
    const token = readSessionToken(req, config);
    if (token) await deleteSessionByToken(db, token);
    clearSessionCookie(res, config);
    res.status(204).end();
  });

  return router;
}
