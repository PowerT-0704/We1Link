import { useEffect, useLayoutEffect, useState } from 'react';
import type { Appearance, CampusNotice, PortalOverview, Snapshot } from './types';
import { api } from './api';

const carriers = { cm: '中国移动', cu: '中国联通', ct: '中国电信' };

export function carrierName(username?: string) {
  const code = username?.split('@')[1]?.toLowerCase();
  return carriers[code as keyof typeof carriers] || '未确认';
}

export function CarrierPicker({ username, onChange, disabled }: {
  username: string; onChange: (username: string) => void; disabled: boolean;
}) {
  const value = username.trim();
  const [student, code] = value.split('@');
  return <div className="carrier-field">
    <label className="field-label">宿舍运营商
      <select className="settings-select" value={code?.toLowerCase() || ''} disabled={disabled || !/^\d+$/.test(student)}
        onChange={event => onChange(student + (event.target.value ? '@' + event.target.value : ''))}>
        <option value="">仅使用免费校园网</option>
        {Object.entries(carriers).map(([id, name]) => <option key={id} value={id}>{name} · @{id}</option>)}
      </select>
    </label>
    <span>免费网用纯学号登录，密码沿用当前账号</span>
  </div>;
}

export function sessionAccount(snapshot: Snapshot, overview?: PortalOverview) {
  const confirmed = overview?.status === 'ready' ? overview.account : undefined;
  const session = snapshot.sessionUsername;
  if (snapshot.network?.access === 'free') return (confirmed || session)?.split('@')[0];
  if (confirmed && session && confirmed === session.split('@')[0]) return session;
  return confirmed || session;
}

export function useSchool() {
  const [school, setSchool] = useState<CampusNotice[]>([]);
  useEffect(() => {
    let current = true;
    let updated = false;
    const unsubscribe = api.onSchoolNotices(items => {
      updated = true;
      setSchool(items);
    });
    void api.getSchoolNotices().then(items => {
      if (current && !updated) setSchool(items);
    }).catch(() => {});
    return () => { current = false; unsubscribe(); };
  }, []);
  return school;
}

export function colorKey(appearance: Appearance) {
  return appearance === 'liquid' ? 'theme' : `${appearance}Theme` as const;
}

export function useColors(snapshot: Snapshot | null) {
  const appearance = snapshot?.settings.appearance ?? 'neumorphic';
  const palette = appearance === 'neumorphic' || appearance === 'gradient' ? snapshot?.preferences[`${appearance}Palette`] ?? 'default' : 'default';
  const theme = snapshot?.preferences[colorKey(appearance)] ?? 'light';
  const reduce = snapshot?.preferences.reducedMotion ?? false;
  useLayoutEffect(() => {
    const colors = window.matchMedia('(prefers-color-scheme: dark)');
    const root = document.documentElement;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => {
      root.dataset.appearance = appearance;
      root.dataset.palette = palette;
      root.dataset.theme = appearance === 'liquid' ? 'light' : theme === 'system' ? (colors.matches ? 'dark' : 'light') : theme;
      root.dataset.reduce = String(reduce || motion.matches);
    };
    update();
    colors.addEventListener('change', update);
    motion.addEventListener('change', update);
    return () => {
      colors.removeEventListener('change', update);
      motion.removeEventListener('change', update);
    };
  }, [appearance, palette, theme, reduce]);
}
