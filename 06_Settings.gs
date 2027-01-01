/**
 * @fileoverview 設定ダッシュボードのバックエンドAPI
 *
 * すべての設定はスクリプトプロパティに保存・読み取りされます。
 */

// スクリプトプロパティのキー定義
const SP_KEY_COURSE_NAME        = 'sp_courseName';
const SP_KEY_POST_HOUR          = 'sp_postHour';
const SP_KEY_PDF_FOLDER_ID      = 'sp_pdfFolderId';
const SP_KEY_EVENT_PDF_FOLDER_ID = 'sp_eventPdfFolderId';
const SP_KEY_GEMINI_API_KEY     = 'sp_geminiApiKey';
const SP_KEY_GEMINI_MODEL_NAME  = 'sp_geminiModelName';
// Google ピッカーに渡す App ID（Cloud プロジェクト番号）。
// 通常は OAuth トークンから自動で求めて覚える（03_PdfProcessing.gs の getPickerAppId_）。
// 自動で求められない環境では、この値を手で設定すると使われる。
const SP_KEY_PICKER_APP_ID      = 'sp_pickerAppId';
// 次の週の下準備（25_WeeklyPrep.gs）。どれも JSON で、1つの値が 9KB まで入る
const SP_KEY_WEEKLY_PREP        = 'sp_weeklyPrep';
const SP_KEY_WEEKLY_PREP_USUAL  = 'sp_weeklyPrepUsual';   // 曜日ごとの、いつもの朝学習・宿題・持ち物
const SP_KEY_WEEKLY_PREP_RESULT = 'sp_weeklyPrepResult';  // さいごの結果
// 長期休業の期間（「年間一括転記」の欄。02_Database.gs）
const SP_KEY_VACATION_DATES     = 'sp_vacationDates';



/**
 * [Web API] 現在のすべての設定値を取得してWebアプリへ返します。
 * APIキーはマスク表示にします。
 * @returns {Object} 設定値オブジェクト
 */
function getAppSettings() {
  try {
    // 個人設定はユーザー別プロパティから読む（tGetProp_: UserProperties→ScriptPropertiesの順）
    const getVal = (spKey) => {
      return tGetProp_(spKey) || '';
    };

    const apiKey = getVal(SP_KEY_GEMINI_API_KEY);

    return {
      courseName       : getVal(SP_KEY_COURSE_NAME),
      postHour         : getVal(SP_KEY_POST_HOUR),
      // APIキーは先頭2文字＋末尾2文字のみ表示し中央をマスク（肩越しの覗き見対策）。
      // マスク文字「•」を含むため、保存時に既存キーが保持される（saveAppSettings 参照）。
      geminiApiKey     : apiKey
        ? (apiKey.length > 8
            ? apiKey.slice(0, 2) + '••••••••••••••••' + apiKey.slice(-2)
            : '••••••••')
        : '',
      geminiModelName  : getVal(SP_KEY_GEMINI_MODEL_NAME) || 'gemini-2.5-flash',
      grade            : usedClassGrade_() || '3',
      moduleEnabled    : tGetProp_('moduleEnabled') === 'true',
      // 自動投稿が前回どうなったか（設定タブに出す。プロパティを読むだけで通信は増えない）
      autoPost         : getAutoPostStatus_(),
      // アプリの外で変わった予定を、確かめるまで自動投稿しないか（決めていなければ、待つ）
      autoPostHold     : tGetProp_(SP_KEY_AUTO_POST_HOLD) !== 'off'
    };
  } catch(e) {
    logError('getAppSettings', e);
    throw new Error(e.message);
  }
}

/**
 * [Web API] Webアプリから受け取った設定を保存します。
 * @param {Object} settings HTMLからの設定オブジェクト
 */
function saveAppSettings(settings) {
  try {
    if (!settings || typeof settings !== 'object') {
      throw new Error('設定データが不正です。');
    }

    // 投稿時刻のバリデーション
    if (settings.postHour !== undefined && settings.postHour !== '') {
      const hour = parseInt(settings.postHour, 10);
      if (isNaN(hour) || hour < 0 || hour > 23 || !Number.isInteger(hour)) {
        throw new Error('投稿時刻は0〜23の整数で指定してください。');
      }
    }

    const propsToSave = {
      [SP_KEY_COURSE_NAME]         : settings.courseName       || '',
      [SP_KEY_POST_HOUR]           : settings.postHour         || '',
      [SP_KEY_GEMINI_MODEL_NAME]   : settings.geminiModelName  || 'gemini-2.5-flash',
    };

    // APIキーはマスク文字（「•」）が含まれる場合は既存値を保持、新しい値なら上書き
    const newApiKey = settings.geminiApiKey || '';
    if (newApiKey && !newApiKey.includes('•')) {
      propsToSave[SP_KEY_GEMINI_API_KEY] = newApiKey;
    }
    // 個人設定はユーザー別プロパティへ保存
    tSetProps_(propsToSave);

    // モジュール学習設定
    tSetProp_('moduleEnabled', settings.moduleEnabled ? 'true' : 'false');

    // 送られてきたときだけ変える（初期設定の画面からは送られてこない）
    if (settings.autoPostHold !== undefined) {
      tSetProp_(SP_KEY_AUTO_POST_HOLD, settings.autoPostHold ? 'on' : 'off');
    }

    // 自動投稿トリガーを時刻設定に基づいて更新
    const postHour = parseInt(settings.postHour, 10);
    if (!isNaN(postHour) && postHour >= 0 && postHour <= 23) {
      deleteTriggers_('postScheduleToClassroom');
      ScriptApp.newTrigger('postScheduleToClassroom').timeBased().everyDays(1).atHour(postHour).create();
      logInfo(`自動投稿トリガーを設定: 毎日${postHour}時`);
    } else if (settings.postHour === '') {
      // 時刻を空にして保存した場合は自動投稿を停止する（従来は古いトリガーが残り続けていた）
      deleteTriggers_('postScheduleToClassroom');
      clearAutoPostFailure_();
      logInfo('自動投稿時刻が未設定のため、自動投稿トリガーを解除しました');
    }

    logInfo('Webアプリから設定を保存しました。');
    return { success: true, message: '設定を保存しました。' };
  } catch(e) {
    logError('saveAppSettings', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Dashboard API] Classroom のコース一覧を取得してダッシュボードへ返します。
 * @returns {string[]} コース名の配列
 */
function getCourseListForDashboard() {
  try {
    let courses = [];
    let pageToken = null;
    do {
      const response = Classroom.Courses.list({ pageSize: 100, courseStates: ['ACTIVE'], pageToken: pageToken });
      if (response.courses) {
        courses = courses.concat(response.courses.map(c => c.name));
      }
      pageToken = response.nextPageToken;
    } while (pageToken);

    return courses;
  } catch(e) {
    logError('getCourseListForDashboard', e);
    throw new Error(describeAuthError_(e, 'Google Classroom 連携'));
  }
}

// ====================================================
// ===== スクリプトプロパティからの設定読み取り API =====
// ====================================================

/**
 * 設定値をスクリプトプロパティから取得します。
 * @param {string} spKey スクリプトプロパティのキー
 * @returns {string} 設定値
 */
function getSetting(spKey) {
  // 個人設定はユーザー別プロパティから読む（UserProperties→ScriptPropertiesの順）
  return tGetProp_(spKey) || '';
}

/**
 * Gemini API キーを安全に取得します。
 * @returns {string} APIキー
 */
function getApiKeySafe_() {
  const key = getSetting(SP_KEY_GEMINI_API_KEY);
  if (!key) throw new Error('Gemini APIキーが設定されていません。設定ダッシュボードから設定してください。');
  return key;
}

/**
 * Classroom 連携用のコース名を安全に取得します。
 * @returns {string} コース名
 */
function getCourseNameSafe_() {
  const name = getSetting(SP_KEY_COURSE_NAME);
  if (!name) throw new Error('連携クラス名が設定されていません。設定ダッシュボードから設定してください。');
  return name;
}

/**
 * Gemini APIのモデル名を安全に取得します。
 * @returns {string} モデル名（デフォルト 'gemini-2.5-flash'）
 */
function getGeminiModelNameSafe_() {
  return getSetting(SP_KEY_GEMINI_MODEL_NAME) || 'gemini-2.5-flash';
}

/** モデル一覧のキャッシュの鍵（利用者ごとのキャッシュに入れる） */
const GEMINI_MODEL_LIST_CACHE_KEY_ = 'geminiModelList';

/**
 * [Web API] Gemini APIから利用可能なモデル一覧を取得します。
 * generateContent をサポートするモデルのみ返します。
 * @returns {Object} { success: boolean, models: Array<{name: string, displayName: string}>, error?: string }
 */
function getAvailableGeminiModels() {
  try {
    const apiKey = getSetting(SP_KEY_GEMINI_API_KEY);
    if (!apiKey) {
      return { success: false, models: [], error: 'Gemini APIキーが設定されていません。' };
    }

    // パフォーマンス: モデル一覧を1時間キャッシュ。
    // 一覧は API キーごとに違いうるので、**利用者ごとのキャッシュ**に入れる。
    // スクリプト全体のキャッシュに入れていたころは、ほかの先生のキーで取った一覧が
    // 返り、自分のキーでは問い合わせていなかった（キーが誤っていても一覧が出た）。
    const cachedModels = tCacheGet_(GEMINI_MODEL_LIST_CACHE_KEY_);
    if (cachedModels) {
      try {
        return { success: true, models: JSON.parse(cachedModels) };
      } catch (ignore) { /* 壊れていたら取り直す */ }
    }

    const allModels = [];
    let pageToken = '';
    do {
      // API キーは URL クエリに入れない（アクセスログやプロキシに残る）。ヘッダで渡す。
      let url = 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100';
      if (pageToken) {
        url += '&pageToken=' + pageToken;
      }
      const response = UrlFetchApp.fetch(url, { headers: { 'x-goog-api-key': apiKey }, muteHttpExceptions: true });
      const code = response.getResponseCode();
      if (code !== 200) {
        const errBody = JSON.parse(response.getContentText());
        const errMsg = (errBody.error && errBody.error.message) || 'HTTP ' + code;
        return { success: false, models: [], error: 'モデル一覧の取得に失敗しました: ' + errMsg };
      }
      const data = JSON.parse(response.getContentText());
      if (data.models) {
        allModels.push(...data.models);
      }
      pageToken = data.nextPageToken || '';
    } while (pageToken);

    // generateContent をサポートするモデルだけに絞る
    const filtered = allModels
      .filter(m => m.supportedGenerationMethods && m.supportedGenerationMethods.includes('generateContent'))
      .map(m => ({
        name: m.name.replace('models/', ''),
        displayName: m.displayName || m.name.replace('models/', '')
      }));

    // 1時間キャッシュ（CacheServiceの最大6時間だが、1時間で十分）
    tCachePut_(GEMINI_MODEL_LIST_CACHE_KEY_, JSON.stringify(filtered), 3600);
    return { success: true, models: filtered };
  } catch (e) {
    logError('getAvailableGeminiModels', e);
    return { success: false, models: [], error: e.message };
  }
}

// ====================================================
// ===== 初期設定ウィザード API =====
// ====================================================

// ウィザード完了フラグのスクリプトプロパティキー
const SP_KEY_SETUP_WIZARD_DONE = 'sp_setupWizardDone';

/**
 * [Web API] 初期設定の進捗状況を返します。
 * 初回起動時にウィザードを自動表示するかどうかの判定と、
 * ウィザード内の「設定済み」チェック表示に使用します。
 * @returns {Object} 各設定項目の設定済みフラグ
 */
function getSetupStatus() {
  try {
    // データベースシートに日付行（年間カレンダー）が構築済みかを確認
    let hasCalendar = false;
    try {
      const { cols, data } = readWholePlan_();
      hasCalendar = data.slice(1, 31).some(row => row[cols.DATE - 1] instanceof Date);
    } catch (e) {
      // データベースシート未整備の場合は未構築として扱う
    }

    return {
      success: true,
      wizardDone: tGetProp_(SP_KEY_SETUP_WIZARD_DONE) === 'true',
      hasApiKey: !!tGetProp_(SP_KEY_GEMINI_API_KEY),
      hasGrade: !!tGetProp_(SCRIPT_PROP_GRADE),
      hasCourseName: !!tGetProp_(SP_KEY_COURSE_NAME),
      hasCalendar: hasCalendar
    };
  } catch (e) {
    logError('getSetupStatus', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Web API] 初期設定ウィザードを完了（今後自動表示しない）としてマークします。
 */
function markSetupWizardDone() {
  try {
    tSetProp_(SP_KEY_SETUP_WIZARD_DONE, 'true');
    return { success: true };
  } catch (e) {
    logError('markSetupWizardDone', e);
    return { success: false, error: e.message };
  }
}
