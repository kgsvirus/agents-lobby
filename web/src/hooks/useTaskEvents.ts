'use client';
import { useEffect, useState } from 'react';
import { subscribeTaskEvents } from '../lib/tasks';

const COALESCE_MS = 100;

/** Board data goes stale on any task.* frame, but one board action emits
 *  several; bump a version once per burst so the refetch runs once. */
export function useTaskEvents(active: boolean): number {
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const es = subscribeTaskEvents(() => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        setVersion((v) => v + 1);
      }, COALESCE_MS);
    });
    return () => {
      es.close();
      if (timer !== null) clearTimeout(timer);
    };
  }, [active]);

  return version;
}
