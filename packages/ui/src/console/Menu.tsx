// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactElement, ReactNode } from 'react';
import { DropdownMenu } from 'radix-ui';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../lib/cn';
import { pageDir } from './dir';

interface MenuProps {
  /** The button that opens it. */
  trigger: ReactElement;
  /** MenuItems and MenuRules. */
  children: ReactNode;
}

export function Menu({ trigger, children }: MenuProps) {
  return (
    // Not modal: the page behind keeps its scrollbar, and a dialog opened from an item
    // doesn't have to wait for the menu to unlock the page.
    <DropdownMenu.Root dir={pageDir()} modal={false}>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="c-menu"
          align="end"
          sideOffset={6}
          collisionPadding={8}
          // Escape closes the topmost thing only: WindowManager listens on window too.
          onEscapeKeyDown={(e) => e.stopPropagation()}
        >
          {children}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

interface MenuItemProps {
  icon?: LucideIcon;
  danger?: boolean;
  disabled?: boolean;
  /** It leads to the page that is open. */
  current?: boolean;
  onSelect: () => void;
  children: ReactNode;
}

export function MenuItem({ icon: Icon, danger, disabled, current, onSelect, children }: MenuItemProps) {
  return (
    <DropdownMenu.Item className={cn('c-menu__item', danger && 'c-menu__item--danger')} aria-current={current ? 'page' : undefined} disabled={disabled} onSelect={onSelect}>
      {Icon && <Icon className="c-icon" aria-hidden />}
      {children}
    </DropdownMenu.Item>
  );
}

export function MenuRule() {
  return <DropdownMenu.Separator className="c-menu__rule" />;
}
