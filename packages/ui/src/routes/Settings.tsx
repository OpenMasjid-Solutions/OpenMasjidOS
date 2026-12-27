// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Platform settings only (CLAUDE.md §13): who the masjid is, appearance, account, email,
 * messaging, payments, remote access and this server. Prayer times never live here; they
 * belong to apps. This file is the shell: the section list, the search, and the dialogs that must
 * survive leaving a section. Each section is a file of its own in routes/settings/.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { trpc } from '../lib/trpc';
import { getCsrf } from '../lib/session';
import { isRemoteSession } from '../lib/apps';
import { REMOTE_UPLOAD_LIMIT } from '../lib/files';
import { errorText, ShownError } from '../lib/errors';
import { aim } from '../lib/search';
import { Page } from '../console/Page';
import { Button } from '../console/Button';
import { Dialog } from '../console/Dialog';
import { SearchField } from '../console/fields';
import { showToast } from '../console/Toast';
import { UpdateModal } from '../components/UpdateModal';
import { RestoreModal } from '../components/RestoreModal';
import { OverviewPane } from './settings/OverviewPane';
import { ProfilePane } from './settings/ProfilePane';
import { AppearancePane } from './settings/AppearancePane';
import { AccountPane } from './settings/AccountPane';
import { EmailPanel } from './settings/EmailPanel';
import { MessagingPane } from './settings/MessagingPane';
import { StripePanel } from './settings/StripePanel';
import { CloudflarePanel } from './settings/CloudflarePanel';
import { AdvancedPane } from './settings/AdvancedPane';
import { pointAt } from './settings/pointAt';
import { SECTIONS, useSettingsSections, type SectionId } from './settings/sections';
import './settings/settings.css';

const DEFAULT_SECTION: SectionId = 'overview';

function isSectionId(v: string | undefined): v is SectionId {
  return SECTIONS.some((s) => s.id === v);
}

function SettingsNav({ active }: { active: SectionId }) {
  const { t } = useTranslation();
  const sysInfo = trpc.system.info.useQuery();
  const items = useSettingsSections();
  const { pathname } = useLocation();
  const [search, setSearch] = useState('');
  const nav = useRef<HTMLElement>(null);

  // On a phone the list is a strip, and the section you are in may be past its edge.
  // Not scrollIntoView: that also moves where the next Tab starts, past the search box.
  useEffect(() => {
    const list = nav.current?.getBoundingClientRect();
    const here = nav.current?.querySelector('[aria-current]')?.getBoundingClientRect();
    if (list && here) nav.current?.scrollBy(here.x + here.width / 2 - list.x - list.width / 2, here.y + here.height / 2 - list.y - list.height / 2);
  }, [active]);

  const wanted = search.trim().toLocaleLowerCase();
  // A tab of a section is listed only when it is what was looked for.
  const found = items.filter((i) => (wanted ? [i.label, ...i.inside].some((w) => w.toLocaleLowerCase().includes(wanted)) : !i.under));

  return (
    <nav ref={nav} className="st-nav" aria-label={t('settings.title')}>
      <SearchField value={search} onChange={setSearch} label={t('console.settings.search')} />
      {found.map((item, i) => {
        const Icon = item.icon;
        const first = item.group !== found[i - 1]?.group;
        return (
          <NavEntry key={item.id} line={first && i > 0} heading={first && item.group === 4 ? t('console.settings.thisServer') : null}>
            <Link to={item.to} {...aim(search, item)} aria-current={(item.under ? item.to === pathname : item.id === active) ? 'page' : undefined}>
              <Icon className="c-icon" aria-hidden />
              {item.label}
            </Link>
          </NavEntry>
        );
      })}
      {found.length === 0 && (
        <p className="st-nav__none" role="status">
          {t('console.settings.searchNone')}
        </p>
      )}
      {sysInfo.data && (
        <p className="st-nav__foot">
          <bdi>{t('console.settings.versionLine', { version: sysInfo.data.version })}</bdi>
        </p>
      )}
    </nav>
  );
}

function NavEntry({ line, heading, children }: { line: boolean; heading: string | null; children: ReactNode }) {
  return (
    <>
      {line && <hr />}
      {heading && <h2>{heading}</h2>}
      {children}
    </>
  );
}

export function Settings() {
  const { t } = useTranslation();
  // An unknown or missing section falls back rather than 404s: a stale bookmark from
  // before a section was renamed should land somewhere useful, not on an error.
  const { section: sectionParam, tab } = useParams();
  const section: SectionId = isSectionId(sectionParam) ? sectionParam : DEFAULT_SECTION;
  const show = (id: SectionId) => section === id;
  const title = useSettingsSections().find((i) => i.id === section)?.label ?? t('settings.title');

  const sysInfo = trpc.system.info.useQuery();
  const [updateOpen, setUpdateOpen] = useState(false);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [restoreUploading, setRestoreUploading] = useState(false);
  const [restoreOpen, setRestoreOpen] = useState(false);
  const [rebootOpen, setRebootOpen] = useState(false);
  const cancelRestore = useRef<HTMLButtonElement>(null);
  const cancelReboot = useRef<HTMLButtonElement>(null);
  const pane = useRef<HTMLDivElement>(null);

  // The scroll box outlives the section, so the next one would open part-way down.
  useEffect(() => {
    pane.current?.parentElement?.scrollTo(0, 0);
  }, [section, tab]);

  // A link to one thing in the section says which. By `key`: the section may be open already.
  const { key, state } = useLocation();
  useEffect(() => {
    const find = (state as { find?: string } | null)?.find;
    if (find) return pointAt(pane.current!, find);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const reboot = trpc.system.reboot.useMutation({
    onError: (e) => showToast(errorText(e, t('errors.generic')), { tone: 'bad' }),
  });

  async function uploadAndRestore(file: File) {
    // Cloudflare's free plan carries nothing larger through the tunnel, and answers with
    // its own error page, which used to surface here as "Something went wrong".
    if (isRemoteSession() && file.size > REMOTE_UPLOAD_LIMIT) {
      showToast(t('settings.restoreTooBigRemote'), { tone: 'bad' });
      return;
    }
    setRestoreUploading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/restore/upload', {
        method: 'POST',
        credentials: 'include',
        headers: { 'x-omos-csrf': getCsrf() },
        body: fd,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        // Not our answer at all: Cloudflare's own page, almost always the size limit.
        if (!body && isRemoteSession() && res.status === 413) throw new ShownError(t('settings.restoreTooBigRemote'));
        throw new ShownError(body?.error || t('errors.generic'));
      }
      setRestoreFile(null);
      setRestoreOpen(true);
    } catch (e) {
      showToast(errorText(e, t('errors.generic')), { tone: 'bad' });
    } finally {
      setRestoreUploading(false);
    }
  }

  return (
    <Page title={title} filters={<SettingsNav active={section} />}>
      {/* Only the chosen section is mounted, so one nobody is looking at does not go on
          asking the server (messaging, email, payments and remote access each poll). */}
      <div className="settings-pane" ref={pane}>
        {show('overview') && <OverviewPane />}
        {show('profile') && <ProfilePane />}
        {show('appearance') && <AppearancePane />}
        {show('account') && <AccountPane />}
        {show('email') && <EmailPanel />}
        {show('messaging') && <MessagingPane />}
        {show('payments') && <StripePanel />}
        {show('remote') && <CloudflarePanel />}
        {show('advanced') && (
          <AdvancedPane
            onUpdate={() => setUpdateOpen(true)}
            onRestore={setRestoreFile}
            restoring={restoreUploading}
            onReboot={() => setRebootOpen(true)}
          />
        )}
      </div>

      {/* The dialogs stay OUTSIDE the section panes: one unmounted by a click in the list
          would abandon what it was doing, a restore's upload especially. */}
      <UpdateModal open={updateOpen} onClose={() => setUpdateOpen(false)} currentVersion={sysInfo.data?.version ?? ''} />

      <Dialog
        open={!!restoreFile}
        onClose={() => setRestoreFile(null)}
        title={t('settings.restoreConfirmTitle')}
        locked={restoreUploading}
        initialFocus={cancelRestore}
        actions={
          <>
            <Button ref={cancelRestore} kind="quiet" disabled={restoreUploading} onClick={() => setRestoreFile(null)}>
              {t('common.cancel')}
            </Button>
            <Button kind="danger" busy={restoreUploading} onClick={() => restoreFile && void uploadAndRestore(restoreFile)}>
              {t('settings.restore')}
            </Button>
          </>
        }
      >
        <div className="st-stack">
          <p>{t('settings.restoreConfirmBody')}</p>
          {/* From outside, a restore that would close the way back in is refused by the
              platform (core system/restore.ts): say so before the upload, not after. */}
          {isRemoteSession() && <p>{t('settings.restoreConfirmRemote')}</p>}
          <p role="status">{restoreUploading && t('settings.restoreUploading')}</p>
        </div>
      </Dialog>

      <RestoreModal open={restoreOpen} onClose={() => setRestoreOpen(false)} />

      <Dialog
        open={rebootOpen}
        onClose={() => setRebootOpen(false)}
        title={t('settings.rebootConfirmTitle')}
        locked={reboot.isPending || reboot.isSuccess}
        initialFocus={cancelReboot}
        actions={
          <>
            <Button ref={cancelReboot} kind="quiet" disabled={reboot.isPending || reboot.isSuccess} onClick={() => setRebootOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button kind="danger" busy={reboot.isPending || reboot.isSuccess} onClick={() => reboot.mutate()}>
              {t('settings.rebootConfirm')}
            </Button>
          </>
        }
      >
        <p role="status">{reboot.isSuccess ? t('settings.rebooting') : t('settings.rebootConfirmBody')}</p>
      </Dialog>
    </Page>
  );
}
