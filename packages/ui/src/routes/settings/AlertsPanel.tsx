// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { Toggle } from '../../components/Toggle';
import { useToast } from '../../components/ToastProvider';
import { errorText } from '../../lib/errors';
import type { RouterOutputs } from '../../lib/types';

type AlertChannel = keyof RouterOutputs['alerts']['list'][number]['channels'];

/** Granular alert matrix (UniFi-style): OS built-ins + each app's declared alerts, each
 *  routable to any of the masjid's channels. Email and the webhook are on by default,
 *  the chat apps are off; every one off = muted. */
export function AlertsPanel() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const utils = trpc.useUtils();
  const list = trpc.alerts.list.useQuery();
  const chat = trpc.commands.get.useQuery();
  const setChannel = trpc.alerts.setChannel.useMutation({
    onSuccess: () => utils.alerts.list.invalidate(),
    onError: (e) => toast(errorText(e, t('errors.generic')), 'error'),
  });

  const rows = list.data ?? [];
  // Group by source for a tidy list.
  const groups = new Map<string, { label: string; items: typeof rows }>();
  for (const r of rows) {
    const g = groups.get(r.source) ?? { label: r.sourceLabel, items: [] as typeof rows };
    g.items.push(r);
    groups.set(r.source, g);
  }

  // Discord and Signal get a column once they are in use: a switch for a chat app nobody
  // has set up would promise an alert that goes nowhere.
  const inUse = (c: 'discord' | 'signal') =>
    chat.data?.channels.some((x) => x.channel === c && x.enabled) || rows.some((r) => r.channels[c]);
  const nobody = (['discord', 'signal'] as const).filter((c) =>
    chat.data?.channels.some((x) => x.channel === c && x.enabled && !x.hasAlertPerson),
  );
  const columns: { id: AlertChannel; label: string; chat: boolean }[] = [
    { id: 'email', label: t('settings.alertsEmail'), chat: false },
    { id: 'webhook', label: t('settings.alertsWebhook'), chat: false },
    { id: 'whatsapp', label: t('settings.alertsWhatsapp'), chat: true },
    ...(inUse('discord') ? [{ id: 'discord' as const, label: t('messaging.tab.discord'), chat: true }] : []),
    ...(inUse('signal') ? [{ id: 'signal' as const, label: t('messaging.tab.signal'), chat: true }] : []),
  ];

  return (
    <section className="glass-raised panel">
      <h2 className="panel-title">{t('settings.alerts')}</h2>
      <p className="setting-row__hint" style={{ marginBlockEnd: '0.5rem' }}>
        {t('settings.alertsHint')}
        {columns.length < 5 && ` ${t('settings.alertsMoreChannels')}`}
      </p>
      {nobody.map((c) => {
        const app = c === 'discord' ? t('messaging.tab.discord') : t('messaging.tab.signal');
        return (
          <div key={c} className="glass-inset panel" style={{ marginBlock: '0.6rem', borderInlineStart: '3px solid var(--color-accent)' }}>
            <div className="setting-row__title">{t('settings.alertsNobodyTitle', { app })}</div>
            <div className="setting-row__hint" style={{ marginBlockEnd: '0.6rem' }}>{t('settings.alertsNobody', { app })}</div>
            <Link className="btn btn--sm" to={`/settings/messaging/${c}`}>{t('settings.alertsNobodyOpen', { app })}</Link>
          </div>
        );
      })}
      {rows.length === 0 && <p className="setting-row__hint">{t('settings.alertsNone')}</p>}
      <div className="matrix">
        {[...groups.entries()].map(([source, g]) => (
          <div key={source}>
            <div className="matrix__head">
              <div className="matrix__text">{g.label}</div>
              {columns.map((c) => (
                <div key={c.id} className="matrix__cell">{c.label}</div>
              ))}
            </div>
            {g.items.map((r) => (
              <div className="matrix__row" key={`${r.source}:${r.id}`}>
                <div className="matrix__text">
                  <div className="setting-row__title">{r.label}</div>
                  {r.description && <div className="setting-row__hint">{r.description}</div>}
                </div>
                {columns.map((c) => (
                  <div key={c.id} className="matrix__cell" data-label={c.label}>
                    {/* The chat apps are only for the platform's own alerts. An app that
                        messages people is reaching a parent or a donor, not the admin, so
                        who it messages and what it says belongs in that app's settings. */}
                    {c.chat && !r.chatAvailable ? (
                      <span className="hint">
                        {r.source === 'os' ? t('settings.alertsNotByChat') : t('settings.alertsWhatsappInApp')}
                      </span>
                    ) : (
                      <Toggle
                        checked={r.channels[c.id]}
                        onChange={(v) => setChannel.mutate({ source: r.source, id: r.id, channel: c.id, enabled: v })}
                        label={`${r.label} — ${c.label}`}
                      />
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
