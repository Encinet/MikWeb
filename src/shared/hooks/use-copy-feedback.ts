'use client';

import { useLayoutEffect, useRef, useState } from 'react';

import { copyText } from '@/shared/lib/copy-text';

export function useCopyFeedback(value: string) {
  const [feedback, setFeedback] = useState<{
    value: string;
    status: 'idle' | 'copied' | 'error';
    copying: boolean;
  }>({ value, status: 'idle', copying: false });
  const pending = useRef<Promise<boolean> | null>(null);
  const resetTimerRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    setFeedback((current) =>
      current.value === value && current.status === 'idle' && !current.copying
        ? current
        : { value, status: 'idle', copying: false },
    );
    return () => {
      pending.current = null;
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    };
  }, [value]);

  const copy = async () => {
    if (pending.current) return false;
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    setFeedback({ value, status: 'idle', copying: true });
    const operation = copyText(value);
    pending.current = operation;
    const success = await operation;
    if (pending.current !== operation) return false;
    pending.current = null;
    setFeedback({ value, status: success ? 'copied' : 'error', copying: false });
    resetTimerRef.current = window.setTimeout(
      () => {
        resetTimerRef.current = null;
        setFeedback({ value, status: 'idle', copying: false });
      },
      success ? 1800 : 4000,
    );
    return success;
  };

  return {
    status: feedback.value === value ? feedback.status : 'idle',
    copying: feedback.value === value && feedback.copying,
    copy,
  };
}
