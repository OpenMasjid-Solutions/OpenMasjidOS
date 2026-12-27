// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { formatPhone } from '../../lib/phone';
import { trpc } from '../../lib/trpc';
import type { RouterOutputs } from '../../lib/types';
import type { Status } from '../../console/types';

export interface AlertChannel {
  id: keyof RouterOutputs['alerts']['list'][number]['channels'];
  name: string;
  /** True only when an alert would really go out this way. Undefined until we know. */
  on: boolean | undefined;
  tone: Status;
  /** On, off, or what is in the way, in a word or two. */
  state: string;
  detail: string;
  /** Where it is set up. */
  to: string;
  /** Discord and Signal: the one person alerts go to there, or null when nobody is chosen. */
  person?: string | null;
}

/** How the link to Discord or to Signal is doing, as a dot. */
export const chatTone = (state: string): Status =>
  ({ off: 'idle', connecting: 'unknown', connected: 'ok' } as Record<string, Status>)[state] ?? 'attention';

/** The ways an alert can reach the admin, and whether each one works right now. Discord and
 *  Signal are among them once they are in use: a switch for a chat app nobody has set up would
 *  promise an alert that goes nowhere. */
export function useAlertChannels(asking = { refetchInterval: 60_000, enabled: true }): AlertChannel[] {
  const { t } = useTranslation();
  const email = trpc.email.status.useQuery(undefined, asking);
  const me = trpc.auth.me.useQuery();
  const settings = trpc.settings.get.useQuery();
  const whatsapp = trpc.whatsapp.status.useQuery(undefined, asking);
  const chat = trpc.commands.get.useQuery(undefined, asking).data;
  const rows = trpc.alerts.list.useQuery(undefined, asking).data;
  const turnedOn = (id: 'discord' | 'signal') => chat?.channels.find((c) => c.channel === id)?.enabled ?? false;
  const discord = trpc.discord.get.useQuery(undefined, { ...asking, enabled: asking.enabled && turnedOn('discord') });
  const signal = trpc.signal.get.useQuery(undefined, { ...asking, enabled: asking.enabled && turnedOn('signal') });

  const said = (q: { error: unknown }, on: boolean | undefined): { tone: Status; state: string } =>
    on === undefined
      ? { tone: 'unknown', state: q.error ? t('console.alerts.unknown') : t('settings.statusChecking') }
      : on
        ? { tone: 'ok', state: t('console.settings.on') }
        : { tone: 'idle', state: t('console.settings.off') };

  const hook = settings.data?.notifications;
  const services = {
    slack: t('settings.notificationsSlack'),
    discord: t('settings.notificationsDiscord'),
    generic: t('settings.notificationsGeneric'),
  };
  const address = me.data?.email;
  const emailOn = email.data && me.data ? email.data.configured && !!address : undefined;
  const hookOn = hook && hook.enabled && hook.url !== '';
  const wa = whatsapp.data;
  const phone = me.data?.phone;
  const waOn = wa && me.data ? wa.state === 'ready' && !!phone : undefined;

  const chatApp = (id: 'discord' | 'signal', name: string, q: typeof discord | typeof signal): AlertChannel[] => {
    const enabled = turnedOn(id);
    if (!enabled && !rows?.some((r) => r.channels[id])) return [];
    const link = enabled ? q.data?.status : undefined;
    const chosen = chat?.people.find((p) => p.id === q.data?.alertPersonId && p[`${id}Id`]);
    const on = !enabled ? false : !link || link.state === 'connecting' ? undefined : link.state === 'connected' && !!chosen;
    return [
      {
        id,
        name,
        on,
        ...said(q, on),
        // Switched on and still going nowhere is not the same as switched off.
        ...(enabled && on === false && { tone: 'attention' as const, state: t('console.alerts.notWorking') }),
        detail: !link ? '' : link.state !== 'connected' ? link.detail : chosen ? t('console.alerts.sentTo', { to: chosen.label }) : t('settings.alertsNobodyTitle', { app: name }),
        to: `/settings/messaging/${id}`,
        person: enabled && q.data ? (chosen?.id ?? null) : undefined,
      },
    ];
  };

  return [
    {
      id: 'email',
      name: t('settings.alertsEmail'),
      on: emailOn,
      ...said(email, emailOn),
      detail: !email.data
        ? ''
        : !email.data.configured
          ? t('console.settings.notSetUp')
          : address
            ? t('console.alerts.sentTo', { to: address })
            : t('console.alerts.noAddress'),
      to: email.data?.configured && !address ? '/settings/account' : '/settings/email',
    },
    {
      id: 'webhook',
      name: t('settings.alertsWebhook'),
      on: hookOn,
      ...said(settings, hookOn),
      detail: hookOn ? services[hook.type] : '',
      to: '/alerts?panel=webhook',
    },
    {
      id: 'whatsapp',
      name: t('settings.alertsWhatsapp'),
      on: waOn,
      ...said(whatsapp, waOn),
      // Set up and then broken is not the same as never set up.
      ...(wa?.configured && wa.state !== 'ready' && { tone: 'attention' as const, state: t('console.alerts.notWorking') }),
      detail: !wa
        ? ''
        : !wa.configured
          ? t('console.alerts.needsOpenwa')
          : wa.state !== 'ready'
            ? t('console.alerts.needsLinking')
            : phone
              ? t('console.alerts.sentTo', { to: formatPhone(phone) })
              : t('console.alerts.noPhone'),
      to: wa?.state === 'ready' && !phone ? '/settings/account' : '/settings/messaging/whatsapp',
    },
    ...chatApp('discord', t('messaging.tab.discord'), discord),
    ...chatApp('signal', t('messaging.tab.signal'), signal),
  ];
}
