import { useState } from 'react';
import { api } from './api';
import type { CampusNotice } from './types';

export function SchoolImages({ notice }: { notice: CampusNotice }) {
  const [images, setImages] = useState<string[]>([]);
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
  async function load() {
    setState('loading');
    try {
      const values = await Promise.all(Array.from({ length: notice.images }, (_, i) => api.schoolImage(notice.id, i)));
      setImages(values);
      setState('idle');
    } catch { setState('failed'); }
  }
  return <>
    {notice.images > 0 && !images.length && <button disabled={state === 'loading'} onClick={() => void load()}>{state === 'failed' ? '重新加载公告图片与二维码' : '查看公告图片与二维码'}</button>}
    {state !== 'idle' && <p role="status">{state === 'loading' ? '正在从学校门户加载…' : '图片暂不可用，请连接校园网后重试，或打开认证门户查看。'}</p>}
    {images.map((url, i) => <img key={i} src={url} width="170" alt="校方公告附图"/>)}
  </>;
}

export function NoticeDetail({ notice }: { notice: CampusNotice }) {
  return <details onToggle={e => { if (e.currentTarget.open) void api.readSchoolNotice(notice.id).catch(() => {}); }}>
    <summary>{!notice.read && <span className="badge">新</span>} {notice.title}</summary>
    <small>摘录自学校官方认证门户 · 收录于 {new Date(notice.updatedAt).toLocaleString('zh-CN')}</small>
    <p>{notice.text.slice(notice.title.length).trim()}</p>
    <SchoolImages notice={notice} />
  </details>;
}
