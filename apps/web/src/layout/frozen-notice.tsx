import { type ReactNode, useEffect, useState } from 'react';
import { localStoresAllowed } from '../api/write-mode';
import { useI18n } from '../i18n/i18n';
import './frozen-notice.css';

/** Where the drafts kept in a browser are rescued while the knowledge base is frozen (its own page, not the app's). */
export const OFFLINE_MIGRATION_HREF = '/offline-migration.html';

/**
 * One line over every screen while the knowledge base is frozen (api/write-mode.ts): the app no longer keeps drafts
 * in the browser, and the ones already there are rescued on the offline migration page. Nothing while it is open.
 */
export function FrozenNotice(): ReactNode {
  const { t } = useI18n();
  const [frozen, setFrozen] = useState(false);
  useEffect(() => {
    let live = true;
    void localStoresAllowed().then((allowed) => {
      if (live) setFrozen(!allowed);
    });
    return () => {
      live = false;
    };
  }, []);
  if (!frozen) return null;
  return (
    <aside className="frozen-notice" aria-label={t('frozen.label')}>
      {t('frozen.notice')}{' '}
      {/* rel="external": the router leaves it to the browser, which loads that page on its own. */}
      <a href={OFFLINE_MIGRATION_HREF} rel="external">
        {t('frozen.link')}
      </a>
    </aside>
  );
}
