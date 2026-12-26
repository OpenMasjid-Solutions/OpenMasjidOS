// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import type { ReactNode } from 'react';
import { ChevronUp } from 'lucide-react';

interface FilterSectionProps {
  title: string;
  /** FilterChecks: any of the ones ticked. Different sections are "and". */
  children: ReactNode;
  defaultOpen?: boolean;
}

export function FilterSection({ title, children, defaultOpen = true }: FilterSectionProps) {
  return (
    <details className="c-fsec" open={defaultOpen}>
      <summary>
        {title}
        <ChevronUp className="c-icon" aria-hidden />
      </summary>
      <div role="group" aria-label={title}>
        {children}
      </div>
    </details>
  );
}
