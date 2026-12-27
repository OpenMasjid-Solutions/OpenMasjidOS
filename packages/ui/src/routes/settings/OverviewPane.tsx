// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BellRing, CreditCard, Globe, Server } from 'lucide-react';
import { trpc } from '../../lib/trpc';
import { sharesOnline } from '../../lib/app-url';
import { formatUptime } from '../../lib/format';
import { Card } from '../../console/Card';
import { StatusDot } from '../../console/StatusDot';
import { Tag } from '../../console/Tag';
import type { Status } from '../../console/types';
import { StripeAccounts } from './StripePanel';
import { CardTitle, Loaded } from './shared';
import { useAlertChannels } from './channels';

/** Everything set up here, at a glance. Only what the server can say today. */
export function OverviewPane() {
  const { t } = useTranslation();
  const channels = useAlertChannels();
  const tunnel = trpc.cloudflare.status.useQuery();
  const routes = trpc.cloudflare.routes.useQuery();
  const accounts = trpc.stripe.list.useQuery();
  const info = trpc.system.info.useQuery();
  const channel = trpc.system.channel.useQuery();
  const stats = trpc.stats.get.useQuery(undefined, { refetchInterval: 60_000 });
  const backups = trpc.backups.status.useQuery();
  // Asked every minute, so it is what notices a server that has stopped answering.
  const away = !!stats.error;

  const manage = (to: string) => (
    <p className="st-card__foot">
      <Link className="c-link" to={to}>
        {t('console.settings.manage')}
      </Link>
    </p>
  );

  return (
    <>
      <Card title={<CardTitle icon={BellRing}>{t('console.alerts.where')}</CardTitle>}>
        <Facts
          heads={[t('console.settings.name'), t('console.settings.status'), t('console.settings.details')]}
          rows={channels.map((c) => ({ id: c.id, status: c.tone, state: c.state, cells: [c.name, c.state, c.detail || '-'] }))}
        />
        <p className="st-card__foot">
          <span className="st-pair">
            <Link className="c-link" to="/settings/email">
              {t('console.alerts.setUpEmail')}
            </Link>
            <Link className="c-link" to="/alerts">
              {t('console.settings.chooseAlerts')}
            </Link>
          </span>
        </p>
      </Card>

      <Card title={<CardTitle icon={Globe}>{t('settings.nav.remote')}</CardTitle>}>
        <Loaded query={tunnel} rows={2}>
          {(cf) => {
            const tone: Status = cf.running ? 'ok' : cf.enabled ? 'attention' : 'idle';
            const state = cf.running
              ? t('console.settings.connected')
              : !cf.hasToken
                ? t('console.settings.notSetUp')
                : cf.enabled
                  ? t('console.settings.notConnecting')
                  : t('console.settings.off');
            const apps = routes.data?.apps;
            return (
              <Facts
                heads={[t('console.settings.name'), t('console.settings.status'), t('settings.address'), t('console.settings.appsShared')]}
                wide={[2]}
                rows={[
                  {
                    id: 'tunnel',
                    status: tone,
                    state,
                    cells: [
                      t('console.settings.tunnel'),
                      state,
                      cf.domain || '-',
                      apps ? t('console.settings.xOfY', { x: sharesOnline(cf) ? apps.filter((a) => a.exposed).length : 0, y: apps.length }) : '-',
                    ],
                  },
                ]}
              />
            );
          }}
        </Loaded>
        {manage('/settings/remote')}
      </Card>

      <Card title={<CardTitle icon={CreditCard}>{t('settings.nav.payments')}</CardTitle>}>
        <Loaded query={accounts} rows={2}>
          {(list) => (list.length === 0 ? <p className="st-note">{t('settings.stripeNone')}</p> : <StripeAccounts list={list} />)}
        </Loaded>
        {manage('/settings/payments')}
      </Card>

      <Card title={<CardTitle icon={Server}>{t('console.settings.thisServer')}</CardTitle>}>
        <Loaded query={info} rows={2}>
          {(sys) => {
            const b = backups.data;
            return (
              <Facts
                heads={[
                  t('console.settings.name'),
                  t('settings.version'),
                  t('console.settings.channel'),
                  t('console.settings.uptime'),
                  t('settings.offsiteBackups'),
                ]}
                wide={[2, 3]}
                rows={[
                  {
                    id: 'server',
                    status: away ? 'unknown' : 'ok',
                    state: away ? t('console.settings.unknown') : t('settings.statusOnline'),
                    cells: [
                      'OpenMasjidOS',
                      sys.version,
                      channel.data ? <Tag>{channel.data.label}</Tag> : '-',
                      stats.data && !away ? formatUptime(stats.data.uptimeSec) : '-',
                      !b ? (
                        '-'
                      ) : !b.configured ? (
                        <span className="st-warn">{t('console.settings.notSetUp')}</span>
                      ) : b.lastResult === 'error' ? (
                        <span className="st-bad">{t('console.settings.lastFailed')}</span>
                      ) : (
                        <>{b.enabled ? t('console.settings.on') : t('console.settings.off')}</>
                      ),
                    ],
                  },
                ]}
              />
            );
          }}
        </Loaded>
        {manage('/settings/advanced')}
      </Card>
    </>
  );
}

interface FactRow {
  id: string;
  /** The dot before the name, and its words for a screen reader. */
  status: Status;
  state: string;
  cells: ReactNode[];
}

/** `wide`: the columns a phone leaves out. */
function Facts({ heads, rows, wide = [] }: { heads: string[]; rows: FactRow[]; wide?: number[] }) {
  return (
    <div className="st-table">
      <table className="c-table">
        <thead>
          <tr>
            {heads.map((h, i) => (
              <th key={h} className={wide.includes(i) ? 'c-table__wide' : undefined}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id}>
              {r.cells.map((cell, i) => (
                <td key={heads[i]} className={wide.includes(i) ? 'c-table__wide' : undefined}>
                  {i === 0 ? (
                    <span className="c-cell">
                      <StatusDot status={r.status} label={r.state} />
                      <bdi>{cell}</bdi>
                    </span>
                  ) : (
                    <bdi>{cell}</bdi>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
