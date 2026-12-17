import { useEffect, useState } from 'react';
import { colorKey } from './YibinUi';
import { Check, Wifi } from 'lucide-react';
import type { Appearance, PaletteId, Preferences } from './types';

export const styles = {
  neumorphic: '新拟态', gradient: '现代渐变', liquid: '液态玻璃', glass: '玻璃拟态',
} as const;
const choices = Object.keys(styles) as Appearance[];

type PaletteAppearance = Exclude<Appearance,'liquid'>;
const palettes = {
  neumorphic: { default:'雾霾蓝', pink:'樱花粉', violet:'香芋紫' },
  gradient: { default:'宜宾江景', pink:'蜜桃晚霞', violet:'紫藤星河', mint:'薄荷海岸', apricot:'日落珊瑚' },
  glass: { default:'江雾晨光', pink:'樱雾琉璃', violet:'月光紫晶', mint:'冰川青蓝', apricot:'暖杏晨曦' },
} satisfies { [K in PaletteAppearance]: Record<Preferences[`${K}Palette`], string> };

export function PalettePicker({ appearance, prefs, disabled, onChange }: {
  appearance: PaletteAppearance; prefs: Preferences; disabled: boolean;
  onChange: (value: Partial<Preferences>) => void;
}) {
  const key = `${appearance}Palette` as const;
  const names: Partial<Record<PaletteId, string>> = palettes[appearance];
  const current = prefs[key];
  return <div className="settings-row palette-row">
    <div><strong>主题色</strong><p>{names[current]} · <button type="button" className="text-button" disabled={disabled || current === 'default'}
      onClick={() => onChange({ [key]:'default' })}>恢复原色</button></p></div>
    <div className="palette-list" role="radiogroup" aria-label="主题色">
      {(Object.keys(names) as PaletteId[]).map(id => <label key={id} data-swatch={id}>
        {/* Saving briefly marks the page busy. Native disabled would blur the focused radio. */}
        <input type="radio" name="palette" value={id} checked={current === id} aria-disabled={disabled}
          onChange={() => { if (!disabled) onChange({ [key]:id }); }}/>
        <span aria-hidden="true">{current === id && <Check size={14} strokeWidth={3}/>}</span>{names[id]}
      </label>)}
    </div>
  </div>;
}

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
        tabIndex={selected ? 0 : -1} data-option={item} data-swatch={item === 'liquid' ? undefined : prefs[`${item}Palette`]}
        data-tone={tone === 'system' ? (dark ? 'dark' : 'light') : tone}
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
