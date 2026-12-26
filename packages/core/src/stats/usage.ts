// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
/** What each installed app is using right now. */
export interface AppUsage {
  id: string;
  /** Percent of the whole machine's processor, 0 to 100. Null when Docker can't say. */
  cpuPercent: number | null;
  memBytes: number | null;
  startedAt: string | null;
}

export async function getAppUsage(): Promise<AppUsage[]> {
  return [];
}
