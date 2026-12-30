// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { BellRing, FolderOpen, Gauge, LayoutGrid, MonitorSmartphone, Network, ScrollText, Settings, Store } from 'lucide-react';

/** The dashboard's own pages, in rail order. `more`: no room on a phone's bar, so in the menu above it. `about`: under the page's name. */
export function usePages() {
  const { t } = useTranslation();
  return [
    { to: '/', label: t('nav.dashboard'), about: t('console.about.dashboard'), icon: Gauge },
    { to: '/topology', label: t('console.pages.topology'), about: t('console.about.topology'), icon: Network },
    { to: '/devices', label: t('console.pages.devices'), about: t('console.about.devices'), icon: MonitorSmartphone },
    { to: '/apps', label: t('console.pages.apps'), about: t('console.about.apps'), icon: LayoutGrid },
    { to: '/store', label: t('nav.store'), about: t('console.about.store'), icon: Store, more: true },
    { to: '/files', label: t('nav.files'), about: t('console.about.files'), icon: FolderOpen, more: true },
    { to: '/settings', label: t('nav.settings'), about: t('console.about.settings'), icon: Settings },
    { to: '/activity', label: t('console.pages.activity'), about: t('console.about.activity'), icon: ScrollText, more: true },
    { to: '/alerts', label: t('console.pages.alerts'), about: t('console.about.alerts'), icon: BellRing, more: true },
  ];
}
