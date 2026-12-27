// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { formatPhone } from '../../lib/phone';
import { trpc } from '../../lib/trpc';
import type { Status } from '../../console/types';

export interface AlertChannel {
  id: 'email' | 'webhook' | 'whatsapp';
  name: string;
  /** True only when an alert would really go out this way. Undefined until we know. */
  on: boolean | undefined;
  tone: Status;
  /** On, off, or what is in the way, in a word or two. */
  state: string;
  detail: string;
  /** Where it is set up. */
  to: string;
}

/** The three ways an alert can reach the admin, and whether each one works right now. */
export function useAlertChannels(asking = { refetchInterval: 60_000, enabled: true }): AlertChannel[] {
  const { t } = useTranslation();
  const email = trpc.email.status.useQuery(undefined, asking);
  const me = trpc.auth.me.useQuery();
  const settings = trpc.settings.get.useQuery();
  const whatsapp = trpc.whatsapp.status.useQuery(undefined, asking);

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
      to: wa?.state === 'ready' && !phone ? '/settings/account' : '/settings/whatsapp',
    },
  ];
}
