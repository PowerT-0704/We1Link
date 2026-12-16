import { useState } from 'react';
import { api } from './api';
import type { CampusNotice } from './types';

export function SchoolImages({ notice }: { notice: CampusNotice }) {
  const [images, setImages] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  async function load() {
    setMessage('正在从学校门户加载…');
    try {
      const values = await Promise.all(Array.from({ length: notice.images }, (_, i) => api.schoolImage(notice.id, i)));
      setImages(values);
      setMessage('');
    } catch { setMessage('图片暂不可用，请在校园网环境打开认证门户查看。'); }
  }
  return <>
    {notice.images > 0 && !images.length && <button disabled={!!message} onClick={() => void load()}>查看公告图片与二维码</button>}
    {message && <p>{message}</p>}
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
