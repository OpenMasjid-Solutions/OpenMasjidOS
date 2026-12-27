// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BellRing, SearchX, Webhook } from 'lucide-react';
import { trpc } from '../lib/trpc';
import { reach } from '../lib/attention';
import { errorText } from '../lib/errors';
import { Button } from '../console/Button';
import { DetailPanel } from '../console/DetailPanel';
import { Dialog } from '../console/Dialog';
import { EmptyState } from '../console/EmptyState';
import { FilterCheck } from '../console/FilterCheck';
import { FilterPanel } from '../console/FilterPanel';
import { FilterSection } from '../console/FilterSection';
import { KeyValue } from '../console/KeyValue';
import { matchesTicked } from '../console/list';
import { Notice } from '../console/Notice';
import { Page } from '../console/Page';
import { showToast } from '../console/Toast';
import { useListUrl } from '../console/useListUrl';
import { AlertsPanel } from './settings/AlertsPanel';
import { useAlertChannels, type AlertChannel } from './settings/channels';
import { NotificationsPanel } from './settings/NotificationsPanel';
import { Loaded } from './settings/shared';
import './settings/settings.css';

/** Every alert, and where each one goes. */
export function Alerts() {
  const { t, i18n } = useTranslation();
  const list = trpc.alerts.list.useQuery();
  const rows = list.data ?? [];
  const sources = [...new Map(rows.map((r) => [r.source, r.sourceLabel]))];
  const { ticked, tick, clear, panel, openPanel, closePanel } = useListUrl({ from: sources.map(([id]) => id) });
  const [search, setSearch] = useState('');
  const channels = useAlertChannels();

  const wanted = search.trim().toLocaleLowerCase();
  const shown = rows.filter(
    (r) =>
      matchesTicked(ticked, { from: r.source }) &&
      [r.label, r.description ?? '', r.sourceLabel].some((w) => w.toLocaleLowerCase().includes(wanted)),
  );
  function clearAll() {
    clear();
    setSearch('');
  }

  // Which of the two links opened the webhook's panel: closing it gives the focus back to that
  // one, as the other can be in a closed filter column.
  const [opener, setOpener] = useState<'list' | 'notice'>('list');

  // The panel follows the address, except while something typed in it isn't saved: then it
  // stays, and we ask. That catches the Back button too, as in Files.
  const [unsaved, setUnsaved] = useState(false);
  const leaving = unsaved && panel !== 'webhook';

  // One test over each way out that works, through the same calls their own pages make.
  const email = trpc.email.test.useMutation();
  const webhook = trpc.notifications.test.useMutation();
  const whatsapp = trpc.whatsapp.test.useMutation();
  const discord = trpc.discord.test.useMutation();
  const signal = trpc.signal.test.useMutation();
  const testing = [email, webhook, whatsapp, discord, signal].some((m) => m.isPending);
  const working = channels.filter((c) => c.on);
  async function sendTest() {
    const send: Record<AlertChannel['id'], (c: AlertChannel) => Promise<unknown>> = {
      email: () => email.mutateAsync({}),
      webhook: () => webhook.mutateAsync(),
      whatsapp: () => whatsapp.mutateAsync({}),
      // On only when somebody is chosen (settings/channels.ts).
      discord: (c) => discord.mutateAsync({ personId: c.person! }),
      signal: (c) => signal.mutateAsync({ personId: c.person! }),
    };
    const sent: string[] = [];
    for (const c of working) {
      try {
        await send[c.id](c);
        sent.push(c.name);
      } catch (e) {
        showToast(t('console.alerts.testFailed', { channel: c.name, reason: errorText(e, t('errors.generic')) }), { tone: 'bad' });
      }
    }
    if (sent.length) showToast(t('console.alerts.testSent', { channels: names(sent) }));
  }

  const names = (all: string[]) => new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(all);
  // A switch that is on for a way out that is not: the alert goes nowhere, so say so.
  const { off: allOff, nothing } = reach(rows, channels);
  // Working, with nobody chosen to read it there. It has a notice of its own, before any alert is sent that way.
  const nobody = channels.filter((c) => c.person === null);
  const off = nothing ? allOff : allOff.filter((c) => !nobody.includes(c));

  const setUp = (c: AlertChannel, words: string, from: typeof opener) =>
    c.id === 'webhook' ? (
      <button
        type="button"
        className="c-link"
        data-opens={opener === from ? 'webhook' : undefined}
        onClick={() => {
          setOpener(from);
          openPanel('webhook');
        }}
      >
        {words}
      </button>
    ) : (
      <Link className="c-link" to={c.to}>
        {words}
      </Link>
    );

  return (
    <Page
      title={t('console.pages.alerts')}
      filters={
        <FilterPanel
          id="alerts"
          search={{ value: search, onChange: setSearch, label: t('console.alerts.search') }}
          links={
            <>
              <button type="button" className="c-link" onClick={clearAll}>
                {t('console.lists.clearFilters')}
              </button>
              <button type="button" className="c-link" disabled={working.length === 0} aria-disabled={testing || undefined} onClick={() => !testing && void sendTest()}>
                {testing ? t('settings.notificationsTesting') : t('console.alerts.sendTest')}
              </button>
            </>
          }
        >
          <FilterSection title={t('console.alerts.from')}>
            {sources.map(([id, label]) => (
              <FilterCheck
                key={id}
                label={label}
                count={rows.filter((r) => r.source === id).length}
                checked={ticked.from?.includes(id) ?? false}
                onChange={(on) => tick('from', id, on)}
              />
            ))}
          </FilterSection>
          <FilterSection title={t('console.alerts.where')}>
            {channels.map((c) => (
              <KeyValue key={c.id} label={c.name} tone={c.tone} value={setUp(c, c.state, 'list')} />
            ))}
          </FilterSection>
        </FilterPanel>
      }
      panel={
        (panel === 'webhook' || unsaved) && (
          <DetailPanel
            key="webhook"
            id="webhook"
            title={t('settings.alertsWebhook')}
            onClose={closePanel}
            tabs={[
              { id: 'webhook', label: t('settings.alertsWebhook'), icon: Webhook, content: <NotificationsPanel onDirty={setUnsaved} /> },
            ]}
          />
        )
      }
    >
      <Loaded query={list} rows={10}>
        {() => (
          <>
            {off.length > 0 && (
              <div className="al-notice">
                <Notice tone={nothing ? 'warn' : 'info'} action={setUp(off[0]!, t('console.alerts.setUpNamed', { channel: off[0]!.name }), 'notice')}>
                  {nothing
                    ? t('console.alerts.nothingSent', { count: off.length, channels: names(off.map((c) => c.name)) })
                    : t('console.alerts.someOff', { count: off.length, channels: names(off.map((c) => c.name)) })}
                </Notice>
              </div>
            )}
            {nobody.map((c) => (
              <div key={c.id} className="al-notice">
                <Notice
                  action={
                    <Link className="c-link" to={c.to}>
                      {t('settings.alertsNobodyOpen', { app: c.name })}
                    </Link>
                  }
                >
                  <p className="st-strong">{t('settings.alertsNobodyTitle', { app: c.name })}</p>
                  <p>{t('settings.alertsNobody', { app: c.name })}</p>
                </Notice>
              </div>
            ))}
            {rows.length === 0 ? (
              <EmptyState icon={BellRing} title={t('console.alerts.none')}>
                {t('settings.alertsNone')}
              </EmptyState>
            ) : shown.length === 0 ? (
              <EmptyState
                icon={SearchX}
                title={t('console.lists.noMatch')}
                action={
                  <Button kind="quiet" onClick={clearAll}>
                    {t('console.lists.clearFilters')}
                  </Button>
                }
              >
                {t('console.lists.noMatchBody')}
              </EmptyState>
            ) : (
              <>
                <AlertsPanel rows={shown} channels={channels} />
                {channels.length < 5 && <p className="st-note st-gap">{t('settings.alertsMoreChannels')}</p>}
              </>
            )}
          </>
        )}
      </Loaded>
      <Dialog
        open={leaving}
        onClose={() => openPanel('webhook')}
        title={t('console.leave.title')}
        actions={
          <>
            <Button kind="quiet" onClick={() => openPanel('webhook')}>
              {t('console.files.keepEditing')}
            </Button>
            <Button kind="danger" onClick={() => setUnsaved(false)}>
              {t('console.leave.action')}
            </Button>
          </>
        }
      >
        {t('console.leave.body')}
      </Dialog>
    </Page>
  );
}
