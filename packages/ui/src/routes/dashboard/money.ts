// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** Amounts in words. React-free, so a core test can check it (packages/ui has no test runner). */

/** `decimals`: how many digits of a minor unit are after the point: 2 for usd, 0 for jpy, 3 for kwd. */
export function money(currency: string, decimals: number) {
  const full = new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: currency.toUpperCase(),
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
  const narrow = new Intl.NumberFormat(undefined, { style: 'currency', currency: currency.toUpperCase(), currencyDisplay: 'narrowSymbol' });
  const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 2 });
  return {
    /** All of it, from minor units: "$1,250.00". */
    say: (minor: number) => full.format(minor / 10 ** decimals),
    /** "$", or "KWD" where there is no sign for it. */
    sign: narrow.formatToParts(0).find((p) => p.type === 'currency')!.value,
    /** A round number at the side of a chart, from whole units: "1.5K". */
    short: (units: number) => compact.format(units),
  };
}
