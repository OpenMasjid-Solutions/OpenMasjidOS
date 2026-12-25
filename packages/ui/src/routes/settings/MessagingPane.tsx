// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Settings → Messaging: the chat apps the platform can talk over, who may send it
 * commands, and the assistant that understands plain English. One address per tab, so an
 * alert or another page can link to exactly the one it means.
 */
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { WhatsAppPanel } from './WhatsAppPanel';
import { DiscordPanel } from './DiscordPanel';
import { SignalPanel } from './SignalPanel';
import { PeoplePanel } from './PeoplePanel';
import { AssistantPanel } from './AssistantPanel';

const TABS = ['whatsapp', 'discord', 'signal', 'people', 'assistant'] as const;
type TabId = (typeof TABS)[number];

export function MessagingPane() {
  const { t } = useTranslation();
  const { tab: param } = useParams();
  // An unknown tab falls back, as an unknown section does.
  const tab: TabId = TABS.find((x) => x === param) ?? 'whatsapp';
  const show = (id: TabId) => tab === id;
  const labels: Record<TabId, string> = {
    whatsapp: t('messaging.tab.whatsapp'),
    discord: t('messaging.tab.discord'),
    signal: t('messaging.tab.signal'),
    people: t('messaging.tab.people'),
    assistant: t('messaging.tab.assistant'),
  };
  return (
    <>
      <nav className="segmented glass-inset messaging-tabs" aria-label={t('settings.nav.messaging')}>
        {TABS.map((id) => (
          <Link key={id} to={`/settings/messaging/${id}`} className={tab === id ? 'is-active' : undefined} aria-current={tab === id ? 'page' : undefined}>
            {labels[id]}
          </Link>
        ))}
      </nav>
      {show('whatsapp') && <WhatsAppPanel />}
      {show('discord') && <DiscordPanel />}
      {show('signal') && <SignalPanel />}
      {show('people') && <PeoplePanel />}
      {show('assistant') && <AssistantPanel />}
    </>
  );
}
