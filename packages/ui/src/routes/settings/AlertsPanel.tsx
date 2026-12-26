// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import type { RouterOutputs } from '../../lib/types';
import { Toggle } from '../../console/Toggle';
import type { AlertChannel } from './channels';

export type AlertRow = RouterOutputs['alerts']['list'][number];

/** Which alert goes where: the platform's own and each app's, a switch for each way out. */
export function AlertsPanel({ rows }: { rows: AlertRow[] }) {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  const setChannel = trpc.alerts.setChannel.useMutation();

  // By where they come from, in the order the server gives them.
  const groups = new Map<string, AlertRow[]>();
  for (const r of rows) groups.set(r.source, [...(groups.get(r.source) ?? []), r]);

  const cell = (r: AlertRow, channel: AlertChannel['id'], name: string) => (
    <Toggle
      checked={r.channels[channel]}
      onChange={async (enabled) => {
        await setChannel.mutateAsync({ source: r.source, id: r.id, channel, enabled });
        await utils.alerts.list.invalidate();
      }}
      label={t('console.alerts.switchNamed', { alert: r.label, channel: name })}
    />
  );

  return (
    <div className="c-list al-list">
      <table className="c-table">
        <thead>
          <tr>
            <th scope="col">{t('console.alerts.alert')}</th>
            <th scope="col" className="c-table__wide">
              {t('console.alerts.when')}
            </th>
            <th scope="col" className="c-table__center">
              {t('settings.alertsEmail')}
            </th>
            <th scope="col" className="c-table__center">
              {t('settings.alertsWebhook')}
            </th>
            <th scope="col" className="c-table__center">
              {t('settings.alertsWhatsapp')}
            </th>
          </tr>
        </thead>
        {[...groups].map(([source, items]) => (
          <tbody key={source}>
            <tr>
              <th className="al-group" scope="rowgroup" colSpan={5}>
                <bdi>{items[0]!.sourceLabel}</bdi>
              </th>
            </tr>
            {items.map((r) => (
              <tr key={r.id}>
                <td className="al-alert">
                  <span>
                    <bdi>{r.label}</bdi>
                  </span>
                </td>
                <td className="c-table__wide al-when">
                  <bdi>{r.description ?? '-'}</bdi>
                </td>
                <td className="c-table__center">{cell(r, 'email', t('settings.alertsEmail'))}</td>
                <td className="c-table__center">{cell(r, 'webhook', t('settings.alertsWebhook'))}</td>
                {/* Whether WhatsApp may carry it is the server's to say. An app that messages
                    people over WhatsApp is reaching a parent or a donor, not the admin's phone,
                    so who it messages belongs in that app's own settings. */}
                <td className="c-table__center">
                  {r.whatsappAvailable ? (
                    cell(r, 'whatsapp', t('settings.alertsWhatsapp'))
                  ) : (
                    <span className="st-note">
                      {r.source === 'os' ? t('console.alerts.notByWhatsapp') : t('settings.alertsWhatsappInApp')}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
