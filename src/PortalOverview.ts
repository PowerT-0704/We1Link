import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { PortalOverview } from './types';

export function portalGreeting(name: string, hour = new Date().getHours()) {
  const greeting = hour >= 5 && hour < 11 ? '早上好' : hour >= 11 && hour < 14 ? '中午好' : hour >= 14 && hour < 18 ? '下午好' : '晚上好';
  return name + '，' + greeting;
}

const retries = [2000, 5000, 10000];
const periodic = 30 * 60 * 1000;

export function usePortalOverview(sessionId?: number) {
  const [result, setResult] = useState<{ id: number; value: PortalOverview }>();
  const [pending, setPending] = useState<number>();
  const manual = useRef<() => void>(() => {});
  useEffect(() => {
    setPending(undefined);
    setResult(undefined);
    if (!sessionId) return;
    const id = sessionId;
    let disposed = false;
    let running = false;
    let active = document.hasFocus();
    let retriesUsed = 0;
    let initial = true;
    let next = 0;
    let timer: number | undefined;
    function schedule() {
      clearTimeout(timer);
      if (disposed || running || !active || document.hidden) return;
      timer = window.setTimeout(load, Math.max(0, next - Date.now()));
    }
    async function load() {
      if (disposed || running || !active || document.hidden) return;
      running = true;
      setPending(id);
      const value = await api.getPortalOverview(id, !initial).catch(() => null);
      initial = false;
      if (disposed) return;
      running = false;
      setPending(undefined);
      setResult({ id, value: value ?? { status: 'unavailable' } });
      const incomplete = value?.status !== 'ready' || value.deviceCount === null || !value.name;
      const retry = incomplete && retriesUsed < retries.length;
      next = Date.now() + (retry ? retries[retriesUsed++] : periodic);
      if (!retry) retriesUsed = 0;
      schedule();
    }
    manual.current = () => {
      if (running) return;
      initial = false;
      retriesUsed = 0;
      next = 0;
      schedule();
    };
    const visible = () => { active = document.hasFocus(); schedule(); };
    const unsubscribe = api.onOnlineForeground(enabled => { active = enabled; schedule(); });
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('focus', visible);
    window.addEventListener('blur', visible);
    schedule();
    return () => {
      disposed = true;
      manual.current = () => {};
      clearTimeout(timer);
      unsubscribe();
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('focus', visible);
      window.removeEventListener('blur', visible);
    };
  }, [sessionId]);
  return {
    overview: result?.id === sessionId ? result?.value : undefined,
    refreshing: Boolean(sessionId && pending === sessionId),
    refresh: () => manual.current(),
  };
}
