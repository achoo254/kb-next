import { useEffect, useState } from 'react';
import * as z from 'zod/mini';
import { apiFetch } from './api-client';

/**
 * The signed-in account as the IdP named it at the latest sign-in; any field may be null. `id`: the account's id in
 * Knowledge Base (what this browser's offline Office drafts are kept under).
 */
const SessionUserSchema = z.object({
  id: z.optional(z.string()),
  name: z.nullable(z.string()),
  email: z.nullable(z.string()),
  picture: z.nullable(z.string()),
  /** The account's display settings (H03), applied as soon as the session is known. */
  theme: z.optional(z.enum(['dark', 'light', 'system'])),
  reducedMotion: z.optional(z.boolean()),
  /** The reader's body text size in px (ui/reader-text-size.ts). */
  readerTextSize: z.optional(z.number()),
});
export type SessionUser = z.infer<typeof SessionUserSchema>;

/** The server's KB_WRITE_MODE (api/write-mode.ts); absent from an older server. */
export const WRITE_MODES = ['open', 'frozen'] as const;
export type WriteMode = (typeof WRITE_MODES)[number];

const SessionSchema = z.object({
  signedIn: z.boolean(),
  signInAvailable: z.boolean(),
  writeMode: z.optional(z.enum(WRITE_MODES)),
  user: z.optional(SessionUserSchema),
});
export type SessionInfo = z.infer<typeof SessionSchema>;

export type SessionState = { status: 'loading' } | ({ status: 'ready' } & SessionInfo);

export async function fetchSession(): Promise<SessionInfo> {
  return SessionSchema.parse(await (await apiFetch('/api/session')).json());
}

/** Where the browser remembers the last signed-in account for its offline drafts (pages/office-account.ts). */
export const REMEMBERED_ACCOUNT_KEY = 'kb-office-account';

export async function signOut(): Promise<void> {
  // Signed out on purpose: this browser no longer shows that account's offline drafts until it signs in again.
  try {
    localStorage.removeItem(REMEMBERED_ACCOUNT_KEY);
  } catch {
    // Storage blocked: nothing was remembered.
  }
  await apiFetch('/auth/logout', { method: 'POST' });
}

/** The app's sign-in page (a sign-in card for a link or bookmark that opens it). */
export const LOGIN_PATH = '/login';

/** Stands in for the site's origin when resolving a return path: only "is it still this origin" matters. */
const RETURN_BASE = 'https://return.invalid';
/** A control character (tab, newline…): browsers strip them from a URL, so "/\t/evil.com" would become "//evil.com". */
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * The paths sign-in may come back to: this site only, by the same rule as the server (apps/server oidc-login.ts):
 * starts with "/", no control character or backslash, resolves to this origin; the resolved path, query and fragment.
 */
export function safeReturnPath(value: string | null | undefined): string {
  if (typeof value !== 'string' || value.length > 200 || !value.startsWith('/') || value.includes('\\') || hasControlChar(value)) return '/';
  let url: URL;
  try {
    url = new URL(value, RETURN_BASE);
  } catch {
    return '/';
  }
  // The sign-in page itself would only show the card again.
  if (url.origin !== RETURN_BASE || url.pathname === LOGIN_PATH) return '/';
  return `${url.pathname}${url.search}${url.hash}`;
}

/** `?go=1`: open the gate at once (a sign-in button); without it /login waits for a click. */
export const GO_PARAM = 'go';

/** The sign-in page that goes straight on to the IdP, then back to `returnTo` (the sign-in buttons). */
export function gateHref(returnTo: string): string {
  return `${LOGIN_PATH}?${new URLSearchParams({ return: safeReturnPath(returnTo), [GO_PARAM]: '1' }).toString()}`;
}

/** Where the sign-in page sends the visitor back to (its `?return=`), home by default. */
export function loginReturnPath(search: string): string {
  return safeReturnPath(new URLSearchParams(search).get('return'));
}

function authLoginHref(locale: string, returnTo: string, signUp: boolean): string {
  const query = new URLSearchParams({ return: safeReturnPath(returnTo), lang: locale });
  if (signUp) query.set('signup', '1');
  return `/auth/login?${query.toString()}`;
}

/** The server's sign-in route: to the IdP in `locale`, then back to `returnTo`. For "Đăng nhập" links. */
export function signInHref(locale: string, returnTo: string): string {
  return authLoginHref(locale, returnTo, false);
}

/**
 * The same route for a sign-up button ("Đăng ký…"): the IdP opens on making an account (`prompt=create`, which
 * links to sign-in for people who have one). Only sign-up buttons use it: the IdP's log counts these as sign-ups.
 */
export function signUpHref(locale: string, returnTo: string): string {
  return authLoginHref(locale, returnTo, true);
}

/** The session, once; an unreachable API counts as signed out with sign-in unavailable. */
export function useSession(): SessionState {
  const [state, setState] = useState<SessionState>({ status: 'loading' });
  useEffect(() => {
    let live = true;
    fetchSession()
      .then((info) => live && setState({ status: 'ready', ...info }))
      .catch(() => live && setState({ status: 'ready', signedIn: false, signInAvailable: false }));
    return () => {
      live = false;
    };
  }, []);
  return state;
}
