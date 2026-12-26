// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * A console page that has an address but is not built yet. Nothing links to one. Each goes
 * when its own page lands; the last one takes this file with it.
 */
import { useTranslation } from 'react-i18next';
import { Hourglass } from 'lucide-react';
import { Page } from '../components/Page';
import { EmptyState } from './EmptyState';

export function Soon({ page }: { page: 'topology' | 'devices' | 'apps' | 'activity' }) {
  const { t } = useTranslation();
  const titles = {
    topology: t('console.pages.topology'),
    devices: t('console.pages.devices'),
    apps: t('console.pages.apps'),
    activity: t('console.pages.activity'),
  };
  return (
    <Page>
      <div className="page-head">
        <h1 className="page-title">{titles[page]}</h1>
      </div>
      <div className="glass panel">
        <EmptyState icon={Hourglass} title={t('console.soon.title')}>
          {t('console.soon.body')}
        </EmptyState>
      </div>
    </Page>
  );
}
