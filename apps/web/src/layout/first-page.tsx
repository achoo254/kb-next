/**
 * The text the server sent inside #root (apps/server/src/public-pages), kept when the app starts over it. When the
 * first load of that page's data fails (no connection, a server error, a search engine that may not call the API),
 * the reader goes on reading it instead of an error screen. What the server answers on purpose (not found, hidden,
 * no access) still shows as such. The page's own nodes are kept, never its HTML as a string.
 */
import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react';
import { useI18n } from '../i18n/i18n';
import { hasNavigatedInApp } from '../router/navigation';
import { routePath } from '../routes';
import { Button } from '../ui/button';

interface FirstPage {
  path: string;
  title: string;
  content: Element;
}

let firstPage: FirstPage | null = null;

/** Called once, before React takes over `root` (main.tsx). */
export function keepFirstPage(root: Element): void {
  const content = root.querySelector('.first-page');
  firstPage = content ? { path: routePath(window.location.pathname), title: document.title, content } : null;
}

/** Whether the server's text of the page on view can be shown: only for the page that was loaded, never another. */
export function hasFirstPage(): boolean {
  return firstPage !== null && !hasNavigatedInApp() && routePath(window.location.pathname) === firstPage.path;
}

export function KeptFirstPage({ onRetry }: { onRetry(): void }): ReactNode {
  const { t } = useI18n();
  const holder = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const content = firstPage?.content;
    if (content) holder.current?.append(content);
    return () => content?.remove();
  }, []);
  // After the app's own title (an effect of App, which runs on its first render only).
  useEffect(() => {
    if (firstPage) document.title = firstPage.title;
  }, []);
  return (
    <div data-id="kept-first-page">
      <div ref={holder} />
      <p className="first-page-retry">
        <Button variant="glass" onClick={onRetry} dataId="first-page-retry">
          {t('spaces.retry')}
        </Button>
      </p>
    </div>
  );
}
