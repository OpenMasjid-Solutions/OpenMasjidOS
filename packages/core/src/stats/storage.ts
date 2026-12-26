// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** What is filling the disk the masjid's data is on. */
export interface StorageUse {
  apps: number;
  data: number;
  system: number;
  free: number;
  total: number;
  measuredAt: string;
}

/** Null until it has been measured, or when it can't be. */
export function getStorage(): StorageUse | null {
  return null;
}
