import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, Check, ChevronDown, Eye, EyeOff, KeyRound, LockKeyhole, Minus, Radio, ShieldCheck, X } from 'lucide-react';
import { api } from './api';
import { AppearancePicker } from './AppearancePicker';
import { Dinosaur, useDinosaur } from './Dinosaur';
import { intervalText, NetworkModePicker, parseGuardInterval } from './NetworkModePicker';
import { authorEmail } from './OverviewSchemeCard';
import { CarrierPicker, useColors } from './YibinUi';
import type { Appearance, PresenceScope, Snapshot } from './types';
import guardInterval from '../electron/guard-interval.json';
import { author } from '../package.json';

// Mounting the workspace also starts its remote reads. Wait for the main process gate first.
export function Launch({ children }: { children: (welcomed: boolean) => ReactNode }) {
  const [initial, setInitial] = useState<Snapshot>();
  const [failed, setFailed] = useState(false);
  const [completed, setCompleted] = useState(false);
  useEffect(() => {
    let active = true;
    api.getSnapshot().then(value => { if (active) setInitial(value); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, []);
  if (failed) return <div className="loading-screen">无法读取本机设置<button className="button secondary" onClick={() => location.reload()}>重新加载</button></div>;
  if (!initial) return null;
  if (initial.app.needsOnboarding && !completed) return <Welcome initial={initial} onDone={() => setCompleted(true)} />;
  return children(completed);
}

export function PrivacyDetails() {
  return <details className="privacy-details">
    <summary>查看完整隐私说明 <ChevronDown size={14} /></summary>
    <div>
      <p><strong>校园网认证</strong>　账号和密码用于学校认证。学号保存在本机，保存密码时使用系统加密。校方门户使用 HTTP，请确认已接入可信校园网。学校返回的姓名、在线设备等信息用于本地展示，不会自动上传给开发者</p>
      <p><strong>本机守护诊断</strong>　默认开启，仅在本机记录守护事件的时间、类别、网络类型和次数，不上传。保留最近 48 小时，最多 4 MiB。可在「应用设置 → 诊断与帮助」清空记录或关闭，关闭时一并清空</p>
      <p><strong>在线统计</strong>　已核实登录的校园 Wi-Fi 和有线网络共用统计。选择「登录期间」后，即使守护暂停或关闭也会上报。选择「仅守护时」只在登录且守护运行时上报。移除网络记录后停止上报</p>
      <p><strong>数据与期限</strong>　约每两分钟向 w3f7.cn 发送一次保存在本机的随机安装标识，按安装去重。服务器可见请求 IP，用于限流。最后一次上报五分钟后记录过期，汇总保留约三十天</p>
      <p><strong>管理选择</strong>　在「应用设置 → 隐私与统计」中关闭参与可立即停止上报，不影响校园网认证。读取公告和在线人数仍需访问服务。修改或清除本机凭据可前往「网络管理」</p>
      <p><strong>留言与回复</strong>　主动发送留言时，开发者服务会收到类别、正文、应用版本和请求标识。请勿填写密码或其他敏感信息。查看回复使用本机加密保存的留言凭据</p>
      <p>开发者 {author} · 如需查询或删除留言，请联系 {authorEmail}</p>
    </div>
  </details>;
}

function Welcome({ initial, onDone }: { initial: Snapshot; onDone: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [setup, setSetup] = useState(false);
  const [read, setRead] = useState(false);
  const [participate, setParticipate] = useState(false);
  const withdrawn = initial.app.presenceConsent === 'withdrawn';
  const [presenceScope, setPresenceScope] = useState<PresenceScope>(initial.app.presenceConsent === 'pending' ? 'authenticated' : initial.app.presenceScope);
  const [appearance, setAppearance] = useState(initial.settings.appearance);
  const [mode, setMode] = useState(initial.network?.mode ?? 'auto');
  const [interval, setIntervalText] = useState(String(initial.settings.reconnectIntervalSeconds));
  const [username, setUsername] = useState('');
  const freeOnly = /^\d{4,24}$/.test(username.trim());
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [vaultError, setVaultError] = useState(!initial.app.secureStorage);
  const [error, setError] = useState('');
  const canContinue = read && (withdrawn || participate);
  const seconds = parseGuardInterval(interval);
  const { motion } = useDinosaur(initial, false);
  const [greeting, setGreeting] = useState(true);
  useEffect(() => {
    const timeout = window.setTimeout(() => setGreeting(false), 1050);
    return () => window.clearTimeout(timeout);
  }, []);
  useColors({ ...initial, settings: { ...initial.settings, appearance } });

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  useLayoutEffect(() => {
    title.current?.focus({ preventScroll: true });
    dialog.current?.querySelector('.welcome-body')?.scrollTo(0, 0);
  }, [setup]);

  async function choose(next: Appearance) {
    setError('');
    const old = appearance;
    setAppearance(next);
    try { await api.previewAppearance(next); }
    catch { setAppearance(old); setError('切换失败，请重新选择外观'); }
  }

  async function finish(sessionOnly = false) {
    if (!canContinue || !setup || busy) return;
    if (!/^\d{4,24}(?:@(cm|cu|ct))?$/i.test(username.trim())) { setError('请输入数字学号，可带 @cm、@cu 或 @ct 后缀'); return; }
    if (!password) { setError('请填写校园网密码'); return; }
    if (seconds === null) { setError(intervalText); return; }
    setBusy(true);
    setError('');
    try {
      await api.completeOnboarding({ privacyAcknowledged: true, participate, presenceScope, username: username.trim(), password,
        rememberPassword: !sessionOnly, networkMode: freeOnly ? initial.network?.mode ?? 'auto' : mode, appearance, reconnectIntervalSeconds: seconds });
      setPassword('');
      onDone();
    } catch (failure) {
      const reason = failure instanceof Error ? failure.message.split('Error: ').pop() : '';
      if (reason?.includes('加密')) setVaultError(true);
      setError(reason?.includes('加密') ? '系统加密暂不可用，请重试或仅本次使用密码' : '无法保存设置，请核对输入及本机存储权限');
      setBusy(false);
    }
  }

  const close = () => void api.windowAction('close');
  return <div className="welcome-stage">
    <dialog ref={dialog} className="welcome-dialog" aria-labelledby="welcome-title" aria-busy={busy}
      data-step={setup ? 2 : 1} onCancel={event => event.preventDefault()}>
      <header className="welcome-bar">
        <img width="25" height="25" src="./brand.svg" alt="" /><strong>微连</strong><span>We1Link</span>
        <button type="button" aria-label="最小化" onClick={() => void api.windowAction('minimize')}><Minus size={16}/></button>
        <button type="button" aria-label="退出微连" disabled={busy} onClick={close}><X size={16}/></button>
      </header>
      <div className="welcome-body">
        <div className="welcome-hero">
          <div>
            <small>{setup ? 'MAKE IT YOURS.' : 'WELCOME TO WE1LINK.'}</small>
            <h1 id="welcome-title" tabIndex={-1}>{setup ? '让微连更适合你' : '欢迎使用微连'}<i>·</i></h1>
            <p>{setup ? '选好外观，配置你的校园网账号' : '在宜宾，宜起连'}</p>
          </div>
          <div className="welcome-mascot">
            <Dinosaur scene="welcome" mode={initial.preferences.characterMode} motion={motion && greeting} />
          </div>
        </div>
        {!setup ? <div className="welcome-intro welcome-page">
          <div className="privacy-line"><KeyRound/><div><h2>本地管理</h2><p>校园网账号保存在本机，密码通过系统加密保存</p></div></div>
          <div className="privacy-line"><ShieldCheck/><div><h2>隐私保护</h2><p>在线统计不收集你的学号、密码、姓名或浏览记录</p></div></div>
          <div className="privacy-line"><Radio/><div><h2>在线统计{initial.app.presenceConsent === 'pending' && (
            <select className="welcome-scope" aria-label="统计范围" value={presenceScope} onChange={event => {
              setPresenceScope(event.target.value as PresenceScope);
              setParticipate(false);
            }}>
              <option value="authenticated">登录期间</option><option value="guard">仅守护时</option>
            </select>
          )}</h2><p>{withdrawn ? '已停止上报，仍可查看在线人数' : presenceScope === 'authenticated'
            ? '登录校园网期间约每两分钟发送随机安装标识，关闭或暂停守护后仍会发送。可在设置中退出'
            : '登录且守护运行时，约每两分钟发送随机安装标识。可在设置中退出'}</p></div></div>
          <PrivacyDetails />
          <div className="welcome-checks">
            <label><input type="checkbox" checked={read} onChange={event => setRead(event.target.checked)} />我已阅读并了解《隐私说明》</label>
            {withdrawn ? <p>你已停止参与在线统计，原有选择将继续生效</p> :
              <label><input type="checkbox" checked={participate} onChange={event => setParticipate(event.target.checked)} />我同意在{presenceScope === 'authenticated' ? '校园网登录期间' : '登录且守护运行时'}参与在线统计</label>}
          </div>
        </div> : <div className="welcome-setup welcome-page">
          <section>
            <h2>选择喜欢的外观</h2>
            <AppearancePicker recommend value={appearance} disabled={busy} prefs={initial.preferences} onChange={next => void choose(next)} />
            <p>在应用设置中可随时切换外观和明暗配色</p>
          </section>
          <section className="welcome-form">
            <label htmlFor="welcome-username">校园网账号</label>
            <input id="welcome-username" autoComplete="off" maxLength={200} placeholder="学号或带运营商后缀的账号" disabled={busy}
              value={username} onChange={event => setUsername(event.target.value)} />
            <CarrierPicker username={username} disabled={busy} onChange={setUsername}/>
            <label htmlFor="welcome-password">登录密码</label>
            <div className="password-input">
              <input id="welcome-password" autoComplete="off" type={visible ? 'text' : 'password'} maxLength={1024} placeholder="请输入校园网密码"
                value={password} disabled={busy} onChange={event => setPassword(event.target.value)} />
              <button type="button" aria-label={visible ? '隐藏密码' : '显示密码'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={16}/> : <Eye size={16}/>}</button>
            </div>
            <p className="welcome-lock"><LockKeyhole size={13}/>{vaultError ? '系统加密暂不可用，可重试或仅本次使用密码' : '密码将自动加密保存在本机'}</p>
            <span id="welcome-mode">{freeOnly ? '免费校园网 · CDUTYB-WEB' : '校园网接入模式'}</span>
            {freeOnly ? <p>纯学号只使用免费网。默认尝试连接免密 Wi-Fi，可在「无线选项」关闭。连上后用学号和校园网密码认证。</p> : <>
              <NetworkModePicker labelledBy="welcome-mode" segmented={appearance === 'gradient'} value={mode} disabled={busy} onChange={setMode}/>
              {mode !== 'wired' && <p>默认开启主动连接校园 Wi-Fi 和智能切网接续，可在「无线选项」分别关闭。</p>}
            </>}
            <div className="welcome-interval">
              <label htmlFor="welcome-interval">断连检测间隔（秒）<small>{guardInterval.min}–{guardInterval.max} 秒</small></label>
              <input id="welcome-interval" type="number" min={guardInterval.min} max={guardInterval.max} step={1} value={interval} disabled={busy}
                onChange={event => setIntervalText(event.target.value)} />
            </div>
          </section>
        </div>}
      </div>
      {error && <p className="welcome-error" role="alert">{error}</p>}
      <footer className="welcome-actions">
        <div className="welcome-steps" aria-label={setup ? '第 2 步，共 2 步' : '第 1 步，共 2 步'}><span/><span/></div>
        {setup ? <>
          <button type="button" className="text-button" disabled={busy} onClick={() => { setError(''); setSetup(false); setVisible(false); }}><ArrowLeft size={15}/>上一步</button>
          {vaultError && <button type="button" className="button secondary" disabled={busy} onClick={() => void finish(true)}>仅本次使用</button>}
          <button type="button" className="button primary" disabled={busy} onClick={() => void finish()}><Check size={16}/>{busy ? '正在保存' : vaultError ? '重试保存' : '保存并开始'}</button>
        </> : <>
          <button type="button" className="text-button" onClick={close}>退出微连</button>
          <button type="button" className="button primary" disabled={!canContinue} onClick={() => setSetup(true)}>下一步<ArrowRight size={16}/></button>
        </>}
      </footer>
    </dialog>
  </div>;
}
