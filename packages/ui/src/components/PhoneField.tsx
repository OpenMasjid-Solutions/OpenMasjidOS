// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * A phone number field that removes the "what format?" question entirely.
 *
 * A plain text box asking for an international number is a guessing game: `+1 555…`,
 * `001555…`, `1-555-…` and `555…` all look reasonable, three of them are wrong, and the
 * one thing the platform must never do is guess a missing country code — that would send
 * a masjid's fee reminder to a stranger who owns that number somewhere else.
 *
 * So the country is a CHOICE, not something typed: pick it from the list, type the rest
 * of the number as it would be written locally, and the component produces the E.164
 * digits the gateway wants. Pasting a full `+44 7700 900123` still works — the country is
 * detected from the prefix and the field splits itself.
 *
 * The country table and the digit grouping live in `lib/phone.ts`: they are shared with
 * every place the dashboard shows a number back to the admin, and being React-free is
 * what lets a core test cover them (`packages/ui` has no test runner of its own).
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Input, Select } from '../console/fields';
import { FormRow } from '../console/FormRow';
import { COUNTRIES, DEFAULT_DIAL, digitsOnly, group, nationalPart, splitPhone, typedNumber } from '../lib/phone';

interface PhoneFieldProps {
  /** E.164 digits, no `+`. Empty string when unset. */
  value: string;
  onChange: (e164: string) => void;
  label: string;
  hint?: string;
  error?: string;
  disabled?: boolean;
  /** On the same line as the number, for an action that belongs to it, like "Get a code". */
  trailing?: ReactNode;
}

export function PhoneField({ value, onChange, label, hint, error, disabled, trailing }: PhoneFieldProps) {
  const { t } = useTranslation();
  const split = useMemo(() => splitPhone(value), [value]);
  // "Other" chosen on purpose. It has to be remembered: on an empty field the choice
  // left nothing in the value to tell it apart from "nothing chosen", so the list
  // snapped straight back to +1. While it holds, the whole number is typed here, code
  // and all, even when its first digits happen to match a listed country.
  const [other, setOther] = useState(false);
  // An empty field starts on +1 rather than "choose a country", so the common case is
  // type-and-go. A number already stored under a dial code that is not in the list falls
  // to "Other", where the whole number is typed — defaulting THAT to +1 would silently
  // rewrite someone's saved number.
  const dial = other ? '' : split.dial || (digitsOnly(value) ? '' : DEFAULT_DIAL);
  const national = other ? digitsOnly(value) : split.national;

  function setDial(next: string) {
    setOther(next === '');
    onChange(next ? `${next}${nationalPart(next, digitsOnly(national))}` : digitsOnly(national));
  }

  function setNational(raw: string) {
    // A number typed with its "+" or "00" keeps its own country code: putting the selected
    // code in front of a +256 number made it a number in another country (lib/phone.ts).
    const { value, other: outside } = typedNumber(raw, dial);
    if (outside !== undefined) setOther(outside);
    onChange(value);
  }

  return (
    <FormRow label={label} hint={dial ? (hint ?? t('settings.phoneHint')) : t('settings.phoneHintOther')} error={error}>
      <span className="st-phone">
        {/* The row's label, id and hint belong to the number, not to this. */}
        <Select
          id={undefined}
          aria-describedby={undefined}
          aria-invalid={undefined}
          value={dial}
          disabled={disabled}
          onChange={(e) => setDial(e.target.value)}
          aria-label={t('settings.phoneCountry')}
        >
          {/* No "choose a country" placeholder: one is always selected, so there is never
              a state where typing produces a number with no country code. "Other" is the
              escape hatch for a country not listed: then the code is typed too. */}
          {COUNTRIES.map((c) => (
            <option key={c.iso} value={c.dial} title={c.label ?? c.name}>
              {c.short ?? c.iso} (+{c.dial})
            </option>
          ))}
          <option value="">{t('settings.phoneCountryOther')}</option>
        </Select>
        <Input
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          dir="ltr"
          disabled={disabled}
          value={group(national, dial)}
          onChange={(e) => setNational(e.target.value)}
          placeholder={t('settings.phoneNumberPlaceholder')}
        />
        {trailing}
      </span>
    </FormRow>
  );
}
