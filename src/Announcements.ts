import { useEffect, useState } from 'react';
import { api } from './api';
import type { AnnouncementState, CampusAnnouncement, NoticeReminderState } from './types';

const emptyState: AnnouncementState = { notices: [], unreadIds: [], pending: null, requested: null };

export function useNoticeReminders() {
  const [state, setState] = useState<NoticeReminderState>({ unreadCount: 0, pending: null });
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let initial = true;
    const unsubscribe = api.onNoticeReminders(value => {
      initial = false;
      setState(value);
      setReady(true);
    });
    void api.getNoticeReminders().then(value => { if (initial) setState(value); })
      .catch(() => {}).finally(() => { if (initial) setReady(true); });
    return () => { initial = false; unsubscribe(); };
  }, []);
  return { ...state, ready };
}

export function useAnnouncements(enabled: boolean, overview: boolean) {
  const [state, setState] = useState<AnnouncementState>(emptyState);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = api.onAnnouncements(value => {
      receivedUpdate = true;
      if (active) setState(value);
    });
    void api.getAnnouncementState({}).then(value => {
      if (active && !receivedUpdate && value) setState(value);
    }).catch(() => {});
    return () => { active = false; unsubscribe(); };
  }, [enabled]);

  useEffect(() => {
    if (enabled && overview) void api.refreshAnnouncements().catch(() => {});
  }, [enabled, overview]);

  function acknowledge(item: CampusAnnouncement) {
    void api.acknowledgeAnnouncement(item.id, item.revision).catch(() => {});
  }

  return { ...state, acknowledge };
}
