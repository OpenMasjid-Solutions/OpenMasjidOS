// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';
import { AnimatePresence } from 'motion/react';
import { cn } from '../lib/cn';

interface PageProps {
  /** The page's <h1>. Only a screen reader is told: the rail already shows where you are. */
  title: string;
  /** A <FilterPanel>. */
  filters?: ReactNode;
  /** A <DetailPanel>, or nothing while it is closed. It slides over the content. */
  panel?: ReactNode;
  children: ReactNode;
  /** No padding, for something that fills the page. */
  flush?: boolean;
}

/**
 * Fills the shell's <main>, so it needs a parent with a height of its own. The content is
 * the one scroll box: a table's sticky header sticks to it.
 */
export function Page({ title, filters, panel, children, flush }: PageProps) {
  return (
    <div className="console c-page">
      {filters}
      {/* Focusable by script: where the focus goes when the row behind a panel has gone. */}
      <div className={cn('c-page__content', flush && 'c-page__content--flush')} tabIndex={-1}>
        <h1 className="visually-hidden">{title}</h1>
        {children}
      </div>
      <AnimatePresence initial={false}>{panel}</AnimatePresence>
    </div>
  );
}
