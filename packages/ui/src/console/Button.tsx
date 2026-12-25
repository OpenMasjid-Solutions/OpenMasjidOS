// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { forwardRef, type ButtonHTMLAttributes } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../lib/cn';
import { Tip } from './Tip';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** One `solid` per view at most. `danger` is an outline, and solid only in a dialog's actions. */
  kind?: 'solid' | 'outline' | 'quiet' | 'danger';
  size?: 'md' | 'sm';
  icon?: LucideIcon;
  /** Work in progress: disabled, same width, with a spinner. */
  busy?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { kind = 'outline', size = 'md', icon: Icon, busy, disabled, className, children, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cn('c-btn', `c-btn--${kind}`, size === 'sm' && 'c-btn--sm', className)}
    >
      <span className="c-btn__body">
        {Icon && <Icon className="c-icon" aria-hidden />}
        {children}
      </span>
      {busy && <span className="c-spin" aria-hidden />}
    </button>
  );
});

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  icon: LucideIcon;
  /** Its name for a screen reader, and its tooltip. */
  label: string;
}

/** A button with no words on it, so its name is required. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon: Icon, label, className, ...rest },
  ref,
) {
  return (
    <Tip text={label}>
      <button ref={ref} type="button" {...rest} aria-label={label} className={cn('c-iconbtn', className)}>
        <Icon className="c-icon" aria-hidden />
      </button>
    </Tip>
  );
});
