import { type ReactNode, useEffect } from 'react';
import { LOGIN_PATH, type SessionState, signOut, useSession } from './api/session-api';
import { brand } from './brand';
import { useI18n } from './i18n/i18n';
import { AppShell, type RailId, ShellHost, type ViewId } from './layout/app-shell';
import { ScreenPage } from './layout/screen-page';
import { SessionProvider } from './layout/session-context';
import { UnreadProvider } from './layout/unread-context';
import { applyPrefs } from './ui/display-prefs';
import { applyReaderTextSize, isReaderTextSize } from './ui/reader-text-size';
import type { BackdropVeil } from './ui/universe-backdrop';
import { AdminApiScreen } from './pages/admin-api-screen';
import { AdminContentScreen } from './pages/admin-content-screen';
import { AdminGate } from './pages/admin-gate';
import { CanvasRoute } from './pages/canvas-screen';
import { CopilotScreen } from './pages/copilot-screen';
import { CreateMenu } from './pages/create-menu';
import { EditorScreen } from './pages/editor-screen';
import { ErrorScreen } from './pages/error-screen';
import { GraphScreen } from './pages/graph-screen';
import { HistoryScreen } from './pages/history-screen';
import { ImportScreen } from './pages/import-screen';
import { InboxScreen } from './pages/inbox-screen';
import { InviteScreen } from './pages/invite-screen';
import { JourneyBuilderScreen, NewJourney } from './pages/journey-builder';
import { JourneyRunScreen } from './pages/journey-run';
import { KeysScreen } from './pages/keys-screen';
import { LandingPage } from './pages/landing-page';
import { LegalPage } from './pages/legal-page';
import { LoginPage, UniverseOpening } from './pages/login-page';
import { MemoryScreen } from './pages/memory-screen';
import { MineScreen } from './pages/mine-screen';
import { NewNote } from './pages/new-note';
import { PresentScreen } from './pages/present-screen';
import { PreviewScreen } from './pages/preview-screen';
import { PublishScreen } from './pages/publish-screen';
import { ReaderScreen } from './pages/reader-screen';
import { SearchScreen } from './pages/search-screen';
import { SettingsScreen } from './pages/settings-screen';
import { ShareScreen } from './pages/share-screen';
import { SharedOpenScreen } from './pages/shared-open-screen';
import { SubmitScreen } from './pages/submit-screen';
import { SyncScreen } from './pages/sync-screen';
import { SpaceScreen } from './pages/space-screen';
import { SpacesScreen } from './pages/spaces-screen';
import { TranslateScreen } from './pages/translate-screen';
import { UniverseEntry } from './pages/universe-entry';
import { UniverseScreen } from './pages/universe-screen';
import { UploadScreen } from './pages/upload-screen';
import { WorkspaceScreen } from './pages/workspace-screen';
import { NavigationProgress } from './router/navigation-progress';
import { hasNavigatedInApp, installRouter, useRouterState } from './router/navigation';
import { type ScreenRoute, matchRoute, routeParam, routePath } from './routes';

/** Whether the screen can show now: public screens always, open ones once the session is known, the rest once signed in. */
export function canShow(route: ScreenRoute, session: SessionState): boolean {
  if (route.access === 'public') return true;
  if (route.access === 'open') return session.status === 'ready';
  return session.status === 'ready' && session.signedIn;
}

/** Where a visitor without a session goes for a signed-in screen: the sign-in page, then back here. */
export function loginRedirect(pathname: string, search: string): string {
  return `${LOGIN_PATH}?${new URLSearchParams({ return: `${pathname}${search}` }).toString()}`;
}

/** The lens rail section, view pill and veil of each signed-in screen (as on its board). */
export const SCREEN_CHROME: Record<string, { rail?: RailId; view?: ViewId; veil?: BackdropVeil }> = {
  C09: { rail: 'universe', view: 'orbit' },
  C10: { rail: 'spaces' },
  Spaces: { rail: 'spaces', veil: 'strong' },
  C11: { view: 'docs', veil: 'strong' },
  C12: { rail: 'search', veil: 'strong' },
  C13: { rail: 'graph', view: 'graph' },
  C14: { rail: 'copilot' },
  C15: { rail: 'spaces', view: 'canvas' },
  C01: { rail: 'create' },
  C02: { rail: 'create', view: 'docs', veil: 'strong' },
  C17: { rail: 'spaces', view: 'docs', veil: 'strong' },
  C08: { rail: 'mine', view: 'docs', veil: 'strong' },
  C03: { rail: 'create', veil: 'strong' },
  C16: { rail: 'mine', veil: 'strong' },
  H04: { veil: 'radial' },
  C20: { veil: 'strong' },
  H03: { rail: 'settings', veil: 'strong' },
  F03: { rail: 'settings', veil: 'radial' },
  Memory: { rail: 'settings', veil: 'strong' },
  F04: { rail: 'spaces', veil: 'strong' },
  A01: { veil: 'strong' },
  A02: { veil: 'strong' },
  A03: { veil: 'strong' },
  C19: { veil: 'strong' },
  C06: { rail: 'mine' },
};

/** The card of a screen not built yet: its board code and name, and a sign-out on signed-in screens. */
function PendingCard({ route, signedIn }: { route: ScreenRoute; signedIn: boolean }): ReactNode {
  const { t } = useI18n();
  return (
    <section className="glass-card" data-id="pending-screen">
      <p className="screen-code">{route.code}</p>
      <h1 className="screen-title">{t(route.titleKey)}</h1>
      <p className="screen-lead">{t('screen.placeholder', { code: route.code })}</p>
      {signedIn && (
        <button type="button" className="btn-ghost" data-id="sign-out" onClick={() => void signOut().finally(() => window.location.assign('/'))}>
          {t('layout.signOut')}
        </button>
      )}
    </section>
  );
}

export { routeParam };

/**
 * A screen inside the app's shell (open to guests, or signed-in only). The built screens live in their own files (pages/*-screen.tsx); the others show the app shell
 * around a "being built" card. The Universe goes through its entry (opening, first visit).
 */
function AppScreen({ route, path }: { route: ScreenRoute; path: string }): ReactNode {
  switch (route.code) {
    case 'C09':
      return (
        <UniverseEntry>
          <UniverseScreen />
        </UniverseEntry>
      );
    case 'C10':
      return <SpaceScreen slug={routeParam(route, path)} />;
    case 'Spaces':
      return <SpacesScreen />;
    case 'C11':
      return <ReaderScreen id={routeParam(route, path)} />;
    case 'C21':
      return <PresentScreen id={routeParam(route, path)} />;
    case 'C02':
      return path === '/new' ? <NewNote /> : <EditorScreen id={routeParam(route, path)} />;
    case 'C17':
      return <HistoryScreen id={routeParam(route, path)} />;
    case 'C01':
      return <CreateMenu />;
    case 'C08':
      return <MineScreen />;
    case 'C03':
      return <UploadScreen />;
    case 'C16':
      return <ImportScreen />;
    case 'H04':
      return <SyncScreen />;
    case 'C12':
      return <SearchScreen />;
    case 'C13':
      return <GraphScreen />;
    case 'C14':
      return <CopilotScreen />;
    case 'C15':
      return <CanvasRoute id={routeParam(route, path)} />;
    case 'C07':
      return path === '/journey/new' ? <NewJourney /> : <JourneyBuilderScreen id={routeParam(route, path)} />;
    case 'Flow':
      return <JourneyRunScreen id={routeParam(route, path)} />;
    case 'F03':
      return <KeysScreen />;
    case 'Memory':
      return <MemoryScreen />;
    case 'F04':
      return <TranslateScreen id={routeParam(route, path)} />;
    case 'C04':
      return <PublishScreen id={routeParam(route, path)} />;
    case 'C05':
      return <PreviewScreen id={routeParam(route, path)} />;
    case 'C06':
      return <SubmitScreen id={routeParam(route, path)} />;
    case 'C18':
      return <ShareScreen id={routeParam(route, path)} />;
    case 'C20':
      return <InboxScreen />;
    case 'H03':
      return <SettingsScreen />;
    case 'Invite':
      return <InviteScreen token={routeParam(route, path)} />;
    case 'C19':
      return (
        <AdminGate code="C19">
          <WorkspaceScreen />
        </AdminGate>
      );
    case 'A02':
      return (
        <AdminGate code="A02">
          <AdminContentScreen />
        </AdminGate>
      );
    case 'A03':
      return (
        <AdminGate code="A03">
          <AdminApiScreen />
        </AdminGate>
      );
    default: {
      const chrome = SCREEN_CHROME[route.code] ?? {};
      return (
        <AppShell screen={route.code} rail={chrome.rail} view={chrome.view} veil={chrome.veil}>
          <div className="screen">
            <PendingCard route={route} signedIn />
          </div>
        </AppShell>
      );
    }
  }
}

function Screen({ route, path, session }: { route: ScreenRoute; path: string; session: SessionState }): ReactNode {
  if (!canShow(route, session)) {
    // The session is being checked: the opening card of S02 B with "Xác thực" running, on every page, so it flows
    // into the sign-in page (S02) or the Universe's own opening without a jump.
    return <UniverseOpening stage="auth" code={route.code} />;
  }
  switch (route.code) {
    case 'S01':
      return <LandingPage session={session} />;
    case 'S02':
      return <LoginPage session={session} />;
    case 'X02':
      return <ErrorScreen kind="not-found" />;
    case 'H02':
      return <SharedOpenScreen token={routeParam(route, path)} />;
    case 'Privacy':
      return <LegalPage kind="privacy" />;
    case 'Terms':
      return <LegalPage kind="terms" />;
    default:
      if (route.access !== 'public') return <AppScreen route={route} path={path} />;
      return (
        <ScreenPage code={route.code}>
          <PendingCard route={route} signedIn={false} />
        </ScreenPage>
      );
  }
}

interface AppProps {
  pathname: string;
  /**
   * The history entry on view (router/navigation.ts): each in-app navigation mounts the screen afresh, as a page load
   * did, while the session, the unread count and the app shell stay.
   */
  navKey?: string;
}

export function App({ pathname, navKey = 'page' }: AppProps): ReactNode {
  const { t } = useI18n();
  const session = useSession();
  const path = routePath(pathname);
  const route = matchRoute(path);
  const title = route.code === 'S01' ? brand.appName : `${t(route.titleKey)} · ${brand.appName}`;

  useEffect(() => {
    document.title = title;
  }, [title]);

  // The canonical link names the page that was loaded: after an in-app navigation it is another page's (browsers
  // share that address).
  useEffect(() => {
    if (hasNavigatedInApp()) document.querySelector('link[rel="canonical"]')?.remove();
  }, [navKey]);

  // The account's theme and reduced motion (H03) as the server keeps them: every screen follows at once.
  const sessionUser = session.status === 'ready' && session.signedIn ? session.user : undefined;
  const sessionTheme = sessionUser?.theme;
  const sessionMotion = sessionUser?.reducedMotion;
  useEffect(() => {
    if (sessionTheme !== undefined) applyPrefs({ theme: sessionTheme, reducedMotion: sessionMotion ?? false });
  }, [sessionTheme, sessionMotion]);
  // The reader's text size as the account keeps it (A−/A+ in the reader).
  const sessionReaderSize = sessionUser?.readerTextSize;
  useEffect(() => {
    if (isReaderTextSize(sessionReaderSize)) applyReaderTextSize(sessionReaderSize);
  }, [sessionReaderSize]);

  useEffect(() => {
    if (route.access === 'signed-in' && session.status === 'ready' && !session.signedIn) {
      window.location.replace(loginRedirect(path, window.location.search));
    }
  }, [route, session, path]);

  return (
    <SessionProvider value={session}>
      <UnreadProvider signedIn={session.status === 'ready' && session.signedIn} refreshKey={navKey}>
        <a className="skip-link" href="#content">
          {t('layout.skip')}
        </a>
        <ShellHost>
          <Screen key={navKey} route={route} path={path} session={session} />
        </ShellHost>
        {/* The new screen's title after an in-app navigation (a page load announces itself). */}
        <div className="kf-visually-hidden route-announcer" aria-live="polite" aria-atomic="true" data-id="route-announcer">
          {hasNavigatedInApp() ? title : ''}
        </div>
      </UnreadProvider>
    </SessionProvider>
  );
}

/** The app with in-app navigation (main.tsx): the router's address, its progress bar, and the router started once. */
export function RoutedApp(): ReactNode {
  const { location, pending } = useRouterState();
  useEffect(() => installRouter(), []);
  return (
    <>
      <App pathname={location.pathname} navKey={location.key} />
      <NavigationProgress pending={pending} />
    </>
  );
}
