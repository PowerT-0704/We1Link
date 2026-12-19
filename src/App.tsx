import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowRight, Check, CheckCheck, ChevronRight, CircleHelp, Clock3, Copy, EthernetPort, ExternalLink, Eye, EyeOff, GraduationCap, LoaderCircle, LockKeyhole, Megaphone, MessageSquareText, Minus, Monitor, Moon, MoreHorizontal, Power, Radio, RefreshCw, ShieldCheck, Sparkles, Square, Terminal, Trash2, Wifi, X, FileText, KeyRound, Palette } from 'lucide-react';
import { Schedule } from './QuietHours';
import { NoticeDetail, SchoolImages } from './SchoolNotices';
import type { Preferences, Appearance, DeviceLimit, GuardJournalStatus, HandoffAction, PauseReason, UpgradeNotice } from './types';
import { CarrierPicker, carrierName, sessionAccount, useSchool, useColors, colorKey } from './YibinUi';
import type { ReactNode } from 'react';
import { api, errorMessage } from './api';
import { DeviceManager } from './DeviceManager';
import { PrivacyDetails } from './Welcome';
import { SavedAccountCard, maskAccount } from './SavedAccountCard';
import { AccountSwitcher } from './AccountSwitcher';
import { OverviewSchemeCard } from './OverviewSchemeCard';
import { NetworkModePicker, intervalText, parseGuardInterval } from './NetworkModePicker';
import { HandoffReadiness, WifiOptions } from './WifiOptions';
import { guardPresentation, wifiGuidance } from './wifiGuidance';
import { usePortalOverview, portalGreeting } from './PortalOverview';
import { useAnnouncements, useNoticeReminders } from './Announcements';
import guardInterval from '../electron/guard-interval.json';
import { GlassTopbar, Sidebar, tabs } from './Sidebar';
import type { Tab } from './Sidebar';
import type { AccountConnectInput, FeedbackCategory, FeedbackDraft, LogEntry, MyFeedback, OnlinePresence, OnlineSettings, PresenceScope, Settings, Snapshot } from './types';
import { firstRelease, journalEntries, upgradeEntries } from './journal';
import './upgrade-notice.css';
import { author, build } from '../package.json';
import { Dinosaur, useDinosaur } from './Dinosaur';
import { SignalArtwork } from './SignalArtwork';
import { RiverArtwork } from './RiverArtwork';
import { AppearancePicker, PalettePicker, styles } from './AppearancePicker';

const statusLabels = { idle: '等待连接', checking: '正在检测', connecting: '正在连接', connected: '已登录校园网', disconnecting: '正在注销', error: '连接需要处理' };
const levelLabels = { info: '信息', success: '成功', warning: '提醒', error: '错误' };
const protocolLabels: Record<string, string> = { drcom: 'Dr.COM 认证', http: 'HTTP 认证', ruijie: '锐捷 ePortal 认证', 'drcom-eportal': 'Dr.COM ePortal 认证', 'drcom-auto': 'Dr.COM 自动识别', 'drcom-config': 'Dr.COM 学校方案', srun: '深澜 Srun 认证', sangfor: '深信服 Portal 认证' };
const protocolLabel = (protocol?: string) => protocolLabels[protocol ?? ''] ?? protocol ?? '未知协议';
const portalOrigin = (value?: string) => {
  try { const url = new URL(value ?? ''); return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url.origin : ''; }
  catch { return ''; }
};
const shortText = (value: string) => value.trimEnd().replace(/。$/, '');
const timeLabel = (value: string) => new Date(value).toLocaleTimeString('zh-CN', { hour12: false });
const dateTimeLabel = (value?: string) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '';
const pauseHints: Record<PauseReason, string> = {
  manual: '已手动暂停守护，恢复后将继续检测校园网连接',
  logout: '已手动注销，再次连接后继续守护',
  credentials: '认证被拒绝，请核对账号、密码和运营商',
  locked: '账号或登录次数受限，已停止自动重试',
  subscription: '请检查套餐有效期和余额，已停止自动重试',
  unbound: '请确认校园网账号已开通并完成绑定',
  captcha: '需要验证码，请在认证页完成验证',
  failures: '连续认证失败，已暂停守护，请手动连接',
  'device-limit': '在线设备数已达上限，请检查其他在线设备',
  unknown: '认证被拒绝，已暂停守护，请查看活动日志',
};

const limitLabels: Record<DeviceLimit['phase'], string> = {
  waiting: '等待重试', checking: '核实认证中', exhausted: '仅检测状态',
  verifying: '核实设备中', releasing: '释放连接中', confirming: '核实结果中',
  manual: '手动处理中', recovering: '恢复无线中', uncertain: '仅检测状态',
};

function handoffTitle({ medium, phase }: DeviceLimit) {
  const origin = medium === 'wired' ? '无线' : '有线';
  return {
    waiting: '在线设备数已达上限', checking: medium === 'wired' ? '正在核实有线认证状态' : '正在核实无线认证状态',
    exhausted: '自动重试已用尽', verifying: '正在核实本机原' + origin + '会话',
    releasing: '正在释放本机原连接', confirming: '正在确认释放结果',
    manual: '请核对本机原' + origin + '会话', recovering: '正在恢复原无线连接',
    uncertain: '暂时无法确认释放结果',
  }[phase];
}

// Only the message ticks. The main process owns all retries, even with no window.
function DeviceLimitMessage({ limit, foreground, compact }: { limit: DeviceLimit; foreground: boolean; compact?: boolean }) {
  const { medium, phase, retryAt, attempts, maxAttempts } = limit;
  const deadline = phase === 'manual' ? limit.manualUntil : phase === 'waiting' ? retryAt : null;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!foreground || !deadline) return;
    let timer: number | undefined;
    const tick = () => {
      const current = Date.now();
      setNow(current);
      const left = deadline - current;
      if (left > 0) timer = window.setTimeout(tick, left % 1000 || 1000);
    };
    tick();
    return () => window.clearTimeout(timer);
  }, [foreground, deadline]);
  const target = medium === 'wired' ? '有线' : '无线';
  if (phase === 'exhausted') return <>设备数仍受限，已停止{target}重试，继续检测</>;
  if (phase === 'manual') {
    if (!deadline || deadline <= now) return <>正在核实接续状态</>;
    const when = foreground ? `${Math.ceil((deadline - now) / 1000)} 秒后` : timeLabel(new Date(deadline).toISOString());
    return <>重试已暂停 · {when}恢复 · 剩余 {maxAttempts - attempts} 次</>;
  }
  if (phase === 'verifying' && limit.reason) return <>{limit.reason}</>;
  if (phase !== 'waiting') return <>{handoffTitle(limit)}</>;
  if (retryAt === null || retryAt <= now) return <>{!compact && '设备数受限，'}等待核实{target}认证状态</>;
  const when = foreground ? `${Math.ceil((retryAt - now) / 1000)} 秒后` : timeLabel(new Date(retryAt).toISOString());
  return <>{!compact && '在线设备数量受限 · '}{when}重试{target} {attempts + 1}/{maxAttempts}</>;
}

function HandoffActions({ manual, disabled, onAction }: { manual: boolean; disabled: boolean; onAction: (name: HandoffAction) => void }) {
  return <div className="handoff-actions" role="group" aria-label="手动接续">
    {manual ? <>
      <button type="button" className="button secondary small" disabled={disabled} title="打开校方自助服务，如需登录请自行操作" onClick={() => onAction('devices')}>查看在线设备<ExternalLink size={12}/></button>
      <button type="button" className="button primary small" disabled={disabled} onClick={() => onAction('continue')}>已处理，继续连接</button>
      <button type="button" className="text-button" disabled={disabled} onClick={() => onAction('cancel')}>取消处理</button>
    </> : <button type="button" className="button secondary small" disabled={disabled} onClick={() => onAction('assist')}>我来处理<ArrowRight size={13}/></button>}
  </div>;
}

function onlineReportLabel(settings: OnlineSettings, snapshot: Snapshot) {
  if (!settings.participating) return '本机未参与统计';
  if (!settings.configured) return '统计服务未配置';
  if (settings.reportStatus !== 'inactive') return {
    waiting: '等待本次登录首次上报', reported: '本机已上报', retrying: '上报暂未成功，正在重试', disabled: '服务器未开放统计',
  }[settings.reportStatus];
  if (snapshot.network?.forgotten) return '已移除此网络，停止上报';
  if (!snapshot.network?.trusted || snapshot.connection.status !== 'connected') return '等待核实校园网登录状态';
  return settings.presenceScope === 'guard' ? '等待守护开启' : '当前未上报';
}
const PRESENCE_REFRESH_INTERVAL = 20_000;
const PRESENCE_MAX_AGE = 5 * 60_000;
function Toggle({ checked, onChange, disabled, label }: { checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; label: string }) {
  return <button className={`toggle ${checked ? 'on' : ''}`} type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}><span /></button>;
}

// A viewport scrollbar clips Chromium's native ::backdrop even with a stable
// gutter. Reserve its width inside the document while the dialog is open.
function syncDialogGutter() {
  const root = document.documentElement;
  delete root.dataset.dialogLock;
  const main = document.querySelector('main');
  const internal = main && main.scrollHeight > main.clientHeight && getComputedStyle(main).overflowY === 'auto';
  const gutter = window.innerWidth - root.clientWidth;
  root.style.setProperty('--dialog-gutter', `${gutter}px`);
  root.dataset.dialogLock = internal ? 'main' : 'page';
}

function useModalDialog() {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = document.documentElement;
    syncDialogGutter();
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus({ preventScroll: true });
    const observer = new MutationObserver(syncDialogGutter);
    observer.observe(root, { attributes: true, attributeFilter: ['data-appearance'] });
    window.addEventListener('resize', syncDialogGutter);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncDialogGutter);
      dialog.close();
      if (!document.querySelector('dialog:modal')) {
        delete root.dataset.dialogLock;
        root.style.removeProperty('--dialog-gutter');
      }
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);
  return dialogRef;
}

function Modal({ titleId, children, onClose, small = false, busy = false, error, className = '' }: { titleId: string; children: ReactNode; onClose: () => void; small?: boolean; busy?: boolean; error?: string; className?: string }) {
  const dialogRef = useModalDialog();
  return <dialog ref={dialogRef} className={`modal${small ? ' small-modal' : ''}${className ? ` ${className}` : ''}`} aria-modal="true" aria-labelledby={titleId} aria-busy={busy} onCancel={event => { event.preventDefault(); if (!busy) onClose(); }} onClick={event => {
    if (busy || event.target !== event.currentTarget) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
  }}>{children}{error && <p className="modal-feedback" role="alert">{error}</p>}</dialog>;
}

const feedbackCategories: Record<FeedbackCategory, string> = { connection: '连接问题', bug: '软件问题', suggestion: '功能建议', other: '其他留言' };
const communityTime = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });

function FeedbackDialog({ open, foreground, onClose, onDraftChange }: { open: boolean; foreground: boolean; onClose: () => void; onDraftChange: (hasDraft: boolean) => void }) {
  const [category, setCategory] = useState<FeedbackCategory>('connection');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState('');
  const [sending, setSending] = useState(false);
  const [view, setView] = useState<'write' | 'mine'>('write');
  const [accepting, setAccepting] = useState<boolean | null>(null);
  const [page, setPage] = useState(1);
  const [messages, setMessages] = useState<{ items: MyFeedback[]; more: boolean } | null>(null);
  const [listError, setListError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const lastAttempt = useRef<FeedbackDraft | null>(null);
  const nextStatusAt = useRef(0);

  useEffect(() => {
    if (!open || !foreground || view !== 'write' || sending) return;
    let current = true;
    let timer: number;
    const update = () => {
      void api.getFeedbackStatus().then(value => {
        if (current) setAccepting(value);
      }).catch(() => { /* Keep the last known status and permit a manual submission. */ }).finally(() => {
        if (!current) return;
        nextStatusAt.current = Date.now() + 30_000;
        timer = window.setTimeout(update, 30_000);
      });
    };
    timer = window.setTimeout(update, Math.max(0, nextStatusAt.current - Date.now()));
    return () => { current = false; window.clearTimeout(timer); };
  }, [open, foreground, view, sending]);

  useEffect(() => {
    if (!open || view !== 'mine') return;
    let current = true;
    setMessages(null);
    setListError('');
    void api.getMyFeedback(page).then(value => {
      if (!current) return;
      if (!value.items.length && page > 1) setPage(page - 1);
      else setMessages(value);
    }).catch(failure => { if (current) setListError(shortText(errorMessage(failure))); });
    return () => { current = false; };
  }, [open, view, page, refresh]);

  function editText(value: string) {
    setText(value);
    onDraftChange(Boolean(value));
    setError('');
  }

  async function submit() {
    const message = text.trim();
    if (!message || sending || accepting === false) return;
    const previous = lastAttempt.current;
    const draft = previous?.category === category && previous.text === message ? previous : { requestId: crypto.randomUUID(), category, text: message };
    lastAttempt.current = draft;
    setSending(true);
    setError('');
    try {
      const response = await api.sendOnlineFeedback(draft);
      if (response.status === 'closed') { setAccepting(false); return; }
      if (response.status === 'deleted') {
        lastAttempt.current = null;
        setError('这条留言已被删除，草稿已保留');
        return;
      }
      lastAttempt.current = null;
      editText('');
      setReceipt(response.id);
      if (response.canView) {
        setPage(1);
        setView('mine');
      }
    } catch (failure) {
      setError(shortText(errorMessage(failure)));
    } finally { setSending(false); }
  }

  function close() {
    setReceipt('');
    setView('write');
    setPage(1);
    onClose();
  }

  if (!open) return null;
  return <Modal titleId="online-feedback-title" className="online-feedback-dialog" onClose={close} busy={sending} error={view === 'mine' ? listError : error}>
    <h2 id="online-feedback-title">给开发者留言</h2>
    <div className="community-tabs" role="group" aria-label="留言操作">
      <button type="button" aria-pressed={view === 'write'} disabled={sending} onClick={() => setView('write')}>写留言</button>
      <button type="button" aria-pressed={view === 'mine'} disabled={sending} onClick={() => setView('mine')}>我的留言</button>
    </div>
    {receipt && <p className="community-delivered" role="status"><Check size={15} /><span>留言已送达</span><strong>{receipt}</strong></p>}
    {view === 'write' ? <form className="online-feedback-form" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <p className="community-note">留言仅开发者可见，请勿填写校园网密码或其他敏感信息</p>
      {accepting === false && <p className="community-note" role="status">暂时停止接收留言，草稿可继续编辑</p>}
      <label className="community-field"><span className="field-label">类别</span><select value={category} disabled={sending} onChange={event => { setCategory(event.target.value as FeedbackCategory); setError(''); }}>
        {Object.entries(feedbackCategories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <label className="community-field"><span className="community-field-heading"><span className="field-label">正文</span><span aria-hidden="true">{text.length} / 1000</span></span>
        <textarea rows={5} required maxLength={1000} value={text} disabled={sending} onChange={event => editText(event.target.value)} /></label>
      <div className="community-footer">
        {text && <button type="button" className="text-button" disabled={sending} onClick={() => { editText(''); lastAttempt.current = null; }}>清空草稿</button>}
        <div className="community-footer-actions"><button type="button" className="button secondary" disabled={sending} onClick={close}>关闭</button>
          <button type="submit" className="button primary" disabled={sending || !text.trim() || accepting === false}>{sending ? '发送中…' : '发送留言'}</button></div>
      </div>
    </form> : <>
      <button type="button" className="text-button community-refresh" onClick={() => setRefresh(value => value + 1)}><RefreshCw size={13} />刷新留言</button>
      <div className="community-mailbox">
      {!messages && !listError && <p role="status">正在读取留言…</p>}
      {messages?.items.length === 0 && <p className="community-note">本机暂无留言</p>}
      {messages?.items.map(message => <article key={message.id}>
        <div className="community-message-meta"><strong>{feedbackCategories[message.category]}</strong><time dateTime={new Date(message.createdAt).toISOString()}>{communityTime.format(message.createdAt)}</time>
          <span className="badge">{message.resolvedAt !== null ? '已解决' : message.reply ? '已回复' : '待处理'}</span></div>
        <p className="community-text">{message.text}</p>
        <p className="community-receipt">{message.id}</p>
        {message.reply && <div className="community-reply"><strong>开发者回复</strong>{message.repliedAt !== null && <time dateTime={new Date(message.repliedAt).toISOString()}>{communityTime.format(message.repliedAt)}</time>}
          <p className="community-text">{message.reply}</p></div>}
      </article>)}
      </div>
      <div className="community-footer community-footer-actions">
        {page > 1 && <button type="button" className="button secondary small" onClick={() => setPage(page - 1)}>上一页</button>}
        {messages?.more && <button type="button" className="button secondary small" onClick={() => setPage(page + 1)}>下一页</button>}
        <button type="button" className="button secondary small" onClick={close}>关闭</button>
      </div>
    </>}
  </Modal>;
}

function LogRow({ entry, onInspect }: { entry: LogEntry; onInspect: (entry: LogEntry) => void }) {
  return <div className="log-row"><span className={`log-dot ${entry.level}`} /><time>{timeLabel(entry.time)}</time><span className="log-message">{entry.message}</span><span className="log-actions"><span className={`log-level ${entry.level}`}>{levelLabels[entry.level]}</span>{(entry.details || entry.level === 'error') && <button type="button" className="text-button log-response-button" onClick={() => onInspect(entry)}>{entry.details ? '查看响应' : '查看详情'}<ChevronRight size={12} /></button>}</span></div>;
}

function ResponseDialog({ entry, onClose }: { entry: LogEntry; onClose: () => void }) {
  const dialogRef = useModalDialog();
  const [copyStatus, setCopyStatus] = useState('');

  async function copyDetails() {
    const requests = entry.details?.requests.map((request, index) => [
      `请求 ${index + 1}: ${request.method} ${request.url}`,
      ...(request.redirectTo ? [`跳转目标 ${request.redirectTo} · ${request.redirectDecision}`] : []),
      `HTTP 状态: ${request.status === undefined ? '未收到 HTTP 响应' : `${request.status} ${request.statusText ?? ''}`.trim()}`,
      `响应类型: ${request.contentType || '未提供'}`,
      `耗时: ${request.durationMs} ms`,
      '响应正文（已脱敏）:', request.responseBody || '（服务器未返回响应正文）',
      ...(request.truncated ? ['（响应较长，仅保留部分内容）'] : []),
    ].join('\n')) ?? [];
    try {
      await api.copyText([`[${entry.time}] [${levelLabels[entry.level]}] ${entry.message}`, ...(entry.details ? [`错误代码: ${entry.details.code}`] : []), '请求地址和响应中的敏感信息已脱敏。', ...requests].join('\n\n'));
      setCopyStatus('详情已复制。');
    } catch { setCopyStatus('复制失败，请选择响应文本手动复制。'); }
  }

  return <dialog ref={dialogRef} className="response-dialog" aria-modal="true" aria-labelledby="response-title" aria-describedby="response-summary" onCancel={event => { event.preventDefault(); onClose(); }} onClick={event => {
    if (event.target !== event.currentTarget) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose();
  }}>
    <header className="response-heading"><div><span className="eyebrow">CONNECTION DIAGNOSTICS</span><h2 id="response-title">{entry.details ? '服务器响应' : '错误详情'}</h2></div><button type="button" autoFocus className="icon-button" aria-label="关闭响应详情" onClick={onClose}><X size={20} /></button></header>
    <div className="response-summary"><p id="response-summary">{entry.message}</p><div><time>{new Date(entry.time).toLocaleString('zh-CN', { hour12: false })}</time>{entry.details && <span>错误代码 <code>{entry.details.code}</code></span>}</div></div>
    <p className="response-privacy"><ShieldCheck size={14} />请求地址和响应中的敏感信息已脱敏，正文以纯文本显示</p>
    <div className="response-requests">{entry.details?.requests.length ? entry.details.requests.map((request, index) => <section className="response-request" key={index} aria-label={`请求 ${index + 1}`}>
      <div className="response-request-heading"><h3>请求 {index + 1}</h3><span className="response-method">{request.method}</span><span className={`response-http-status ${request.status !== undefined && request.status >= 400 ? 'failed' : ''}`}>{request.status === undefined ? '未收到 HTTP 响应' : `HTTP ${request.status}${request.statusText ? ` ${request.statusText}` : ''}`}</span></div>
      <dl className="response-metadata"><div><dt>请求地址</dt><dd>{request.url}</dd></div>{request.redirectTo && <div><dt>跳转目标</dt><dd>{request.redirectTo} · {request.redirectDecision}</dd></div>}<div><dt>响应类型</dt><dd>{request.contentType || '未提供'}</dd></div><div><dt>请求耗时</dt><dd>{request.durationMs} ms</dd></div></dl>
      <h4>响应正文</h4><pre className="response-body" tabIndex={0} aria-label={`请求 ${index + 1} 响应正文`}>{request.responseBody || '（服务器未返回响应正文）'}</pre>
      {request.truncated && <p className="response-truncated">响应较长，仅保留部分内容</p>}
    </section>) : <div className="response-empty"><CircleHelp size={22} /><p>{entry.details?.code === 'AUTH_REJECTED' ? '已收到校方拒绝提示，仅显示脱敏后的原因，未保留响应正文' : '此记录没有服务器响应正文。请求可能尚未发出，或未收到响应'}</p></div>}</div>
    <footer className="response-footer"><span role="status">{copyStatus}</span><button type="button" className="button secondary small" onClick={() => void copyDetails()}><Copy size={14} />复制详情</button><button type="button" className="button primary small" onClick={onClose}>关闭</button></footer>
  </dialog>;
}

export default function App({ welcomed = false }: { welcomed?: boolean }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [selectedTab, setTab] = useState<Tab>('overview');
  const tab = useDeferredValue(selectedTab);
  useLayoutEffect(() => { document.querySelector('main')?.scrollTo(0, 0); window.scrollTo(0, 0); }, [tab]);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [profileId, setProfileId] = useState('');
  const [parameters, setParameters] = useState<Record<string, string>>({});
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<{ message: string; error: boolean; guard?: 'recovering' | 'restored'; handoff?: DeviceLimit['phase'] } | null>(null);
  const [help, setHelp] = useState(false);
  const openHelp = useCallback(() => setHelp(true), []);
  const [logFilter, setLogFilter] = useState('all');
  const [inspectedLog, setInspectedLog] = useState<LogEntry | null>(null);
  const [reconnectInterval, setReconnectInterval] = useState(String(guardInterval.defaultSeconds));
  const [intervalError, setIntervalError] = useState('');
  const [manageOpen, setManageOpen] = useState(false);
  const [deviceSession, setDeviceSession] = useState<{ id: number; account?: string; selected?: string }>();
  const [accountSwitchOpen, setAccountSwitchOpen] = useState(false);
  const [manageUsername, setManageUsername] = useState('');
  const [manageEditingUsername, setManageEditingUsername] = useState(false);
  const [managePassword, setManagePassword] = useState('');
  const [manageShowPassword, setManageShowPassword] = useState(false);
  const [manageRemember, setManageRemember] = useState(true);
  const [efficiencyPending, setEfficiencyPending] = useState(false);
  const [wifiPopoverOpen, setWifiPopoverOpen] = useState(false);
  const [onlineSettings, setOnlineSettings] = useState<OnlineSettings | null>();
  const [guardJournal, setGuardJournal] = useState<GuardJournalStatus | null>();
  const [presenceResult, setOnlinePresence] = useState<OnlinePresence | null>(null);
  const [onlineForeground, setOnlineForeground] = useState<boolean | null>(null);
  const [savingParticipation, setSavingParticipation] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackHasDraft, setFeedbackHasDraft] = useState(false);
  const [switchFx, setSwitchFx] = useState('');
  const switchFxTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let active = true;
    let lastEvent: string | undefined;
    api.getSnapshot().then(value => {
      if (!active) return;
      if (!lastEvent) { lastEvent = value.logs[0]?.id; setSnapshot(value); }
      setUsername(value.settings.username); setRemember(value.settings.rememberPassword);
      setProfileId(value.settings.profileId); setParameters(value.settings.parameters);
    }).catch(error => setToast({ message: String(error.message), error: true }));
    const unsubscribe = api.onSnapshot(value => {
      if (!active) return;
      setSnapshot(value);
      const event = value.logs[0];
      if (event && event.id !== lastEvent) {
        // A successful status query and its recovery message can arrive in one snapshot.
        const previous = lastEvent ? value.logs.findIndex(entry => entry.id === lastEvent) : -1;
        const restored = value.logs.slice(0, Math.max(1, previous))
          .find(entry => entry.message === '宿舍有线已恢复，已切回自动模式。' ||
            entry.message === '宿舍有线已恢复，守护已继续。' || entry.message === '无线认证已恢复，守护已继续。');
        lastEvent = event.id;
        const recovering = event.message === '校园网连接已断开，微连正在尝试恢复。';
        if (restored || recovering || event.message === '已重新连接校园网。') {
          setToast({ message: shortText((restored ?? event).message), error: false, guard: !restored && recovering ? 'recovering' : 'restored' });
        }
      }
    });
    return () => { active = false; unsubscribe(); };
  }, []);
  // A handoff can settle long before the toast timer. Keep unrelated action and error messages.
  useLayoutEffect(() => {
    if (toast?.handoff && (!snapshot?.deviceLimit?.active || snapshot.deviceLimit.phase !== toast.handoff)) setToast(null);
    if (!toast?.guard || !snapshot) return;
    if (snapshot.recovery === 'quiet' || snapshot.connection.reconnectPaused || snapshot.deviceLimit?.active || snapshot.dormReadiness ||
        (toast.guard === 'restored') !== (snapshot.connection.status === 'connected')) setToast(null);
  }, [snapshot, toast]);
  useEffect(() => { if (toast) { const timer = setTimeout(() => setToast(null), 6500); return () => clearTimeout(timer); } }, [toast]);
  useEffect(() => {
    if (snapshot) { setReconnectInterval(String(snapshot.settings.reconnectIntervalSeconds)); setIntervalError(''); }
  }, [snapshot?.settings.reconnectIntervalSeconds]);
  useColors(snapshot);
  const dinosaur = useDinosaur(snapshot, tab === 'overview', welcomed, onlineForeground);
  useEffect(() => {
    if (snapshot) setUsername(snapshot.settings.username);
  }, [snapshot?.settings.username]);
  useEffect(() => () => { if (switchFxTimer.current) window.clearTimeout(switchFxTimer.current); }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = api.onOnlineForeground(setOnlineForeground);
    void api.getOnlineSettings().then(value => {
      if (!active) return;
      setOnlineForeground(previous => previous ?? value.foreground ?? document.hasFocus());
      if (value.cachedPresence) setOnlinePresence(value.cachedPresence);
      setOnlineSettings(value);
    }).catch(() => { if (active) setOnlineSettings(null); });
    return () => { active = false; unsubscribe(); };
  }, []);
  const snapshotReady = snapshot !== null;
  const presenceSession = snapshot?.portalSessionId;
  useEffect(() => {
    if (!snapshotReady) return;
    setOnlinePresence(previous => previous?.sessionId === presenceSession ? previous : null);
    if (!onlineSettings?.configured || tab !== 'overview' || !onlineForeground) return;
    let active = true;
    let timer: number | undefined;
    let revision = 0;
    const receive = (value: OnlinePresence | null) => {
      if (!active || (value && (value.revision ?? 0) < revision)) return;
      if (!value || value.sessionId !== presenceSession) {
        // A focus transition can return null. The last aggregate remains valid.
        if (timer === undefined) timer = window.setTimeout(refresh, 2_000);
        return;
      }
      window.clearTimeout(timer);
      revision = value.revision ?? 0;
      setOnlinePresence(previous => previous?.sessionId === presenceSession && (previous?.revision ?? 0) > (value.revision ?? 0) ? previous : value);
      const delay = value.refreshAt === undefined ? PRESENCE_REFRESH_INTERVAL : value.refreshAt - Date.now();
      timer = window.setTimeout(refresh, Math.max(100, delay) + Math.floor(Math.random() * 1_000));
    };
    const refresh = () => {
      timer = undefined;
      void api.getOnlinePresence().catch(() => null).then(receive);
    };
    const unsubscribe = api.onOnlinePresence(receive);
    refresh();
    return () => {
      active = false;
      unsubscribe();
      window.clearTimeout(timer);
    };
  }, [snapshotReady, onlineSettings?.configured, tab, onlineForeground, presenceSession]);

  useEffect(() => {
    if (!onlineSettings?.configured || !onlineForeground || tab !== 'settings' || savingParticipation) return;
    let active = true;
    const refreshDiagnostics = () => {
      if (document.hidden) return;
      void api.getOnlineSettings().then(({ reportStatus, lastReportedAt }) => {
        if (active) setOnlineSettings(previous => previous && (previous.reportStatus !== reportStatus || previous.lastReportedAt !== lastReportedAt)
          ? { ...previous, reportStatus, lastReportedAt }
          : previous);
      }).catch(() => {});
    };
    refreshDiagnostics();
    const timer = window.setInterval(refreshDiagnostics, 2_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [onlineSettings?.configured, onlineForeground, tab, savingParticipation]);

  async function setParticipation(enabled: boolean, scope: PresenceScope) {
    setSavingParticipation(true);
    try { setOnlineSettings(await api.setOnlineParticipation(enabled, scope)); }
    catch (failure) { setToast({ message: errorMessage(failure), error: true }); }
    finally { setSavingParticipation(false); }
  }

  useEffect(() => {
    if (tab !== 'settings') return;
    let active = true;
    setGuardJournal(undefined);
    void api.getGuardJournal().then(value => { if (active) setGuardJournal(value); })
      .catch(() => { if (active) setGuardJournal(null); });
    return () => { active = false; };
  }, [tab]);

  async function updateGuardJournal(enabled?: boolean) {
    if (busy || !guardJournal) return;
    const result = await action(() => enabled === undefined ? api.clearGuardJournal() : api.setGuardJournalEnabled(enabled));
    if (!result) return;
    setGuardJournal(result);
    const message = !result.available ? '本机诊断操作未完成，请检查存储空间和权限后重试'
      : enabled === undefined ? '已清空本机守护诊断记录'
      : enabled ? '已开启本机守护诊断' : '已关闭本机守护诊断并清空记录';
    setToast({ message, error: !result.available });
  }

  const portalSession = snapshot?.portalSessionId;
  const selectedUser = snapshot?.selectedAccount?.username ?? snapshot?.settings.username;
  const devicesOpen = deviceSession && deviceSession.id === portalSession && snapshot?.connection.status === 'connected' &&
    deviceSession.account === snapshot.sessionUsername && deviceSession.selected === selectedUser;
  useEffect(() => {
    if (deviceSession && !devicesOpen) setDeviceSession(undefined);
  }, [deviceSession, devicesOpen]);
  const { overview: portalOverview, refreshing: portalRefreshing, refresh: refreshPortal } = usePortalOverview(portalSession);
  const windowsDesktop = snapshot?.app.platform === 'win32';
  const { notices, unreadIds, acknowledge } = useAnnouncements(Boolean(onlineSettings?.configured), Boolean(onlineForeground) && (tab === 'overview' || tab === 'messages'));
  const school = useSchool();
  const { pending, unreadCount, ready: remindersReady } = useNoticeReminders();
  const noticeBlocked = devicesOpen || wifiPopoverOpen || manageOpen || accountSwitchOpen || feedbackOpen || help || inspectedLog;
  const canOpenReader = snapshotReady && remindersReady && onlineForeground && !noticeBlocked && !busy &&
    snapshot?.connection.status !== 'connecting' && snapshot?.connection.status !== 'disconnecting';
  const [upgrade, setUpgrade] = useState<UpgradeNotice | null>(null);
  const [readerKey, setReaderKey] = useState<string | null>(null);
  const [confirmingUpgrade, setConfirmingUpgrade] = useState(false);
  useEffect(() => {
    let active = true;
    void api.getUpgradeNotice().then(value => { if (active) setUpgrade(value); }).catch(() => {});
    return () => { active = false; };
  }, []);
  // Focus gates opening a reader, not keeping it mounted. Resolve the
  // current item against its source on every change, never a cached body.
  const currentUpgrade = upgrade?.to === snapshot?.app.version ? upgrade : null;
  const queuedNotice = !pending ? null : pending.source === 'school'
    ? school.find(n => !n.read && n.fingerprint === pending.keys[0])
    : notices.find(n => n.id + ':' + n.revision === pending.keys[0] && unreadIds.includes(n.id));
  const queuedKey = queuedNotice && pending ? pending.keys[0] : null;
  const upgradeDialog = !noticeBlocked && readerKey === 'upgrade' ? currentUpgrade : null;
  const noticeDialog = !noticeBlocked && readerKey === queuedKey ? queuedNotice : null;
  useLayoutEffect(() => {
    if (upgradeDialog || noticeDialog) return;
    setReaderKey(canOpenReader ? queuedKey : null);
    if (!canOpenReader || pending || !currentUpgrade) return;
    const timer = window.setTimeout(() => setReaderKey('upgrade'), 240);
    return () => window.clearTimeout(timer);
  }, [upgradeDialog, noticeDialog, canOpenReader, queuedKey, pending, currentUpgrade]);
  async function confirmUpgrade(journal = false) {
    if (!upgradeDialog || confirmingUpgrade) return;
    setConfirmingUpgrade(true);
    try {
      if (!await api.acknowledgeUpgrade(upgradeDialog.to)) return;
      setUpgrade(null);
      if (journal) setTab('journal');
    } catch (error) {
      setUpgrade(null);
      setToast({ message: errorMessage(error), error: true });
    } finally { setConfirmingUpgrade(false); }
  }
  const deferNotices = () => { if (pending) void api.deferNotices(pending.token).catch(() => {}); };
  const windowReleaseBlocked = !snapshot || busy || devicesOpen || wifiPopoverOpen || manageOpen || accountSwitchOpen || feedbackOpen || feedbackHasDraft || Boolean(help || inspectedLog || password) ||
    username !== snapshot.settings.username || remember !== snapshot.settings.rememberPassword ||
    reconnectInterval !== String(snapshot.settings.reconnectIntervalSeconds) ||
    Object.entries(parameters).some(([key, value]) => value !== snapshot.settings.parameters[key]);
  useLayoutEffect(() => {
    if (windowsDesktop) api.setWindowReleaseBlocked(windowReleaseBlocked);
  }, [windowsDesktop, windowReleaseBlocked]);

  async function action<T>(work: () => Promise<T>, success?: string): Promise<T | undefined> {
    setBusy(true);
    try { const result = await work(); if (success) setToast({ message: success, error: false }); return result; }
    catch (error) { setToast({ message: errorMessage(error), error: true }); }
    finally { setBusy(false); }
  }
  async function updateSettings(patch: Partial<Settings>) {
    const result = await action(() => api.saveSettings(patch));
    if (result) { setSnapshot(result); setRemember(result.settings.rememberPassword); }
    else if (patch.rememberPassword !== undefined && snapshot) setRemember(snapshot.settings.rememberPassword);
  }
  async function changeAppearance(value: Appearance) {
    const main = document.querySelector('main');
    const scroll = main?.scrollTop || window.scrollY;
    const result = await action(() => api.setAppearance(value));
    if (result) {
      setSnapshot(result);
      playAppearanceFx(value);
      requestAnimationFrame(() => {
        if (main?.scrollHeight && main.scrollHeight > main.clientHeight) main.scrollTop = scroll;
        else window.scrollTo(0, scroll);
      });
    }
  }
  function playAppearanceFx(next: Appearance) {
    setSwitchFx(`appearance-enter-${next}`);
    if (switchFxTimer.current) window.clearTimeout(switchFxTimer.current);
    switchFxTimer.current = window.setTimeout(() => setSwitchFx(''), 320);
  }
  function openManager() {
    if (!snapshot?.profiles.some(item => item.id === profileId)) { setTab('network'); return; }
    setManageUsername(snapshot?.settings.username ?? '');
    setManageEditingUsername(!snapshot?.settings.username);
    setManagePassword('');
    setManageShowPassword(false);
    setManageRemember(Boolean(snapshot?.settings.rememberPassword || snapshot?.app.secureStorage));
    setToast(null);
    setManageOpen(true);
  }
  function closeManager() {
    if (busy) return;
    setManageOpen(false); setManageUsername(''); setManageEditingUsername(false); setManagePassword(''); setManageShowPassword(false);
  }
  async function toggleAccountVisibility() {
    if (busy || !snapshot) return;
    setToast(null);
    const next = snapshot.settings.accountVisibility === 'full' ? 'masked' : 'full';
    const result = await action(() => api.setAccountVisibility(next));
    if (result) setSnapshot(result);
  }
  async function retrySavedCredentials() {
    const result = await action(() => api.retryCredentials(), '密码已恢复可用，可继续自动连接。');
    if (result) { setSnapshot(result); setRemember(result.settings.rememberPassword); }
  }
  async function saveManagedCredentials() {
    if (!snapshot?.profiles.some(item => item.id === profileId)) { setTab('network'); closeManager(); return; }
    if (!manageUsername.trim()) { setToast({ message: '请填写校园网账号。', error: true }); return; }
    if (!managePassword) { setToast({ message: '请填写校园网密码。', error: true }); return; }
    const result = await action(() => api.saveCredentials({ username: manageUsername.trim(), password: managePassword, rememberPassword: manageRemember }));
    if (result) {
      setSnapshot(result); setUsername(result.settings.username); setRemember(result.settings.rememberPassword); setPassword(''); closeManager();
      setToast({ message: result.credentialStatus.storage === 'encrypted' ? '密码已由系统加密保存，重启后仍可使用。' : '密码仅在本次运行中使用。', error: false });
    }
  }
  async function saveReconnectInterval() {
    const seconds = parseGuardInterval(reconnectInterval);
    if (seconds === null) {
      setIntervalError(intervalText);
      return;
    }
    setIntervalError('');
    const result = await action(() => api.saveSettings({ reconnectIntervalSeconds: seconds }), `检测间隔已保存为 ${seconds} 秒`);
    if (result) { setSnapshot(result); setReconnectInterval(String(result.settings.reconnectIntervalSeconds)); }
  }
  function openAccountSwitcher() {
    setToast(null);
    setAccountSwitchOpen(true);
  }
  async function submitAccount(input: AccountConnectInput) {
    setToast(null);
    return action(async () => {
      const result = await api.connectAccount(input);
      setSnapshot(result);
      if (result.deviceLimit?.active && (result.selectedAccount?.username ?? result.settings.username) === input.username) {
        setAccountSwitchOpen(false);
        setTab('overview');
        setToast({ message: handoffTitle(result.deviceLimit), error: false, handoff: result.deviceLimit.phase });
      } else if (result.dormReadiness && input.acceptExisting) {
        setAccountSwitchOpen(false);
        setTab('overview');
      } else if (result.connection.status !== 'connected' || (!input.acceptExisting && result.sessionUsername !== input.username)) {
        throw new Error(shortText(result.connection.message));
      }
      setRemember(result.settings.rememberPassword);
      setParameters(result.settings.parameters);
      setPassword('');
      return result;
    });
  }
  async function retryAccountSave() {
    setToast(null);
    const result = await action(() => api.retryAccountSave(), '密码已由系统加密保存');
    if (result) { setSnapshot(result); setRemember(result.settings.rememberPassword); }
    return result;
  }
  async function connect() {
    if (busy || !snapshot || snapshot.connection.canDisconnect || ['checking', 'connecting', 'connected', 'disconnecting'].includes(snapshot.connection.status)) return;
    if (!snapshot.profiles.some(item => item.id === profileId)) { setTab('network'); setToast({ message: '未能加载宜宾校区信息', error: true }); return; }
    const name = hasHomeAccount ? homeAccount.username : username.trim();
    if (!name) { setToast({ message: '请先填写校园网账号', error: true }); return; }
    if (!password && !homeAccount.credentialStatus.available) {
      setToast({ message: homeAccount.credentialStatus.needsRetry ? '请先重试读取已保存密码' : '请填写校园网密码', error: true });
      return;
    }
    await submitAccount({ profileId, username: name, parameters, ...(hasHomeAccount ? { acceptExisting: true } : { password, rememberPassword: remember }) });
  }
  async function prefer(patch: Partial<Preferences>) {
    if (!snapshot) return;
    const next = await action(() => api.savePreferences({ ...snapshot.preferences, ...patch }));
    if (next) setSnapshot(next);
  }
  // Both are local IPC reads. Restore the cached count with the first workspace frame.
  if (!snapshot || onlineSettings === undefined) return <div className="loading-screen"><div className="brand-icon"><Wifi /></div><h2>微连 We1Link</h2><p>{toast?.message ?? '正在准备你的校园连接…'}</p>{!toast && <LoaderCircle className="spin" />}</div>;
  const profile = snapshot.profiles.find(item => item.id === profileId);
  const prefs = snapshot.preferences;
  const openPortal = () => void action(() => api.openPortal(profileId));
  const credentialSummary = snapshot.credentialStatus.message || (snapshot.credentialStatus.storage === 'encrypted' ? '密码已由系统加密保存，重启后可继续使用。' : snapshot.credentialStatus.storage === 'session' ? '密码仅在本次运行中使用；勾选记住密码后可在重启后继续使用。' : '尚未保存密码，选择记住密码后，由系统加密保存。');
  const accountCardProps = {
    username: snapshot.settings.username,
    profileName: snapshot.profiles.find(item => item.id === snapshot.settings.profileId)?.name,
    credential: snapshot.credentialStatus,
    visibility: snapshot.settings.accountVisibility,
    onToggleVisibility: () => void toggleAccountVisibility(),
    disabled: busy,
  };
  const homeAccount = snapshot.selectedAccount ?? { username: snapshot.settings.username, credentialStatus: snapshot.credentialStatus };
  const hasHomeAccount = Boolean(homeAccount.username) && homeAccount.credentialStatus.storage !== 'none';
  const currentUsername = sessionAccount(snapshot, portalOverview);
  const activeSaveError = snapshot.selectedAccount?.credentialStatus.needsRetry ? snapshot.selectedAccount.credentialStatus.message : '';
  const state = snapshot.connection.status;
  const connected = state === 'connected';
  const detectedPortalOrigin = portalOrigin(snapshot.connection.portalUrl || profile?.homepage);
  const canDisconnect = connected || Boolean(snapshot.connection.canDisconnect);
  const recovery = connected ? undefined : snapshot.connection.recoveryPhase;
  const recoveryTitle = recovery === 'reconnecting' ? '正在恢复连接' : '正在确认校园网';
  const awaitingConfirmation = !canDisconnect && Boolean(snapshot.connection.awaitingConfirmation);
  const requestBusy = busy || Boolean(snapshot.connection.refreshing) || ['checking', 'connecting', 'disconnecting'].includes(state);
  const inProgress = requestBusy || Boolean(recovery);
  const needsStartupPassword = !snapshot.settings.autoConnect && !snapshot.hasPassword;
  async function updateHomeEfficiency(enabled: boolean) {
    if (efficiencyPending) return;
    if (!enabled) { await updateSettings({ efficiencyMode: false }); return; }
    setEfficiencyPending(true);
    setToast(null);
    try {
      const result = await api.enterEfficiencyMode();
      if (result) setSnapshot(result);
    } catch (error) { setToast({ message: errorMessage(error), error: true }); }
    finally { setEfficiencyPending(false); }
  }
  async function checkNetwork() {
    const result = await action(() => api.checkStatus());
    if (!result) return;
    setSnapshot(result);
    if (portalSession && result.portalSessionId === portalSession) refreshPortal();
  }
  const activeTab = tabs.find(item => item.id === tab)!;
  const filteredLogs = tab === 'logs' ? snapshot.logs.filter(entry => logFilter === 'all' || entry.level === logFilter) : [];
  const recentLogs = snapshot.logs.slice(0, 3);
  const isMac = snapshot.app.platform === 'darwin';
  const platformName = isMac ? 'macOS' : snapshot.app.platform === 'win32' ? 'Windows' : '桌面';
  const autoLaunchDescription = isMac ? '登录系统时启动微连' : snapshot.app.platform === 'win32' ? '进入 Windows 时启动微连' : '登录系统时启动微连';
  const network = snapshot.network;
  const linkLabel = ({ 'dorm-wired': '宿舍有线', 'dorm-wifi': '宿舍无线', free: '免费校园网', unknown: '等待识别' })[network?.access ?? 'unknown'];
  const localIpv4 = portalOverview?.localAddress;
  const deviceSummary = portalRefreshing ? '正在读取' : portalOverview?.status === 'ready' && portalOverview.deviceCount !== null ? portalOverview.deviceCount + ' 台' : portalSession && !portalOverview ? '正在读取' : connected ? '暂无法读取' : '待认证';
  // Validate both the restored cache and live reads during render, before effects run.
  const onlinePresence = presenceResult && presenceResult.sessionId === presenceSession &&
    (presenceResult.updatedAt === undefined || Date.now() - presenceResult.updatedAt < PRESENCE_MAX_AGE) ? presenceResult : null;
  const presenceSummary = onlinePresence?.status === 'ready'
    ? onlinePresence.stale && onlinePresence.updatedAt
      ? '上次更新 ' + timeLabel(new Date(onlinePresence.updatedAt).toISOString()) + ' · ' + onlinePresence.count.toLocaleString('zh-CN') + ' 台'
      : '正在守护' + onlinePresence.count.toLocaleString('zh-CN') + '个恐龙宝宝的校园网'
    : onlinePresence?.status === 'disabled' ? '在线统计暂未开放' : onlinePresence ? '在线人数暂时无法获取' : '正在查询在线人数…';
  const MediumIcon = network?.activeMedium === 'wireless' ? Wifi : EthernetPort;
  const connectionMedium = [linkLabel, network?.activeMedium === 'wireless' && network.label, localIpv4 ?? snapshot.connection.ip].filter(Boolean).join(' · ') || 'Wi-Fi / 有线网络';
  const networkStateLabels = {
    candidate: '疑似校园网',
    remembered: '已记住校园网',
    unavailable: '等待 Windows 确认网线接入状态',
    paused: '等待接入校园网',
    wired: '当前使用有线网络',
    'wired-route': '等待有线认证路由',
    'wired-required': '等待接入有线网络',
    'wireless-blocked': '正在确认无线网卡状态',
  };
  const networkStateLabel = network ? networkStateLabels[network.state] : '';
  const guardPaused = snapshot.settings.autoReconnect && snapshot.connection.reconnectPaused;
  const quiet = !guardPaused && snapshot.recovery === 'quiet' && !connected && !recovery && (state === 'idle' || state === 'error');
  const waitingParameters = quiet && snapshot.quietReason === 'free-parameters';
  const quietMessage = waitingParameters ? '免费校园网认证参数暂不完整' : '暂未检测到可用的校园网络';
  const quietReview = snapshot.settings.reconnectIntervalSeconds > 300
    ? '每 ' + snapshot.settings.reconnectIntervalSeconds + ' 秒复核' : '每 5 分钟复核';
  const quietHint = !snapshot.settings.autoReconnect ? '自动重连已关闭，可随时手动检测'
    : waitingParameters ? quietReview + '，参数恢复后自动继续守护' : '校园网恢复后将自动继续守护';
  const { guardActive, wirelessRetained, limit, dorm, wiredHandoff } = guardPresentation(snapshot);
  const recheckDorm = dorm && snapshot.dormReadiness === 'unconfirmed';
  const recheckButton = recheckDorm && <button type="button" className="button primary small" disabled={requestBusy || !profile}
    onClick={() => void action(async () => setSnapshot(await api.connect({})))}><RefreshCw size={15} />重新核验</button>;
  const portalNeedsCheck = network?.state === 'remembered' && !network.trusted;
  const guidance = dorm || wifiGuidance(snapshot);
  const guardLabel = !snapshot.settings.autoReconnect ? '已关闭' : guardPaused ? '已暂停' : quiet ? '夜间节能中'
    : limit ? (wirelessRetained && guardActive ? '无线守护中' : limitLabels[limit.phase])
    : guidance ? guidance.title
    : portalNeedsCheck ? '等待核实门户' : guardActive ? '守护中' : network && network.state !== 'remembered' ? networkStateLabel : '等待认证';
  const wifiMessage = dorm ? dorm.message
    : network?.wifi?.checkingWired ? '正在确认宿舍有线，认证成功后切回自动模式'
    : network?.wifi?.phase === 'connecting' ? '正在连接 ' + network.wifi.target
    : guidance ? guidance.message
    : network?.wifi?.issue === 'denied' ? '请在「网络管理」中允许 Windows 定位和无线网络访问'
    : network?.wifi?.phase === 'address' ? '正在等待无线网卡分配网络地址'
    : network?.wifi?.reason || '';
  const guardSummary = !snapshot.settings.autoReconnect ? '自动重连已关闭，可随时手动检测或连接'
    : guardPaused && snapshot.connection.pauseReason === 'credentials' && network?.access === 'free' ? '免费网认证被拒绝，请核对学号和校园网密码'
    : guardPaused ? snapshot.connection.pauseReason ? pauseHints[snapshot.connection.pauseReason] : '守护已暂停，再次连接成功或恢复守护后继续'
    : waitingParameters ? '夜间节能中 · ' + quietMessage + ' · ' + quietReview
    : quiet ? snapshot.settings.reconnectIntervalSeconds > 300 ? '夜间节能中 · 低频检查' : '夜间节能中 · 每 5 分钟检查'
    : wifiMessage && (!connected || network?.wifi?.phase !== 'scanning') ? wifiMessage
    : portalNeedsCheck ? '正在重新确认校园网认证入口，确认后自动恢复守护'
    : wiredHandoff ? wiredHandoff
    : snapshot.recovery === 'waiting-address' ? '网线已接入，正在等待地址和路由' : network && network.state !== 'remembered'
    ? network.forgotten ? '已移除此网络，本次接入期间不再自动记住'
      : network.canRemember ? '当前网络已认证，暂时无法保存校园网记录'
      : network.state === 'candidate' ? '检测到疑似校园网，确认认证成功后自动开始守护'
      : network.state === 'wired' ? '可通过有线检测或连接，确认认证成功后自动开始守护'
      : network.state === 'paused' ? network.wifiBehavior === 'join' ? '正在等待符合偏好的校园 Wi-Fi' : '请先使用 Windows 连接校园 Wi-Fi，或在无线选项中开启主动连接'
      : networkStateLabel
    : !profile ? '正在读取宜宾校区认证信息' : guardActive ? `${network?.activeMedium === 'wireless' ? network.label + ' · ' + linkLabel : '已记住当前校园网'} · 守护中 · 每 ${snapshot.settings.reconnectIntervalSeconds} 秒检查` : connected ? '当前已在线，等待网络守护开始；无可用凭据时需手动连接。' : `自动重连已开启，等待首次成功认证；检测间隔 ${snapshot.settings.reconnectIntervalSeconds} 秒。`;

  const guardMessage = limit ? <DeviceLimitMessage limit={limit} foreground={Boolean(onlineForeground)} /> : shortText(guardSummary);
  const guardStyle = guardActive ? 'active' : guardPaused || limit || recheckDorm ? 'paused' : '';
  const limitHint = limit?.phase === 'manual'
    ? '刷新原「在线设备」页，核对 MAC、IP 和上线时间。只下线本机原连接，勿解绑，有疑问请取消'
    : limit?.reason ? shortText(limit.reason)
    : limit?.phase === 'exhausted' ? '本轮只检查认证状态。在校方认证页登录后，微连会恢复守护'
    : limit?.phase === 'waiting' && wirelessRetained && limit.canAssist ? '无线仍在线。请核对本机原无线会话，手动释放后可能短暂断网'
    : limit?.phase === 'waiting' ? '等待原连接释放，重试前会先检查是否已通过认证'
    : limit?.phase === 'uncertain' ? '暂时只检查连接状态，请勿重复下线'
    : wirelessRetained ? '当前无线仍在线，释放后可能短暂断网'
    : '若已通过认证，微连会直接恢复守护';
  const limitBanner = limit && state !== 'disconnecting' ? limit : null;
  const limitBadge = wirelessRetained ? statusLabels.connected : limitBanner && (limitBanner.phase === 'manual' || limitBanner.phase === 'waiting')
    ? <DeviceLimitMessage limit={limitBanner} foreground={Boolean(onlineForeground)} compact /> : '在线设备数受限';
  const bannerStatus = waitingParameters ? '等待认证参数' : quiet ? '等待校园网恢复' : limitBanner ? limitBadge
    : dorm ? recheckDorm ? '需要处理' : '正在核验' : recovery ? recoveryTitle : statusLabels[state];
  const bannerTitle = quiet ? '夜间节能中' : guardPaused ? '守护已暂停'
    : wirelessRetained ? (guardActive ? '无线守护中' : '无线已连接')
    : limitBanner ? handoffTitle(limitBanner) : guidance ? guidance.title : recovery ? recoveryTitle
    : connected ? (portalOverview?.status === 'ready' && portalOverview.name ? portalGreeting(portalOverview.name) : '已就绪，探索更大的世界')
    : state === 'error' ? '别着急，再检查一下连接' : state === 'checking' ? '正在检查校园网登录状态'
    : state === 'disconnecting' ? '正在注销校园网' : state === 'connecting' ? '正在为你建立连接' : '下一站，畅快的校园生活';
  const bannerMessage = quiet ? quietMessage : guardPaused ? guardSummary
    : limitBanner ? (wirelessRetained && limitBanner.phase !== 'manual' ? guardMessage : limitHint)
    : guidance ? guidance.message
    : recovery ? (recovery === 'reconnecting' ? '已确认认证中断，正在尝试恢复' : '正在复核当前校园网的认证状态')
    : state === 'idle' && !awaitingConfirmation && wifiMessage && !canDisconnect ? shortText(wifiMessage)
    : shortText(snapshot.connection.message || '连接校园网络后，使用你的账号完成认证');
  const handoffActions = limit?.canAssist && (limit.phase === 'waiting' || limit.phase === 'manual')
    ? <HandoffActions manual={limit.phase === 'manual'} disabled={inProgress}
        onAction={name => void action(async () => setSnapshot(await api.handoffAction(name)))} />
    : null;
  const connectLabel = state === 'connecting' ? '正在连接…' : !limit ? '连接校园网'
    : limit.phase === 'waiting' ? '立即重试' : limit.phase === 'exhausted' ? '重新检测' : limitLabels[limit.phase];
  const connectDisabled = inProgress || Boolean(limit && !['waiting', 'exhausted'].includes(limit.phase));
  const appearance = snapshot.settings.appearance;
  const palette = colorKey(appearance);
  const liquidGlass = appearance === 'liquid';
  const glassHint = snapshot.app.windowGlass ? '侧栏和顶栏透射桌面，正文保持实色' : '系统透明效果不可用，正在使用应用内玻璃';
  const intervalChanged = reconnectInterval !== String(snapshot.settings.reconnectIntervalSeconds);
  const canSaveInterval = intervalChanged && !requestBusy;
  const intervalEditor = <form className="settings-row interval-settings" noValidate onSubmit={event => {
    event.preventDefault();
    if (canSaveInterval) void saveReconnectInterval();
  }}>
    <div>
      <label className="settings-field-label" htmlFor="reconnect-interval">断连检测间隔（秒）</label>
      <p id="reconnect-interval-help">当前 {snapshot.settings.reconnectIntervalSeconds} 秒 · {guardInterval.min}–{guardInterval.max} 秒{tab !== 'overview' && <>，默认 {guardInterval.defaultSeconds} 秒，夜间节能或连续失败时会延长间隔</>}</p>
    </div>
    <div className="interval-editor">
      <div className="interval-controls">
        <input id="reconnect-interval" type="number" inputMode="numeric" min={guardInterval.min} max={guardInterval.max} step={1}
          value={reconnectInterval} disabled={busy} aria-invalid={Boolean(intervalError)}
          aria-describedby={intervalError ? 'reconnect-interval-help reconnect-interval-error' : 'reconnect-interval-help'}
          onChange={event => { setReconnectInterval(event.target.value); setIntervalError(''); }} />
        <button className="button secondary small" type="submit" disabled={!canSaveInterval}>保存间隔</button>
      </div>
      {intervalError && <p className="field-error" id="reconnect-interval-error" role="alert">{intervalError}</p>}
    </div>
  </form>;
  const accessControls = (compact: boolean) => {
    if (!network) return null;
    const { freeOnly, mode, wifiPreference, wifiBehavior } = network;
    const locked = inProgress || (!freeOnly && mode === 'wired');
    const row = compact ? 'wifi-option' : 'settings-row';
    const change = (apply: () => Promise<Snapshot>) => void action(async () => setSnapshot(await apply()));
    const modeHelp = freeOnly ? '纯学号只守护 CDUTYB-WEB，原接入偏好已保留'
      : mode === 'wireless' ? '有线认证成功后切回自动，保留主动连接设置'
      : mode === 'wired' ? '仅守护宿舍有线，不连接或认证 Wi-Fi' : '有线优先，网口断链后立即检查校园 Wi-Fi。选「无线守护」会开启主动连接';
    const wirelessControls = <>
      <div className={row}>
        <div><strong>主动连接校园 Wi-Fi</strong>{!compact && <p>宿舍 Wi-Fi 需先由 Windows 保存。开放的 CDUTYB-WEB 可直接尝试连接。关闭后跟随系统，纯学号与运营商账号分别记住开关。校方门户使用 HTTP，请确认网络可信</p>}</div>
        <Toggle label="主动连接校园 Wi-Fi" checked={(freeOnly || mode !== 'wired') && wifiBehavior === 'join'} disabled={locked}
          onChange={on => change(() => api.setWifiBehavior(on ? 'join' : 'authenticate'))} />
      </div>
      <div className={row}>
        <div><label className="settings-field-label" htmlFor="campus-wifi-mode">无线网络偏好</label>
          {!compact && <p>{freeOnly ? '使用纯学号和当前账号的校园网密码登录' : '宿舍优先时可从免费网切回已保存的宿舍 Wi-Fi。仅免费只限制无线选择，认证时自动去掉运营商后缀'}</p>}</div>
        <select id="campus-wifi-mode" className="settings-select" value={freeOnly ? 'free' : wifiPreference}
          disabled={locked || freeOnly} onChange={event => {
            const pref = event.target.value;
            if (pref === 'free' || pref === 'dorm' || pref === 'prefer-dorm') change(() => api.setWifiPreference(pref));
          }}>
          <option value="prefer-dorm">宿舍优先</option><option value="dorm">仅宿舍</option><option value="free">仅免费</option>
        </select>
      </div>
      {!freeOnly && <HandoffReadiness network={network}>
        <Toggle label="智能切网接续" checked={network.smartHandoff} disabled={locked || wifiPreference === 'free'}
          onChange={on => change(() => api.setSmartHandoff(on))} />
      </HandoffReadiness>}
    </>;
    return <div className={compact ? 'access-controls compact-access' : 'access-controls'}>
      <div className={compact ? 'quick-setting access-mode' : 'settings-row access-mode'}>
        <div><span className="settings-field-label" id="network-mode-title">{freeOnly ? '免费校园网' : '校园网接入'}</span>
          {compact && <WifiOptions open={wifiPopoverOpen} onOpenChange={setWifiPopoverOpen}
            preference={freeOnly ? 'free' : wifiPreference}
            wired={!freeOnly && mode === 'wired'} join={wifiBehavior === 'join'} freeOnly={freeOnly}>
            {wirelessControls}
          </WifiOptions>}
          {(!compact || freeOnly) && <p>{modeHelp}</p>}</div>
        {!freeOnly && <NetworkModePicker labelledBy="network-mode-title" segmented={appearance === 'gradient'} value={mode}
          disabled={inProgress} onChange={next => change(() => api.setNetworkMode(next))} />}
      </div>
      {!compact && wirelessControls}
      {!compact && <div className="settings-row">
        <div><strong>{network.label || networkStateLabel}</strong><p>{quiet || limit || guardPaused ? guardLabel : wifiMessage || guardLabel}</p></div>
        {(network.wifi?.issue === 'denied' || network.wifi?.reason.includes('权限')) && <button type="button" className="text-button" onClick={() => void action(() => api.openWifiPermissions())}>打开定位权限</button>}
      </div>}
    </div>;
  };
  const guardCard = <section className="card settings-card guard-card" aria-labelledby="guard-title">
    <div className="card-heading"><div className="section-title"><span className="icon-tile"><Radio size={20} /></span><div><h2 id="guard-title">网络守护</h2><p>成功连接后定期检查，确认断线时尝试恢复</p></div></div><span className={`badge ${guardActive ? 'subtle' : 'neutral'}`}>{guardLabel}</span></div>
    <div className="settings-row"><div><strong>断线自动重连</strong><p>使用本次连接的认证信息或已保存密码；无可用凭据时提示手动连接</p></div><Toggle label="断线自动重连" checked={snapshot.settings.autoReconnect} disabled={inProgress} onChange={value => void updateSettings({ autoReconnect: value })} /></div>
    {intervalEditor}
    {tab === 'network' && network && <>
      {accessControls(false)}
      <div className="settings-row"><div><strong>已记住的校园网</strong><p>通过校方认证并核实网卡后自动记住，手动移除后本次接入期间不再添加</p></div></div>
      {network.records.map(record => <div key={record.id} className="settings-row">
        <div><strong>{record.label}</strong><p>{record.type === 'wired' ? '有线' : '无线'} · {snapshot.profiles.find(item => item.id === record.profileId)?.name ?? '宜宾校区'}</p></div>
        <button type="button" className="button secondary small" disabled={inProgress} aria-label={'移除校园网记录 ' + record.label} onClick={() => void action(async () => setSnapshot(await api.forgetNetwork(record.id)), '已移除校园网记录。')}>移除</button>
      </div>)}
    </>}
    <div className="settings-row"><div><strong>当前守护</strong><p>{guardLabel}</p></div><button className="button secondary small" disabled={inProgress || (!snapshot.settings.autoReconnect && !snapshot.connection.reconnectPaused)} onClick={() => void action(async () => setSnapshot(await api.setGuardPaused(!snapshot.connection.reconnectPaused)))}>{snapshot.connection.reconnectPaused ? "恢复守护" : "暂停守护"}</button></div>
    <div className={`guard-status ${guardStyle}`}><ShieldCheck size={16} /><p>{guardMessage}<span>{limit ? limitHint : '手动注销或托盘暂停都会停止守护；再次连接成功或“恢复守护”后继续。服务器暂不可达时不会把状态未知当作断线'}</span></p></div>
    {handoffActions || recheckButton}
  </section>;

  const arrival = dinosaur.effects !== 'off' && (dinosaur.signalScene === 'success' || dinosaur.signalScene === 'restored')
    ? dinosaur.signalScene : undefined;
  const mascot = (scene = dinosaur.scene, preview = false) => <Dinosaur scene={scene} mode={prefs.characterMode} motion={dinosaur.motion} effects={dinosaur.effects} preview={preview}/>;
  const signal = <><SignalArtwork connected={connected} arrival={arrival} effects={dinosaur.effects}/>
    {prefs.characterMode !== 'off' && <div className="mascot-spot">{mascot()}</div>}</>;
  const settingsAppearanceCard = <section className="card settings-card" aria-labelledby="appearance-title">
    <div className="card-heading"><div className="section-title"><span className="icon-tile"><Palette size={20} /></span><div><h2 id="appearance-title">界面外观</h2><p>选择适合自己的校园网络空间</p></div></div><span className={`badge ${liquidGlass ? 'subtle' : 'neutral'}`}>{styles[appearance]}</span></div>
    <AppearancePicker value={appearance} disabled={busy} prefs={prefs} onChange={value => void changeAppearance(value)} />
    {liquidGlass && <p className="glass-description">{glassHint}</p>}
    {!liquidGlass && <div className="settings-row"><div><strong>明暗配色</strong><p>为{styles[appearance]}单独记住配色</p></div><select className="settings-select" aria-label="明暗配色" disabled={busy} value={prefs[palette]} onChange={e => void prefer({ [palette]: e.target.value as Preferences["theme"] })}><option value="light">浅色</option><option value="dark">深色</option><option value="system">跟随系统</option></select></div>}
    {(appearance === 'neumorphic' || appearance === 'gradient') && <PalettePicker appearance={appearance} prefs={prefs} disabled={busy} onChange={patch => void prefer(patch)} />}
    <div className="settings-row"><div><strong>角色表现</strong><p>{prefs.characterMode === "expressive" ? "试试点小恐龙的头、肚子和尾巴，看看它怎么回应" : prefs.characterMode === "simple" ? "关键状态动作和偶尔眨眼" : prefs.characterMode === "static" ? "保留角色，使用静态姿态" : "保留品牌图标和 Wi-Fi 轨道"}</p></div>
      <div className="mascot-option">{mascot("online", true)}<select className="settings-select" aria-label="角色表现" value={prefs.characterMode} onChange={e => void prefer({ characterMode: e.target.value as Preferences["characterMode"] })}>
        <option value="expressive">生动</option><option value="simple">简约</option><option value="static">静态</option><option value="off">关闭</option>
      </select></div>
    </div>
    <div className="settings-row"><div><strong>交互动效</strong>
      <p>{prefs.reducedMotion ? '减少动态效果已开启，保留所选档位' : prefs.interactionEffects === 'off'
        ? '关闭粒子和增强交互，角色表现单独设置' : prefs.interactionEffects === 'enhanced'
          ? '切页、按钮和弹窗随主题变化。连接成功时圆点绽开，断线恢复时信号逐级点亮' : '连接成功时绽开少量圆点，断线恢复时逐级点亮信号'}</p></div>
      <select className="settings-select" aria-label="交互动效" value={prefs.interactionEffects}
        onChange={e => void prefer({ interactionEffects: e.target.value as Preferences['interactionEffects'] })}>
        <option value="off">关闭</option><option value="light">轻量</option><option value="enhanced">增强</option>
      </select>
    </div>
    <div className="settings-row"><div><strong>减少动态效果</strong><p>关闭页面切换、流光与装饰动画</p></div><Toggle label="减少动态效果" checked={prefs.reducedMotion} onChange={reducedMotion => void prefer({ reducedMotion })}/></div>
  </section>;
  return <div className={`app-shell${switchFx ? ` ${switchFx}` : ''}`} data-acrylic={snapshot.app.windowGlass || undefined} data-character={prefs.characterMode} data-motion={prefs.interactionEffects}>
    <Sidebar tab={selectedTab} liquid={liquidGlass} acrylic={snapshot.app.windowGlass} unread={unreadCount} version={snapshot.app.version}
      onSelect={setTab} onHelp={openHelp} />

    <div className="main-shell">
      {liquidGlass && <GlassTopbar acrylic={snapshot.app.windowGlass} />}
      <header className="titlebar"><div className="breadcrumb"><span>工作空间</span><ChevronRight size={13} /><strong>{activeTab.label}</strong></div><div className="titlebar-right"><span className={`system-status ${connected ? 'is-online' : ''}`}><span />{`${platformName} 客户端`}</span><span className="titlebar-separator" /><div className="window-controls"><button title="最小化" aria-label="最小化" onClick={() => void api.windowAction('minimize')}><Minus size={15} /></button><button title="最大化或还原" aria-label="最大化或还原" onClick={() => void api.windowAction('maximize')}><Square size={12} /></button><button className="window-close" title="关闭窗口" aria-label="关闭窗口" onClick={() => void api.windowAction('close')}><X size={16} /></button></div></div></header>
      <main data-page={tab}>
        <div className={tab === 'overview' ? 'page-heading overview-heading' : 'page-heading'}>
          <div><div className="eyebrow">{tab === 'overview' ? 'STAY CONNECTED. STAY INSPIRED.' : tab === 'network' ? 'YOUR NETWORK, YOUR WAY.' : tab === 'messages' ? 'STAY IN THE LOOP.' : tab === 'logs' ? 'EVERY CONNECTION, IN SIGHT.' : tab === 'journal' ? 'THE JOURNEY SO FAR.' : 'MAKE YOURSELF AT HOME.'}</div>
            <h1>{tab === 'overview' ? '校园生活，即刻在线' : activeTab.label}<span className="heading-dot">.</span></h1>
            <p>{shortText(tab === 'overview' ? '让连接更轻松，把时间留给热爱的事' : tab === 'network' ? '管理账号、可信网络与断线恢复' : tab === 'messages' ? '校园网动态与开发者回复' : tab === 'logs' ? '查看认证与应用事件，快速定位连接问题。' : tab === 'journal' ? '版本记录、项目介绍与开发署名。' : '按你的习惯，安排每一次连接')}</p></div>
          {tab === 'overview' && <div className="overview-community">
            <button type="button" aria-label="校园网公告" className="overview-entry announcement-heading" onClick={() => setTab('messages')}>
              <span className="overview-entry-icon"><Megaphone size={17} /></span>
              <span className="announcement-heading-copy">
                <strong><span className="overview-entry-full">校园网公告</span><span className="overview-entry-short">公告</span></strong>
                <span>{school[0]?.title ?? notices[0]?.title ?? '查看公告'}</span>
              </span>
              <ChevronRight size={15} className="overview-entry-arrow" />
            </button>
            <button type="button" aria-label="给开发者留言" className="overview-entry feedback-heading" onClick={() => setFeedbackOpen(true)}>
              <span className="overview-entry-icon"><MessageSquareText size={17} /></span>
              <strong className="feedback-heading-label"><span className="overview-entry-full">给开发者留言</span><span className="overview-entry-short">留言</span></strong>
              <ChevronRight size={15} className="overview-entry-arrow" />
            </button>
          </div>}
          <div className="heading-actions">{tab === 'overview' ? <button className="button secondary small" disabled={inProgress || !profile} onClick={() => void checkNetwork()}><RefreshCw size={15} className={state === 'checking' || snapshot.connection.refreshing ? 'spin' : ''} />检测网络</button> : tab === 'logs' ? <button className="button secondary small" onClick={() => void action(() => api.exportDiagnostics())}><ArrowDownToLine size={14}/>导出诊断包</button> : tab === 'messages' ? <button className="button secondary small" onClick={() => setFeedbackOpen(true)}><MessageSquareText size={15}/>留言与回复</button> : null}</div>
        </div>
        {tab === 'overview' && <>
          {appearance !== 'gradient' && onlineSettings?.configured && <p className="presence-summary" role="status" title="合计参与统计的新旧版微连，同一安装只计一次"><Radio size={15} />{presenceSummary}</p>}
          <section className={`connection-banner ${connected ? 'connected' : ''}`} aria-label="网络状态" data-phase={dinosaur.signalScene === 'recovering' ? 'reconnecting' : recovery || state} data-effects={dinosaur.effects} data-arrival={arrival}>
            {appearance === 'gradient' && <RiverArtwork/>}
            <div className="banner-content">
              <div className="banner-statuses">
                <div className="badge status-badge"><span className={`status-dot ${inProgress || (dorm && !recheckDorm) ? 'pulse' : ''}`} />{bannerStatus}</div>
                {onlinePresence && <div className="badge status-badge" role="status"><span className="status-dot" />{onlinePresence.status === 'unavailable' ? '在线统计暂不可用' : onlinePresence.stale ? '在线统计同步中' : '反馈服务器已连接'}</div>}
              </div>
              <h2>{bannerTitle}</h2>
              <p>{bannerMessage}</p>
              {guardPaused ? <div className="guard-resume">
                <button type="button" className="button primary small" disabled={inProgress}
                  onClick={() => void action(async () => setSnapshot(await api.setGuardPaused(false)))}><ShieldCheck size={15} />恢复守护</button>
                {network?.activeMedium && <span><MediumIcon size={14} />{linkLabel}</span>}
              </div> : quiet ? <div className="banner-meta"><span><Moon size={14} />{quietHint}</span></div>
                : limitBanner && handoffActions ? handoffActions : <div className="banner-meta"><span><ShieldCheck size={14} />本地管理 · 安心连接</span><i /><span><MediumIcon size={14} />{connectionMedium}</span></div>}
            </div>{appearance === 'neumorphic' ? <div className="signal-console">{signal}</div> : signal}
          </section>

          {appearance === 'gradient' && <div className="stats-strip">
            <div><MediumIcon/><div><span>网络类型</span><strong>{linkLabel}</strong></div></div>
            <div><Monitor/><div><span>在线设备</span><strong>{deviceSummary}</strong></div></div>
            <div><Radio/><div><span>在线守护</span><strong className="presence-summary" role="status" title="合计参与统计的新旧版微连，同一安装只计一次">{!onlineSettings ? '统计服务暂不可用' : onlineSettings.configured ? presenceSummary : '统计服务未启用'}</strong></div></div>
          </div>}
          <div className="overview-grid">
            <section className={`card account-card ${canDisconnect ? 'session-card' : ''}`} aria-label={canDisconnect ? '校园网会话' : '校园网认证'}>
              {!profile ? <div className="auth-checking" role="status">正在读取宜宾校区认证信息</div> : quiet ? <div className="auth-checking auth-unconfirmed" role="status">
                <span className="auth-checking-icon"><Moon size={27} /></span>
                <h2>夜间节能中</h2>
                <p>{quietMessage}<br />{quietHint}</p>
                <button type="button" className="button secondary small" disabled={inProgress} onClick={() => void checkNetwork()}><RefreshCw size={15} />重新检测</button>
              </div> : dorm && !canDisconnect ? <div className="auth-checking auth-unconfirmed" role="status">
                <span className="auth-checking-icon">{recheckDorm ? <CircleHelp size={27} /> : <LoaderCircle size={28} className="spin" />}</span>
                <h2>{dorm.title}</h2>
                <p>{recheckDorm ? '核验通过前不会提交认证或下线设备' : '核验期间无需重复连接'}</p>
                {recheckButton}
              </div> : recovery ? <div className="auth-checking" role="status">
                <span className="auth-checking-icon"><LoaderCircle size={28} className="spin" /></span>
                <h2>{recoveryTitle}</h2>
                <p>{recovery === 'reconnecting' ? '认证恢复后会自动回到在线状态' : '正在查询当前设备是否已通过认证'}</p>
                <span>{profile.name}</span>
              </div> : canDisconnect ? <>
                <div className="card-heading"><div className="section-title"><span className={`icon-tile ${connected ? 'session-icon' : ''}`}><ShieldCheck size={20} /></span><div><h2>{connected ? '已登录校园网' : state === 'disconnecting' ? '正在注销校园网' : state === 'checking' ? '正在确认登录状态' : '登录状态待确认'}</h2><p>{connected ? '当前设备已通过认证' : '请刷新状态，或注销当前连接'}</p></div></div><span className="step-label">CAMPUS SESSION</span></div>
                <div className={`session-notice ${connected ? 'verified' : 'unconfirmed'}`} role="status">{connected ? <CheckCheck size={23} /> : inProgress ? <LoaderCircle size={23} className="spin" /> : <CircleHelp size={23} />}<p>{connected ? '当前设备已通过校园网认证' : shortText(snapshot.connection.message)}</p></div>
                <dl className="session-details"><div><dt>在线设备</dt><dd className="portal-device-status">
                  <span>{deviceSummary}</span>
                  <button type="button" className="text-button" onClick={refreshPortal} disabled={!portalSession || portalRefreshing}>刷新设备</button>
                  {limitBanner?.phase !== 'manual' && <button type="button" className="text-button" aria-haspopup="dialog" disabled={busy || !connected || !portalSession}
                    onClick={() => portalSession && setDeviceSession({ id: portalSession, account: snapshot.sessionUsername, selected: selectedUser })}>查看在线设备<ChevronRight size={13} /></button>}
                </dd></div><div><dt>所属校园</dt><dd>成都理工大学（宜宾校区）</dd></div><div><dt>认证状态</dt><dd className={connected ? 'session-status' : ''}>{connected ? <><span />已登录</> : state === 'disconnecting' ? '正在注销' : state === 'checking' ? '正在检查' : '待确认'}</dd></div><div><dt>网络类型</dt><dd>{linkLabel}</dd></div><div><dt>运营商</dt><dd>{network?.access === "free" ? "校内免费" : carrierName(currentUsername)}</dd></div><div><dt>当前账号</dt><dd>{currentUsername ? (<button type="button" className="text-button identity-button" aria-label="切换当前账号可见性" onClick={() => void toggleAccountVisibility()}>{snapshot.settings.accountVisibility === "full" ? currentUsername : maskAccount(currentUsername)}</button>) : '未确认'}</dd></div>{detectedPortalOrigin && <div><dt>认证入口</dt><dd title={detectedPortalOrigin}>{detectedPortalOrigin}</dd></div>}<div><dt>本机 IPv4</dt><dd>{localIpv4 ?? snapshot.connection.ip ?? "等待确认"}</dd></div><div><dt>上次检查</dt><dd>{snapshot.connection.checkedAt ? timeLabel(snapshot.connection.checkedAt) : "尚未检查"}</dd></div></dl>
                <div className="session-actions"><button type="button" className="button secondary" disabled={inProgress || !profile} onClick={() => void checkNetwork()}><RefreshCw size={16} className={state === 'checking' || snapshot.connection.refreshing ? 'spin' : ''} />刷新状态</button><button type="button" className="button disconnect-button" disabled={inProgress} onClick={() => void action(async () => setSnapshot(await api.disconnect()))}>{state === 'disconnecting' ? <LoaderCircle size={16} className="spin" /> : <Power size={16} />}{state === 'disconnecting' ? '正在注销…' : '注销校园网'}</button></div>
                {<div className="account-session-tools">
                  <button type="button" className="text-button" disabled={inProgress} onClick={openAccountSwitcher}>登录其他账号<ChevronRight size={14} /></button>
                  {activeSaveError && <button type="button" className="text-button" disabled={inProgress} onClick={() => void retryAccountSave()}>重试加密保存<KeyRound size={14} /></button>}
                </div>}
                {activeSaveError && <p className="account-save-error" role="status">{shortText(activeSaveError)}</p>}
                <p className="session-footnote">手动注销或托盘暂停会停止自动重连；再次连接成功或“恢复守护”后继续</p>
              </> : state === 'checking' ? <div className="auth-checking" role="status"><span className="auth-checking-icon"><LoaderCircle size={28} className="spin" /></span><h2>正在检查登录状态</h2><p>正在向校园网确认当前设备是否已认证<br />已登录时会自动显示在线状态</p><span>{profile?.name}</span></div> : awaitingConfirmation ? <div className="auth-checking auth-unconfirmed" role="status">
              <span className="auth-checking-icon"><CircleHelp size={27} /></span><h2>校园网状态待确认</h2>
              <p>{guidance?.message || shortText(snapshot.connection.message)}</p>
              <button type="button" className="button secondary small" disabled={inProgress} onClick={() => void checkNetwork()}><RefreshCw size={15} />重新检测</button>
              </div> : <>
              <div className="card-heading"><div className="section-title"><span className="icon-tile"><GraduationCap size={20} /></span><div><h2>连接校园网</h2><p>{hasHomeAccount ? '使用卡片上的账号完成认证' : '输入宜宾校区校园网账号与密码'}</p></div></div><span className="step-label">01 / CONNECT</span></div>
              <form onSubmit={event => { event.preventDefault(); void connect(); }}>
                <div className="campus-fixed"><GraduationCap size={18}/><strong>成都理工大学（宜宾校区）</strong><span>锐捷 ePortal</span></div>
                {hasHomeAccount ? <div className="home-saved-account"><SavedAccountCard key={homeAccount.username} {...accountCardProps} username={homeAccount.username} credential={homeAccount.credentialStatus} /></div> : <>
                <div className="input-row"><div><label className="field-label" htmlFor="username">校园网账号</label><input id="username" name="username" autoComplete="username" value={username} disabled={inProgress || canDisconnect} onChange={event => setUsername(event.target.value)} placeholder="学号或学号@cm" maxLength={200} /></div><div><label className="field-label" htmlFor="password">登录密码</label><div className="password-input"><input id="password" name="password" type={showPassword ? 'text' : 'password'} autoComplete="current-password" value={password} disabled={inProgress || canDisconnect} onChange={event => setPassword(event.target.value)} placeholder={snapshot.credentialStatus.needsRetry && !snapshot.credentialStatus.available ? '已保存，等待重新读取' : snapshot.credentialStatus.available && username === snapshot.settings.username ? '密码可用，留空使用' : '请输入校园网密码'} maxLength={1024} /><button type="button" aria-label={showPassword ? '隐藏密码' : '显示密码'} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button></div></div></div>
                <CarrierPicker username={username} onChange={setUsername} disabled={inProgress}/>
                </>}
                <div className="form-options">
                  {!hasHomeAccount && <label className="checkbox-label"><input type="checkbox" checked={remember} disabled={inProgress || canDisconnect} onChange={event => setRemember(event.target.checked)} />记住密码<LockKeyhole size={12} /></label>}
                  {(hasHomeAccount || snapshot.savedAccounts?.some(item => item.encrypted)) && <button type="button" className="text-button" disabled={inProgress} onClick={openAccountSwitcher}>登录其他账号<ChevronRight size={14} /></button>}
                  <button type="button" className="text-button" disabled={inProgress || !profile} onClick={() => void action(() => api.openPortal(profileId))}>打开认证页<ExternalLink size={12} /></button>
                </div>
                <button type="submit" className="button primary connect-button" disabled={connectDisabled}>{inProgress ? <LoaderCircle size={18} className="spin" /> : <Wifi size={19} />}{connectLabel}<ArrowRight size={17} /></button>
                {(!hasHomeAccount || homeAccount.credentialStatus.message) && <div className="form-footnote"><ShieldCheck size={13} />{shortText(hasHomeAccount ? homeAccount.credentialStatus.message : credentialSummary)}</div>}
                {homeAccount.credentialStatus.needsRetry && <button type="button" className="button secondary small credential-retry" disabled={busy} onClick={() => void (snapshot.selectedAccount ? retryAccountSave() : retrySavedCredentials())}><RefreshCw size={14} />{homeAccount.credentialStatus.storage === 'encrypted' ? '重试读取已保存密码' : '加密保存本次密码'}</button>}
              </form>
              </>}
            </section>

            <aside className="overview-side">
              <section className="card quick-card"><div className="compact-heading"><h2><Sparkles size={17} />连接偏好</h2><button title="更多设置" aria-label="更多设置" className="icon-button" onClick={() => setTab('network')}><MoreHorizontal size={18} /></button></div>
              {accessControls(true)}
              <div className="quick-setting"><div><strong>开机自启动</strong><p>{autoLaunchDescription}</p></div><Toggle label="开机自启动" checked={snapshot.settings.autoLaunch} onChange={value => void updateSettings({ autoLaunch: value })} disabled={inProgress || !snapshot.app.packaged} /></div><div className="quick-setting"><div><strong>启动后自动连接</strong><p>{needsStartupPassword ? '请先在网络管理保存账号密码' : '启动时先检测网络，确认未登录再认证'}</p></div><Toggle label="启动后自动连接" checked={snapshot.settings.autoConnect} onChange={value => void updateSettings({ autoConnect: value })} disabled={inProgress || !profile || needsStartupPassword} /></div><div className="quick-setting"><div><strong>断线自动重连</strong><p>成功连接后定期检测，确认断线时尝试恢复</p></div><Toggle label="断线自动重连" checked={snapshot.settings.autoReconnect} onChange={value => void updateSettings({ autoReconnect: value })} disabled={inProgress} /></div>
              {windowsDesktop && <div className="quick-setting quick-efficiency">
                <div><strong>效率模式</strong><p>进入托盘，继续守护校园网</p></div>
                <Toggle label="效率模式" checked={snapshot.settings.efficiencyMode} disabled={efficiencyPending || (snapshot.settings.efficiencyMode && inProgress)} onChange={value => void updateHomeEfficiency(value)} />
              </div>}
              {intervalEditor}
              <div className={`preference-tip guard-tip ${guardStyle}`}><span /><p>{guardMessage}</p></div></section>
              <OverviewSchemeCard name={profile?.name} protocol={profile && protocolLabel(profile.protocol)} version={profile?.version}
                portal={detectedPortalOrigin} showAuthor={canDisconnect && !recovery}
                onOpenAuthor={() => void action(() => api.openMaintainer())}
                onCopyAuthorEmail={email => void action(() => api.copyText(email), '邮箱已复制')}
                onManage={() => setTab('network')} />
            </aside>
          </div>

          <section className="card activity-card"><div className="compact-heading"><h2><Clock3 size={17} />最近活动</h2><button className="text-button muted" onClick={() => setTab('logs')}>查看全部<ChevronRight size={14} /></button></div><div className="log-list">{recentLogs.length ? recentLogs.map(entry => <LogRow entry={entry} key={entry.id} onInspect={setInspectedLog} />) : <div className="empty-inline">还没有连接记录，从第一次连接开始</div>}</div></section>
        </>}
        {tab === 'network' && <div className="settings-layout">
          <section className="card settings-card account-settings" aria-labelledby="account-settings-title">
            <div className="card-heading"><div className="section-title"><span className="icon-tile"><LockKeyhole size={20} /></span><h2 id="account-settings-title">校园网账号</h2></div></div>
            <div className="account-settings-body">
              <SavedAccountCard {...accountCardProps} />
              <div>
                <p className="account-settings-summary">{shortText(credentialSummary)}</p>
                <div className="account-settings-actions">
                  {(snapshot.credentialStatus.needsRetry || (snapshot.credentialStatus.storage === 'session' && snapshot.app.secureStorage)) && <button type="button" className="button secondary small" disabled={busy} onClick={() => void retrySavedCredentials()}><RefreshCw size={14} />{snapshot.credentialStatus.storage === 'encrypted' ? '重试读取已保存密码' : '加密保存本次密码'}</button>}
                  <button type="button" className="button primary small" disabled={busy} onClick={openManager}><KeyRound size={14} />管理账号密码</button>
                  {profile && <button type="button" className="button secondary small" disabled={inProgress} onClick={openAccountSwitcher}>切换账号<ChevronRight size={14} /></button>}
                  <button type="button" className="button secondary small" disabled={inProgress || (!snapshot.credentialStatus.available && !snapshot.credentialStatus.needsRetry && !snapshot.selectedAccount?.credentialStatus.available && !snapshot.savedAccounts?.some(item => item.encrypted))} onClick={() => void action(async () => { if (!window.confirm("清除微连保存的所有校园网密码并关闭自动连接？")) return; const value = await api.clearCredentials(); setSnapshot(value); setPassword(''); setRemember(false); })}><Trash2 size={14} />清除密码</button>
                </div>
              </div>
            </div>
            <div className="settings-row"><div><strong>添加其他账号</strong><p>可直接粘贴完整账号。首次添加纯学号时，默认主动连接免费网</p></div><button className="button secondary small" onClick={() => { openManager(); setManageUsername(""); setManageEditingUsername(true); }}>添加账号</button></div>
          </section>
          {guardCard}
          <Schedule quiet={prefs.quiet} update={quiet => void prefer({ quiet })}/>
        </div>}
        {tab === 'messages' && <div className="settings-layout">
          <section className="card settings-card"><div className="card-heading"><div className="section-title"><span className="icon-tile"><GraduationCap size={20}/></span><div><h2>校方公告</h2><p>摘录自学校官方认证门户</p></div></div><button className="text-button" onClick={openPortal}>查看原文<ExternalLink size={13}/></button></div>
            <div className="announcement-list">{school.length ? school.map(item => <NoticeDetail key={item.id} notice={item}/>) : <div className="empty-school">{mascot("letter")}<p className="community-note">登录校园网后自动读取校方公告</p></div>}</div>
          </section>
          <section className="card settings-card"><div className="card-heading"><div className="section-title"><span className="icon-tile"><Megaphone size={19}/></span><div><h2>微连开发者公告</h2><p>功能更新与服务通知</p></div></div></div>
      <div className="announcement-list">
        {notices.map(notice => <details key={notice.id + ':' + notice.revision} onToggle={event => { if (event.currentTarget.open) acknowledge(notice); }}>
          <summary>{unreadIds.includes(notice.id) && <span className="badge">新</span>} {notice.title}</summary>
          <p className="community-text">{notice.text}</p>
          <p className="community-receipt">有效至 <time dateTime={new Date(notice.endsAt).toISOString()}>{communityTime.format(notice.endsAt)}</time></p>
        </details>)}
        <details className="release-announcement" open>
          <summary>微连 v{firstRelease.version} 首版公告 · {firstRelease.title}</summary>
          <small>{firstRelease.date} · {author}</small>
          <ul>{firstRelease.items.map(item => <li key={item}>{item}</li>)}</ul>
        </details>
      </div>
          </section>
          <section className="card settings-card"><div className="settings-row"><div><strong>Windows 公告通知</strong><p>校方及开发者公告更新时发送系统通知，关闭后仍会在微连内显示公告</p></div><Toggle label="Windows 公告通知" checked={prefs.notices === 'system'} onChange={value => void prefer({ notices: value ? 'system' : 'app' })}/></div>
            <div className="settings-row"><div><strong>给开发者留言</strong><p>提交问题、建议，或查看本机留言与回复</p></div><button className="button secondary small" onClick={() => setFeedbackOpen(true)}>我的留言<ChevronRight size={14}/></button></div>
          </section>
        </div>}
        {tab === 'logs' && <section className="card full-log-card"><div className="compact-heading"><h2><Terminal size={18} />运行记录<span className="count-label">{snapshot.logs.length}</span></h2><div className="log-toolbar"><select aria-label="筛选日志" value={logFilter} onChange={event => setLogFilter(event.target.value)}><option value="all">全部类型</option><option value="info">信息</option><option value="success">成功</option><option value="warning">提醒</option><option value="error">错误</option></select><button className="button secondary small" onClick={() => void action(async () => { await api.copyText(filteredLogs.map(entry => `[${entry.time}] [${levelLabels[entry.level]}] ${entry.message}`).join('\n')); }, '日志已复制。')}><Copy size={14} />复制日志</button></div></div><div className="log-list">{filteredLogs.length ? filteredLogs.map(entry => <LogRow entry={entry} key={entry.id} onInspect={setInspectedLog} />) : <div className="empty-state">{prefs.characterMode === "off" ? <Terminal size={36} strokeWidth={1.3} /> : mascot("notes")}<h3>这里还很安静</h3><p>符合筛选条件的活动会显示在这里</p></div>}</div><div className="log-footer"><ShieldCheck size={14} />日志不记录密码，记录保留在当前会话中</div></section>}

        {tab === 'journal' && <div className="settings-layout">
          <section className="card settings-card">
            <div className="card-heading"><div className="section-title"><span className="icon-tile"><FileText size={20} /></span><div><h2>关于微连</h2><p>在宜宾，宜起连</p></div></div><span className="badge subtle">宜宾校区专版</span></div>
            <div className="settings-row"><div><strong>微连 We1Link</strong><p>专为成都理工大学宜宾校区打造的校园网络助手</p><p className="about-detail">{build.copyright}</p></div></div>
          </section>
          <section className="card settings-card">
            <div className="card-heading"><div className="section-title"><span className="icon-tile"><ShieldCheck size={20} /></span><div><h2>作者与许可</h2><p>项目维护与联系方式</p></div></div></div>
            <div className="settings-row"><div><strong>作者</strong><p>{author}</p></div></div>
            <div className="settings-row"><div><strong>项目维护</strong><p>{author} · wus21165@gmail.com</p></div><button className="text-button" onClick={() => void action(() => api.openMaintainer())}>维护者主页<ExternalLink size={13}/></button></div>
            <div className="settings-row"><div><strong>软件许可</strong><p>MIT License · 历史版权与第三方许可</p></div><button className="text-button" onClick={() => void action(() => api.openLicenses())}>查看许可<ExternalLink size={13}/></button></div>
          </section>
          <section className="card settings-card">
            <div className="card-heading"><div className="section-title"><span className="icon-tile"><Clock3 size={20} /></span><div><h2>版本记录</h2><p>微连的每一次更新</p></div></div></div>
            <div className="journal-list">{journalEntries.map(entry => <div className="journal-entry" key={entry.version}>
              <div className="journal-entry-head"><span className="badge subtle">v{entry.version}</span><strong>{entry === firstRelease ? "首版公告 · " : ""}{entry.title}</strong><span className="journal-date">{entry.date}</span></div>
              <ul>{entry.items.map(item => <li key={item}>{item}</li>)}</ul>
            </div>)}</div>
          </section>
        </div>}
        {tab === 'settings' && <div className="settings-layout">{settingsAppearanceCard}{guardCard}<section className="card settings-card"><div className="card-heading"><div className="section-title"><span className="icon-tile"><Monitor size={20} /></span><div><h2>启动与窗口</h2><p>让微连 We1Link配合你的使用习惯</p></div></div></div>{[
          { key: 'autoLaunch' as const, title: '开机自启动', description: isMac ? '登录 macOS 后自动启动应用。安装版可用。' : '登录系统后自动启动应用。安装版可用。' },
          { key: 'autoConnect' as const, title: '启动后自动连接', description: '需先成功保存账号密码；启动时先检测认证状态。' },
          { key: 'minimizeToTray' as const, title: '关闭时最小化到托盘', description: '点击关闭按钮后在后台保留，可从系统托盘退出。' },
        ].map(item => <div className="settings-row" key={item.key}><div><strong>{item.title}</strong><p>{shortText(item.description)}</p></div><Toggle label={item.title} checked={snapshot.settings[item.key]} disabled={inProgress || (item.key === 'autoConnect' && needsStartupPassword || item.key === 'autoLaunch' && !snapshot.app.packaged)} onChange={value => void updateSettings({ [item.key]: value })} /></div>)}
          {windowsDesktop && <div className="settings-row"><div><strong>效率模式</strong><p>{snapshot.settings.minimizeToTray ? '关闭到托盘时释放界面内存，重新打开时恢复窗口' : '开启「关闭时最小化到托盘」后可使用'}</p></div><Toggle label="效率模式" checked={snapshot.settings.efficiencyMode} disabled={inProgress || !snapshot.settings.minimizeToTray} onChange={value => void updateSettings({ efficiencyMode: value })} /></div>}
        </section>
          <section className="card settings-card" aria-labelledby="diagnostics-title">
            <div className="card-heading"><div className="section-title"><span className="icon-tile"><ArrowDownToLine size={20} /></span><div><h2 id="diagnostics-title">诊断与帮助</h2><p>本机守护记录与诊断包</p></div></div></div>
            <div className="settings-row"><div><strong>本机守护诊断</strong>
              <p>仅记录事件时间、类别、网络类型和次数，不上传，也不加入诊断包</p>
              <p>保留最近 48 小时，最多 4 MiB。关闭时自动清空</p>
              {guardJournal === null ? <p role="status">无法读取诊断设置，请重新进入应用设置</p>
                : guardJournal?.available === false && <p role="status">存储暂不可用，已暂停记录。请检查磁盘空间与权限后重试</p>}
            </div><Toggle label="本机守护诊断" checked={Boolean(guardJournal?.enabled)} disabled={busy || !guardJournal}
              onChange={enabled => void updateGuardJournal(enabled)} /></div>
            <div className="settings-row"><div><strong>清空本机诊断记录</strong><p>保留当前开关状态和本次运行的活动日志</p></div>
              <button type="button" className="button secondary small" disabled={busy || !guardJournal} onClick={() => void updateGuardJournal()}><Trash2 size={14} />清空诊断记录</button></div>
            <div className="settings-row"><div><strong>导出诊断包</strong><p>包含应用信息、网络概况与本次运行的脱敏日志，不含密码，分享前请检查内容</p></div><button className="button secondary small" disabled={inProgress} onClick={() => void action(async () => { const result = await api.exportDiagnostics(); if (!result.canceled) setToast({ message: '诊断包已导出。', error: false }); })}><ArrowDownToLine size={14} />导出诊断包</button></div>
          </section>
          <section className="card settings-card"><div className="card-heading"><div className="section-title"><span className="icon-tile"><ShieldCheck size={20}/></span><h2>隐私与统计</h2></div></div>
            <div className="settings-row"><div><strong>隐藏部分学号</strong><p>仅影响本机界面中的账号显示</p></div><Toggle label="隐藏部分学号" checked={snapshot.settings.accountVisibility === "masked"} onChange={() => void toggleAccountVisibility()}/></div>
            <PrivacyDetails />
            {onlineSettings && <><div className="settings-row"><div>
              <strong>参与在线统计</strong>
              <p>约每 2 分钟发送随机安装标识，同一安装只计一次。关闭即停止上报，已有记录在 5 分钟内过期</p>
              <p role="status">{onlineReportLabel(onlineSettings, snapshot)}{onlineSettings.lastReportedAt && <>
                {' · '}最近成功上报 <time dateTime={onlineSettings.lastReportedAt}>{dateTimeLabel(onlineSettings.lastReportedAt)}</time>
              </>}</p>
            </div><Toggle label="参与在线统计" checked={onlineSettings.participating} disabled={savingParticipation} onChange={value => void setParticipation(value, onlineSettings.presenceScope)} /></div>
            <div className="settings-row"><div><strong>统计范围</strong>
              <p>仅限已核实登录的校园 Wi-Fi 和有线网络。选择「登录期间」后，即使守护关闭或暂停也会上报</p>
            </div><select className="settings-select" aria-label="统计范围" value={onlineSettings.presenceScope} disabled={savingParticipation}
              onChange={event => void setParticipation(onlineSettings.participating, event.target.value as PresenceScope)}>
              <option value="guard">仅守护时</option><option value="authenticated">登录期间</option>
            </select></div></>}
          </section>
          <section className="about-card"><div className="brand-icon"><img src="./brand.svg" alt=""/></div><div><h2>微连 We1Link</h2><p>面向成都理工大学（宜宾校区）的校园网连接工具 · v{snapshot.app.version}</p><p className="about-detail">{snapshot.app.packaged ? `${platformName} 安装版` : '开发模式'} · 作者 {author} · MIT License</p></div><button className="text-button" onClick={() => setHelp(true)}>使用帮助<ArrowRight size={15} /></button></section></div>}

        <footer className="page-footer"><span><span className="footer-mark">⌁</span> 简单连接，自在校园</span><span>MADE FOR YOUR CAMPUS <span className="footer-dot">✦</span></span></footer>
      </main>
    </div>

    {toast && <div className={`toast ${toast.error ? 'error' : ''}`} role="alert">{toast.error ? <CircleHelp size={19} /> : <Check size={19} />}<span>{shortText(toast.message)}</span><button aria-label="关闭提示" onClick={() => setToast(null)}><X size={16} /></button></div>}
    {devicesOpen && deviceSession && <Modal titleId="device-manager-title" className="device-manager" onClose={() => setDeviceSession(undefined)}>
      <DeviceManager sessionId={deviceSession.id} profileId={profileId} onClose={() => setDeviceSession(undefined)} onChanged={refreshPortal} />
    </Modal>}
    <FeedbackDialog open={feedbackOpen} foreground={Boolean(onlineForeground)} onClose={() => setFeedbackOpen(false)} onDraftChange={setFeedbackHasDraft} />
    {upgradeDialog && <Modal titleId="upgrade-title" className="upgrade-reader" busy={confirmingUpgrade} onClose={() => void confirmUpgrade()}>
      <header className="upgrade-hero">
        <div className="upgrade-heading">
          <div className="upgrade-version"><span>v{upgradeDialog.from}</span><ArrowRight size={15}/><strong>v{upgradeDialog.to}</strong></div>
          <h2 id="upgrade-title" data-initial-focus tabIndex={-1}>微连已更新完成</h2>
        </div>
        <div className="upgrade-orbit">{prefs.characterMode === 'off' ? <Wifi size={44}/> : mascot('success')}<Sparkles size={17}/></div>
        <button className="upgrade-close" aria-label="关闭更新说明" disabled={confirmingUpgrade} onClick={() => void confirmUpgrade()}><X size={17}/></button>
      </header>
      <div className="upgrade-content" role="region" aria-label="更新内容" tabIndex={0}>
        {upgradeEntries(upgradeDialog.from, upgradeDialog.to).map(entry => <section key={entry.version} data-version={entry.version}>
          <h3><span>v{entry.version}</span>{entry.title}</h3>
          <ul>{entry.items.map(item => <li key={item}>{item}</li>)}</ul>
        </section>)}
      </div>
      <footer className="upgrade-actions">
        <button className="text-button" disabled={confirmingUpgrade} onClick={() => void confirmUpgrade(true)}><FileText size={15}/>查看开发日志<ChevronRight size={14}/></button>
        <button className="button primary" disabled={confirmingUpgrade} onClick={() => void confirmUpgrade()}><Check size={16}/>知道了</button>
      </footer>
    </Modal>}
    {pending && noticeDialog && <Modal key={pending.keys[0]} titleId="announcement-dialog-title" onClose={deferNotices} className="notice-reader">
      <header className="notice-source">
        <span className="notice-emblem">{'source' in noticeDialog ? <GraduationCap size={22}/> : <Megaphone size={20}/>}</span>
        <div>
          <h2 id="announcement-dialog-title" data-initial-focus tabIndex={-1}>{'source' in noticeDialog ? '校方公告更新' : '微连开发者公告'}</h2>
          <small>{'source' in noticeDialog ? '摘录自学校官方认证门户' : '来自 ' + author}</small>
        </div>
        <span className="notice-progress" aria-label="阅读进度">{pending.total - pending.keys.length + 1} / {pending.total}</span>
        <button className="notice-close" type="button" aria-label="稍后阅读" title="稍后阅读" onClick={deferNotices}><X size={17}/></button>
      </header>
      <article tabIndex={0} className="notice-body">
        <h3>{noticeDialog.title}</h3>
        <time>{'source' in noticeDialog ? '收录于 ' + communityTime.format(noticeDialog.updatedAt) : '发布于 ' + communityTime.format(noticeDialog.startsAt)}</time>
        <p>{'source' in noticeDialog ? noticeDialog.text.slice(noticeDialog.title.length).trim() : noticeDialog.text}</p>
        {'source' in noticeDialog && <SchoolImages notice={noticeDialog}/>}
      </article>
      <footer className="notice-actions">
        <button type="button" className="text-button" onClick={() => { deferNotices(); setTab('messages'); }}><MessageSquareText size={15}/>查看消息中心</button>
        <button type="button" className="button primary" onClick={() => {
          if ('source' in noticeDialog) void api.readSchoolNotice(noticeDialog.id).catch(() => {});
          else acknowledge(noticeDialog);
        }}>{pending.keys.length > 1 ? <>下一条 <ArrowRight size={15}/></> : <>知道了 <Check size={15}/></>}</button>
      </footer>
    </Modal>}
    {inspectedLog && <ResponseDialog entry={inspectedLog} onClose={() => setInspectedLog(null)} />}
    {help && <Modal titleId="help-title" onClose={() => setHelp(false)}><h2 id="help-title">使用帮助</h2>
      <div className="help-step"><div><strong>接入校园网</strong><p>选「无线守护」会开启主动连接。宿舍 Wi-Fi 需由 Windows 保存。开放的 CDUTYB-WEB 可直接尝试连接，失败时再手动连接一次。可在「无线选项」关闭主动连接</p></div></div>
      <div className="help-step"><div><strong>填写账号</strong><p>宿舍网使用完整账号，移动 @cm、联通 @cu、电信 @ct。免费网用纯学号和当前账号的密码认证。若提示待认证，请在首页点击「连接校园网」</p></div></div>
      <div className="help-step"><div><strong>网络故障</strong><p>USB 共享上网时，浏览器可能打不开校方页面。请先在微连检测网络，查看活动日志。手动注销后可在网络管理恢复守护</p><p>网络服务投诉电话 0831-6166206 · 科教网络运维报修小程序</p></div></div>
      <div className="modal-actions"><button className="button secondary" onClick={openPortal}>打开认证页</button><button className="button primary" onClick={() => setHelp(false)}>知道了</button></div>
    </Modal>}
    {accountSwitchOpen && <Modal titleId="account-switch-title" className="account-switch-modal" onClose={() => setAccountSwitchOpen(false)} busy={busy} error={toast?.error ? shortText(toast.message) : undefined}>
      <h2 id="account-switch-title">登录其他账号</h2>
      <p>{profile?.name}</p>
      <AccountSwitcher snapshot={snapshot} currentUsername={currentUsername} busy={busy} onClose={() => setAccountSwitchOpen(false)}
        onConnect={(input, replace) => submitAccount({ profileId, parameters, ...input, replace })}
        onSetStartup={async username => { setToast(null); const result = await action(() => api.setStartupAccount(username)); if (result) { setSnapshot(result); setRemember(result.settings.rememberPassword); } }}
        onRetrySave={retryAccountSave} />
    </Modal>}
    {manageOpen && <Modal titleId="manage-title" className="account-manager" onClose={closeManager} small busy={busy} error={toast?.error ? shortText(toast.message) : undefined}>
      <button type="button" className="modal-close icon-button" aria-label="关闭密码管理" disabled={busy} onClick={closeManager}><X size={19} /></button>
      <h2 id="manage-title">管理账号与密码</h2>
      <p>{shortText(credentialSummary)}</p>
      {snapshot.settings.username && <SavedAccountCard {...accountCardProps} compact />}
      <div className="account-manager-grid">
        {manageEditingUsername ? <div><label className="field-label" htmlFor="manage-username">校园网账号</label><input id="manage-username" name="manage-username" autoComplete="username" autoFocus={Boolean(snapshot.settings.username)} value={manageUsername} onChange={event => setManageUsername(event.target.value)} placeholder="请输入学号 / 认证账号" maxLength={200} /></div> :
          <button type="button" className="text-button account-manager-edit" disabled={busy} onClick={() => setManageEditingUsername(true)}>修改账号<ChevronRight size={13} /></button>}
        {manageEditingUsername && <CarrierPicker username={manageUsername} onChange={setManageUsername} disabled={busy}/>}
        <div><label className="field-label" htmlFor="manage-password">登录密码</label><div className="password-input"><input id="manage-password" name="manage-password" type={manageShowPassword ? 'text' : 'password'} autoComplete="off" value={managePassword} onChange={event => setManagePassword(event.target.value)} placeholder={snapshot.credentialStatus.storage === 'encrypted' ? '已有保存，输入新密码将覆盖' : '请输入校园网密码'} maxLength={1024} /><button type="button" aria-label={manageShowPassword ? '隐藏密码' : '显示密码'} onClick={() => setManageShowPassword(!manageShowPassword)}>{manageShowPassword ? <EyeOff size={16} /> : <Eye size={16} />}</button></div></div>
        <label className="checkbox-label credential-choice"><input type="checkbox" checked={manageRemember} disabled={busy || !snapshot.app.secureStorage} onChange={event => setManageRemember(event.target.checked)} />记住密码（系统加密，重启后可用）</label>
      </div>
      <div className="modal-actions"><button type="button" className="button secondary" disabled={busy} onClick={closeManager}>取消</button><button type="button" className="button primary" disabled={busy} onClick={() => void saveManagedCredentials()}><KeyRound size={15} />保存账号密码</button></div>
    </Modal>}
  </div>;
}
