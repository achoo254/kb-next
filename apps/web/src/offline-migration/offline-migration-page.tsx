/**
 * The offline migration page (/offline-migration.html, its own entry, no app shell, no shared content): finds the
 * drafts the old editor left in this browser, downloads them as one file, checks the file picked again, and only then
 * deletes the old stores on this device, after the person confirms. It never sends a record to the server.
 */
import { type ChangeEvent, type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { fetchSession, signInHref } from '../api/session-api';
import { brand } from '../brand';
import { useI18n } from '../i18n/i18n';
import type { MessageKey } from '../i18n/messages';
import { Button } from '../ui/button';
import {
  type DeleteOutcome,
  GROUPS,
  type RecordGroup,
  STORES,
  type SavedRecords,
  type SkippedRecord,
  type StoreInventory,
  buildExport,
  deleteIfUnchanged,
  diffStore,
  inventoryAll,
  liveRecords,
  readExportFile,
  verdict,
} from './offline-stores';
import './offline-migration.css';

/** The page's address; sign-in comes back to it. Keep it stable: people bookmark it on each device. */
export const OFFLINE_MIGRATION_PATH = '/offline-migration.html';

type Account = { status: 'checking' } | { status: 'signed-in'; id: string; name: string } | { status: 'signed-out' } | { status: 'unknown' };
type Scan = { status: 'reading' } | { status: 'done'; inventories: StoreInventory[] };
type ExportState = { status: 'done'; count: number; skipped: SkippedRecord[] } | { status: 'empty' } | { status: 'failed'; reason: string };
type FileCheck = { ok: true; count: number; saved: SavedRecords } | { ok: false; reason: 'unreadable' | 'format' | 'count' | 'hash' };

const STORE_LABELS: Readonly<Record<string, MessageKey>> = { 'kb-editor': 'migrate.store.kb-editor', 'kb-office': 'migrate.store.kb-office' };
const EXPORTABLE: readonly RecordGroup[] = GROUPS.filter((group) => group !== 'unreadable');

function accountId(account: Account): string | null {
  return account.status === 'signed-in' ? account.id : null;
}

function fileName(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `offline-drafts-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}.json`;
}

function download(file: Blob, name: string): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  // The browser has started the download by then; the URL is only needed to start it.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function OfflineMigrationPage(): ReactNode {
  const { t, locale } = useI18n();
  const [account, setAccount] = useState<Account>({ status: 'checking' });
  const [scan, setScan] = useState<Scan>({ status: 'reading' });
  const [chosen, setChosen] = useState<ReadonlySet<RecordGroup>>(() => new Set(EXPORTABLE));
  const [exported, setExported] = useState<ExportState | null>(null);
  const [exporting, setExporting] = useState(false);
  const [fileCheck, setFileCheck] = useState<FileCheck | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleted, setDeleted] = useState<{ db: string; outcome: DeleteOutcome }[] | null>(null);

  useEffect(() => {
    document.title = `${t('migrate.title')} · ${brand.appName}`;
  }, [t]);

  const storeLabel = useCallback((db: string): string => (STORE_LABELS[db] ? t(STORE_LABELS[db]) : db), [t]);

  // Grouping needs the account, so the stores are read once it is known.
  useEffect(() => {
    let live = true;
    void (async () => {
      let next: Account;
      try {
        const session = await fetchSession();
        const user = session.user;
        next = session.signedIn && user?.id ? { status: 'signed-in', id: user.id, name: user.name ?? user.email ?? user.id } : { status: 'signed-out' };
      } catch {
        next = { status: 'unknown' };
      }
      if (!live) return;
      setAccount(next);
      const found = await inventoryAll(accountId(next));
      if (live) setScan({ status: 'done', inventories: found });
    })();
    return () => {
      live = false;
    };
  }, []);

  const read = useCallback(async (me: string | null): Promise<void> => {
    setScan({ status: 'reading' });
    setScan({ status: 'done', inventories: await inventoryAll(me) });
  }, []);

  const me = accountId(account);

  const inventories = scan.status === 'done' ? scan.inventories : null;
  const result = inventories ? verdict(inventories) : null;

  const counts = useMemo(() => {
    const out = new Map<RecordGroup, { count: number; pending: number }>();
    for (const inv of inventories ?? []) {
      for (const record of inv.records) {
        const row = out.get(record.group) ?? { count: 0, pending: 0 };
        out.set(record.group, { count: row.count + 1, pending: row.pending + (record.pending ? 1 : 0) });
      }
    }
    return out;
  }, [inventories]);

  const comparisons = useMemo(() => {
    if (!inventories || !fileCheck?.ok) return null;
    return inventories.map((inv) => {
      const live = inv.status === 'complete' ? liveRecords(inv) : null;
      return { db: inv.db, diff: live ? diffStore(inv.db, live, fileCheck.saved) : null };
    });
  }, [inventories, fileCheck]);

  function toggle(group: RecordGroup): void {
    setChosen((current) => {
      const next = new Set(current);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  }

  async function exportFile(): Promise<void> {
    if (!inventories) return;
    setExporting(true);
    try {
      const now = new Date();
      const made = await buildExport(inventories, [...chosen], { exportedAt: now.toISOString(), origin: window.location.origin, account: me });
      if (made.count === 0 && made.skipped.length === 0) {
        setExported({ status: 'empty' });
        return;
      }
      if (made.count > 0) download(made.file, fileName(now));
      setExported({ status: 'done', count: made.count, skipped: made.skipped });
    } catch (error) {
      setExported({ status: 'failed', reason: error instanceof Error ? error.message : String(error) });
    } finally {
      setExporting(false);
    }
  }

  async function checkFile(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = '';
    setConfirmed(false);
    setDeleted(null);
    if (!file) return;
    let text: string;
    try {
      text = await file.text();
    } catch {
      setFileCheck({ ok: false, reason: 'unreadable' });
      return;
    }
    setFileCheck(await readExportFile(text));
  }

  async function deleteOld(): Promise<void> {
    if (!fileCheck?.ok || !confirmed) return;
    setDeleting(true);
    try {
      const outcomes: { db: string; outcome: DeleteOutcome }[] = [];
      for (const spec of STORES) outcomes.push({ db: spec.db, outcome: await deleteIfUnchanged(spec, fileCheck.saved) });
      setDeleted(outcomes);
      setConfirmed(false);
      await read(me);
    } finally {
      setDeleting(false);
    }
  }

  function deleteLine(db: string, outcome: DeleteOutcome): string {
    const store = storeLabel(db);
    switch (outcome.kind) {
      case 'deleted':
        return t('migrate.delete.deleted', { store, count: outcome.count });
      case 'absent':
        return t('migrate.delete.absent', { store });
      case 'changed':
        return t('migrate.delete.changed', { store });
      case 'unknown':
        return t('migrate.delete.unknown', { store, reason: outcome.reason });
    }
  }

  const skippedList = (skipped: readonly SkippedRecord[]): string =>
    skipped.map((s) => `${storeLabel(s.db)} ${typeof s.key === 'string' ? s.key : JSON.stringify(s.key)} (${s.reason})`).join('; ');

  return (
    <main className="migrate">
      <h1 className="migrate-title">{t('migrate.title')}</h1>
      <p>{t('migrate.intro')}</p>
      <p>{t('migrate.device')}</p>

      <p className="migrate-account" role="status">
        {account.status === 'checking' && t('migrate.account.checking')}
        {account.status === 'signed-in' && t('migrate.account.signedIn', { name: account.name })}
        {account.status === 'signed-out' && (
          <>
            {t('migrate.account.signedOut')} <a href={signInHref(locale, OFFLINE_MIGRATION_PATH)}>{t('migrate.account.signIn')}</a>
          </>
        )}
        {account.status === 'unknown' && t('migrate.account.unknown')}
      </p>

      <section className="migrate-card" aria-labelledby="migrate-scan">
        <h2 id="migrate-scan">{t('migrate.scan.title')}</h2>
        <div role="status">
          {result === null && <p>{t('migrate.scan.reading')}</p>}
          {result?.kind === 'unknown' && <p className="migrate-warn">{t('migrate.verdict.unknown')}</p>}
          {result?.kind === 'none' && (
            <>
              <p className="migrate-ok">{t('migrate.verdict.none')}</p>
              <p className="migrate-muted">{t('migrate.verdict.noneHint')}</p>
            </>
          )}
          {result?.kind === 'some' && <p>{t('migrate.verdict.some', { count: result.total })}</p>}
        </div>
        {inventories
          ?.filter((inv) => inv.status !== 'complete')
          .map((inv) => (
            <p key={inv.db} className="migrate-warn">
              {t('migrate.store.unknown', { store: storeLabel(inv.db), reason: inv.reason })}
            </p>
          ))}
        {counts.size > 0 && (
          <ul className="migrate-groups">
            {GROUPS.filter((group) => counts.has(group)).map((group) => {
              const row = counts.get(group) ?? { count: 0, pending: 0 };
              return (
                <li key={group}>
                  <label>
                    <input type="checkbox" checked={group !== 'unreadable' && chosen.has(group)} disabled={group === 'unreadable'} onChange={() => toggle(group)} />
                    <span className="migrate-group-name">{t(`migrate.group.${group}`)}</span>
                    <span className="migrate-muted">{t('migrate.group.count', { count: row.count, pending: row.pending })}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        <Button variant="ghost" size="md" disabled={scan.status === 'reading' || deleting} onClick={() => void read(me)}>
          {t('migrate.scan.again')}
        </Button>
      </section>

      <section className="migrate-card" aria-labelledby="migrate-export">
        <h2 id="migrate-export">{t('migrate.export.title')}</h2>
        <p>{t('migrate.export.hint')}</p>
        {counts.has('unreadable') && <p className="migrate-warn">{t('migrate.export.unreadableHint')}</p>}
        <Button variant="primary" size="md" disabled={!inventories || exporting || counts.size === 0} onClick={() => void exportFile()}>
          {t('migrate.export.button')}
        </Button>
        <div role="status">
          {exported?.status === 'done' && (
            <>
              <p className="migrate-ok">{t('migrate.export.done', { count: exported.count })}</p>
              {exported.skipped.length > 0 && <p className="migrate-warn">{t('migrate.export.skipped', { count: exported.skipped.length, list: skippedList(exported.skipped) })}</p>}
            </>
          )}
          {exported?.status === 'empty' && <p className="migrate-muted">{t('migrate.export.empty')}</p>}
          {exported?.status === 'failed' && <p className="migrate-warn">{t('migrate.export.failed', { reason: exported.reason })}</p>}
        </div>
      </section>

      <section className="migrate-card" aria-labelledby="migrate-check">
        <h2 id="migrate-check">{t('migrate.check.title')}</h2>
        <p>{t('migrate.check.hint')}</p>
        <label className="migrate-file">
          <span>{t('migrate.check.pick')}</span>
          <input type="file" accept="application/json,.json" onChange={(event) => void checkFile(event)} />
        </label>
        <div role="status">
          {fileCheck?.ok === true && <p className="migrate-ok">{t('migrate.check.ok', { count: fileCheck.count })}</p>}
          {fileCheck?.ok === false && <p className="migrate-warn">{t(`migrate.check.bad.${fileCheck.reason}`)}</p>}
          {comparisons?.map(({ db, diff }) => {
            const store = storeLabel(db);
            if (!diff) return <p key={db} className="migrate-warn">{t('migrate.check.unread', { store })}</p>;
            if (diff.notSaved === 0 && diff.gone === 0) return <p key={db}>{t('migrate.check.matches', { store })}</p>;
            return (
              <p key={db} className="migrate-warn">
                {t('migrate.check.differs', { store, notSaved: diff.notSaved, gone: diff.gone })}
              </p>
            );
          })}
        </div>
      </section>

      <section className="migrate-card" aria-labelledby="migrate-delete">
        <h2 id="migrate-delete">{t('migrate.delete.title')}</h2>
        <p>{t('migrate.delete.hint')}</p>
        <label className="migrate-confirm">
          <input type="checkbox" checked={confirmed} disabled={!fileCheck?.ok || deleting} onChange={(event) => setConfirmed(event.target.checked)} />
          <span>{t('migrate.delete.confirm')}</span>
        </label>
        <Button variant="danger-solid" size="md" disabled={!fileCheck?.ok || !confirmed || deleting} onClick={() => void deleteOld()}>
          {t('migrate.delete.button')}
        </Button>
        <div role="status">
          {deleted?.map(({ db, outcome }) => (
            <p key={db} className={outcome.kind === 'deleted' || outcome.kind === 'absent' ? 'migrate-ok' : 'migrate-warn'}>
              {deleteLine(db, outcome)}
            </p>
          ))}
        </div>
      </section>

      <p className="migrate-muted">{t('migrate.after')}</p>
    </main>
  );
}
