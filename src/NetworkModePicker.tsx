import { useId, useLayoutEffect, useRef } from 'react';
import { EthernetPort, Network, Wifi } from 'lucide-react';
import type { NetworkMode } from './types';
import guardInterval from '../electron/guard-interval.json';

export const intervalText = `请输入 ${guardInterval.min}–${guardInterval.max} 之间的整数秒数`;
export function parseGuardInterval(input: string) {
  const value = input.trim();
  const seconds = Number(value);
  return /^\d+$/.test(value) && Number.isInteger(seconds) && seconds >= guardInterval.min && seconds <= guardInterval.max ? seconds : null;
}

const choices = [['auto', '自动识别', Network], ['wired', '仅有线', EthernetPort], ['wireless', '仅无线', Wifi]] as const;

export function NetworkModePicker({ labelledBy, value, disabled, onChange, segmented }: {
  labelledBy: string;
  value: NetworkMode;
  disabled?: boolean;
  segmented: boolean;
  onChange: (mode: NetworkMode) => void;
}) {
  const name = useId();
  const keyboardTarget = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    // Saving briefly disables the group. Don't steal focus if the user has moved on.
    if (disabled || !keyboardTarget.current) return;
    const input = keyboardTarget.current;
    keyboardTarget.current = null;
    if (segmented && input.checked && document.activeElement === document.body) input.focus({ preventScroll: true });
  }, [disabled, segmented, value]);
  return <div className="network-mode-picker" data-mode={value} role="radiogroup" aria-labelledby={labelledBy}>
    {choices.map(([mode, label, Icon]) => <label key={mode}>
      <input type="radio" name={name} value={mode} checked={mode === value} disabled={disabled}
        onChange={event => {
          if (segmented && event.currentTarget.matches(':focus-visible')) keyboardTarget.current = event.currentTarget;
          onChange(mode);
        }} />
      <span>{segmented && <Icon size={14} aria-hidden="true" />}{label}</span>
    </label>)}
  </div>;
}
