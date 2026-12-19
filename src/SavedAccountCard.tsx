import { Eye, EyeOff, Shield, ShieldCheck, UserRound } from 'lucide-react';
import type { AccountVisibility, CredentialStatus } from './types';

export function maskAccount(username: string) {
  const separator = username.lastIndexOf('@');
  const suffix = separator > 0 ? username.slice(separator) : '';
  const account = Array.from(suffix ? username.slice(0, separator) : username);
  if (account.length <= 5) return `••••${suffix}`;
  return `${account.slice(0, 2).join('')}••••${account.slice(-3).join('')}${suffix}`;
}

interface SavedAccountCardProps {
  username: string;
  profileName?: string;
  credential: CredentialStatus;
  visibility: AccountVisibility;
  onToggleVisibility: () => void;
  compact?: boolean;
  disabled?: boolean;
}

export function SavedAccountCard({ username, profileName, credential, visibility, onToggleVisibility, compact, disabled }: SavedAccountCardProps) {
  const full = visibility === 'full';
  const waiting = credential.storage === 'encrypted' && !credential.available;
  const status = waiting ? '等待重读' : credential.storage === 'encrypted' ? '系统加密' : credential.storage === 'session' ? '仅本次运行' : '未保存密码';

  return <article className={`saved-account-card${compact ? ' compact' : ''}`} aria-label="校园网账号卡片">
    <div className="saved-account-face">
      <div className="saved-account-emblem" aria-hidden="true"><UserRound size={compact ? 18 : 24} strokeWidth={1.55} /></div>
      <div className="saved-account-identity">
        <div className="saved-account-label">校园网账号</div>
        <div className="saved-account-name" dir="auto">{username ? (full ? username : maskAccount(username)) : '尚未保存账号'}</div>
      </div>
      <div className="saved-account-details">
        <span className="saved-account-profile">{profileName || '未选择连接方案'}</span>
        <span className="saved-account-status" data-tone={waiting ? 'warning' : credential.storage === 'encrypted' ? 'secure' : 'neutral'}>
          {credential.storage === 'encrypted' && !waiting ? <ShieldCheck size={13} aria-hidden="true" /> : <Shield size={13} aria-hidden="true" />}{status}
        </span>
      </div>
      {username && <button className="icon-button saved-account-visibility" type="button" aria-label="完整显示校园网账号" aria-pressed={full} title={full ? '遮住账号中段' : '完整显示账号'} aria-disabled={disabled || undefined} onClick={onToggleVisibility}>
        {full ? <EyeOff size={17} aria-hidden="true" /> : <Eye size={17} aria-hidden="true" />}
      </button>}
    </div>
  </article>;
}
