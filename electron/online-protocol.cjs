'use strict';

const API_PREFIX = '/campuslink-api/v1';
const FEEDBACK_CATEGORIES = Object.freeze({ connection: '连接问题', bug: '软件问题', suggestion: '功能建议', other: '其他留言' });
const FEEDBACK_MAX_LENGTH = 1000;
const MAILBOX_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const ANNOUNCEMENT_AUDIENCES = ['all', 'yibin'];
const ANNOUNCEMENT_NETWORKS = ['all', 'wired', 'wireless'];
const ANNOUNCEMENT_LIMIT = 10;
const PRESENCE_INTERVAL = 120_000;
const PRESENCE_TTL = 300_000;

const randomId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

function boundedText(value, limit) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text && text.length <= limit && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u.test(text) ? text : null;
}

function feedbackDraft(input) {
  if (!input || typeof input !== 'object' || !randomId(input.requestId) || typeof input.category !== 'string' || !Object.hasOwn(FEEDBACK_CATEGORIES, input.category) || typeof input.text !== 'string') return null;
  const text = boundedText(input.text, FEEDBACK_MAX_LENGTH);
  if (!text) return null;
  return { requestId: input.requestId, category: input.category, text };
}

function onlineOrigin(value, { allowLocalHttp = false } = {}) {
  if (!value) return null;
  const url = new URL(value);
  const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(allowLocalHttp && local && url.protocol === 'http:')) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('在线服务地址须为 HTTPS 站点根地址。');
  }
  return url.origin;
}

module.exports = { API_PREFIX, FEEDBACK_CATEGORIES, FEEDBACK_MAX_LENGTH, MAILBOX_TOKEN, ANNOUNCEMENT_AUDIENCES, ANNOUNCEMENT_NETWORKS, ANNOUNCEMENT_LIMIT, PRESENCE_INTERVAL, PRESENCE_TTL, randomId, boundedText, feedbackDraft, onlineOrigin };
