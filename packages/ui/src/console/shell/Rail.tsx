// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { Fragment } from 'react';
import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { cn } from '../../lib/cn';
import { usePages } from './pages';

/** The pages down the side, and along the bottom on a phone. NavLink sets aria-current. */
export function Rail() {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  return (
    <nav className="c-rail console" aria-label={t('nav.aria.primary')}>
      {usePages().map(({ to, label, icon: Icon, more }) => {
        // The catalogue comes over the internet, so it is asked for before the click.
        const warm = to === '/store' ? () => void utils.store.catalog.prefetch() : undefined;
        return (
          <Fragment key={to}>
            {to === '/settings' && <hr aria-hidden />}
            <NavLink to={to} end={to === '/'} className={cn('c-rail__item', more && 'c-rail__item--more')} onMouseEnter={warm} onFocus={warm}>
              <Icon size={20} strokeWidth={1.5} aria-hidden />
              <span className="c-rail__label">{label}</span>
            </NavLink>
          </Fragment>
        );
      })}
    </nav>
  );
}
