// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState, type RefObject } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { DropdownMenu } from 'radix-ui';
import { AppWindow, Download, EllipsisVertical, House, LogOut, Moon, Settings, Sparkles, Sun, User } from 'lucide-react';
import { changelogWindowOptions } from '../../components/ChangelogWindow';
import { Clock } from '../../components/Clock';
import { MasjidMark } from '../../components/Glyphs';
import { useWindows } from '../../components/Windows';
import { cn } from '../../lib/cn';
import { prefsStore, usePrefs } from '../../lib/prefs';
import { clearCsrf } from '../../lib/session';
import { trpc } from '../../lib/trpc';
import { IconButton } from '../Button';
import { Confirm } from '../Dialog';
import { Menu, MenuItem, MenuRule } from '../Menu';
import { Tip } from '../Tip';
import { anyUnsaved } from '../unsaved';
import { AppTabs, PhoneAppName } from './AppTabs';
import { usePages } from './pages';
import { Search } from './Search';

interface TopBarProps {
  onSignedOut: () => void;
  updateCount: number;
  updatesOpen: boolean;
  onUpdates: () => void;
  updatesButton: RefObject<HTMLButtonElement>;
}

export function TopBar({ onSignedOut, updateCount, updatesOpen, onUpdates, updatesButton }: TopBarProps) {
  const { t } = useTranslation();
  const { windows, restore } = useWindows();
  usePrefs(); // The account menu below reads the theme off the page.
  const updatesLabel = t('console.shell.updatesReady', { count: updateCount });

  return (
    <header className="c-topbar console">
      <Link to="/" className="c-brand">
        <MasjidMark size={22} />
        OpenMasjidOS
      </Link>
      <PhoneAppName />
      <NavLink to="/" end className={({ isActive }) => cn('c-apptab c-apptab--home', isActive && 'c-apptab--on')}>
        <House size={20} strokeWidth={1.5} aria-hidden />
        {t('console.shell.home')}
      </NavLink>
      <AppTabs />
      <div className="c-tray">
        <Search />
        <Clock />
        {windows.length > 0 && (
          <Menu trigger={<IconButton icon={AppWindow} label={t('console.shell.openWindows')} className="c-roundbtn" />}>
            <div className="c-menu__scroll">
              {windows.map((w) => (
                <MenuItem key={w.id} onSelect={() => restore(w.id)}>
                  {w.icon}
                  <bdi>{w.title}</bdi>
                </MenuItem>
              ))}
            </div>
          </Menu>
        )}
        <Menu trigger={<IconButton icon={EllipsisVertical} label={t('console.shell.morePages')} className="c-roundbtn c-phone-only" />}>
          {usePages()
            .filter((p) => p.more)
            .map((p) => (
              // A link, not a MenuItem, so the page that is open is marked as it is in the rail.
              <DropdownMenu.Item key={p.to} asChild>
                <NavLink to={p.to} className="c-menu__item">
                  <p.icon className="c-icon" aria-hidden />
                  {p.label}
                </NavLink>
              </DropdownMenu.Item>
            ))}
        </Menu>
        {updateCount > 0 && (
          <Tip text={updatesLabel}>
            <button
              ref={updatesButton}
              type="button"
              className="c-iconbtn c-roundbtn"
              aria-label={updatesLabel}
              aria-expanded={updatesOpen}
              aria-controls="c-updates"
              onClick={onUpdates}
            >
              <Download className="c-icon" aria-hidden />
              <span className="c-count" aria-hidden>
                {updateCount}
              </span>
            </button>
          </Tip>
        )}
        <AccountMenu onSignedOut={onSignedOut} />
      </div>
    </header>
  );
}

function AccountMenu({ onSignedOut }: { onSignedOut: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const windows = useWindows();
  // Read from the page, where "Follow system" has already been settled (TopBar re-renders on a change).
  const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
  const version = trpc.system.info.useQuery().data?.version;
  const logout = trpc.auth.logout.useMutation({
    onSettled: () => {
      clearCsrf();
      onSignedOut();
    },
  });
  const [asking, setAsking] = useState(false);

  return (
    <>
      <Menu trigger={<IconButton icon={User} label={t('profile.menu')} className="c-roundbtn" />}>
        <MenuItem icon={isDark ? Sun : Moon} onSelect={() => prefsStore.patch({ theme: isDark ? 'light' : 'dark' })}>
          {isDark ? t('profile.lightMode') : t('profile.darkMode')}
        </MenuItem>
        <MenuItem icon={Sparkles} onSelect={() => windows.open(changelogWindowOptions(t('changelog.title')))}>
          {t('changelog.open')}
        </MenuItem>
        <MenuItem icon={Settings} onSelect={() => navigate('/settings')}>
          {t('profile.settings')}
        </MenuItem>
        <MenuRule />
        <MenuItem icon={LogOut} onSelect={() => (anyUnsaved() ? setAsking(true) : logout.mutate())}>
          {t('profile.signOut')}
        </MenuItem>
        {version && (
          <div className="c-menu__foot">
            <bdi dir="ltr">OpenMasjidOS v{version}</bdi>
          </div>
        )}
      </Menu>
      <Confirm
        open={asking}
        onClose={() => setAsking(false)}
        title={t('console.leave.signOutTitle')}
        body={t('console.leave.body')}
        action={t('console.leave.signOutAction')}
        danger
        onConfirm={() => logout.mutate()}
      />
    </>
  );
}
