import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/700.css';
import './ui/tokens.css';
import './ui/app.css';
import { type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { localStoresAllowed } from './api/write-mode';
import { RoutedApp } from './app';
import { I18nProvider } from './i18n/i18n';
import { installBoardZoom } from './layout/board-zoom';
import { keepFirstPage } from './layout/first-page';
import { FrozenNotice } from './layout/frozen-notice';
import { installOfficeSync } from './pages/office-sync';
import { applyPrefs, readStoredPrefs } from './ui/display-prefs';
import { applyReaderTextSize, readStoredReaderTextSize } from './ui/reader-text-size';

/** The dev-only UI kit (/dev/kit); `import.meta.env.DEV` is false in builds, so the bundle never contains it. */
async function devKit(pathname: string): Promise<ReactNode | null> {
  if (!import.meta.env.DEV || !pathname.startsWith('/dev/kit')) return null;
  const { DevKitApp } = await import('./dev-kit/dev-kit-app');
  return <DevKitApp pathname={pathname} />;
}

// before the first render, so the board screens paint at their zoom at once, in the account's theme and motion
installBoardZoom();
applyPrefs(readStoredPrefs());
applyReaderTextSize(readStoredReaderTextSize());
// Office drafts kept in this browser go to the server now and whenever the connection comes back; never while the
// knowledge base is frozen, when they wait untouched for /offline-migration.html.
void localStoresAllowed().then((allowed) => {
  if (allowed) installOfficeSync();
});

const root = document.getElementById('root');
if (!root) throw new Error('#root missing from index.html');
keepFirstPage(root);
const pathname = window.location.pathname;
void devKit(pathname).then((kit) => {
  createRoot(root).render(
    <StrictMode>
      <I18nProvider>
        {kit ?? <RoutedApp />}
        <FrozenNotice />
      </I18nProvider>
    </StrictMode>,
  );
});
