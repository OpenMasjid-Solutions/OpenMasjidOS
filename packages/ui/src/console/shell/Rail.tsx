// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { Fragment } from 'react';
import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { trpc } from '../../lib/trpc';
import { cn } from '../../lib/cn';
import { needsALook } from '../../lib/device-rows';
import { useTopology } from '../../topology/useTopology';
import { StatusDot } from '../StatusDot';
import { usePages } from './pages';

/** The pages down the side, and along the bottom on a phone. NavLink sets aria-current. */
export function Rail() {
  const { t } = useTranslation();
  const utils = trpc.useUtils();
  // Silent when nothing tells us about devices, or when we could not ask.
  const devices = useTopology(60_000);
  const trouble = !devices.isError && !!devices.data?.devices.some(needsALook);
  return (
    <nav className="c-rail console" aria-label={t('nav.aria.primary')}>
      {usePages().map(({ to, label, icon: Icon, more }) => {
        // The catalogue comes over the internet, so it is asked for before the click.
        const warm = to === '/store' ? () => void utils.store.catalog.prefetch() : undefined;
        return (
          <Fragment key={to}>
            {to === '/settings' && <hr aria-hidden />}
            <NavLink to={to} end={to === '/' || to === '/apps'} className={cn('c-rail__item', more && 'c-rail__item--more')} onMouseEnter={warm} onFocus={warm}>
              <span style={{ position: 'relative', display: 'flex' }}>
                <Icon size={20} strokeWidth={1.5} aria-hidden />
                {to === '/devices' && trouble && (
                  <span style={{ position: 'absolute', display: 'flex', insetBlockStart: -2, insetInlineEnd: -3 }}>
                    <StatusDot status="offline" label={t('console.devices.needsALook')} />
                  </span>
                )}
              </span>
              <span className="c-rail__label">{label}</span>
            </NavLink>
          </Fragment>
        );
      })}
    </nav>
  );
}
