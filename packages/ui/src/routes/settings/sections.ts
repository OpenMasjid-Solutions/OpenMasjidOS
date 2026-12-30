// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** The list of Settings sections, for the page itself and for the search in the top bar. */
import { useTranslation } from 'react-i18next';
import {
  Binoculars,
  Bot,
  CreditCard,
  Globe,
  IdCard,
  KeyRound,
  Mail,
  MessageCircle,
  MessagesSquare,
  Palette,
  ShieldCheck,
  SlidersHorizontal,
  Users,
  type LucideIcon,
} from 'lucide-react';

/**
 * The sections of Settings, in nav order. Each has its own address, so anything in the
 * product can link straight to the setting it means. `group` draws the lines between them.
 */
export const SECTIONS = [
  { id: 'overview', icon: Binoculars, group: 0 },
  { id: 'profile', icon: IdCard, group: 1 },
  { id: 'appearance', icon: Palette, group: 1 },
  { id: 'account', icon: KeyRound, group: 1 },
  { id: 'email', icon: Mail, group: 2 },
  { id: 'messaging', icon: MessagesSquare, group: 2 },
  { id: 'payments', icon: CreditCard, group: 3 },
  { id: 'remote', icon: Globe, group: 3 },
  { id: 'advanced', icon: SlidersHorizontal, group: 4 },
] as const;

export type SectionId = (typeof SECTIONS)[number]['id'];

export interface SettingsSection {
  id: string;
  to: string;
  icon: LucideIcon;
  group: number;
  label: string;
  /** What is inside, in the words on the page: a search for "certificate" opens This server's Advanced
   *  and goes to them, here and from the search in the top bar. */
  inside: string[];
  /** The section this is a tab of. A tab has its own address, so a search goes straight to it. */
  under?: string;
}

/** Written out rather than built as `settings.nav.${id}`: i18n-keys.test.ts can only check a key it can read. */
export function useSettingsSections(): SettingsSection[] {
  const { t } = useTranslation();
  const words: Record<SectionId, { label: string; inside: string[] }> = {
    overview: { label: t('settings.nav.overview'), inside: [] },
    profile: {
      label: t('settings.nav.profile'),
      inside: [
        t('console.profile.name'),
        t('console.profile.address'),
        t('settings.logo'),
        t('console.profile.email'),
        t('console.settings.phone'),
        t('console.profile.website'),
        t('settings.timezone'),
        t('console.profile.currency'),
        t('console.profile.latitude'),
        t('console.profile.longitude'),
      ],
    },
    appearance: {
      label: t('settings.nav.appearance'),
      inside: [
        t('settings.theme'),
        t('settings.style'),
        t('settings.accent'),
        t('settings.dashboardName'),
        t('settings.showClock'),
        t('settings.clockFormat'),
        t('settings.timezone'),
        t('settings.logo'),
      ],
    },
    account: {
      label: t('settings.nav.account'),
      inside: [
        t('settings.accountName'),
        t('settings.accountEmail'),
        t('settings.accountPhone'),
        t('settings.changePassword'),
        t('settings.twoFactor.title'),
        t('settings.twoFactor.appTitle'),
        t('settings.twoFactor.backupTitle'),
        t('settings.twoFactor.emailTitle'),
      ],
    },
    email: {
      label: t('settings.nav.email'),
      inside: [
        t('settings.emailProvider'),
        t('settings.emailFrom'),
        t('settings.emailFromName'),
        t('settings.emailSmtpHost'),
        t('settings.emailResendKey'),
        t('settings.emailTest'),
      ],
    },
    messaging: { label: t('settings.nav.messaging'), inside: [] },
    payments: {
      label: t('settings.nav.payments'),
      inside: [
        t('settings.payments'),
        t('settings.stripePublishable'),
        t('settings.stripeSecret'),
        t('settings.stripeWebhook'),
        t('settings.stripeApps'),
      ],
    },
    remote: {
      label: t('settings.nav.remote'),
      inside: [
        t('console.settings.tunnel'),
        t('settings.cfToken'),
        t('settings.cfDomain'),
        t('settings.cfRemoteAdmin'),
        t('console.settings.shared'),
        t('console.settings.blocked'),
      ],
    },
    advanced: {
      label: t('settings.nav.advanced'),
      inside: [
        t('settings.updates'),
        t('settings.channel'),
        t('settings.address'),
        t('settings.reconnect'),
        t('console.settings.certificate'),
        t('settings.ssh'),
        t('settings.customApps'),
        t('settings.webTerminal'),
        t('settings.rootTerminal'),
        t('settings.oneDashboard'),
        t('console.settings.backups'),
        t('settings.restore'),
        t('settings.offsiteBackups'),
        t('settings.storage'),
        t('settings.freeSpace'),
        t('settings.reboot'),
        t('settings.sourceCode'),
        t('settings.version'),
      ],
    },
  };
  const tabs = [
    {
      id: 'whatsapp',
      icon: MessageCircle,
      label: t('messaging.tab.whatsapp'),
      inside: [
        t('settings.whatsappLink'),
        t('settings.whatsappKey'),
        t('settings.whatsappSession'),
        t('settings.whatsappUrl'),
        t('settings.whatsappTest'),
        t('settings.whatsappGroups'),
        t('settings.commands'),
      ],
    },
    {
      id: 'discord',
      icon: MessageCircle,
      label: t('messaging.tab.discord'),
      inside: [
        t('messaging.discord.enable'),
        t('messaging.discord.token'),
        t('messaging.discord.channels'),
        t('messaging.discord.callTitle'),
        t('messaging.discord.intent'),
        t('messaging.discord.invite'),
        t('messaging.alertsTo'),
      ],
    },
    {
      id: 'signal',
      icon: ShieldCheck,
      label: t('messaging.tab.signal'),
      inside: [
        t('messaging.signal.enable'),
        t('messaging.signal.address'),
        t('messaging.signal.key'),
        t('messaging.signal.registerTitle'),
        t('messaging.signal.pin'),
        t('messaging.signal.name'),
        t('messaging.alertsTo'),
      ],
    },
    {
      id: 'people',
      icon: Users,
      label: t('messaging.tab.people'),
      inside: [
        t('messaging.people.title'),
        t('messaging.people.prefix'),
        t('messaging.people.add'),
        t('messaging.people.whoCan'),
      ],
    },
    {
      id: 'assistant',
      icon: Bot,
      label: t('messaging.tab.assistant'),
      inside: [
        t('messaging.assistant.enable'),
        t('messaging.assistant.model'),
        t('messaging.assistant.voiceName'),
        t('messaging.assistant.confirmReadOnly'),
        t('messaging.assistant.try'),
      ],
    },
  ];
  return SECTIONS.flatMap((s): SettingsSection[] => [
    { ...s, to: `/settings/${s.id}`, ...words[s.id] },
    ...(s.id === 'messaging' ? tabs.map((tab) => ({ ...tab, to: `/settings/messaging/${tab.id}`, group: s.group, under: words.messaging.label })) : []),
  ]);
}
