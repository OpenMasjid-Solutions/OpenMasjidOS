// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 OpenMasjid-Solutions
import { useEffect, useState } from 'react';
import { trpc } from './trpc';

/**
 * What each app is using, asked again only while the page is visible: each answer asks
 * Docker about every app. The first takes a second or more, and questions asked at the same
 * moment share one answer. So it is asked by itself, just after the app list (`ready`) and
 * the questions that wait for it, or the whole page would wait too.
 */
export function useAppUsage(ready: boolean) {
  const [alone, setAlone] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const id = setTimeout(() => setAlone(true), 50);
    return () => clearTimeout(id);
  }, [ready]);
  return trpc.apps.usage.useQuery(undefined, { enabled: alone, refetchInterval: 10_000 });
}
