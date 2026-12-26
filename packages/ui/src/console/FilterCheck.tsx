// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useTranslation } from 'react-i18next';
import { Checkbox } from './fields';

interface FilterCheckProps {
  label: string;
  /** How many rows of the whole list it would show, so it doesn't jump as boxes are ticked. */
  count?: number;
  checked: boolean;
  onChange: (value: boolean) => void;
}

export function FilterCheck({ label, count, checked, onChange }: FilterCheckProps) {
  const { t } = useTranslation();
  return (
    <Checkbox
      label={<bdi>{count === undefined ? label : t('console.lists.withCount', { label, n: count })}</bdi>}
      checked={checked}
      onChange={onChange}
      // Never one that is ticked: it could not be unticked.
      disabled={count === 0 && !checked}
    />
  );
}
