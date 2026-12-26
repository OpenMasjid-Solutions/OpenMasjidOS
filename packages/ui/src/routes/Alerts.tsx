// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { Page } from '../components/Page';
import { AlertsPanel } from './settings/AlertsPanel';
import { NotificationsPanel } from './settings/NotificationsPanel';

/**
 * Not an empty page: /settings/alerts redirects here, so today's two alert panels have to
 * be here or a masjid could no longer choose where its alerts go.
 */
export function Alerts() {
  const { t } = useTranslation();
  return (
    <Page>
      <div className="page-head">
        <h1 className="page-title">{t('console.pages.alerts')}</h1>
      </div>
      <NotificationsPanel />
      <AlertsPanel />
    </Page>
  );
}
