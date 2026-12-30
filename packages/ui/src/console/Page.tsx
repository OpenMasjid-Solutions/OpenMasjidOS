// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';
import { AnimatePresence } from 'motion/react';
import { useLocation } from 'react-router-dom';
import { cn } from '../lib/cn';
import { usePages } from './shell/pages';

interface PageProps {
  /** The page's <h1>. In the Plain style only a screen reader is told: the rail already shows where you are. */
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
  const { pathname } = useLocation();
  // Under /apps/ is an app, which is not the page about apps.
  const here = usePages().find((p) => pathname === p.to || (!['/', '/apps'].includes(p.to) && pathname.startsWith(`${p.to}/`)));
  return (
    <div className="console c-page">
      {filters}
      {/* Focusable by script: where the focus goes when the row behind a panel has gone. */}
      <div className={cn('c-page__content', flush && 'c-page__content--flush')} tabIndex={-1}>
        {/* Drawn in the Colorful style (styles/colorful.css). */}
        <header className="c-head">
          {here && (
            <span>
              <here.icon size={20} strokeWidth={1.5} aria-hidden />
            </span>
          )}
          <div>
            <h1>{title}</h1>
            {here && <p>{here.about}</p>}
          </div>
        </header>
        {children}
      </div>
      <AnimatePresence initial={false}>{panel}</AnimatePresence>
    </div>
  );
}
