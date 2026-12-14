import { useEffect, useState } from 'react';
import { colorKey } from './YibinUi';
import { Check, Wifi } from 'lucide-react';
import type { Appearance, Preferences } from './types';

export const styles = {
  classic: '经典主题', neumorphic: '新拟态', gradient: '现代渐变', liquid: '液态玻璃',
} as const;
const choices = Object.keys(styles) as Appearance[];

export function AppearancePicker({ value, disabled, onChange, prefs, recommend }: {
  value: Appearance; disabled: boolean; onChange: (next: Appearance) => void; prefs: Preferences; recommend?: boolean;
}) {
  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)');
    const update = () => setDark(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return <div className="appearance-options" role="radiogroup" aria-label="界面风格">
    {choices.map((item, index) => {
      const selected = value === item;
      const tone = item === 'liquid' ? 'light' : prefs[colorKey(item)];
      return <button key={item} type="button" role="radio" aria-checked={selected} aria-disabled={disabled}
        tabIndex={selected ? 0 : -1} data-option={item} data-tone={tone === 'system' ? (dark ? 'dark' : 'light') : tone}
        onClick={() => { if (!disabled && !selected) onChange(item); }}
        onKeyDown={event => {
          const step = { ArrowDown: 2, ArrowUp: -2, ArrowLeft: -1, ArrowRight: 1 }[event.key];
          if (!step) return;
          event.preventDefault();
          if (disabled) return;
          const next = (index + step + choices.length) % choices.length;
          event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus({ preventScroll: true });
          onChange(choices[next]);
        }}>
        <span className="window-mini" aria-hidden="true">
          <i className="mini-side"><i/><i/><i/><i/></i>
          <i className="mini-main"><i className="mini-hero"><Wifi size={15}/></i>
            {item === 'gradient' && <i className="mini-stats"><i/><i/><i/></i>}
            <i className="mini-body"><i/><i/></i>
          </i>
        </span>
        <span className="option-label">{styles[item]}{recommend && item === 'neumorphic' && <em className="recommended">✦ 推荐</em>}<span>{selected && <Check size={12} strokeWidth={3}/>}</span></span>
      </button>;
    })}
  </div>;
}
