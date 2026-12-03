// Tek seferlik migration: `reports` tablosunu uygulama içi bildirim akışına
// (Google Play Child Safety) uygun hale getirir. Tekrar çalıştırmak güvenlidir.
//  1) conversationId / botId / description → NULL kabul eder (Ayarlar'dan genel bildirim)
//  2) category, priority, flagged, source, messageId, ... kolonlarını ekler
//  3) Moderasyon kuyruğu için index ekler
// Kullanım: node scripts/apply_reports_moderation_columns.js
const { getQuery, query, pool } = require('../db');

const NEW_COLUMNS = [
  { name: 'category', ddl: "ADD COLUMN `category` varchar(64) NULL DEFAULT NULL" },
  { name: 'priority', ddl: "ADD COLUMN `priority` varchar(16) NOT NULL DEFAULT 'normal'" },
  { name: 'flagged', ddl: "ADD COLUMN `flagged` tinyint(1) NOT NULL DEFAULT 0" },
  { name: 'source', ddl: "ADD COLUMN `source` varchar(64) NULL DEFAULT NULL" },
  { name: 'messageId', ddl: "ADD COLUMN `messageId` bigint NULL DEFAULT NULL" },
  { name: 'reportedMessageExcerpt', ddl: "ADD COLUMN `reportedMessageExcerpt` text NULL" },
  { name: 'userDescription', ddl: "ADD COLUMN `userDescription` text NULL" },
  { name: 'appVersion', ddl: "ADD COLUMN `appVersion` varchar(32) NULL DEFAULT NULL" },
  { name: 'buildNumber', ddl: "ADD COLUMN `buildNumber` varchar(32) NULL DEFAULT NULL" },
  { name: 'platform', ddl: "ADD COLUMN `platform` varchar(32) NULL DEFAULT NULL" },
  { name: 'osVersion', ddl: "ADD COLUMN `osVersion` varchar(255) NULL DEFAULT NULL" },
  { name: 'locale', ddl: "ADD COLUMN `locale` varchar(32) NULL DEFAULT NULL" },
  { name: 'clientTimestamp', ddl: "ADD COLUMN `clientTimestamp` varchar(64) NULL DEFAULT NULL" },
  { name: 'reviewed_at', ddl: "ADD COLUMN `reviewed_at` datetime NULL DEFAULT NULL" },
];

const MAKE_NULLABLE = ['conversationId', 'botId', 'description'];

const INDEXES = [
  { name: 'idx_reports_queue', ddl: 'ADD INDEX `idx_reports_queue` (`status`, `flagged`, `created_at`)' },
];

(async () => {
  try {
    const cols = await getQuery('SHOW FULL COLUMNS FROM `reports`');
    const byName = new Map(cols.map((c) => [c.Field, c]));

    // 1) Nullable — mevcut tipi koruyarak MODIFY
    for (const name of MAKE_NULLABLE) {
      const c = byName.get(name);
      if (!c) { console.log(`⚠️  ${name} kolonu yok, atlandı.`); continue; }
      if (c.Null === 'YES') { console.log(`⏭️  ${name} zaten NULL kabul ediyor.`); continue; }
      const collate = c.Collation ? ` COLLATE ${c.Collation}` : '';
      const comment = c.Comment ? ` COMMENT ${pool.escape(c.Comment)}` : '';
      const ok = await query(`ALTER TABLE \`reports\` MODIFY \`${name}\` ${c.Type}${collate} NULL DEFAULT NULL${comment}`);
      console.log(ok ? `✅ ${name} → NULL kabul ediyor (${c.Type}).` : `❌ ${name} değiştirilemedi.`);
      if (!ok) process.exit(1);
    }

    // 2) Yeni kolonlar
    let added = 0;
    for (const col of NEW_COLUMNS) {
      if (byName.has(col.name)) { console.log(`⏭️  ${col.name} zaten var.`); continue; }
      const ok = await query(`ALTER TABLE \`reports\` ${col.ddl}`);
      console.log(ok ? `✅ ${col.name} eklendi.` : `❌ ${col.name} eklenemedi.`);
      if (!ok) process.exit(1);
      added++;
    }

    // 3) Index
    for (const idx of INDEXES) {
      const rows = await getQuery('SHOW INDEX FROM `reports` WHERE Key_name = ?', [idx.name]);
      if (rows && rows.length) { console.log(`⏭️  ${idx.name} zaten var.`); continue; }
      const ok = await query(`ALTER TABLE \`reports\` ${idx.ddl}`);
      console.log(ok ? `✅ ${idx.name} eklendi.` : '⚠️ index eklenemedi (kritik değil).');
    }

    // Eski kayıtlar: reason zaten kategori ise category/priority doldur.
    await query(
      "UPDATE `reports` SET `category` = `reason` WHERE `category` IS NULL AND `reason` IN " +
      "('inappropriate_sexual_content','child_safety','harassment_hate_violence','self_harm','other')",
    );
    await query(
      "UPDATE `reports` SET `priority` = 'high', `flagged` = 1 WHERE `category` = 'child_safety' AND `flagged` = 0",
    );

    console.log(`\nBitti — ${added} kolon eklendi.`);
    process.exit(0);
  } catch (e) {
    console.error('❌ Migration hatası:', e?.message || e);
    process.exit(1);
  }
})();
