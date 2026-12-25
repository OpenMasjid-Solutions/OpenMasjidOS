// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { errorText } from '../lib/errors';
import { useFieldProps } from './FormRow';
import { showToast } from './Toast';

interface ToggleProps {
  checked: boolean;
  /** Saves straight away. Return the promise: if it fails, the switch goes back and says why. */
  onChange: (value: boolean) => void | Promise<unknown>;
  /** Its name. May be left out inside a FormRow, whose label is used. */
  label?: string;
  disabled?: boolean;
}

/** An on/off switch that saves at once. Never put one in a form that has a SaveBar. */
export function Toggle({ checked, onChange, label, disabled }: ToggleProps) {
  const { t } = useTranslation();
  const field = useFieldProps();
  // What was asked for, shown until the save settles.
  const [asked, setAsked] = useState<boolean | null>(null);

  async function change(value: boolean) {
    if (asked !== null) return;
    setAsked(value);
    try {
      await onChange(value);
    } catch (err) {
      showToast(errorText(err, t('errors.generic')), { tone: 'bad' });
    } finally {
      setAsked(null);
    }
  }

  return (
    <input
      {...field}
      type="checkbox"
      role="switch"
      className="c-toggle"
      aria-label={label}
      aria-busy={asked !== null || undefined}
      checked={asked ?? checked}
      disabled={disabled}
      onChange={(e) => void change(e.target.checked)}
    />
  );
}
