// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { BellRing, FolderOpen, Gauge, LayoutGrid, MonitorSmartphone, Network, ScrollText, Settings, Store } from 'lucide-react';

/** The dashboard's own pages, in rail order. `more`: no room on a phone's bar, so in the menu above it. */
export function usePages() {
  const { t } = useTranslation();
  return [
    { to: '/', label: t('nav.dashboard'), icon: Gauge },
    { to: '/topology', label: t('console.pages.topology'), icon: Network },
    { to: '/devices', label: t('console.pages.devices'), icon: MonitorSmartphone },
    { to: '/apps', label: t('console.pages.apps'), icon: LayoutGrid },
    { to: '/store', label: t('nav.store'), icon: Store, more: true },
    { to: '/files', label: t('nav.files'), icon: FolderOpen, more: true },
    { to: '/settings', label: t('nav.settings'), icon: Settings },
    { to: '/activity', label: t('console.pages.activity'), icon: ScrollText, more: true },
    { to: '/alerts', label: t('console.pages.alerts'), icon: BellRing, more: true },
  ];
}
