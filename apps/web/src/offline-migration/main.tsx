/**
 * Entry of the offline migration page (offline-migration.html). Deliberately apart from the app (src/main.tsx): it
 * loads no route, no shared content and none of the app's own store code, whose start-up sync would open
 * `kb-office` with its own version; it can stay on this domain after the app is retired.
 */
import '@fontsource/inter/400.css';
import '@fontsource/inter/600.css';
import '@fontsource/space-grotesk/700.css';
import '../ui/tokens.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nProvider } from '../i18n/i18n';
import { applyPrefs, readStoredPrefs } from '../ui/display-prefs';
import { OfflineMigrationPage } from './offline-migration-page';

applyPrefs(readStoredPrefs());

const root = document.getElementById('root');
if (!root) throw new Error('#root missing from offline-migration.html');
createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      <OfflineMigrationPage />
    </I18nProvider>
  </StrictMode>,
);
