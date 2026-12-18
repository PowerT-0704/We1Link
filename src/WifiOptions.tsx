import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { ArrowRight, ChevronDown, ShieldCheck, Wifi, X } from 'lucide-react';
import type { CampusNetworkView, WifiPreference } from './types';
import { handoffLabels, handoffState } from './wifiGuidance';

export function HandoffReadiness({ network, children }: { network: CampusNetworkView; children: ReactNode }) {
  const status = (to: 'wired' | 'wireless') => {
    const state = handoffState(network, to);
    return <dd data-status={state}>{handoffLabels[state]}</dd>;
  };
  const check = network.handoffCheck?.state;
  return <div className="handoff-setting">
    <div className="handoff-switch"><strong>智能切网接续</strong>{children}</div>
    <p>{network.mode === 'wired' ? '仅有线模式下不切网，已保留原偏好'
      : network.wifiPreference === 'free' ? '仅免费模式下不接续宿舍无线，已保留原偏好'
      : !network.smartHandoff ? '已关闭。设备满额时，请手动处理本机原连接'
      : check === 'failed' ? '未能核实本机原会话。校方提示满额时，请手动核对在线设备'
      : check === 'ready' ? '校方提示满额时，仅自动下线唯一匹配的本机原连接。切换时可能短暂断网'
      : '仅限宿舍有线与 WIFI-STU 互切。连接后自动核实本机原会话'}</p>
    {network.smartHandoff && network.mode !== 'wired' && network.wifiPreference !== 'free' && <>
      <dl aria-label="接续能力" aria-live="polite">
        <div><dt>有线 <ArrowRight size={12}/> WIFI-STU</dt>{status('wireless')}</div>
        <div><dt>WIFI-STU <ArrowRight size={12}/> 有线</dt>{status('wired')}</div>
      </dl>
      {check === 'ready' && <p className="handoff-proof"><ShieldCheck size={13}/>本机原会话已核实</p>}
    </>}
  </div>;
}

interface WifiOptionsProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preference: WifiPreference;
  wired: boolean;
  join: boolean;
  freeOnly: boolean;
  children: ReactNode;
}

// The native popover lives in the top layer, outside the card's clipping and
// backdrop effects. It also owns Escape, light dismiss and the tab sequence.
export function WifiOptions({ open, onOpenChange, preference, wired, join, freeOnly, children }: WifiOptionsProps) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const lastControl = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const popup = panel.current!;
    const change = () => onOpenChange(popup.matches(':popover-open'));
    popup.addEventListener('toggle', change);
    return () => {
      popup.removeEventListener('toggle', change);
      onOpenChange(false);
    };
  }, [onOpenChange]);
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current!;
    const popup = panel.current!;
    const place = () => {
      if (!popup.matches(':popover-open')) return;
      const anchor = button.getBoundingClientRect();
      const { width, height } = popup.getBoundingClientRect();
      const top = document.querySelector('.titlebar')?.getBoundingClientRect().bottom ?? 0;
      if (anchor.bottom <= top || anchor.top >= innerHeight) {
        popup.hidePopover();
        return;
      }
      const y = anchor.bottom + height + 18 <= innerHeight ? anchor.bottom + 8 : anchor.top - height - 8;
      popup.style.left = Math.max(10, Math.min(anchor.right - width, innerWidth - width - 10)) + 'px';
      popup.style.top = Math.max(top + 8, Math.min(y, innerHeight - height - 10)) + 'px';
    };
    const dismiss = () => {
      if (popup.matches(':popover-open')) popup.hidePopover();
    };
    const focusMoved = (event: FocusEvent) => {
      if (event.target !== button && !popup.contains(event.target as Node)) dismiss();
    };
    place();
    popup.querySelector<HTMLElement>('[role=switch]:enabled,select:enabled')?.focus({ preventScroll:true });
    if (!popup.contains(document.activeElement)) popup.querySelector('button')?.focus({ preventScroll:true });
    const observer = new ResizeObserver(place);
    observer.observe(popup);
    observer.observe(button);
    window.addEventListener('resize', place);
    document.addEventListener('scroll', place, true);
    document.addEventListener('focusin', focusMoved);
    window.addEventListener('blur', dismiss);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      document.removeEventListener('scroll', place, true);
      document.removeEventListener('focusin', focusMoved);
      window.removeEventListener('blur', dismiss);
    };
  }, [open]);
  // A settings save temporarily disables its control and drops keyboard focus.
  useLayoutEffect(() => {
    const last = lastControl.current;
    if (open && document.activeElement === document.body && panel.current?.matches(':popover-open') && last?.matches(':enabled')) {
      last.focus({ preventScroll:true });
    }
  });
  const label = { 'prefer-dorm': '宿舍优先', dorm: '仅宿舍', free: '仅免费' }[preference];
  const summary = wired ? '仅有线' : (join ? '主动连接' : '跟随系统') + ' · ' + label;
  return <>
    <button type="button" ref={trigger} className="wifi-summary" popoverTarget="wifi-options"
      aria-haspopup="dialog" aria-expanded={open} aria-label={'无线选项 · ' + summary}>
      <Wifi size={13}/>{summary}<ChevronDown size={13}/>
    </button>
    <div ref={panel} id="wifi-options" popover="auto" role="dialog" aria-labelledby="wifi-title" className="wifi-panel"
      onFocus={event => { lastControl.current = event.target; }}>
      <div className="wifi-heading"><h3 id="wifi-title"><Wifi size={16}/>无线选项</h3>
        <button className="icon-button" type="button" aria-label="关闭无线选项"
          popoverTarget="wifi-options" popoverTargetAction="hide"><X size={15}/></button>
      </div>
      {children}
      <p>{wired ? '切换到自动或无线守护后可调整无线选项'
        : !join ? '由 Windows 连接 Wi-Fi，微连不主动切换网络'
        : freeOnly ? '自动连接开放的 CDUTYB-WEB，认证使用纯学号和校园网密码'
        : preference === 'dorm' ? '只连接 Windows 已保存的宿舍 Wi-Fi'
        : preference === 'free' ? '可直接连接开放的 CDUTYB-WEB，认证时自动去掉运营商后缀'
        : '优先连接已保存的宿舍 Wi-Fi，找不到时尝试开放的 CDUTYB-WEB'}</p>
    </div>
  </>;
}
