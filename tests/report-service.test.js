const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

// db.js gerçek MySQL'e bağlanmasın: require cache'ine sahte modül koy.
const calls = [];
let columns = ['id', 'userId', 'conversationId', 'botId', 'reason', 'description', 'status', 'created_at'];
const dbPath = path.resolve(__dirname, '../db.js');
require.cache[dbPath] = {
  id: dbPath,
  filename: dbPath,
  loaded: true,
  exports: {
    getQuery: async (sql, values) => {
      calls.push({ sql, values });
      if (sql.startsWith('SHOW COLUMNS')) return columns.map((Field) => ({ Field }));
      if (sql.startsWith('INSERT')) return { insertId: 42 };
      return [];
    },
  },
};

const { normalizeReport, insertReport, _resetColumnCache } = require('../routes/lib/reportService');

test('settings report without conversation/description is accepted', () => {
  const r = normalizeReport({ userId: 5, category: 'other', source: 'settings' }, 5);
  assert.equal(r.ok, true);
  assert.equal(r.report.conversationId, null);
  assert.equal(r.report.botId, null);
  assert.equal(r.report.description, 'No details provided.');
  assert.equal(r.report.flagged, 0);
});

test('child_safety is high priority + flagged', () => {
  const r = normalizeReport({ category: 'child_safety', conversationId: '10677', characterId: 138, messageId: 80834 }, 5);
  assert.equal(r.report.priority, 'high');
  assert.equal(r.report.flagged, 1);
  assert.equal(r.report.conversationId, 10677);
  assert.equal(r.report.botId, 138);
  assert.equal(r.report.messageId, 80834);
});

test('missing category is rejected; legacy free-text reason maps to other', () => {
  assert.equal(normalizeReport({}, 5).ok, false);
  const r = normalizeReport({ reason: 'Spam', description: 'x' }, 5);
  assert.equal(r.report.category, 'other');
  assert.equal(r.report.reason, 'Spam');
});

test('insert uses only legacy columns before migration', async () => {
  _resetColumnCache();
  calls.length = 0;
  const { report } = normalizeReport({ category: 'child_safety', source: 'settings' }, 5);
  const id = await insertReport(report);
  assert.equal(id, 42);
  const ins = calls.find((c) => c.sql.startsWith('INSERT'));
  assert.match(ins.sql, /\(`userId`, `conversationId`, `botId`, `reason`, `description`, `status`/);
  assert.doesNotMatch(ins.sql, /category/);
});

test('insert writes new columns after migration', async () => {
  columns = columns.concat(['category', 'priority', 'flagged', 'source', 'messageId', 'platform']);
  _resetColumnCache();
  calls.length = 0;
  const { report } = normalizeReport({ category: 'child_safety', source: 'chat_menu', platform: 'ios', messageId: 7 }, 5);
  await insertReport(report);
  const ins = calls.find((c) => c.sql.startsWith('INSERT'));
  assert.match(ins.sql, /`category`, `priority`, `flagged`, `source`, `messageId`, `platform`/);
  assert.deepEqual(ins.values.slice(5), ['child_safety', 'high', 1, 'chat_menu', 7, 'ios']);
});
