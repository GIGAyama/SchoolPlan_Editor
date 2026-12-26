function p3ClearDatabaseInputsByHeader_() {
  const ss = getSs_();
  const sheet = getDbSheet_(ss);
  if (!sheet) throw new Error('データベースシートが見つかりません。');
  const cols = getDbColumns();
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { cleared: false, clearedColumns: 0, message: 'クリア対象のデータがありません。' };

  // 列順を仮定せず、論理見出しごとの物理列だけをクリアする。振り返りは保全のため残す。
  const keys = ['TIME'].concat(P2_WEEK_READ_KEYS_);
  const columns = [...new Set(keys.map(key => cols[key]).filter(Boolean))].sort((a, b) => a - b);
  columns.forEach(column => sheet.getRange(2, column, lastRow - 1, 1).clearContent());
  ocClearPlanKeys_(sheet, keys);
  return {
    cleared: columns.length > 0,
    clearedColumns: columns.length,
    message: '「' + sheet.getName() + '」の入力内容をクリアしました。'
  };
}

/**
 * [Webアプリ API] いま開いている学級の週案の入力を、完全バックアップを作ってからクリアします。
 * @param {string} [shownSheetName] 画面に出ている学級のシート名（requireShownClass_）
 */
function clearDatabaseDataProtectedFromWeb(shownSheetName) {
  // 週案保存(saveWeeklyPlanDataV2)と同じロック（tDataLock_）で直列化する。
  // ロック無しだと保存の読取→書込の間にクリアが割り込み、クリア済みデータが
  // 保存側のメモリ上の行で部分的に復活するなどの交錯が起こり得る。
  const lock = tDataLock_();
  let locked = false;
  try {
    lock.waitLock(10000);
    locked = true;
  } catch (lockErr) {
    return { success: false, error: '他の保存処理が進行中です。少し待ってから再度お試しください。' };
  }
  try {
    // 学級のシートが、直接消されたり名前が変わったりしたばかりかもしれない。覚えている一覧で確かめると、別の学級を消してしまう
    getSs_().refresh_();
    requireShownClass_(shownSheetName);
    ensureDataProtectionReady_();
    const backup = p3CreateFullBackup_('データベースクリア直前');
    const before = getDbSchemaDiagnosticsFromWeb();
    const result = p3ClearDatabaseInputsByHeader_();
    p3RecordAudit_(
      'DATABASE_CLEAR',
      'database',
      getDbSheet_(getSs_()).getName(),
      'データベース入力内容をクリア',
      { diagnostics: before, backupId: backup.id },
      result,
      'clear_' + Utilities.getUuid()
    );
    invalidateUnitProgressCache_();
    return {
      success: true,
      message: result.message + ' 完全バックアップを作成済みです。',
      backup
    };
  } catch (e) {
    logError('clearDatabaseDataProtectedFromWeb', e);
    return { success: false, error: e.message };
  } finally {
    if (locked) lock.releaseLock();
  }
}

function deleteClassProtectedFromWeb(sheetName) {
  try {
    ensureDataProtectionReady_();
    const backup = p3CreateFullBackup_('学級削除直前: ' + sheetName);
    // deleteClassFromWeb 自体がデータのロック（tDataLock_）を取得して直列化する(二重取得を避けるためここでは取らない)
    const result = deleteClassFromWeb(sheetName);
    if (!result || !result.success) {
      return result || { success: false, error: '学級削除に失敗しました。' };
    }
    p3RecordAudit_(
      'CLASS_DELETE',
      'class',
      sheetName,
      '学級を削除（完全バックアップ作成済み）',
      { sheetName, backupId: backup.id },
      result,
      'class_delete_' + Utilities.getUuid()
    );
    result.backup = backup;
    return result;
  } catch (e) {
    logError('deleteClassProtectedFromWeb', e);
    return { success: false, error: e.message };
  }
}

function listAuditLogFromWeb(limit) {
  try {
    ensureDataProtectionReady_();
    const ss = getSs_();
    const sheet = p3EnsureInternalSheets_(ss).audit;
    if (sheet.getLastRow() < 2) return { success: true, items: [] };
    const max = Math.max(1, Math.min(parseInt(limit, 10) || 100, 300));
    const values = sheet.getRange(2, 1, sheet.getLastRow() - 1, P3_AUDIT_HEADERS_.length).getValues();
    const items = values.slice(-max).reverse().map(row => ({
      id: String(row[0] || ''),
      at: row[1] instanceof Date ? Utilities.formatDate(row[1], 'JST', 'yyyy/MM/dd HH:mm:ss') : String(row[1] || ''),
      actor: String(row[2] || ''),
      action: String(row[3] || ''),
      entityType: String(row[4] || ''),
      entityId: String(row[5] || ''),
      summary: String(row[6] || ''),
      correlationId: String(row[9] || '')
    }));
    return { success: true, items };
  } catch (e) {
    logError('listAuditLogFromWeb', e);
    return { success: false, error: e.message };
  }
}

function p3IntegrityCheck_() {
  const ss = getSs_();
  const dbSheet = getDbSheet_(ss);
  if (!dbSheet) throw new Error('データベースシートが見つかりません。');
  const schema = getDbSchemaDiagnosticsFromWeb();
  const cols = getDbColumns();
  const lastRow = dbSheet.getLastRow();
  const report = {
    checkedAt: p3NowIso_(),
    spreadsheetId: ss.getId(),
    databaseSheet: dbSheet.getName(),
    schema,
    duplicateDates: [],
    invalidDateRows: [],
    duplicateTaskIds: [],
    warnings: []
  };

  if (lastRow >= 2) {
    const dates = dbSheet.getRange(2, cols.DATE, lastRow - 1, 1).getValues();
    const seen = {};
    dates.forEach((row, index) => {
      const value = row[0];
      const sheetRow = index + 2;
      if (value === '' || value === null) return;
      if (!(value instanceof Date) || isNaN(value.getTime())) {
        report.invalidDateRows.push(sheetRow);
        return;
      }
      const key = formatDate(value);
      if (seen[key]) report.duplicateDates.push({ date: key, rows: [seen[key], sheetRow] });
      else seen[key] = sheetRow;
    });
  }

  const taskSheet = ss.getSheetByName(SHEET_NAME_TASK);
  if (taskSheet && taskSheet.getLastRow() >= 2) {
    const ids = taskSheet.getRange(2, 1, taskSheet.getLastRow() - 1, 1).getDisplayValues();
    const seen = {};
    ids.forEach((row, index) => {
      const id = String(row[0] || '').trim();
      if (!id) return;
      const sheetRow = index + 2;
      if (seen[id]) report.duplicateTaskIds.push({ id, rows: [seen[id], sheetRow] });
      else seen[id] = sheetRow;
    });
  }

  if (!schema.success || !schema.safeToWrite) report.warnings.push('週案保存に必要な列が不足しています。');
  if (schema.duplicates && schema.duplicates.length) report.warnings.push('重複する見出しがあります。');
  if (report.duplicateDates.length) report.warnings.push('日付の重複があります。');
  if (report.invalidDateRows.length) report.warnings.push('日付として認識できない行があります。');
  if (report.duplicateTaskIds.length) report.warnings.push('TaskIDの重複があります。');

  report.healthy = report.warnings.length === 0;
  p3MetaSetAll_(ss, {
    lastIntegrityCheckAt: report.checkedAt,
    lastIntegrityCheckResult: report.healthy ? 'healthy' : 'warning'
  });
  p3RecordAudit_(
    'INTEGRITY_CHECK',
    'database',
    ss.getId(),
    report.healthy ? 'データ健全性チェック: 正常' : 'データ健全性チェック: 要確認',
    null,
    report,
    'check_' + Utilities.getUuid()
  );
  return report;
}

function runDataIntegrityCheckFromWeb() {
  try {
    ensureDataProtectionReady_();
    return { success: true, report: p3IntegrityCheck_() };
  } catch (e) {
    logError('runDataIntegrityCheckFromWeb', e);
    return { success: false, error: e.message };
  }
}

/**
 * 1日1回の手入れ（保全用のシートの点検・期限切れの片づけ・自動バックアップ）をします。
 *
 * 画面が落ちついているときに、裏で呼ばれます。その日のぶんが済んでいれば、1回読むだけで
 * 終わります。保全の状態の一覧（件数など）は返しません。設定の画面が開かれたときに
 * `getDataProtectionStatusFromWeb` が調べます。
 */
function runDailyMaintenanceFromWeb() {
  try {
    ensureDataProtectionReady_();
    const daily = p3MaybeCreateDailyBackup_();
    return { success: true, created: daily.created, reason: daily.reason };
  } catch (e) {
    logError('runDailyMaintenanceFromWeb', e);
    return { success: false, error: describeAuthError_(e, '自動バックアップ') };
  }
}

function getDataProtectionStatusFromWeb(runDailyBackup) {
  try {
    const migration = ensureDataProtectionReady_();
    let daily = { created: false, backup: null };
    let dailyError = '';
    if (runDailyBackup) {
      try {
        daily = p3MaybeCreateDailyBackup_();
      } catch (e) {
        dailyError = describeAuthError_(e, '自動バックアップ');
        logError('p3MaybeCreateDailyBackup_', e);
      }
    }

    const ss = getSs_();
    const sheets = p3EnsureInternalSheets_(ss);
    // 件数を数えるのに、中身（復元ポイントなら1件で何万字もある）までは読まない
    ss.prefetchRanges_([{ sheetName: P3_META_SHEET_, row: 2, column: 1, numColumns: 2 }]
      .concat([P3_SNAPSHOT_SHEET_, P3_TRASH_SHEET_, P3_AUDIT_SHEET_].map(sheetName => (
        { sheetName, row: 2, column: 1, numColumns: 1 }))), { formatted: true });
    const idsIn = sheet => sheet.getValuesToEnd(2, 1, 1, { formatted: true, reuse: true })
      .map(row => row[0]).filter(Boolean);
    const backups = p3GetBackupIndex_(ss);
    const snapshotCount = new Set(idsIn(sheets.snapshots)).size;
    const trashCount = idsIn(sheets.trash).length;
    const auditCount = idsIn(sheets.audit).length;
    const warnings = [];
    const schemaDiagnostics = getDbSchemaDiagnosticsFromWeb();

    const dailyBackupEnabled = p3IsDailyBackupEnabled_(ss);

    if (dailyError) warnings.push(dailyError);
    if (!backups.length) warnings.push('完全バックアップがまだありません。');
    if (!dailyBackupEnabled && !backups.length) {
      warnings.push('1日1回の自動バックアップは無効です。必要に応じて手動で作成してください。');
    }
    if (!schemaDiagnostics.success || !schemaDiagnostics.safeToWrite) {
      warnings.push('データベースの列構成に問題があります。');
    }

    return {
      success: true,
      schemaVersion: migration.version,
      currentSchemaVersion: P3_SCHEMA_VERSION_,
      protectionMode: dailyBackupEnabled
        ? '1日1回の自動バックアップ + 30分間隔の週復元ポイント'
        : '手動バックアップ + 30分間隔の週復元ポイント',
      lastBackupAt: p3MetaGet_(ss, 'lastBackupAt'),
      lastDailyBackupDate: p3MetaGet_(ss, 'lastDailyBackupDate'),
      dailyBackupEnabled,
      backupMaxCount: P3_BACKUP_MAX_COUNT_,
      backupRetentionDays: P3_BACKUP_RETENTION_DAYS_,
      backups: backups.slice(0, 20),
      counts: {
        backup: backups.length,
        restorePoints: snapshotCount,
        trash: trashCount,
        audit: auditCount
      },
      dailyBackup: daily,
      schemaDiagnostics,
      warnings,
      healthy: warnings.length === 0
    };
  } catch (e) {
    logError('getDataProtectionStatusFromWeb', e);
    return { success: false, error: e.message };
  }
}
