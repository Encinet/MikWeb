'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { loadSponsors } from '@/modules/sponsor/lib/sponsor-api';
import type { Sponsor } from '@/modules/sponsor/model/sponsor-types';

type SponsorsState = { status: 'loading' | 'error' } | { status: 'success'; data: Sponsor[] };

export function useSponsors(errorMessage: string) {
  const [state, setState] = useState<SponsorsState>({ status: 'loading' });
  const pending = useRef<Promise<unknown> | null>(null);

  const fetchSponsors = useCallback(
    async (force = false) => {
      setState({ status: 'loading' });

      const request = loadSponsors(errorMessage, force);
      pending.current = request;
      const result = await request;
      if (pending.current !== request) return;
      pending.current = null;
      setState(result.status === 'success' ? result : { status: 'error' });
    },
    [errorMessage],
  );

  useEffect(() => {
    void fetchSponsors();
    return () => {
      pending.current = null;
    };
  }, [fetchSponsors]);

  return { state, retry: () => void fetchSponsors(true) };
}
