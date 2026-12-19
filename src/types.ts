export type ConnectionState = 'idle' | 'checking' | 'connecting' | 'connected' | 'disconnecting' | 'error';
export interface ProfileField { key: string; label: string; default?: string; placeholder?: string; options?: { label: string; value: string }[] }
export interface Profile { id: string; name: string; description: string; version: string; author: string; homepage: string; builtin: boolean; protocol: string; fields?: ProfileField[]; portalDiscovery?: { url: string }; archived?: boolean }
export type AccountVisibility = 'masked' | 'full';
export type Appearance = 'neumorphic' | 'gradient' | 'liquid' | 'glass';
export type NeumorphicPaletteId = 'default' | 'pink' | 'violet';
export type PaletteId = NeumorphicPaletteId | 'mint' | 'apricot';
export type ColorMode = 'light' | 'dark' | 'system';
export type CharacterMode = 'expressive' | 'simple' | 'static' | 'off';
export type InteractionEffects = 'off' | 'light' | 'enhanced';
export interface Settings { profileId: string; username: string; rememberPassword: boolean; autoLaunch: boolean; autoConnect: boolean; autoReconnect: boolean; reconnectIntervalSeconds: number; minimizeToTray: boolean; efficiencyMode: boolean; appearance: Appearance; accountVisibility: AccountVisibility; parameters: Record<string, string> }
export interface CredentialStatus { storage: 'encrypted' | 'session' | 'none'; available: boolean; needsRetry: boolean; message: string }
export interface CredentialInput { username: string; password: string; rememberPassword?: boolean }
export type PresenceScope = 'guard' | 'authenticated';
export type OnboardingInput = CredentialInput & { privacyAcknowledged: true; participate: boolean; presenceScope: PresenceScope; rememberPassword: boolean; reconnectIntervalSeconds: number; networkMode: NetworkMode; appearance: Appearance };
export type PortalOverview = ({ status: 'ready'; name: string | null; account?: string; deviceCount: number | null } | { status: 'unavailable' }) & { localAddress?: string };
export interface DeviceList {
  token: string;
  devices: { key: string; ip: string; mac: string; startedAt: string; local: boolean; localMedium: 'wired' | 'wireless' | null; locked: boolean }[];
  canManage: boolean;
  canBatch: boolean;
}
export interface DeviceResult { key: string; status: 'removed' | 'offline' | 'pending' | 'skipped' | 'failed' }
export interface RequestDiagnostic { method: string; url: string; redirectTo?: string; redirectDecision?: string; status?: number; statusText?: string; contentType?: string; durationMs: number; responseBody: string; truncated: boolean }
export interface LogEntry { id: string; time: string; level: 'info' | 'success' | 'warning' | 'error'; message: string; details?: { code: string; reason?: string; requests: RequestDiagnostic[] } }
export type NetworkMode = 'auto' | 'wired' | 'wireless';
export type WifiBehavior = 'authenticate' | 'join';
export type WifiPreference = 'prefer-dorm' | 'dorm' | 'free';
export interface CampusNetworkView {
  access: CampusAccessType;
  loginName?: string;
  trusted: boolean;
  forgotten?: boolean;
  mode: NetworkMode;
  wifiBehavior: WifiBehavior;
  wifiPreference: WifiPreference;
  smartHandoff: boolean;
  handoffReady: { wired: boolean; wireless: boolean };
  handoffCheck?: { to: 'wired' | 'wireless'; state: 'checking' | 'retrying' | 'ready' | 'failed' };
  handoffIdentified: boolean;
  handoffAdapterMatched?: boolean;
  freeOnly: boolean;
  activeMedium: 'wired' | 'wireless' | null;
  wifi: { phase: 'idle' | 'scanning' | 'connecting' | 'address' | 'cooldown' | 'blocked'; target: string; reason: string;
    issue: 'denied' | 'unavailable' | 'unsafe' | null; checkingWired: boolean };
  wireConnected: boolean | null;
  state: 'unavailable' | 'remembered' | 'candidate' | 'paused' | 'wired' | 'wired-route' | 'wired-required' | 'wireless-blocked';
  label: string;
  canRemember: boolean;
  records: { id: string; label: string; type: 'wired' | 'wireless'; profileId: string }[];
}
export interface SavedCampusAccount { username: string; startup: boolean; encrypted: boolean }
export type HandoffAction = 'assist' | 'continue' | 'cancel' | 'devices';
export interface DeviceLimit {
  medium: 'wired' | 'wireless';
  active: boolean;
  attempts: number;
  maxAttempts: number;
  retryAt: number | null;
  phase: 'waiting' | 'checking' | 'exhausted' | 'verifying' | 'releasing' | 'confirming' | 'manual' | 'recovering' | 'uncertain';
  manualUntil?: number;
  reason?: string;
  canAssist?: boolean;
}
export type PauseReason = 'manual' | 'logout' | 'credentials' | 'locked' | 'subscription' | 'unbound' | 'unknown' | 'captcha' | 'failures' | 'device-limit';
export interface Snapshot { preferences: Preferences; recovery: NetworkRecoveryState; quietReason?: 'free-parameters'; freeParametersMissing?: boolean; freeNeedsLogin?: boolean; dormReadiness?: 'identifying' | 'rechecking' | 'unconfirmed'; deviceLimit?: DeviceLimit; savedAccounts?: SavedCampusAccount[]; selectedAccount?: { username: string; credentialStatus: CredentialStatus } | null; sessionUsername?: string; portalSessionId?: number; network?: CampusNetworkView; settings: Settings; hasPassword: boolean; credentialStatus: CredentialStatus; profiles: Profile[]; connection: { status: ConnectionState; message: string; monitoring: boolean; recoveryPhase?: 'checking' | 'reconnecting'; awaitingConfirmation?: boolean; reconnectPaused?: boolean; pauseReason?: PauseReason; portalUrl?: string; ip?: string; since?: string; checkedAt?: string; refreshing?: boolean; canDisconnect?: boolean }; logs: LogEntry[]; app: { version: string; platform: string; packaged: boolean; windowGlass: boolean; firstRun: boolean; needsOnboarding: boolean; presenceConsent: 'pending' | 'accepted' | 'withdrawn'; presenceScope: PresenceScope; secureStorage: boolean } }
export interface ConnectInput { profileId: string; username: string; password: string; rememberPassword: boolean; parameters: Record<string, string> }
export type AccountConnectInput = Pick<ConnectInput, 'profileId' | 'username'> & Partial<Omit<ConnectInput, 'profileId' | 'username'>> & { replace?: boolean; acceptExisting?: boolean };
export interface OnlineSettings {
  configured: boolean;
  foreground?: boolean;
  cachedPresence?: OnlinePresence | null;
  participating: boolean;
  presenceScope: PresenceScope;
  reportStatus: 'inactive' | 'waiting' | 'reported' | 'retrying' | 'disabled';
  lastReportedAt: string | null;
}
export type OnlinePresence = ({ status: 'ready'; count: number } | { status: 'disabled' } | { status: 'unavailable' }) & {
  sessionId?: number;
  revision?: number;
  updatedAt?: number;
  refreshAt?: number;
  stale?: boolean;
};
export type FeedbackCategory = 'connection' | 'bug' | 'suggestion' | 'other';
export interface FeedbackDraft { requestId: string; category: FeedbackCategory; text: string }
export type FeedbackResult = { status: 'sent'; id: string; canView: boolean } | { status: 'closed' } | { status: 'deleted' };
export interface MyFeedback {
  id: string;
  category: FeedbackCategory;
  text: string;
  createdAt: number;
  reply: string | null;
  repliedAt: number | null;
  resolvedAt: number | null;
}
export interface CampusAnnouncement {
  id: string;
  title: string;
  text: string;
  audience: 'all' | 'yibin';
  network: 'all' | 'wired' | 'wireless';
  startsAt: number;
  endsAt: number;
  revision: number;
}
export type NoticeSource = 'school' | 'developer';
export interface NoticeActivation { source: NoticeSource; token: string; keys: string[]; total: number }
export interface NoticeReminderState { unreadCount: number; pending: NoticeActivation | null }
export interface UpgradeNotice { from: string; to: string }
export interface GuardJournalStatus { enabled: boolean; available: boolean }
export interface AnnouncementState {
  unreadIds: string[];
  notices: CampusAnnouncement[];
  pending: CampusAnnouncement | null;
  requested: CampusAnnouncement | null;
}
export interface CampusAPI {
  getNoticeReminders(): Promise<NoticeReminderState>;
  getUpgradeNotice(): Promise<UpgradeNotice | null>;
  acknowledgeUpgrade(version: string): Promise<boolean>;
  onNoticeReminders(callback: (state: NoticeReminderState) => void): () => void;
  deferNotices(token: string): Promise<void>;
  getSchoolNotices(): Promise<CampusNotice[]>;
  readSchoolNotice(id: string): Promise<void>;
  schoolImage(id: string, index: number): Promise<string>;
  onSchoolNotices(callback: (items: CampusNotice[]) => void): () => void;
  savePreferences(value: Preferences): Promise<Snapshot>;
  setGuardPaused(paused: boolean): Promise<Snapshot>;
  getGuardJournal(): Promise<GuardJournalStatus>;
  setGuardJournalEnabled(enabled: boolean): Promise<GuardJournalStatus>;
  clearGuardJournal(): Promise<GuardJournalStatus>;
  copyText(text: string): Promise<void>;
  getSnapshot(): Promise<Snapshot>;
  getPortalOverview(sessionId: number, refresh: boolean): Promise<PortalOverview | null>;
  openOnlineDevices(sessionId: number): Promise<DeviceList>;
  openDevicePortal(sessionId: number): Promise<void>;
  prepareDeviceRemoval(token: string, keys: string[]): Promise<string>;
  removeDevices(confirmation: string): Promise<DeviceResult[]>;
  cancelDeviceManagement(): Promise<void>;
  onDeviceProgress(callback: (results: DeviceResult[]) => void): () => void;
  saveSettings(patch: Partial<Settings>): Promise<Snapshot>;
  setAppearance(value: Appearance): Promise<Snapshot>;
  setAccountVisibility(value: AccountVisibility): Promise<Snapshot>;
  saveCredentials(input: CredentialInput): Promise<Snapshot>;
  previewAppearance(value: Appearance): Promise<void>;
  completeOnboarding(input: OnboardingInput): Promise<Snapshot>;
  retryCredentials(): Promise<Snapshot>;
  connect(input: ConnectInput | Record<string, never>): Promise<Snapshot>;
  connectAccount(input: AccountConnectInput): Promise<Snapshot>;
  setStartupAccount(username: string): Promise<Snapshot>;
  retryAccountSave(): Promise<Snapshot>;
  disconnect(): Promise<Snapshot>;
  checkStatus(): Promise<Snapshot>;
  setNetworkMode(mode: NetworkMode): Promise<Snapshot>;
  setWifiBehavior(behavior: WifiBehavior): Promise<Snapshot>;
  setWifiPreference(preference: WifiPreference): Promise<Snapshot>;
  setSmartHandoff(enabled: boolean): Promise<Snapshot>;
  handoffAction(action: HandoffAction): Promise<Snapshot>;
  openWifiPermissions(): Promise<void>;
  rememberNetwork(): Promise<Snapshot>;
  forgetNetwork(id: string): Promise<Snapshot>;
  exportDiagnostics(): Promise<{ canceled: boolean; path?: string }>;
  getOnlineSettings(): Promise<OnlineSettings>;
  setOnlineParticipation(enabled: boolean, scope: PresenceScope): Promise<OnlineSettings>;
  getOnlinePresence(): Promise<OnlinePresence | null>;
  onOnlinePresence(callback: (value: OnlinePresence) => void): () => void;
  onOnlineForeground(callback: (foreground: boolean) => void): () => void;
  sendOnlineFeedback(draft: FeedbackDraft): Promise<FeedbackResult>;
  getFeedbackStatus(): Promise<boolean>;
  getMyFeedback(page: number): Promise<{ items: MyFeedback[]; more: boolean }>;
  getAnnouncementState(legacy: unknown): Promise<AnnouncementState | null>;
  refreshAnnouncements(): Promise<void>;
  acknowledgeAnnouncement(id: string, revision: number): Promise<void>;
  onAnnouncements(callback: (state: AnnouncementState) => void): () => void;
  openMaintainer(): Promise<void>;
  openLicenses(): Promise<void>;
  openPortal(profileId: string): Promise<void>;
  clearCredentials(): Promise<Snapshot>;
  enterEfficiencyMode(): Promise<Snapshot | null>;
  setWindowReleaseBlocked(blocked: boolean): void;
  windowAction(action: 'minimize' | 'maximize' | 'close'): Promise<void>;
  onSnapshot(callback: (snapshot: Snapshot) => void): () => void;
}
declare global { interface Window { campus?: CampusAPI } }

export type CampusAccessType = 'unknown' | 'dorm-wired' | 'dorm-wifi' | 'free';
export interface CampusAccount { student: string; carrier: '' | 'cm' | 'cu' | 'ct'; credentialRef: string }
export type NetworkRecoveryState = 'waiting-address' | 'checking' | 'reconnecting' | 'failed' | 'idle' | 'quiet' | 'paused';
export interface QuietHoursSettings {
  enabled: boolean; weekday: string; weekend: string; wake: string;
  exceptions: Record<string, 'weekday' | 'weekend' | 'off'>;
}
export interface AppearanceSettings {
  theme: ColorMode;
  neumorphicTheme: ColorMode;
  gradientTheme: ColorMode;
  glassTheme: ColorMode;
  neumorphicPalette: NeumorphicPaletteId;
  gradientPalette: PaletteId;
  glassPalette: 'default';
  characterMode: CharacterMode;
  interactionEffects: InteractionEffects;
  reducedMotion: boolean;
}
export interface Preferences extends AppearanceSettings { quiet: QuietHoursSettings; notices: 'system' | 'app' | 'off' }
export interface CampusNotice {
  source: 'school'; id: string; title: string; text: string; fingerprint: string;
  updatedAt: number; read: boolean; images: number;
}
