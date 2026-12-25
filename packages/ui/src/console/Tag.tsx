// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';

/** A value, such as "Development". Not clickable. A label is a Badge. */
export function Tag({ children }: { children: ReactNode }) {
  return <span className="c-tag">{children}</span>;
}
