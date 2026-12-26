// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/**
 * Shown before installing a custom app when one of its web-UI ports is
 * already in use. Lets the user pick a free port for each conflict; the chosen
 * mapping (oldHostPort → newHostPort) is sent to the installer, which rewrites
 * the compose before starting the app.
 */
import { useTranslation } from 'react-i18next';
import { ArrowRight } from 'lucide-react';
import { Input } from '../console/fields';
import { Notice } from '../console/Notice';

export interface PortConflict {
  hostPort: number;
  service: string;
  suggestion: number;
}

export function PortConflicts({
  conflicts,
  remap,
  onChange,
}: {
  conflicts: PortConflict[];
  remap: Record<string, number>;
  onChange: (remap: Record<string, number>) => void;
}) {
  const { t } = useTranslation();
  if (conflicts.length === 0) return null;

  return (
    <Notice tone="warn">
      <p className="store-strong">{t('ports.title')}</p>
      <p>{t('ports.body')}</p>
      {conflicts.map((c) => (
        <div key={c.hostPort} className="store-port">
          <span>{t('ports.inUse', { port: c.hostPort })}</span>
          <ArrowRight className="c-icon flip-rtl" aria-hidden />
          <Input
            type="number"
            min={1}
            max={65535}
            aria-label={t('ports.newPort', { port: c.hostPort })}
            value={remap[String(c.hostPort)] ?? c.suggestion}
            onChange={(e) => onChange({ ...remap, [String(c.hostPort)]: Number(e.target.value) })}
          />
        </div>
      ))}
    </Notice>
  );
}

/** Build the initial remap (each conflict → its suggested free port). */
export function initialRemap(conflicts: PortConflict[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const c of conflicts) out[String(c.hostPort)] = c.suggestion;
  return out;
}
