// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Platform settings only (CLAUDE.md §13): appearance, account, email, WhatsApp, payments,
 * remote access and this server. No masjid/prayer config ever lives here; that belongs to
 * apps. This file is the shell: the section list, the search, and the dialogs that must
 * survive leaving a section. Each section is a file of its own in routes/settings/.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  BellRing,
  Binoculars,
  CreditCard,
  Globe,
  KeyRound,
  Mail,
  MessageCircle,
  Palette,
  SlidersHorizontal,
  type LucideIcon,
} from 'lucide-react';
import { trpc } from '../lib/trpc';
import { getCsrf } from '../lib/session';
import { isRemoteSession } from '../lib/apps';
import { REMOTE_UPLOAD_LIMIT } from '../lib/files';
import { errorText, ShownError } from '../lib/errors';
import { Page } from '../console/Page';
import { Button } from '../console/Button';
import { Dialog } from '../console/Dialog';
import { SearchField } from '../console/fields';
import { showToast } from '../console/Toast';
import { UpdateModal } from '../components/UpdateModal';
import { RestoreModal } from '../components/RestoreModal';
import { OverviewPane } from './settings/OverviewPane';
import { AppearancePane } from './settings/AppearancePane';
import { AccountPane } from './settings/AccountPane';
import { EmailPanel } from './settings/EmailPanel';
import { WhatsAppPanel } from './settings/WhatsAppPanel';
import { StripePanel } from './settings/StripePanel';
import { CloudflarePanel } from './settings/CloudflarePanel';
import { AdvancedPane } from './settings/AdvancedPane';
import './settings/settings.css';

/**
 * The sections of Settings, in nav order. Each has its own address, so anything in the
 * product can link straight to the setting it means. `group` draws the lines between them.
 */
const SECTIONS = [
  { id: 'overview', icon: Binoculars, group: 0 },
  { id: 'appearance', icon: Palette, group: 1 },
  { id: 'account', icon: KeyRound, group: 1 },
  { id: 'email', icon: Mail, group: 2 },
  { id: 'whatsapp', icon: MessageCircle, group: 2 },
  { id: 'payments', icon: CreditCard, group: 3 },
  { id: 'remote', icon: Globe, group: 3 },
  { id: 'advanced', icon: SlidersHorizontal, group: 4 },
] as const;

type SectionId = (typeof SECTIONS)[number]['id'];

const DEFAULT_SECTION: SectionId = 'overview';

function isSectionId(v: string | undefined): v is SectionId {
  return SECTIONS.some((s) => s.id === v);
}

interface NavItem {
  id: string;
  to: string;
  icon: LucideIcon;
  group: number;
  label: string;
  /** What is inside, so a search for "certificate" finds This server's Advanced. */
  inside: string[];
}

/** Written out rather than built as `settings.nav.${id}`: i18n-keys.test.ts can only check a key it can read. */
function useNavItems(): NavItem[] {
  const { t } = useTranslation();
  const words: Record<SectionId, { label: string; inside: string[] }> = {
    overview: { label: t('settings.nav.overview'), inside: [] },
    appearance: {
      label: t('settings.nav.appearance'),
      inside: [
        t('settings.theme'),
        t('settings.accent'),
        t('settings.wallpaper'),
        t('settings.dashboardName'),
        t('settings.showClock'),
        t('settings.clockFormat'),
        t('settings.timezone'),
        t('settings.showSplash'),
        t('settings.logo'),
      ],
    },
    account: {
      label: t('settings.nav.account'),
      inside: [
        t('settings.accountName'),
        t('settings.accountEmail'),
        t('settings.accountPhone'),
        t('settings.changePassword'),
        t('settings.twoFactor.title'),
        t('settings.twoFactor.appTitle'),
        t('settings.twoFactor.backupTitle'),
        t('settings.twoFactor.emailTitle'),
      ],
    },
    email: {
      label: t('settings.nav.email'),
      inside: [
        t('settings.emailProvider'),
        t('settings.emailFrom'),
        t('settings.emailFromName'),
        t('settings.emailSmtpHost'),
        t('settings.emailResendKey'),
        t('settings.emailTest'),
      ],
    },
    whatsapp: {
      label: t('settings.nav.whatsapp'),
      inside: [
        t('settings.whatsappLink'),
        t('settings.whatsappKey'),
        t('settings.whatsappSession'),
        t('settings.whatsappUrl'),
        t('settings.whatsappTest'),
        t('settings.whatsappGroups'),
        t('settings.commands'),
      ],
    },
    payments: {
      label: t('settings.nav.payments'),
      inside: [
        t('settings.payments'),
        t('settings.stripePublishable'),
        t('settings.stripeSecret'),
        t('settings.stripeWebhook'),
        t('settings.stripeApps'),
      ],
    },
    remote: {
      label: t('settings.nav.remote'),
      inside: [
        t('settings.remoteAccess'),
        t('settings.cfToken'),
        t('settings.cfDomain'),
        t('settings.cfRemoteAdmin'),
        t('settings.cfColShared'),
        t('console.settings.blocked'),
      ],
    },
    advanced: {
      label: t('settings.nav.advanced'),
      inside: [
        t('settings.updates'),
        t('settings.channel'),
        t('settings.address'),
        t('settings.reconnect'),
        t('console.settings.certificate'),
        t('settings.ssh'),
        t('settings.customApps'),
        t('settings.webTerminal'),
        t('settings.rootTerminal'),
        t('settings.backup'),
        t('settings.offsiteBackups'),
        t('settings.storage'),
        t('settings.freeSpace'),
        t('settings.reboot'),
        t('settings.sourceCode'),
        t('settings.version'),
      ],
    },
  };
  const items: NavItem[] = SECTIONS.map((s) => ({ ...s, to: `/settings/${s.id}`, ...words[s.id] }));
  // Alerts is a page of its own, but this is where people have always looked for it.
  items.splice(5, 0, {
    id: 'alerts',
    to: '/alerts',
    icon: BellRing,
    group: 2,
    label: t('console.pages.alerts'),
    inside: [t('console.alerts.where'), t('settings.notificationsGeneric'), t('settings.notificationsUrl')],
  });
  return items;
}

function SettingsNav({ active }: { active: SectionId }) {
  const { t } = useTranslation();
  const sysInfo = trpc.system.info.useQuery();
  const items = useNavItems();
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
  const found = items.filter((i) => [i.label, ...i.inside].some((w) => w.toLocaleLowerCase().includes(wanted)));

  return (
    <nav ref={nav} className="st-nav" aria-label={t('settings.title')}>
      <SearchField value={search} onChange={setSearch} label={t('console.settings.search')} />
      {found.map((item, i) => {
        const Icon = item.icon;
        const first = item.group !== found[i - 1]?.group;
        return (
          <NavEntry key={item.id} line={first && i > 0} heading={first && item.group === 4 ? t('console.settings.thisServer') : null}>
            <Link to={item.to} aria-current={item.id === active ? 'page' : undefined}>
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
  const { section: sectionParam } = useParams();
  const section: SectionId = isSectionId(sectionParam) ? sectionParam : DEFAULT_SECTION;
  const show = (id: SectionId) => section === id;
  const title = useNavItems().find((i) => i.id === section)?.label ?? t('settings.title');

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
  }, [section]);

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
          asking the server (WhatsApp, email, payments and remote access each poll). */}
      <div className="settings-pane" ref={pane}>
        {show('overview') && <OverviewPane />}
        {show('appearance') && <AppearancePane />}
        {show('account') && <AccountPane />}
        {show('email') && <EmailPanel />}
        {show('whatsapp') && <WhatsAppPanel />}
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
