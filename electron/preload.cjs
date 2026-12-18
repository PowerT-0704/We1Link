'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const invoke = method => (...args) => ipcRenderer.invoke(`campus:${method}`, ...args);
contextBridge.exposeInMainWorld('campus', Object.freeze({
  getNoticeReminders: invoke('getNoticeReminders'),
  getUpgradeNotice: invoke('getUpgradeNotice'),
  acknowledgeUpgrade: invoke('acknowledgeUpgrade'),
  deferNotices: invoke('deferNotices'),
  onNoticeReminders(callback) {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('campus:notice-reminders', listener);
    return () => ipcRenderer.removeListener('campus:notice-reminders', listener);
  },
  getSchoolNotices: invoke('getSchoolNotices'),
  readSchoolNotice: invoke('readSchoolNotice'),
  schoolImage: invoke('schoolImage'),
  onSchoolNotices(callback) {
    const listener = (_event, items) => callback(items);
    ipcRenderer.on('campus:school', listener);
    return () => ipcRenderer.removeListener('campus:school', listener);
  },
  savePreferences: invoke('savePreferences'),
  setGuardPaused: invoke('setGuardPaused'),
  getGuardJournal: invoke('getGuardJournal'),
  setGuardJournalEnabled: invoke('setGuardJournalEnabled'),
  clearGuardJournal: invoke('clearGuardJournal'),
  getSnapshot: invoke('getSnapshot'),
  getPortalOverview: invoke('getPortalOverview'),
  openOnlineDevices: invoke('openOnlineDevices'),
  openDevicePortal: invoke('openDevicePortal'),
  prepareDeviceRemoval: invoke('prepareDeviceRemoval'),
  removeDevices: invoke('removeDevices'),
  cancelDeviceManagement: invoke('cancelDeviceManagement'),
  onDeviceProgress(callback) {
    if (typeof callback !== 'function') throw new TypeError('callback 必须为函数');
    const listener = (_event, results) => callback(results);
    ipcRenderer.on('campus:device-progress', listener);
    return () => ipcRenderer.removeListener('campus:device-progress', listener);
  },
  getOnlineSettings: invoke('getOnlineSettings'),
  setOnlineParticipation: invoke('setOnlineParticipation'),
  getOnlinePresence: invoke('getOnlinePresence'),
  sendOnlineFeedback: invoke('sendOnlineFeedback'),
  getFeedbackStatus: invoke('getFeedbackStatus'),
  getMyFeedback: invoke('getMyFeedback'),
  getAnnouncementState: invoke('getAnnouncementState'),
  refreshAnnouncements: invoke('refreshAnnouncements'),
  acknowledgeAnnouncement: invoke('acknowledgeAnnouncement'),
  copyText: invoke('copyText'),
  saveSettings: invoke('saveSettings'),
  setAppearance: invoke('setAppearance'),
  setAccountVisibility: invoke('setAccountVisibility'),
  saveCredentials: invoke('saveCredentials'),
  previewAppearance: invoke('previewAppearance'),
  completeOnboarding: invoke('completeOnboarding'),
  retryCredentials: invoke('retryCredentials'),
  connect: invoke('connect'),
  connectAccount: invoke('connectAccount'),
  setStartupAccount: invoke('setStartupAccount'),
  retryAccountSave: invoke('retryAccountSave'),
  disconnect: invoke('disconnect'),
  checkStatus: invoke('checkStatus'),
  setNetworkMode: invoke('setNetworkMode'),
  setWifiBehavior: invoke('setWifiBehavior'),
  setWifiPreference: invoke('setWifiPreference'),
  setSmartHandoff: invoke('setSmartHandoff'),
  handoffAction: invoke('handoffAction'),
  openWifiPermissions: invoke('openWifiPermissions'),
  rememberNetwork: invoke('rememberNetwork'),
  forgetNetwork: invoke('forgetNetwork'),
  exportDiagnostics: invoke('exportDiagnostics'),
  openMaintainer: invoke('openMaintainer'),
  openLicenses: invoke('openLicenses'),
  openPortal: invoke('openPortal'),
  clearCredentials: invoke('clearCredentials'),
  enterEfficiencyMode: invoke('enterEfficiencyMode'),
  windowAction: invoke('windowAction'),
  setWindowReleaseBlocked: blocked => ipcRenderer.send('campus:setWindowReleaseBlocked', blocked),
  onSnapshot(callback) {
    if (typeof callback !== 'function') throw new TypeError('callback 必须为函数');
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('campus:snapshot', listener);
    return () => ipcRenderer.removeListener('campus:snapshot', listener);
  },
  onOnlineForeground(callback) {
    if (typeof callback !== 'function') throw new TypeError('callback 必须为函数');
    const listener = (_event, foreground) => callback(foreground);
    ipcRenderer.on('campus:online-foreground', listener);
    return () => ipcRenderer.removeListener('campus:online-foreground', listener);
  },
  onOnlinePresence(callback) {
    if (typeof callback !== 'function') throw new TypeError('callback 必须为函数');
    const listener = (_event, value) => callback(value);
    ipcRenderer.on('campus:online-presence', listener);
    return () => ipcRenderer.removeListener('campus:online-presence', listener);
  },
  onAnnouncements(callback) {
    if (typeof callback !== 'function') throw new TypeError('callback 必须为函数');
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('campus:announcements', listener);
    return () => ipcRenderer.removeListener('campus:announcements', listener);
  },
}));
