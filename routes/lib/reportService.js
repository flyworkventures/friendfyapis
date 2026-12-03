/**
 * Kullanıcı bildirimleri (şikâyet) — Google Play Child Safety uyumu.
 *
 * - conversationId / botId / description opsiyonel (Ayarlar'dan genel bildirim).
 * - Yeni alanlar `reports` tablosunda varsa yazılır (bkz.
 *   scripts/apply_reports_moderation_columns.js). Migration çalışmadan deploy
 *   edilse bile eski kolonlarla kayıt devam eder.
 * - child_safety bildirimleri priority=high + flagged=1 olarak işaretlenir,
 *   loglanır ve REPORT_ALERT_WEBHOOK_URL tanımlıysa anında bildirilir.
 */
const axios = require('axios');
const { getQuery } = require('../../db');

const CATEGORIES = new Set([
  'inappropriate_sexual_content',
  'child_safety',
  'harassment_hate_violence',
  'self_harm',
  'other',
]);

const SOURCES = new Set([
  'chat_menu',
  'message_long_press',
  'video_call',
  'voice_call',
  'character_profile',
  'settings',
  'onboarding_demo_chat',
]);

// Yeni kolonlar: body alanı → { column, normalize }
const EXTRA_COLUMNS = {
  category: 'category',
  priority: 'priority',
  flagged: 'flagged',
  source: 'source',
  messageId: 'messageId',
  reportedMessageExcerpt: 'reportedMessageExcerpt',
  userDescription: 'userDescription',
  appVersion: 'appVersion',
  buildNumber: 'buildNumber',
  platform: 'platform',
  osVersion: 'osVersion',
  locale: 'locale',
  clientTimestamp: 'clientTimestamp',
};

const COLUMN_CACHE_TTL_MS = 5 * 60 * 1000;
let columnCache = { at: 0, columns: null };

async function getReportColumns() {
  const now = Date.now();
  if (columnCache.columns && now - columnCache.at < COLUMN_CACHE_TTL_MS) {
    return columnCache.columns;
  }
  try {
    const rows = await getQuery('SHOW COLUMNS FROM `reports`');
    const cols = new Set((rows || []).map((r) => r.Field));
    columnCache = { at: now, columns: cols };
    return cols;
  } catch (e) {
    console.error('[reports] SHOW COLUMNS failed:', e?.message || e);
    return new Set();
  }
}

function toPositiveInt(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function str(v, max) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  if (!s) return null;
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * İstek gövdesini doğrular/normalize eder.
 * @returns {{ ok: true, report: object } | { ok: false, msg: string }}
 */
function normalizeReport(body, userId) {
  const rawCategory = str(body.category, 64) || str(body.reason, 64);
  if (!rawCategory) return { ok: false, msg: 'Missing required fields: category' };

  // Eski istemciler serbest metin `reason` gönderebilir → 'other' altında sakla.
  const category = CATEGORIES.has(rawCategory) ? rawCategory : 'other';
  const isChildSafety = category === 'child_safety';
  const source = SOURCES.has(String(body.source || '')) ? String(body.source) : null;

  const userDescription = str(body.userDescription, 4000);
  const description =
    str(body.description, 8000) || userDescription || 'No details provided.';

  return {
    ok: true,
    report: {
      userId,
      conversationId: toPositiveInt(body.conversationId),
      botId: toPositiveInt(body.botId ?? body.characterId),
      reason: category === rawCategory ? category : rawCategory.slice(0, 64),
      description,
      category,
      priority: isChildSafety ? 'high' : 'normal',
      flagged: isChildSafety ? 1 : 0,
      source,
      messageId: toPositiveInt(body.messageId),
      reportedMessageExcerpt: str(body.reportedMessageExcerpt, 1000),
      userDescription,
      appVersion: str(body.appVersion, 32),
      buildNumber: str(body.buildNumber, 32),
      platform: str(body.platform, 32),
      osVersion: str(body.osVersion, 255),
      locale: str(body.locale, 32),
      clientTimestamp: str(body.clientTimestamp, 64),
    },
  };
}

async function insertReport(report) {
  const available = await getReportColumns();
  const columns = ['userId', 'conversationId', 'botId', 'reason', 'description'];
  const values = [
    report.userId,
    report.conversationId,
    report.botId,
    report.reason,
    report.description,
  ];
  for (const [key, column] of Object.entries(EXTRA_COLUMNS)) {
    if (available.has(column)) {
      columns.push(column);
      values.push(report[key]);
    }
  }
  const colSql = columns.map((c) => `\`${c}\``).join(', ');
  const placeholders = columns.map(() => '?').join(', ');
  const result = await getQuery(
    `INSERT INTO \`reports\` (${colSql}, \`status\`, \`created_at\`) VALUES (${placeholders}, 'pending', NOW())`,
    values,
  );
  return result?.insertId ?? null;
}

async function alertChildSafety(report, reportId) {
  const summary = {
    reportId,
    userId: report.userId,
    botId: report.botId,
    conversationId: report.conversationId,
    messageId: report.messageId,
    source: report.source,
    platform: report.platform,
    appVersion: report.appVersion,
  };
  console.warn('[reports] !!! CHILD SAFETY REPORT !!!', JSON.stringify(summary));

  const url = process.env.REPORT_ALERT_WEBHOOK_URL;
  if (!url) return;
  const text =
    `🚨 Friendify CHILD SAFETY report #${reportId ?? '?'}\n` +
    `user=${report.userId} bot=${report.botId ?? '-'} conversation=${report.conversationId ?? '-'} ` +
    `message=${report.messageId ?? '-'} source=${report.source ?? '-'}\n` +
    `${(report.userDescription || report.reportedMessageExcerpt || '').slice(0, 500)}`;
  try {
    // Slack/Discord/genel webhook uyumlu gövde.
    await axios.post(
      url,
      { text, content: text, report: summary },
      { timeout: 5000 },
    );
  } catch (e) {
    console.error('[reports] alert webhook failed:', e?.message || e);
  }
}

module.exports = {
  normalizeReport,
  insertReport,
  alertChildSafety,
  _resetColumnCache: () => { columnCache = { at: 0, columns: null }; },
};
