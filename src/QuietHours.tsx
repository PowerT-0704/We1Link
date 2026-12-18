import { useState } from 'react';
import type { QuietHoursSettings } from './types';
const options = { weekday: '常规夜晚', weekend: '周末或假日', off: '当晚不节能' };
export function Schedule({ quiet, update }: { quiet: QuietHoursSettings; update: (q: QuietHoursSettings) => void }) {
  const [day, setDay] = useState('');
  const [kind, setKind] = useState<keyof typeof options>('weekend');
  return <section className="card settings-card quiet-card"><div className="settings-row"><div><strong>夜间节能</strong><p>确认断网或免费校园网认证参数持续缺失时降低检测频率，唤醒或网络变化时立即复核</p></div><button className={quiet.enabled ? "toggle on" : "toggle"} type="button" role="switch" aria-label="夜间节能" aria-checked={quiet.enabled} onClick={() => update({ ...quiet, enabled: !quiet.enabled })}><span /></button></div>
    {quiet.enabled && <>
      <div className="fields">{(['weekday', 'weekend', 'wake'] as const).map((k, i) => <label key={k}>{['周日到周四', '周五、周六', '次日恢复'][i]}
        <input type="time" key={quiet[k]} defaultValue={quiet[k]} onBlur={e => { if (e.target.value !== quiet[k]) update({ ...quiet, [k]: e.target.value }); }} /></label>)}</div>
      <p>按当天晚上设置日期例外，假期最后一天可选「常规夜晚」</p>
      <div className="actions wrap"><input aria-label="例外日期" type="date" value={day} onChange={e => setDay(e.target.value)} />
        <select aria-label="当晚策略" value={kind} onChange={e => setKind(e.target.value as keyof typeof options)}>{Object.entries(options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <button className="button secondary small" disabled={!day} onClick={() => update({ ...quiet, exceptions: { ...quiet.exceptions, [day]: kind } })}>保存例外</button></div>
      {Object.keys(quiet.exceptions).sort().map(key => <div className="settings-row" key={key}><span>{key} · {options[quiet.exceptions[key]]}</span>
        <button className="button secondary small" onClick={() => { const exceptions = { ...quiet.exceptions }; delete exceptions[key]; update({ ...quiet, exceptions }); }}>移除</button></div>)}
    </>}
  </section>;
}
