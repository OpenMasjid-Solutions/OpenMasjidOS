// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { motion, useIsPresent } from 'motion/react';
import { Tabs } from 'radix-ui';
import { X, type LucideIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { IconButton } from './Button';
import { pageDir } from './dir';
import { Tip } from './Tip';
import { useEscape } from './useEscape';

export interface PanelTab {
  id: string;
  label: string;
  icon: LucideIcon;
  content: ReactNode;
}

interface DetailPanelProps {
  /** What it shows. Another id swaps the content; closing gives the focus to `data-opens={id}`. */
  id: string;
  title: string;
  /** Up to three, Overview first and Settings last. One alone has no tab bar. */
  tabs: PanelTab[];
  onClose: () => void;
}

/** Give it to a <Page> as `panel`. Not a modal: the page beside it stays usable. */
export function DetailPanel({ id, title, tabs, onClose }: DetailPanelProps) {
  const { t } = useTranslation();
  const titleId = useId();
  const root = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // False while it slides away: already closed, only still drawn.
  const open = useIsPresent();
  const outside = pageDir() === 'rtl' ? '-100%' : '100%';

  useEscape(open, onClose);

  useEffect(() => {
    const focused = document.activeElement;
    if (open) {
      // Nobody opens it from a box. A row that comes back after a missed refresh brings its
      // panel with it, and must not take the keys from someone typing or ticking.
      if (focused?.closest('.c-filters, input, textarea, select')) return;
      // It is still outside the page, which must not scroll sideways to meet it.
      heading.current?.focus({ preventScroll: true });
      return;
    }
    // Only if the focus was in here. Someone typing in the search keeps their place.
    if (focused !== document.body && !root.current?.contains(focused)) return;
    const page = root.current?.closest('.c-page');
    const opener =
      page?.querySelector<HTMLElement>(`[data-opens="${CSS.escape(id)}"]`) ??
      page?.querySelector<HTMLElement>('.c-page__content');
    opener?.focus();
  }, [open, id]);

  return (
    <motion.aside
      ref={root}
      className="c-panel"
      aria-labelledby={titleId}
      initial={{ x: outside }}
      animate={{ x: 0 }}
      exit={{ x: outside }}
      // --t-panel and --ease
      transition={{ duration: 0.22, ease: [0.2, 0.8, 0.2, 1] }}
      {...(!open && { inert: '' })}
    >
      <header className="c-panel__head">
        <h2 ref={heading} id={titleId} tabIndex={-1} className="c-panel__title">
          <bdi>{title}</bdi>
        </h2>
        <IconButton icon={X} label={t('common.close')} onClick={onClose} />
      </header>
      <PanelBody key={id} title={title} tabs={tabs} />
    </motion.aside>
  );
}

function PanelBody({ title, tabs }: { title: string; tabs: PanelTab[] }) {
  const [picked, setPicked] = useState('');
  const tab = tabs.find((x) => x.id === picked) ?? tabs[0];
  if (!tab) return null;
  if (tabs.length === 1) return <div className="c-panel__body">{tab.content}</div>;
  return (
    <Tabs.Root className="c-panel__tabbed" dir={pageDir()} value={tab.id} onValueChange={setPicked}>
      <Tabs.List className="c-seg c-panel__tabs" aria-label={title}>
        {tabs.map(({ id, label, icon: Icon }) => (
          <Tip key={id} text={label}>
            <Tabs.Trigger value={id} aria-label={label}>
              <Icon className="c-icon" aria-hidden />
            </Tabs.Trigger>
          </Tip>
        ))}
      </Tabs.List>
      <Tabs.Content key={tab.id} value={tab.id} className="c-panel__body">
        {tab.content}
      </Tabs.Content>
    </Tabs.Root>
  );
}
