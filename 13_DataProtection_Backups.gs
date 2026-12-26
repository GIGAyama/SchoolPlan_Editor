function p3GetBackupIndex_(ss, fresh) {
  const raw = p3MetaGet_(ss, 'backupIndex', fresh);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function p3SetBackupIndex_(ss, list) {
  p3MetaSet_(ss, 'backupIndex', JSON.stringify(list || []));
}

function p3SanitizeFileName_(name) {
  return String(name || '週案エディタ').replace(/[\\/:*?"<>|]/g, '_').substring(0, 100);
}

/**
 * スプレッドシート全体の控え（完全バックアップ）を作ります。
 * @param {string} reason 何のための控えか（一覧と監査ログに出る）
 * @param {Object} [options] { pinned: boolean, meta: Object } pinned を付けた控えは、世代の整理で
 *   片づけません。年度更新のように「この控えにしか前の年度の記録が残らない」ときに使います。
 *   ふつうの控えは新しいものから4つまでなので、毎日アプリを開くと数日で入れ替わります。
 *   meta は、控えの記録といっしょに書く設定（メタ）です。
 * @returns {Object} 控えの情報 { id, name, url, createdAt, reason, pinned? }
 */
function p3CreateFullBackup_(reason, options) {
  const source = getSs_();
  p3RunMigrations_(source);
  const now = new Date();
  const stamp = Utilities.formatDate(now, 'JST', 'yyyyMMdd_HHmmss');
  const pinned = !!(options && options.pinned);
  const backupName = p3SanitizeFileName_(source.getName()) + (pinned ? '_保管用の控え_' : '_バックアップ_') + stamp;
  const backup = sheetsCreate_(backupName, source.getSpreadsheetTimeZone());
  const item = {
    id: backup.getId(),
    name: backupName,
    url: backup.getUrl(),
    createdAt: now.toISOString(),
    reason: String(reason || 'manual').substring(0, 200)
  };
  if (pinned) item.pinned = true;
  try {
    const emptySheet = backup.getSheets()[0];
    // 「アプリの外で変わった所」をくらべるための控えは、シートの中身から作り直せるので写さない
    const copies = source.getSheets().filter(sheet => !ocIsMirrorName_(sheet.getName())).map(sourceSheet => (
      { sheet: sourceSheet.copyTo(backup), name: sourceSheet.getName(), hidden: sourceSheet.isSheetHidden() }));
    backup.settleCopies_(copies, [emptySheet]);
    p3RegisterBackup_(source, item, (options && options.meta) || {});
  } catch (e) {
    // 作りかけの控えは、一覧に出ないままドライブに残ってしまうので、ごみ箱へ入れる
    try { driveSetTrashed_(item.id, true); } catch (trashError) {}
    throw e;
  }

  p3RecordAudit_(
    'FULL_BACKUP_CREATE',
    'spreadsheet',
    source.getId(),
    '完全バックアップを作成: ' + item.reason,
    null,
    { backupId: item.id, backupName: item.name },
    'backup_' + Utilities.getUuid()
  );
  return item;
}

/**
 * 作った控えを一覧に入れ、古い世代を片づけます。
 *
 * 一覧は「読んで、足して、書く」ので、ほかの画面で同時に作った控えが一覧から落ちないよう、
 * 鍵を取ってから読み直します。
 */
function p3RegisterBackup_(ss, item, meta) {
  p3WithUserLock_(20000, () => {
    const sorted = p3SortBackups_([item].concat(p3GetBackupIndex_(ss, true)));
    p3MetaSetAll_(ss, Object.assign(
      { backupIndex: JSON.stringify(sorted.keep), lastBackupAt: item.createdAt, lastBackupId: item.id }, meta));
    p3TrashBackups_(sorted.remove);
  });
}

/** 控えの一覧を、残すものと片づけるものに分けます。 */
function p3SortBackups_(items) {
  const now = Date.now();
  const threshold = now - P3_BACKUP_RETENTION_DAYS_ * 86400000;
  const list = items
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  const keep = [];
  const remove = [];
  let counted = 0;
  list.forEach(item => {
    // 保管用の控え（年度更新の直前など）は、日数でも世代数でも片づけない。
    // ここにしか前の年度の記録が残っていないことがある。世代数にも数えない。
    if (item.pinned) { keep.push(item); return; }
    const created = new Date(item.createdAt).getTime();
    if (counted < P3_BACKUP_MAX_COUNT_ && created >= threshold) { keep.push(item); counted++; }
    else remove.push(item);
  });
  return { keep, remove };
}

/** 片づける控えを、ドライブのごみ箱へ入れます。 */
function p3TrashBackups_(items) {
  items.forEach(item => {
    try { driveSetTrashed_(item.id, true); } catch (e) {}
  });
}

/** 古い世代を片づけます。片づけるものが無ければ、何も書きません。 */
function p3CleanupBackups_(ss) {
  if (p3SortBackups_(p3GetBackupIndex_(ss)).remove.length === 0) return 0;
  // 一覧は「読んで、除いて、書く」ので、鍵を取ってから読み直す（p3RegisterBackup_ と同じ）。
  // 取れなければ、次に一覧を開いたときでよい
  return p3TryWithUserLock_(1000, () => {
    const sorted = p3SortBackups_(p3GetBackupIndex_(ss, true));
    p3SetBackupIndex_(ss, sorted.keep);
    p3TrashBackups_(sorted.remove);
    return sorted.remove.length;
  }, 0);
}

/** 未設定は有効扱い。明示的に '0' を保存したときだけ日次バックアップを止める。 */
function p3IsDailyBackupEnabled_(ss) {
  return p3MetaGet_(ss, 'dailyBackupEnabled') !== '0';
}

/** 「いま作っている」という印を信じる長さ（ミリ秒）。途中で落ちた実行の印が、いつまでも残らないように。 */
const P3_DAILY_BACKUP_CLAIM_MS_ = 10 * 60000;

/**
 * その日の自動バックアップを、まだなら作ります。
 *
 * 複数タブ・複数端末から同時にアプリを開くと、「本日分の有無を確認 → 作成 → 日付を記録」の
 * 間に別の実行が割り込み、同じ日の控えが重複して作られる。かといって、作り終えるまで鍵を
 * 持っていると、シートを写す何秒ものあいだ、週案の保存が待たされて失敗する。
 * そこで、鍵の中では「いま作っている」という印だけを付け、写すのは鍵の外で行う。
 */
function p3MaybeCreateDailyBackup_() {
  const ss = getSs_();
  const today = p3TodayKey_();
  const skipped = reason => ({ created: false, backup: null, reason });
  if (!p3IsDailyBackupEnabled_(ss)) return skipped('disabled');
  if (p3MetaGet_(ss, 'lastDailyBackupDate') === today) return skipped('already');

  // 取れなければ別の実行が動いているので、待ち続けずにあきらめてよい（次に開いたときに作る）
  const reason = p3TryWithUserLock_(5000, () => {
    // ロック待ちの間に別実行が作り終えている場合があるため、取得後に読み直す
    if (p3MetaGet_(ss, 'lastDailyBackupDate', true) === today) return 'already';
    const startedAt = Date.parse(p3MetaGet_(ss, 'dailyBackupStartedAt')) || 0;
    if (Math.abs(Date.now() - startedAt) < P3_DAILY_BACKUP_CLAIM_MS_) return 'busy';
    p3MetaSet_(ss, 'dailyBackupStartedAt', p3NowIso_());
    return '';
  }, 'busy');
  if (reason) return skipped(reason);

  try {
    const backup = p3CreateFullBackup_('1日1回の自動バックアップ',
      { meta: { lastDailyBackupDate: today, dailyBackupStartedAt: '' } });
    return { created: true, backup, reason: 'created' };
  } catch (e) {
    // 次に開いたとき、印が古くなるのを待たずに、やり直せるように
    try { p3MetaSet_(ss, 'dailyBackupStartedAt', ''); } catch (metaError) {}
    throw e;
  }
}

function setDailyBackupEnabledFromWeb(enabled) {
  try {
    ensureDataProtectionReady_();
    const ss = getSs_();
    const before = p3IsDailyBackupEnabled_(ss);
    const after = !!enabled;
    p3MetaSet_(ss, 'dailyBackupEnabled', after ? '1' : '0');
    p3RecordAudit_(
      'DAILY_BACKUP_SETTING', 'database', ss.getId(),
      after ? '1日1回の自動バックアップを有効化' : '1日1回の自動バックアップを無効化',
      { dailyBackupEnabled: before }, { dailyBackupEnabled: after },
      'setting_' + Utilities.getUuid()
    );
    return {
      success: true,
      enabled: after,
      message: after
        ? '1日1回の自動バックアップを有効にしました。'
        : '1日1回の自動バックアップを無効にしました。手動バックアップと、全消去・学級削除の直前バックアップは引き続き作成されます。'
    };
  } catch (e) {
    logError('setDailyBackupEnabledFromWeb', e);
    return { success: false, error: e.message };
  }
}

function createFullBackupFromWeb(label) {
  try {
    ensureDataProtectionReady_();
    const backup = p3CreateFullBackup_(label || '手動バックアップ');
    return { success: true, backup, message: '完全バックアップを作成しました。' };
  } catch (e) {
    logError('createFullBackupFromWeb', e);
    return { success: false, error: describeAuthError_(e, 'データバックアップ') };
  }
}

function listBackupsFromWeb() {
  try {
    ensureDataProtectionReady_();
    const ss = getSs_();
    p3CleanupBackups_(ss);
    return { success: true, items: p3GetBackupIndex_(ss) };
  } catch (e) {
    logError('listBackupsFromWeb', e);
    return { success: false, error: e.message };
  }
}
