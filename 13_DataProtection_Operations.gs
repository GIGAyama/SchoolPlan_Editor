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
 * いまの週案のスプレッドシートが、ドライブのごみ箱に入っていないかを調べます。
 *
 * ごみ箱に入れただけでは、アプリは止まらないことがあるので、先生は気づかないまま使いつづけてしまう。
 * 30日たつと、週案も、変更履歴も、いっしょに消える。
 * @param {Object} ss
 * @param {Object} files ドライブの中のスプレッドシート（driveListSpreadsheets_ の答え）
 * @returns {{inTrash: boolean, canRestore: boolean}} canRestore は、この先生が戻せるか
 */
function p3FindInTrash_(ss, files) {
  const file = files[ss.getId()] || driveGetSpreadsheet_(ss.getId());
  return { inTrash: !!file.trashed, canRestore: !!(file.capabilities && file.capabilities.canUntrash) };
}

/**
 * [Webアプリ API] ドライブのごみ箱に入っている週案のスプレッドシートを、元の場所へ戻します。
 * @returns {Object} { success, message | error }
 */
function restoreDatabaseFromTrashFromWeb() {
  let name = '';
  try {
    const ss = getSs_();
    name = ss.getName();
    // フォルダーごとごみ箱に入っていると、ファイルだけでは戻らない
    if (driveSetTrashed_(ss.getId(), false).trashed) throw new Error('フォルダーごとごみ箱に入っています。');
    p3RecordAudit_('DATABASE_UNTRASH', 'spreadsheet', ss.getId(),
      '週案のスプレッドシートを、ドライブのごみ箱から戻す', null, null, 'untrash_' + Utilities.getUuid());
    return { success: true, message: '週案のスプレッドシートを、ごみ箱から戻しました。' };
  } catch (e) {
    logError('restoreDatabaseFromTrashFromWeb', e);
    return {
      success: false,
      error: 'アプリからは戻せませんでした。Google ドライブの「ごみ箱」を開き、'
        + (name ? '「' + name + '」' : '週案のスプレッドシート')
        + 'か、それが入っていたフォルダーを選んで、「復元」を押してください。'
    };
  }
}

/**
 * アプリを開いたあとの手入れをします。画面が落ちついているときに、裏で呼ばれます。
 *
 * - 週案のスプレッドシートが、ドライブのごみ箱に入っていないかを調べる
 * - 保全用のシートを点検して、期限の切れたものを片づける
 * - 要らなくなったコピーを、ドライブのごみ箱へ入れる（13_DataProtection_Backups.gs）
 * - 前の版がドライブに置いた学級通信の中身を、スプレッドシートへ写す（24_NewsletterStore.gs）
 *
 * 前の版の画面も、この名前で呼んでくる（そのころは、ここで毎日のコピーを作っていた）。
 * @returns {Object} { success, inTrash, canRestore, tidied }。ごみ箱に入っているか分からなければ、inTrash は無い
 */
function runDailyMaintenanceFromWeb() {
  const answer = { success: true, tidied: 0 };
  try {
    const ss = getSs_();
    const files = driveListSpreadsheets_();
    Object.assign(answer, p3FindInTrash_(ss, files));
    ensureDataProtectionReady_();
    answer.tidied = p3TidyBackups_(ss, files);
    try {
      nwMoveOldBodies_(ss);
    } catch (e) {
      logError('nwMoveOldBodies_', e); // 写せなくても、保存した側のアカウントでは、これまでどおり開ける
    }
  } catch (e) {
    logError('runDailyMaintenanceFromWeb', e);
    answer.success = false;
    answer.error = describeAuthError_(e, 'データの手入れ');
  }
  return answer;
}

function getDataProtectionStatusFromWeb() {
  try {
    const migration = ensureDataProtectionReady_();
    const ss = getSs_();
    const sheets = p3EnsureInternalSheets_(ss);
    // 件数を数えるのに、中身（復元ポイントなら1件で何万字もある）までは読まない
    ss.prefetchRanges_([{ sheetName: P3_META_SHEET_, row: 2, column: 1, numColumns: 2 }]
      .concat([P3_SNAPSHOT_SHEET_, P3_TRASH_SHEET_, P3_AUDIT_SHEET_].map(sheetName => (
        { sheetName, row: 2, column: 1, numColumns: 1 }))), { formatted: true });
    const idsIn = sheet => sheet.getValuesToEnd(2, 1, 1, { formatted: true, reuse: true })
      .map(row => row[0]).filter(Boolean);
    const backups = p3ListedBackups_(ss);
    const snapshotCount = new Set(idsIn(sheets.snapshots)).size;
    const trashCount = idsIn(sheets.trash).length;
    const auditCount = idsIn(sheets.audit).length;
    const warnings = [];
    const schemaDiagnostics = getDbSchemaDiagnosticsFromWeb();

    if (!schemaDiagnostics.success || !schemaDiagnostics.safeToWrite) {
      warnings.push('データベースの列構成に問題があります。');
    }

    return {
      success: true,
      schemaVersion: migration.version,
      currentSchemaVersion: P3_SCHEMA_VERSION_,
      databaseUrl: ss.getUrl(),
      lastBackupAt: backups.length ? backups[0].createdAt : '',
      counts: {
        backup: backups.length,
        restorePoints: snapshotCount,
        trash: trashCount,
        audit: auditCount
      },
      schemaDiagnostics,
      warnings,
      healthy: warnings.length === 0
    };
  } catch (e) {
    logError('getDataProtectionStatusFromWeb', e);
    return { success: false, error: e.message };
  }
}
