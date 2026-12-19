import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ExternalLink, LoaderCircle, LockKeyhole, MonitorSmartphone, Power, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { api, errorMessage } from './api';
import type { DeviceList, DeviceResult } from './types';
import './device-manager.css';

type Step = 'loading' | 'portal' | 'error' | 'list' | 'preparing' | 'confirm' | 'running' | 'stopping' | 'results';
const labels: Record<DeviceResult['status'], string> = {
  removed: '已下线', offline: '已离线', pending: '结果待核实', skipped: '未执行', failed: '下线失败',
};
type Round = { devices: DeviceList['devices']; results: DeviceResult[]; failure?: string };

// A fresh list has new keys. Only resolve a delayed result when every other
// session is still accounted for. Never carry a selection into the new list.
function reconcile(round: Round, next: DeviceList): Round {
  if (round.failure || round.results.filter(item => item.status === 'pending').length !== 1) return round;
  const remaining = round.devices.filter(device => !round.results.some(item =>
    item.key === device.key && (item.status === 'removed' || item.status === 'offline' || item.status === 'pending')));
  if (!next.canManage || remaining.length !== next.devices.length || !remaining.every(before => next.devices.some(after =>
    before.ip === after.ip && before.mac === after.mac && before.startedAt === after.startedAt && before.local === after.local))) return round;
  return { ...round, results: round.results.map(item => item.status === 'pending' ? { ...item, status: 'removed' } : item) };
}

export function DeviceManager({ sessionId, profileId, onClose, onChanged }: {
  sessionId: number; profileId: string; onClose: () => void; onChanged: () => void;
}) {
  const [step, setStep] = useState<Step>('loading');
  const [list, setList] = useState<DeviceList>();
  const [selected, setSelected] = useState<string[]>([]);
  const [results, setResults] = useState<DeviceResult[]>([]);
  const [previous, setPrevious] = useState<Round>();
  const [error, setError] = useState('');
  const [opening, setOpening] = useState(false);
  const confirmation = useRef('');
  const progress = useRef<DeviceResult[]>([]);
  const live = useRef(false);
  const back = useRef<HTMLButtonElement>(null);
  const all = useRef<HTMLInputElement>(null);
  const devices = list?.devices ?? [];
  const others = devices.filter(device => !device.local && !device.locked);
  const managing = Boolean(list?.canManage);
  const batch = managing && list?.canBatch;
  const busy = step === 'running' || step === 'stopping';
  const summary = step === 'confirm' || busy || step === 'results';
  const editable = step === 'list' && managing;
  const visible = summary ? others.filter(device => selected.includes(device.key)) : devices;
  const uncertain = previous?.failure || previous?.results.some(item => item.status === 'pending' || item.status === 'failed');

  async function read(portal = false, round = previous) {
    setList(undefined);
    setSelected([]);
    setResults([]);
    setPrevious(round);
    setError('');
    confirmation.current = '';
    setStep(portal ? 'portal' : 'loading');
    try {
      if (portal) {
        await api.openDevicePortal(sessionId);
        if (!live.current) return;
        setStep('loading');
      }
      const next = await api.openOnlineDevices(sessionId);
      if (!live.current) return;
      if (!next?.devices?.length) throw new Error('校方暂未返回在线设备，请稍后重试。');
      if (round) setPrevious(reconcile(round, next));
      setList(next);
      setStep('list');
    } catch (reason) {
      if (!live.current) return;
      setError(errorMessage(reason));
      setStep('error');
    } finally {
      if (portal && live.current) onChanged();
    }
  }

  useEffect(() => {
    // StrictMode probes the lifetime once before the actual dialog starts.
    let active = true;
    const unsubscribe = api.onDeviceProgress(value => {
      if (active) { progress.current = value; setResults(value); }
    });
    queueMicrotask(() => {
      if (!active) return;
      live.current = true;
      void read();
    });
    return () => {
      active = false;
      unsubscribe();
      confirmation.current = '';
      if (live.current) {
        live.current = false;
        void api.cancelDeviceManagement().catch(() => { /* The dialog has closed. */ });
      }
    };
  }, [sessionId]);
  useEffect(() => {
    if (all.current) all.current.indeterminate = Boolean(batch && selected.length && selected.length < others.length);
    if (step === 'confirm') back.current?.focus();
  }, [step, batch, selected.length, others.length]);
  useEffect(() => {
    if (step !== 'confirm') return;
    const timer = window.setTimeout(() => {
      if (!confirmation.current) return;
      confirmation.current = '';
      setList(undefined);
      setSelected([]);
      setError('确认已过期，请重新读取名单。');
      setStep('error');
    }, 60_000);
    return () => window.clearTimeout(timer);
  }, [step]);

  async function portalFallback() {
    setOpening(true);
    try { await api.openPortal(profileId); }
    catch (reason) { if (live.current) setError(errorMessage(reason)); }
    finally { if (live.current) setOpening(false); }
  }

  async function prepare() {
    if (!editable || !list || !selected.length || (!batch && selected.length > 1)) return;
    setStep('preparing');
    try {
      const ticket = await api.prepareDeviceRemoval(list.token, others.filter(device => selected.includes(device.key)).map(device => device.key));
      if (!live.current) return;
      confirmation.current = ticket;
      setStep('confirm');
    } catch (reason) {
      if (!live.current) return;
      setList(undefined);
      setSelected([]);
      setError(errorMessage(reason));
      setStep('error');
    }
  }
  async function remove() {
    const ticket = confirmation.current;
    if (!ticket || step !== 'confirm') return;
    confirmation.current = '';
    progress.current = [];
    setPrevious(undefined);
    setStep('running');
    try {
      const final = await api.removeDevices(ticket);
      if (!live.current) return;
      if (final.some(item => item.status !== 'removed' && item.status !== 'offline')) {
        await read(false, { devices, results: final });
      } else {
        setResults(final);
        setStep('results');
      }
    } catch (reason) {
      if (live.current) await read(false, { devices, results: progress.current, failure: errorMessage(reason) });
    } finally {
      if (live.current) onChanged();
    }
  }
  async function cancelRemaining() {
    setStep('stopping');
    try { await api.cancelDeviceManagement(); }
    catch (reason) { if (live.current) setError(errorMessage(reason)); }
  }
  const heading = step === 'confirm' ? '确认下线设备' : busy ? '正在下线设备' : step === 'results' ? '下线结果' : '在线设备管理';
  const hint = step === 'confirm' ? '请核对以下设备。下线将中断它们的校园网连接，保留无感认证设置。'
    : busy ? '正在逐台处理并刷新名单核实结果。取消后续操作无法撤回已提交的请求。'
    : step === 'results' ? '已完成本次处理，请刷新查看最新在线设备。'
    : !managing ? '当前仅供查看。暂时无法核实设备归属或管理权限。'
    : !others.length ? devices.some(device => device.locked) ? '已提交的设备已锁定，请稍后刷新核实。' : '名单中的本机连接均已保护。'
    : previous ? '已刷新名单。如需继续，请重新选择设备。'
    : '本机连接已保护。可多选其他设备，确认后将逐台下线。';

  return <>
    <div className="devices-heading">
      <span className="icon-tile"><MonitorSmartphone size={20}/></span>
      <h2 id="device-manager-title">{heading}</h2>
      {list && <span className="devices-count">{visible.length} 台</span>}
      <button type="button" className="icon-button" data-initial-focus aria-label="关闭设备管理" onClick={onClose}><X size={18}/></button>
    </div>
    <div className="devices-content">
      {!summary && previous && <div className="devices-recap" role="status">
        <strong>上次处理</strong>
        {previous.results.map(item => <span key={item.key} data-result={item.status}>
          {previous.devices.find(device => device.key === item.key)?.ip} {labels[item.status]}
        </span>)}
        {previous.failure && <span data-result="failed">{previous.failure}</span>}
      </div>}
      {list ? <>
        <div className="devices-hint" role="status" data-warn={step === 'confirm' || Boolean(uncertain)}>
          {step === 'confirm' || uncertain ? <AlertTriangle size={16}/> : <ShieldCheck size={16}/>}<span>{hint}</span>
        </div>
        {!summary && <div className="devices-tools">
          <label>
            <input type="checkbox" ref={all} disabled={!editable || !batch || !others.length}
              checked={Boolean(batch && others.length && selected.length === others.length)}
              onChange={event => setSelected(event.target.checked ? others.map(device => device.key) : [])}/>
            全选其他设备
          </label>
          <button type="button" className="text-button" disabled={step !== 'list'} onClick={() => void read()}><RefreshCw size={13}/>刷新名单</button>
        </div>}
        <ul className="devices-list">
          {visible.map(device => {
            const checked = selected.includes(device.key);
            const result = results.find(item => item.key === device.key);
            const locked = device.local || device.locked || !editable || (!batch && !checked && selected.length > 0);
            const localLabel = device.localMedium === 'wired' ? '本机有线' : device.localMedium === 'wireless' ? '本机 Wi-Fi' : '本机';
            return <li key={device.key} data-selected={!summary && checked}>
              <label>
                {!summary && <input type="checkbox" disabled={locked} checked={checked}
                  aria-label={device.local ? localLabel + '已保护 ' + device.ip : device.locked ? '已提交待核实 ' + device.ip : '选择设备 ' + device.ip}
                  onChange={event => setSelected(event.target.checked ? [...selected, device.key] : selected.filter(key => key !== device.key))}/>}
                <span className="devices-id"><strong>{device.ip}</strong><span>MAC　{device.mac}</span></span>
                <span className="devices-time">上线时间<time>{device.startedAt}</time></span>
                {device.local && <span className="devices-tag"><LockKeyhole size={12}/>{localLabel}</span>}
                {!device.local && device.locked && <span className="devices-tag" data-result="pending"><LockKeyhole size={12}/>待核实</span>}
                {(busy || step === 'results') && <span className="devices-tag" data-result={result?.status}>
                  {result ? labels[result.status] : busy ? '等待处理' : '请核实'}
                </span>}
              </label>
            </li>;
          })}
        </ul>
      </> : <div className="devices-wait" role="status">
        {step === 'error' ? <AlertTriangle size={24}/> : <LoaderCircle className="spin" size={24}/>}
        {step === 'portal' ? '请在校方管理页操作，关闭后自动刷新名单' : step === 'loading'
          ? previous ? '正在刷新校方名单，核实下线结果…' : '正在通过校方认证页读取在线设备…' : '暂时无法查看在线设备'}
      </div>}
      {error && <div className="devices-error" role="alert">{error}</div>}
    </div>
    <div className="devices-actions">
      {step === 'confirm' ? <>
        <button ref={back} className="button secondary small" onClick={() => void read()}>返回名单</button>
        <button className="button danger small" onClick={() => void remove()}><Power size={14}/>确认下线 {selected.length} 台</button>
      </> : busy ? <>
        <span role="status">已处理 {results.length} / {selected.length} 台</span>
        <button className="button secondary small" disabled={step === 'stopping'} onClick={() => void cancelRemaining()}>{step === 'stopping' ? '正在取消…' : '取消后续'}</button>
      </> : <>
        {step === 'error' ? <button className="text-button" disabled={!profileId || opening} onClick={() => void portalFallback()}>打开认证页<ExternalLink size={13}/></button>
          : <button className="text-button" disabled={step === 'loading' || step === 'portal' || step === 'preparing'} onClick={() => void read(true)}>进入校方管理页<ExternalLink size={13}/></button>}
        {step === 'error' || step === 'results'
          ? <button className="button primary small" disabled={opening} onClick={() => void read()}><RefreshCw size={14}/>{step === 'error' ? '重试' : '刷新名单'}</button>
          : <button className="button primary small" disabled={!editable || !selected.length} onClick={() => void prepare()}>
            {step === 'preparing' ? <><LoaderCircle size={14} className="spin"/>正在复核</> : <>下线所选设备{selected.length ? '（' + selected.length + '）' : ''}</>}
          </button>}
      </>}
    </div>
  </>;
}
