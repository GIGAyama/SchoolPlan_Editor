/**
 * @fileoverview スプレッドシート全体のコピー（完全バックアップ）。
 *
 * ## いつ作るか
 *
 * - 先生が「今すぐ完全バックアップ」を押したとき
 * - 全消去・学級の削除・カレンダーの作り直しのように、大きく変える操作の直前
 *
 * 毎日の自動コピーは、2026年12月にやめました。コピーは先生のマイドライブに並ぶので、毎日作ると
 * ドライブが散らかります。ふだんの内容は、Google スプレッドシートの変更履歴が残しています。
 *
 * ## いつ片づけるか
 *
 * - 先生が自分で取ったコピーと、前の年度の記録を残したコピー（`pinned`）は、アプリからは片づけません。
 * - 操作の直前のコピーは、30日たったら、ドライブのごみ箱へ入れます。
 * - 前の版が毎日作っていたコピーは、見つけたら、ドライブのごみ箱へ入れます。
 * - 作ったあとに名前や中身が変わっているコピーは、使われているかもしれないので、残します。
 *
 * 片づけるのは、アプリを開いたあとの手入れ（`runDailyMaintenanceFromWeb`）のときです。
 */

/** 前の版が、1日のはじめに作っていたコピーの「何のためか」。いまは作らない。残っているものを見分けるのに使う。 */
const P3_DAILY_BACKUP_REASON_ = '1日1回の自動バックアップ';

/** 先生が自分で取ったコピーの「何のためか」。前の版は、片づけない印（pinned）を付けていなかった。 */
const P3_MANUAL_BACKUP_REASONS_ = ['設定画面から手動作成', '手動バックアップ'];

/** 監査ログの「コピーを作った」という行の書きだし。このあとに「何のためか」が続く。 */
const P3_BACKUP_AUDIT_PREFIX_ = '完全バックアップを作成: ';

/** アプリが付ける、コピーのファイル名の終わり。 */
const P3_BACKUP_NAME_PATTERN_ = /_バックアップ_\d{8}_\d{6}$/;

/** 作ってから、これより後（ミリ秒）に中身が変わっていれば、使われているとみなす。作るのにかかる時間（長くて6分）より長くする。 */
const P3_BACKUP_SETTLE_MS_ = 10 * 60000;

/** ほかの先生が作った、要らなくなったコピーを、一覧から外すまでの日数。片づけられるのは作った先生のアプリだけなので、それまで待つ。 */
const P3_BACKUP_FORGET_DAYS_ = 90;

/**
 * 前の版が毎日作っていたコピーを、探し終えたデータベースのID（利用者ごと。コンマで区切る）。
 * 探すのは、1冊につき1回だけにする。先生がドライブのごみ箱から戻したものを、また入れてしまわないように。
 */
const UP_KEY_DAILY_BACKUPS_TIDIED = 'up_dailyBackupsTidied';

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
 * スプレッドシート全体のコピー（完全バックアップ）を作ります。
 * @param {string} reason 何のためのコピーか（一覧と監査ログに出る）
 * @param {Object} [options] { pinned: boolean, title: string }
 *   pinned を付けたコピーは、アプリからは片づけません（付けなければ、30日で片づけます）。
 *   title は、ファイルの名前に入れる言葉です。
 * @returns {Object} コピーの情報 { id, name, url, createdAt, reason, pinned? }
 */
function p3CreateFullBackup_(reason, options) {
  const source = getSs_();
  p3RunMigrations_(source);
  source.refresh_(); // 先生が足したばかりのシートも写す（覚えているシートの一覧は、最大5分前のもの）
  const now = new Date();
  const stamp = Utilities.formatDate(now, 'JST', 'yyyyMMdd_HHmmss');
  const title = (options && options.title) || 'バックアップ';
  const backupName = `${p3SanitizeFileName_(source.getName())}_${title}_${stamp}`;
  const backup = sheetsCreate_(backupName, source.getSpreadsheetTimeZone());
  const item = {
    id: backup.getId(),
    name: backupName,
    url: backup.getUrl(),
    createdAt: now.toISOString(),
    reason: String(reason || 'manual').substring(0, 200)
  };
  if (options && options.pinned) item.pinned = true;
  try {
    const emptySheet = backup.getSheets()[0];
    // 「アプリの外で変わった所」をくらべるための控えは、シートの中身から作り直せるので写さない
    const copies = source.getSheets().filter(sheet => !ocIsMirrorName_(sheet.getName())).map(sourceSheet => (
      { sheet: sourceSheet.copyTo(backup), name: sourceSheet.getName(), hidden: sourceSheet.isSheetHidden() }));
    backup.settleCopies_(copies, [emptySheet]);
    // 一覧は「読んで、足して、書く」ので、同時に作ったコピーが一覧から落ちないよう、鍵を取ってから読み直す
    p3WithUserLock_(20000, () => p3SetBackupIndex_(source, [item].concat(p3GetBackupIndex_(source, true))));
  } catch (e) {
    // 作りかけのコピーは、一覧に出ないままドライブに残ってしまうので、ごみ箱へ入れる
    try { driveSetTrashed_(item.id, true); } catch (trashError) {}
    throw e;
  }

  p3RecordAudit_(
    'FULL_BACKUP_CREATE',
    'spreadsheet',
    source.getId(),
    P3_BACKUP_AUDIT_PREFIX_ + item.reason,
    null,
    { backupId: item.id, backupName: item.name },
    'backup_' + Utilities.getUuid()
  );
  return item;
}

/** アプリからは片づけないコピーか（先生が自分で取ったもの・前の年度の記録など）。 */
function p3IsKeptBackup_(item) {
  return !!item.pinned || P3_MANUAL_BACKUP_REASONS_.indexOf(item.reason) >= 0;
}

function p3BackupAgeDays_(item) {
  return (Date.now() - new Date(item.createdAt).getTime()) / 86400000;
}

/** もう要らないコピーか（前の版が毎日作っていたもの・操作の直前のもので30日を過ぎたもの）。 */
function p3IsUnneededBackup_(item) {
  return !p3IsKeptBackup_(item)
    && (item.reason === P3_DAILY_BACKUP_REASON_ || p3BackupAgeDays_(item) > P3_BACKUP_RETENTION_DAYS_);
}

/** 先生に見せるコピーの一覧（新しい順）。 */
function p3ListedBackups_(ss) {
  return p3GetBackupIndex_(ss).filter(item => !p3IsUnneededBackup_(item))
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

/**
 * 要らなくなったコピーをドライブのごみ箱へ入れて、一覧を整えます。
 *
 * アプリがごみ箱へ入れられるのは、いまの先生が作ったコピーだけです。1冊を何人かで使っているときの、
 * ほかの先生が作ったコピーは、その先生がアプリを開いたときに片づきます。
 * @param {Object} ss いまのスプレッドシート
 * @param {Object} files ドライブの中のスプレッドシート（driveListSpreadsheets_ の答え）
 * @returns {number} ごみ箱へ入れた、前の版が毎日作っていたコピーの数
 */
function p3TidyBackups_(ss, files) {
  const own = id => (files[id] && files[id].ownedByMe ? files[id] : null);
  const index = p3GetBackupIndex_(ss);
  const unneeded = index.filter(p3IsUnneededBackup_);
  const searched = (tGetUserProp_(UP_KEY_DAILY_BACKUPS_TIDIED) || '').split(',').filter(Boolean);
  const isSearched = searched.indexOf(ss.getId()) >= 0;
  const daily = unneeded.filter(item => item.reason === P3_DAILY_BACKUP_REASON_).map(item => item.id)
    .concat(isSearched ? [] : p3FindStrayDailyBackups_(ss, files, index));

  const results = {};
  unneeded.map(item => item.id).concat(daily).forEach(id => {
    if (!results[id]) results[id] = p3TrashBackup_(ss, own(id));
  });

  const isUsedAlone = !!own(ss.getId()) && files[ss.getId()].shared === false;
  const settle = list => list.filter(item => {
    const file = own(item.id);
    if (file) return !file.trashed && results[item.id] !== 'trashed'; // 先生が自分でごみ箱へ入れたものも、外す
    // この先生のドライブには無い。完全に消したか、ほかの先生のドライブにある
    if (isUsedAlone) return p3BackupAgeDays_(item) < 1; // 作ったばかりのものは、まだドライブの一覧に出ないことがある
    return !p3IsUnneededBackup_(item) || p3BackupAgeDays_(item) <= P3_BACKUP_FORGET_DAYS_;
  }).map(item => (results[item.id] === 'kept' ? Object.assign({}, item, { pinned: true }) : item));
  if (JSON.stringify(settle(index)) !== JSON.stringify(index)) {
    // 鍵を取れなければ、つぎに開いたときでよい
    p3TryWithUserLock_(5000, () => p3SetBackupIndex_(ss, settle(p3GetBackupIndex_(ss, true))));
  }

  const trashed = daily.filter(id => results[id] === 'trashed').length;
  if (trashed > 0) {
    p3RecordAudit_(
      'DAILY_BACKUP_TIDY', 'spreadsheet', ss.getId(),
      '前の版が毎日作っていたコピー ' + trashed + '件を、ドライブのごみ箱へ移動',
      null, { count: trashed }, 'tidy_' + Utilities.getUuid()
    );
  }
  // いまの週案さえ出てこない一覧は、欠けているのかもしれないので、探し終えたことにしない
  if (!isSearched && files[ss.getId()] && !daily.some(id => results[id] === 'failed')) {
    tSetProp_(UP_KEY_DAILY_BACKUPS_TIDIED, searched.concat(ss.getId()).join(','));
  }
  return trashed;
}

/**
 * コピーを1つ、ドライブのごみ箱へ入れます。
 * @param {Object} ss いまのスプレッドシート
 * @param {Object} file ドライブの情報（この先生のドライブに無ければ null）
 * @returns {string} 'trashed'（入れた）/ 'gone'（もう無い）/ 'kept'（使われているかもしれないので残した）/ 'failed'（入れられなかった）
 */
function p3TrashBackup_(ss, file) {
  if (!file || file.trashed) return 'gone';
  // 名前や中身が変わっているコピーは、先生が取っておいたり、だれかの週案として使われたりしているのかもしれない
  // （日時が分からないときも、残す）
  const changedAfter = new Date(file.modifiedTime).getTime() - new Date(file.createdTime).getTime();
  const isUntouched = P3_BACKUP_NAME_PATTERN_.test(file.name) && changedAfter <= P3_BACKUP_SETTLE_MS_;
  if (file.id === ss.getId() || !isUntouched) return 'kept';
  try {
    driveSetTrashed_(file.id, true);
    return 'trashed';
  } catch (e) {
    console.error('コピーをごみ箱へ入れられませんでした: ' + e.message);
    return 'failed';
  }
}

/**
 * 前の版が毎日作っていたコピーのうち、一覧から落ちたまま、ドライブに残っているものを探します。
 *
 * 1冊を何人かで使っていると、前の版は、ほかの先生が作ったコピーをごみ箱へ入れられないのに、一覧からは外していた。
 * 何のために作ったコピーかは、監査ログに残っている。
 * @returns {string[]} コピーのID
 */
function p3FindStrayDailyBackups_(ss, files, index) {
  const listed = index.map(item => item.id);
  const unknown = Object.keys(files).filter(id => (
    !files[id].trashed && listed.indexOf(id) < 0 && P3_BACKUP_NAME_PATTERN_.test(files[id].name)));
  if (unknown.length === 0) return [];

  const audit = p3EnsureInternalSheets_(ss).audit;
  const columns = ['Summary', 'AfterJson'].map(name => P3_AUDIT_HEADERS_.indexOf(name) + 1);
  ss.prefetchRanges_(columns.map(column => (
    { sheetName: P3_AUDIT_SHEET_, row: 2, column, numColumns: 1 })), { formatted: true });
  const [summaries, details] = columns.map(column => (
    audit.getValuesToEnd(2, column, 1, { formatted: true, reuse: true })));
  const daily = details.filter((row, i) => (
    summaries[i] && summaries[i][0] === P3_BACKUP_AUDIT_PREFIX_ + P3_DAILY_BACKUP_REASON_)).join('\n');
  return unknown.filter(id => daily.indexOf(id) >= 0);
}

function createFullBackupFromWeb(label) {
  try {
    ensureDataProtectionReady_();
    const backup = p3CreateFullBackup_(label || '手動バックアップ', { pinned: true });
    return { success: true, backup, message: '完全バックアップを作成しました。' };
  } catch (e) {
    logError('createFullBackupFromWeb', e);
    return { success: false, error: describeAuthError_(e, 'データバックアップ') };
  }
}

function listBackupsFromWeb() {
  try {
    ensureDataProtectionReady_();
    const items = p3ListedBackups_(getSs_()).map(item => {
      if (p3IsKeptBackup_(item)) return Object.assign({}, item, { pinned: true });
      const expires = new Date(new Date(item.createdAt).getTime() + P3_BACKUP_RETENTION_DAYS_ * 86400000);
      return Object.assign({}, item, { expiresOn: formatDate(expires) });
    });
    return { success: true, items };
  } catch (e) {
    logError('listBackupsFromWeb', e);
    return { success: false, error: e.message };
  }
}
