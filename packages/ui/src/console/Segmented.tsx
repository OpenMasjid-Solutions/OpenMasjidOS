// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { LucideIcon } from 'lucide-react';
import { cn } from '../lib/cn';

interface SegmentedProps<T extends string> {
  value: T;
  onChange: (value: T) => void;
  options: { value: T; label: string; icon?: LucideIcon }[];
  /** What is being chosen, for a screen reader. */
  label: string;
  /** The page's main switch, outlined in the accent (Map / Mappings). */
  lead?: boolean;
  /** Small and unfilled, for a range (1h / 1D / 1W). */
  line?: boolean;
  /** Show only the icons; each label becomes the button's name and tooltip. */
  iconOnly?: boolean;
}

export function Segmented<T extends string>({ value, onChange, options, label, lead, line, iconOnly }: SegmentedProps<T>) {
  return (
    <div role="group" aria-label={label} className={cn('c-seg', lead && 'c-seg--lead', line && 'c-seg--line')}>
      {options.map(({ value: v, label: name, icon: Icon }) => (
        <button
          key={v}
          type="button"
          aria-pressed={v === value}
          aria-label={iconOnly ? name : undefined}
          title={iconOnly ? name : undefined}
          onClick={() => onChange(v)}
        >
          {Icon && <Icon className="c-icon" aria-hidden />}
          {!iconOnly && name}
        </button>
      ))}
    </div>
  );
}
