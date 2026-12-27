// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Everything somebody should see to, worst first. Each row goes to the place where that is done, if there is one here. */
import { memo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronRight, CircleCheck } from 'lucide-react';
import { format } from '../../components/Clock';
import { Button } from '../../console/Button';
import { Card } from '../../console/Card';
import type { Range } from '../../console/charts/math';
import { StatusDot } from '../../console/StatusDot';
import { reach, worstOf } from '../../lib/attention';
import { deviceRows, needsALook, shortName } from '../../lib/device-rows';
import { errorText } from '../../lib/errors';
import { usePrefs } from '../../lib/prefs';
import { trpc } from '../../lib/trpc';
import type { InstalledApp } from '../../lib/types';
import { TurnOn } from '../../topology/panels';
import type { useTopology } from '../../topology/useTopology';
import { useDeviceWords } from '../../topology/words';
import { useAlertChannels } from '../settings/channels';
import { useRoom } from './parts';

const SLOW = { refetchInterval: 300_000 };

interface Need {
  key: string;
  tone: 'offline' | 'attention';
  /** Null when there is nowhere here to put it right. */
  to: string | null;
  title: string;
  body?: string | null | (string | false)[];
  /** Done right here, beside the way to the place. */
  action?: ReactNode;
  device?: boolean;
  /** Its answer comes after the others. */
  late?: boolean;
}

interface AttentionProps {
  /** Undefined while it is on its way, null when nobody could tell. */
  diskPercent: number | null | undefined;
  apps: InstalledApp[] | undefined;
  topology: ReturnType<typeof useTopology>['data'];
  /** Whether the apps or the devices couldn't be asked about. */
  failed: boolean;
  /** What the chart shows. The internet is asked about with the chart's own question, so there is only one. */
  range: Range;
  /** The rest of the page has its answers. Asking WhatsApp's gateway can take 15 seconds, and questions asked together wait for each other. */
  ready: boolean;
}

export const Attention = memo(function Attention({ diskPercent, apps, topology, failed, range, ready }: AttentionProps) {
  const { t, i18n } = useTranslation();
  const { clock24h, timezone } = usePrefs();
  const words = useDeviceWords();
  const utils = trpc.useUtils();
  // The restore's own window went when the server restarted, so the apps that need a look are
  // named here until somebody says they have looked.
  const restore = trpc.backups.restoreReport.useQuery();
  const dismiss = trpc.backups.dismissRestoreReport.useMutation({ onSuccess: () => utils.backups.restoreReport.invalidate() });
  // Messages that are silently not going out can't wait for somebody to open Settings.
  const whatsapp = trpc.whatsapp.held.useQuery(undefined, SLOW);
  const internet = trpc.stats.internet.useQuery({ range }, { placeholderData: (was) => was });
  const backups = trpc.backups.status.useQuery(undefined, SLOW);
  const tunnel = trpc.cloudflare.status.useQuery();
  const alerts = trpc.alerts.list.useQuery(undefined, { ...SLOW, enabled: ready });
  const channels = useAlertChannels({ ...SLOW, enabled: ready });
  const { apps: asked = [], devices = [], links = [] } = topology ?? {};
  const kiosks = devices.some((d) => d.kind === 'kiosk');
  const stripe = trpc.stripe.status.useQuery(undefined, { ...SLOW, enabled: kiosks });

  const needs: Need[] = [];
  const say = (key: string, tone: Need['tone'], to: Need['to'], title: string, body?: Need['body'], more?: Pick<Need, 'action' | 'device' | 'late'>) =>
    needs.push({ key, tone, to, title, body, ...more });

  const left = restore.data;
  if (left)
    say(
      'restore',
      'offline',
      '/apps',
      t('dashboard.restoreReportTitle'),
      [
        left.appsWithoutData.length > 0 && t('dashboard.restoreReportNoData', { apps: left.appsWithoutData.join(', ') }),
        left.appsNotStarted.length > 0 && t('dashboard.restoreReportNotStarted', { apps: left.appsNotStarted.join(', ') }),
        left.appsNotPaused.length > 0 && t('dashboard.restoreReportNotPaused', { apps: left.appsNotPaused.join(', ') }),
        dismiss.isError && errorText(dismiss.error, t('errors.generic')),
      ],
      {
        action: (
          <Button size="sm" busy={dismiss.isPending} onClick={() => dismiss.mutate()}>
            {t('dashboard.restoreReportDismiss')}
          </Button>
        ),
      },
    );
  if (diskPercent != null && diskPercent >= 80)
    say('disk', 'offline', '/apps', t('dashboard.diskWarnTitle', { percent: diskPercent }), t('dashboard.diskWarnBody'));
  // Never measured is not "down": some networks block the check.
  if (internet.data?.now?.up === 0) say('internet', 'offline', null, t('console.attention.internetDown'), t('console.attention.internetDownBody'));
  if (whatsapp.data?.health.down)
    say(
      'whatsapp',
      'offline',
      '/settings/whatsapp',
      t('dashboard.whatsappDownTitle'),
      whatsapp.data.total > 0 ? t('dashboard.whatsappDownBodyHeld', { count: whatsapp.data.total }) : t('dashboard.whatsappDownBody'),
    );
  const { nothing, lost } = reach(alerts.data ?? [], channels);
  if (lost.length > 0) {
    const email = channels.find((c) => c.id === 'email')!;
    const ways = channels.filter((c) => lost.some((a) => a.channels[c.id])).map((c) => c.name);
    say(
      'alerts',
      'offline',
      email.on === false && lost.some((a) => a.channels.email) ? email.to : '/alerts',
      nothing ? t('console.attention.noAlerts') : t('console.attention.lostAlerts', { count: lost.length }),
      nothing
        ? t('console.attention.noAlertsBody')
        : t('console.attention.lostAlertsBody', { channels: new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(ways) }),
      { late: true },
    );
  }
  const copy = backups.data;
  // Said even when backups were turned off since: the newest copy is still an old one.
  if (copy?.configured && copy.lastResult === 'error')
    say(
      'backup',
      'offline',
      '/settings/advanced',
      t('console.attention.backupFailed'),
      [
        !!copy.lastRunAt && t('console.dashboard.backupsFailed', format(new Date(copy.lastRunAt), clock24h, timezone)),
        copy.lastBackupName ? t('console.dashboard.backupsOlder') : t('console.dashboard.backupsNoCopy'),
        !copy.enabled && t('console.dashboard.backupsOff'),
      ],
    );
  else if (copy && !copy.configured) say('backup', 'attention', '/settings/advanced', t('console.attention.backupNone'), t('console.dashboard.backupsNone'));
  else if (copy && !copy.enabled) say('backup', 'attention', '/settings/advanced', t('console.attention.backupOff'), t('console.dashboard.backupsOff'));
  else if (copy?.lastResult === 'never') say('backup', 'attention', '/settings/advanced', t('console.dashboard.backupsNever'), t('console.dashboard.backupsFirst'));
  if (tunnel.data?.enabled && tunnel.data.hasToken && !tunnel.data.running)
    say('remote', 'offline', '/settings/remote', t('console.attention.remote'), t('console.attention.remoteBody'));
  if (stripe.data?.some((a) => !a.online)) say('stripe', 'offline', '/settings/payments', t('console.attention.stripe'), t('console.attention.stripeBody'), { late: true });

  for (const app of apps ?? [])
    if (app.review)
      say(`review:${app.id}`, 'attention', `/apps/${encodeURIComponent(app.id)}`, t('console.attention.held', { app: shortName(app) }), t('console.attention.heldBody'));
  // What such an app has is not known, so none of it is in the rows under these.
  for (const app of asked) {
    if (app.status === 'ok') continue;
    const mine = apps?.find((a) => a.id === app.id);
    if (mine?.review) continue;
    const to = `/apps/${encodeURIComponent(app.id)}`;
    const name = { app: shortName(app) };
    if (app.status === 'stopped') say(`app:${app.id}`, 'attention', to, t('console.map.appOff', name), undefined, { action: mine && <TurnOn app={mine} /> });
    else say(`app:${app.id}`, 'attention', to, t(app.status === 'too-old' ? 'console.map.appOld' : 'console.map.appQuiet', name));
  }
  for (const { device, about } of deviceRows(devices, links)) {
    if (!needsALook(about)) continue;
    const [name, status] = [words.name(device), words.status(about)];
    say(
      device.key,
      about.state === 'offline' ? 'offline' : 'attention',
      `/topology?panel=${encodeURIComponent(device.key)}`,
      about === device
        ? t('console.dashboard.deviceSays', { name, status })
        : t('console.dashboard.partSays', { name, part: words.name(about), status }),
      words.help(about),
      { device: true },
    );
  }

  const { shown, more } = worstOf(needs);
  const others = [restore, internet, whatsapp, backups, tunnel];
  const unsure = failed || diskPercent === null || [...others, alerts, stripe].some((q) => q.isError) || channels.some((c) => c.on === undefined);
  const waiting = diskPercent === undefined || others.some((q) => q.isPending) || (!failed && (!apps || !topology));
  const asking = waiting || alerts.isPending || (kiosks && stripe.isPending);
  const room = useRoom('needs', asking, 104); // two rows: a new masjid has no alerts and no backup

  return (
    <Card title={t('console.attention.title')}>
      <div ref={room.ref} className="dash__room" style={room.style}>
        {shown.length > 0 && !waiting ? (
          <ul className="dash__needs">
            {shown.map((n) => {
              const says = (
                <>
                  <StatusDot status={n.tone} label={words.state(n.tone)} />
                  <span>
                    <strong>{n.title}</strong>
                    {[n.body].flat().map((said) => said && <span key={said}>{said}</span>)}
                  </span>
                </>
              );
              return (
                <li key={n.key}>
                  {n.to ? (
                    <Link className="dash__need" to={n.to} state={n.key === 'backup' ? { find: t('settings.offsiteBackups') } : undefined}>
                      {says}
                      <ChevronRight className="c-icon flip-rtl" aria-hidden />
                    </Link>
                  ) : (
                    <div className="dash__need">{says}</div>
                  )}
                  {n.action}
                </li>
              );
            })}
            {more > 0 && (
              <li>
                <Link className="c-link" to="/devices">
                  {t('console.attention.more', { count: more })}
                </Link>
              </li>
            )}
          </ul>
        ) : asking ? (
          room.skeleton
        ) : (
          <p className="dash__calm">
            {!unsure && <CircleCheck className="c-icon" aria-hidden />}
            {unsure ? t('console.attention.clearSoFar') : t('console.attention.clear')}
          </p>
        )}
      </div>
    </Card>
  );
});
