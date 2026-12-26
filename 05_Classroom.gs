/**
 * @fileoverview Google Classroomへの時間割、学級通信のPDF投稿など連携機能
 */

/**
 * データベースから次の登校日の予定を読み取り、Google Classroomにお知らせとして投稿します。
 * 本日が登校日のときのみ実行し、休みを挟む場合は休み直前の登校日に休み明けの予定を投稿します
 * （例：金曜日に翌週月曜日の予定を投稿）。
 */
function postScheduleToClassroom() {
  // 時間主導トリガーから呼ばれる。ここで起きたことは先生の画面に出ないので、
  // 結果を覚えておき、次にアプリを開いたときに知らせる（recordAutoPostResult_）。
  // 以前は失敗しても「ログ」シートに1行残るだけで、保護者に予定が届いていない
  // ことに先生が気づく手立てが無かった。
  try {
    const result = postScheduleToClassroom_core_();
    recordAutoPostResult_(!result.held, result);
  } catch (error) {
    logError("postScheduleToClassroom", error);
    recordAutoPostResult_(false, {
      posted: false,
      message: describeAuthError_(error, 'Google Classroom 連携')
    });
  }
}

// 自動投稿の結果（利用者ごと）。{ lastRun, failure } を JSON で持つ。
const SP_KEY_AUTO_POST_STATUS = 'sp_autoPostStatus';
// アプリの外で変わった予定を、確かめるまで自動投稿しないか。'off' のときだけ、待たずに投稿する
const SP_KEY_AUTO_POST_HOLD = 'sp_autoPostHold';
// プロパティは1件 9KB までなので、長いエラー文は切る
const AUTO_POST_MESSAGE_MAX_ = 400;

/**
 * 自動投稿の結果を読みます。
 * @returns {{lastRun: ?Object, failure: ?Object}} どちらも { at, ok, posted, message }。
 *   failure は「できなかった」ことの知らせで、次に投稿できるか、先生が確認するまで残る。
 *   先生が確かめるのを待っているだけのときは { held: true, target: 投稿する日, sheet: 学級のシート名,
 *   since: 待ちはじめた日時 } が付く（at は、いちばん新しい自動投稿の日時）
 */
function getAutoPostStatus_() {
  let status = {};
  try {
    status = JSON.parse(tGetProp_(SP_KEY_AUTO_POST_STATUS) || '{}') || {};
  } catch (e) {
    status = {};
  }
  return {
    lastRun: (status.lastRun && typeof status.lastRun === 'object') ? status.lastRun : null,
    failure: (status.failure && typeof status.failure === 'object') ? status.failure : null
  };
}

/**
 * 自動投稿の結果を覚えます。
 *
 * 「できなかった」は、次に投稿できるまで消さない。金曜に失敗し、土曜・日曜の
 * 「登校日ではないので見送り」で上書きされると、月曜に開いた先生には何も伝わらない。
 * 確かめるのを待っている投稿も同じで、休みの日に1回通信が失敗しただけで消してはいけない。
 * @param {boolean} ok 例外なく終わったか（確かめるのを待っているときは false）
 * @param {{posted: boolean, message: string, held: ?boolean, target: ?string, sheet: ?string, course: ?string}} result
 */
function recordAutoPostResult_(ok, result) {
  try {
    tReadPropAgain_(SP_KEY_AUTO_POST_STATUS); // 投稿しているあいだに、先生が「いま投稿する」「投稿しない」を押したかもしれない
    const status = getAutoPostStatus_();
    const entry = {
      at: new Date().toISOString(),
      ok: !!ok,
      posted: !!(result && result.posted),
      message: String((result && result.message) || '').substring(0, AUTO_POST_MESSAGE_MAX_)
    };
    const waiting = status.failure && status.failure.held && !status.failure.acknowledged ? status.failure : null;
    if (result && result.held) {
      const longer = waiting && waiting.sheet === result.sheet; // きのうから待っているところへ、きょうの分も重なった
      Object.assign(entry, {
        held: true, target: result.target, sheet: result.sheet, course: result.course, since: longer ? waiting.since || waiting.at : entry.at
      });
    }
    status.lastRun = entry;
    const keepWaiting = !entry.held && waiting && waiting.target > formatDate(new Date());
    if (!ok && !keepWaiting) {
      status.failure = Object.assign({ acknowledged: false }, entry);
    } else if (entry.posted) {
      status.failure = null;
    }
    tSetProp_(SP_KEY_AUTO_POST_STATUS, JSON.stringify(status));
  } catch (e) {
    logError('recordAutoPostResult_', e);
  }
}

/** 「できなかった」の知らせを消します（自動投稿をやめたときなど）。 */
function clearAutoPostFailure_() {
  try {
    const status = getAutoPostStatus_();
    if (!status.failure) return;
    status.failure = null;
    tSetProp_(SP_KEY_AUTO_POST_STATUS, JSON.stringify(status));
  } catch (e) {
    logError('clearAutoPostFailure_', e);
  }
}

/**
 * いま使っている学級のものではない「待っている投稿」の記録を消します（学級を消した・複数学級をやめたとき）。
 * 残すと、確かめる画面の無い投稿の知らせが、出つづけます。
 */
function dropOrphanHeldPost_() {
  const failure = getAutoPostStatus_().failure;
  if (!failure || !failure.held) return;
  const sheets = isMultiClassEnabled_() ? getClassList_().map(item => item.sheetName) : [SHEET_NAME_DATABASE];
  if (sheets.indexOf(failure.sheet) < 0) clearAutoPostFailure_();
}

/**
 * [Webアプリ API] 自動投稿ができなかった知らせを「確認した」にします。
 * 確認したあとは、アプリを開いたときの知らせを出しません（設定タブには残ります）。
 * @returns {{success: boolean}}
 */
function acknowledgeAutoPostFailureFromWeb() {
  try {
    const status = getAutoPostStatus_();
    if (status.failure && !status.failure.acknowledged) {
      status.failure.acknowledged = true;
      tSetProp_(SP_KEY_AUTO_POST_STATUS, JSON.stringify(status));
    }
    return { success: true };
  } catch (e) {
    logError('acknowledgeAutoPostFailureFromWeb', e);
    return { success: false, error: e.message };
  }
}

/**
 * [Webアプリ API] 「明日（次の登校日）の予定」をClassroomへ投稿します。
 * メニュー版（postScheduleToClassroom）と同一ロジックを用い、UIに依存せず結果を返します。
 * アプリのボタンからの手動投稿のため、本日が登校日でなくても（土日・休み中でも）投稿できます。
 *
 * situationText は、教員が画面で確認・修正した「今日の様子」の本文です。
 * 省略された場合は予定だけを投稿します（引数なしで呼ばれても従来どおり動きます）。
 * AIが作った下書きをそのまま渡してはいけません。必ず人が読んだ後の文章を渡してください。
 * @param {string} [situationText] 教員が確認済みの「今日の様子」本文
 * @param {string} [shownSheetName] 画面に出ている学級のシート名（requireShownClass_）
 * @returns {{success: boolean, posted: boolean, message: string}}
 */
function postScheduleToClassroomFromWeb(situationText, shownSheetName) {
  try {
    validateParams_({ situationText }, {
      situationText: { type: 'string', maxLength: 2000 }
    });
    requireShownClass_(shownSheetName); // 投稿は取り消せない。画面とちがう学級の予定を届けないように、先に確かめる
    const result = postScheduleToClassroom_core_({ manual: true, situationText: situationText });
    // 先生が確かめるのを待っていた予定は、いま届いた（別の学級の分は、まだ待っている）
    const waiting = getAutoPostStatus_().failure || {};
    if (result.posted && waiting.held && waiting.sheet === usedClassSheetName_()) clearAutoPostFailure_();
    return result;
  } catch (error) {
    logError("postScheduleToClassroomFromWeb", error);
    return { success: false, posted: false, message: describeAuthError_(error, 'Google Classroom 連携') };
  }
}

/**
 * [Webアプリ API] 確かめるのを待っていた自動投稿を、いま投稿します。
 *
 * 待っていたのと同じ文を投稿します（「きょうのかだい」は、自動投稿の時刻が来た日の宿題）。
 * 自動投稿と同じ扱いなので、文をAIへ送ることはなく、投稿する予定にまだ確かめていない所があれば待ちます。
 * @returns {{success: boolean, posted: boolean, message: string}}
 */
function postHeldScheduleFromWeb() {
  const lock = tDataLock_();
  if (!lock.tryLock(10000)) {
    return { success: false, posted: false, message: 'ほかの処理が動いています。少し待ってから、もう一度押してください。' };
  }
  try {
    // 別の窓やタブレットで、いま投稿したところかもしれない。ロックの中で読み直し、二重に届けない
    tResetPropsCache_();
    const failure = getAutoPostStatus_().failure;
    if (!failure || !failure.held) {
      return { success: true, posted: false, message: '待っている投稿はありません。' };
    }
    const sheetName = getDbSheet_(getSs_()).getName();
    if (failure.sheet !== sheetName) {
      return { success: false, posted: false, message: '待っている投稿は、別の学級のものです。その学級に切り替えてから投稿してください。' };
    }
    // 連携クラス名は1つしか覚えていないので、学級ごとに書きかえて使う。書きかえたままだと、別の学級の子どもに届いてしまう
    const course = getCourseNameSafe_();
    if (isMultiClassEnabled_() && failure.course && failure.course !== course) {
      return {
        success: false, posted: false,
        message: `この投稿は Classroom のクラス「${failure.course}」へ送るものですが、いまの連携クラス名は「${course}」です。`
          + '「設定」タブの連携クラス名を直してから、もう一度押してください。'
      };
    }
    const result = postScheduleToClassroom_core_({ held: failure });
    // 投稿してもしなくても、もう待つものは無い（その日の予定を、ボタンから投稿してあったときなど）。
    // まだ確かめていない所があったときは、待っている投稿をそのまま残す
    if (!result.held) {
      recordAutoPostResult_(true, result);
      clearAutoPostFailure_();
    }
    return result;
  } catch (error) {
    logError('postHeldScheduleFromWeb', error);
    return {
      success: false, posted: false,
      // 届いたのに、返事だけがうまく戻らないことがある
      message: describeAuthError_(error, 'Google Classroom 連携') + ' もう一度押す前に、Classroom に届いていないか確かめてください。'
    };
  } finally {
    lock.releaseLock();
  }
}

/**
 * [Webアプリ API] 本日の学習予定から「今日の様子」の下書きを作ります。**投稿はしません。**
 *
 * 教員がこの下書きを画面で読んで直し、postScheduleToClassroomFromWeb へ渡す、という
 * 2段構えにするための関数です（16_UnitRecompose.gs の propose→apply と同じ考え方）。
 * 下書きを作れない場合（本日が登校日でない／APIキー未設定／生成失敗）も success:true で返し、
 * 予定だけの投稿を妨げません。呼び出し側は available を見て判断してください。
 * success:false は、画面に出ている学級がいまの学級とちがうときだけです（投稿も断られる）。
 * @param {string} [shownSheetName] 画面に出ている学級のシート名（ocOtherClassMessage_）
 * @returns {{success: boolean, available: boolean, draft: string, dateLabel: string,
 *            reason: string, message: string}}
 */
function proposeTodaySituationFromWeb(shownSheetName) {
  const otherClass = ocOtherClassMessage_(shownSheetName);
  if (otherClass) return { success: false, available: false, message: otherClass };
  const unavailable = (reason, message) => ({
    success: true, available: false, draft: '', dateLabel: '', reason: reason, message: message
  });
  try {
    const ss = getSs_();
    const databaseSheet = getDbSheet_(ss);
    if (!databaseSheet) throw new Error("データベースシートが見つかりません");

    const dbCols = getDbColumns();
    const dbData = databaseSheet.getDataRange().getValues();

    const today = new Date();
    const dateLabel = jstLabel_(today);

    const todayRowData = findTodayRowWithPeriod1_(dbData, dbCols, jstDateKey_(today));
    if (!todayRowData) {
      return unavailable('no-lesson', '本日は授業の予定が入っていないため、下書きは作れませんでした。');
    }

    const lessonContext = buildLessonContext_(todayRowData, dbCols);
    if (!lessonContext) {
      return unavailable('no-lesson', '本日の学習内容が入力されていないため、下書きは作れませんでした。');
    }

    if (!getSetting(SP_KEY_GEMINI_API_KEY)) {
      return unavailable('no-api-key', 'Gemini APIキーが未設定のため、下書きは作れませんでした。');
    }

    const draft = generateTodaySituationDraft_(dateLabel, lessonContext);
    if (!draft) {
      return unavailable('generation-failed', 'AIが下書きを作れませんでした。ご自分で入力するか、予定だけ投稿してください。');
    }

    return {
      success: true, available: true, draft: draft, dateLabel: dateLabel,
      reason: '', message: ''
    };
  } catch (e) {
    // ここで例外を投げると、予定だけを投稿する導線まで巻き添えで止まる。
    logError('proposeTodaySituationFromWeb', e);
    return unavailable('generation-failed', '下書きを作れませんでした。予定だけの投稿はできます。');
  }
}

// 予定投稿の重複防止用ログ（スクリプトプロパティ）と保持期間
const SP_KEY_POSTED_SCHEDULE_LOG = 'sp_postedScheduleLog';
const POSTED_SCHEDULE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14日

/**
 * 指定の識別子が保持期間内に投稿済みかを判定します。
 * 判定に失敗した場合は false を返し、投稿を妨げません（フェイルオープン）。
 * @param {string} fingerprint コースID＋対象日の識別子
 * @param {boolean} [readAgain] true なら、この処理が始まったあとに書かれた分も見る
 * @returns {boolean}
 */
function hasRecentlyPostedSchedule_(fingerprint, readAgain) {
  try {
    const raw = readAgain ? tReadPropAgain_(SP_KEY_POSTED_SCHEDULE_LOG) : tGetProp_(SP_KEY_POSTED_SCHEDULE_LOG);
    if (!raw) return false;
    const log = JSON.parse(raw);
    const ts = log[fingerprint];
    return !!ts && (Date.now() - ts) < POSTED_SCHEDULE_TTL_MS;
  } catch (e) {
    return false;
  }
}

/**
 * 投稿済みの識別子を記録し、保持期間を過ぎた古いエントリを掃除します。
 * @param {string} fingerprint コースID＋対象日の識別子
 */
function recordPostedSchedule_(fingerprint) {
  try {
    let log = {};
    try { log = JSON.parse(tGetProp_(SP_KEY_POSTED_SCHEDULE_LOG) || '{}'); } catch (e) {}
    const now = Date.now();
    log[fingerprint] = now;
    Object.keys(log).forEach(k => { if (now - log[k] >= POSTED_SCHEDULE_TTL_MS) delete log[k]; });
    tSetProp_(SP_KEY_POSTED_SCHEDULE_LOG, JSON.stringify(log));
  } catch (e) {
    logError('recordPostedSchedule_', e);
  }
}

/**
 * 1年生向けの、教科名の読み。
 * ⚠️ 学級通信の表が使う SUBJECT_HIRAGANA_MAP（App_Js_06_Newsletter.html）と同じ中身にそろえること。
 *    画面とサーバーで1つの定義を共有できないため2か所にある（tests/classroom-post.test.mjs が突き合わせる）。
 */
const CLASSROOM_SUBJECT_HIRAGANA_ = {
  '国語': 'こくご',
  '社会': 'しゃかい',
  '算数': 'さんすう',
  '理科': 'りか',
  '生活': 'せいかつ',
  '音楽': 'おんがく',
  '図画工作': 'ずがこうさく',
  '家庭': 'かてい',
  '体育': 'たいいく',
  '中体育': 'なかたいいく',
  '外体育': 'そとたいいく',
  '外国語': 'がいこくご',
  '外国語活動': 'がいこくごかつどう',
  '道徳': 'どうとく',
  '総合': 'そうごう',
  '特活': 'とっかつ',
  '学活': 'がっかつ',
  '学級活動': 'がっきゅうかつどう',
  '図工': 'ずこう',
  '図書': 'としょ',
  '書写': 'しょしゃ',
  '行事': 'ぎょうじ',
  '給食': 'きゅうしょく',
  '掃除': 'そうじ',
  '委員会': 'いいんかい'
};

/**
 * 教科の欄の文字のうち、知っている教科名だけをひらがなにします。
 * 分け合いの書きかた（「国語1/3 行事2/3」「国語、算数」「音楽（専科）」）は、
 * 分数・区切り・かっこをそのまま残します。
 * @param {string} text
 * @returns {string}
 */
function subjectNamesToHiragana_(text) {
  return String(text).replace(/[^\s\d\/.０-９／．、，,・＋+→（）()「」]+/g, name =>
    Object.prototype.hasOwnProperty.call(CLASSROOM_SUBJECT_HIRAGANA_, name)
      ? CLASSROOM_SUBJECT_HIRAGANA_[name] : name);
}

/**
 * 次の登校日の予定をClassroomへ投稿するコアロジック。
 * UI非依存。スキップ時/投稿時を表す結果オブジェクトを返し、異常時は例外を送出します。
 * @param {{manual?: boolean, situationText?: string, held?: Object}} [options]
 *   manual=true のとき手動投稿として扱い、本日が登校日でなくても投稿する。
 *   自動投稿（既定）では、休み中の重複投稿を防ぐため本日が登校日のときのみ投稿する。
 *   situationText は教員が確認・修正済みの「今日の様子」本文。渡された文字列をそのまま
 *   末尾に載せるだけで、この関数がAIを呼ぶことはない。自動投稿では常に未指定になる。
 *   held は、待っていた自動投稿を出すとき（postHeldScheduleFromWeb）の、待っている投稿の記録。
 * @returns {{success: boolean, posted: boolean, message: string, held: ?boolean, target: ?string}}
 *   held は、アプリの外で変わった予定を先生が確かめるまで、投稿を待つこと（target は投稿する日）
 */
function postScheduleToClassroom_core_(options) {
    const isManual = !!(options && options.manual);
    // 教員が画面で確認・修正した「今日の様子」。渡されたものをそのまま載せるだけで、
    // この関数がAIを呼ぶことはない。自動投稿は options を渡さないので常に空になる。
    const situationText = (options && typeof options.situationText === 'string')
      ? options.situationText.trim() : '';
    const ss = getSs_();
    // 自動投稿は1日1回。覚えているシート構成が古いと、名前の変わったシートや別の学級のシートを
    // 読もうとすることがあるので、取り直してから読む
    if (!isManual) ss.refresh_();
    const databaseSheet = getDbSheet_(ss);
    if (!databaseSheet) throw new Error("データベースシートが見つかりません");

    const courseName = getCourseNameSafe_();
    const courseId = getCourseIdByName(courseName);
    if (!courseId) throw new Error(`クラス「${courseName}」見つからず`);

    // 見出しと全行を1回の通信で読む（下の2つは、これを使う）。自動投稿では、見くらべるための控えも
    // いっしょに読む。別々に読むと、あいだに先生が保存したとき、アプリの外で変わったように見えてしまう
    const title = databaseSheet.getName();
    const mirrorValues = isManual ? null : ocReadWithMirror_(ss, title);
    if (isManual) ss.readSheets_([title]);
    const dbCols = getDbColumns();
    const dbData = databaseSheet.getDataRange().getValues({ dateColumns: [dbCols.DATE] });
    const waited = options && options.held;
    const compose = schedulePostComposer_({ manual: isManual, held: waited });

    const post = compose(dbData, dbCols);
    // 重複投稿の防止: 「コースID＋対象日」を識別子にする。本文ではなく対象日で判定するのは、
    // 教員が追記する「今日の様子」の有無で本文が変わっても、同じ日の予定を二重に投稿しないため。
    // 自動投稿で同一対象日が投稿済みならスキップ。手動投稿（教員の明示操作）は常に投稿する。
    const fingerprint = post.skip ? '' : `${courseId}|${jstDateKey_(post.targetDate)}`;
    const alreadyPosted = { success: true, posted: false, message: `${post.dateLabel} の予定は既に投稿済みのためスキップしました。` };
    if (!isManual && fingerprint && hasRecentlyPostedSchedule_(fingerprint)) return alreadyPosted;

    // アプリの外で変わった予定は、先生が確かめるまで自動では投稿しない（22_OutsideReview.gs）
    const held = isManual ? null : ocHoldPost_(ss, title, { rows: dbData, cols: dbCols }, mirrorValues, compose, post);
    if (held) return Object.assign({ success: true, posted: false, held: true, course: courseName }, held);

    if (!post.skip && waited && jstDateKey_(post.targetDate) <= jstDateKey_(new Date())) {
      post.skip = `${post.dateLabel} になったので、投稿しませんでした。`;
    }
    if (post.skip) {
      Logger.log(post.skip);
      return { success: true, posted: false, message: post.skip };
    }
    let postText = post.text;

    // 1年生の残りの漢字（単元名・持ち物など）は Gemini に読みを付けてもらう。ただし
    // **先生がボタンを押したときだけ**。自動投稿は先生の見ていないところで走るので、
    // ここから外部のAIへ送ってはいけない（docs/privacy-policy.html の「いずれもボタンを
    // 押さなければ動きません」）。以前は自動投稿でも毎日送っていた。
    // Gemini未設定・変換失敗時は convertTextToHiragana_ が元の文章を返すため、投稿処理は継続する。
    if (isManual && isFirstGrade_()) {
      postText = convertTextToHiragana_(postText);
    }

    // 「今日の様子」は、教員が画面で確認・修正した文章だけを追記する。
    // ここでAIに生成させることはしない。自動投稿（時間主導トリガー）は situationText を
    // 渡さないため、このセクションは構造的に付かない。
    // （かつては予定からAIが「実際に行われた前提」の文章を作り、教員の確認を経ずに
    //   保護者へ配信していた。事実と異なる内容が学校名義で届くため取りやめた。）
    // 漢字変換の後に追記するのは従来どおり。このセクションは全学年で漢字のまま（保護者が読む想定）。
    if (situationText) postText += `\n【今日の様子】\n${situationText}\n`;

    // ここまでのあいだに、もう一方（時刻の自動投稿と「いま投稿する」）が同じ日の分を出したかもしれない。
    // 投稿は取り消せないので、送る直前にもう一度見る
    if (!isManual && hasRecentlyPostedSchedule_(fingerprint, true)) return alreadyPosted;
    Classroom.Courses.Announcements.create({ text: postText.trim() }, courseId);
    recordPostedSchedule_(fingerprint);
    logInfo(`クラス「${courseName}」へ予定投稿完了`);
    return { success: true, posted: true, message: `クラス「${courseName}」へ ${post.dateLabel} の予定を投稿しました。` };
}

/** 担当学年が1年か（投稿をひらがなで出す）。 */
function isFirstGrade_() {
  return parseInt(usedClassGrade_(), 10) === 1;
}

/**
 * 週案の行から投稿を組み立てる関数を返します（だれの・いつの投稿かは、ここで決めておく）。
 * @param {{manual?: boolean, held?: Object}} options held は、待っている投稿の記録（getAutoPostStatus_ の failure）
 * @returns {function(Array[], Object): Object} 行と列マップを渡す（composeSchedulePost_）
 */
function schedulePostComposer_(options) {
  const held = options.held;
  const settings = {
    today: held ? new Date(held.at) : new Date(),
    since: held ? new Date(held.since || held.at) : null,
    manual: !!options.manual,
    forFirstGrade: isFirstGrade_()
  };
  return (rows, cols) => composeSchedulePost_(rows, cols, settings);
}

/** 日付の、日本時間での "yyyyMMdd"（文字のままで前後をくらべられる）。日付でなければ空文字。 */
function jstDateKey_(date) {
  return (date instanceof Date) ? Utilities.formatDate(date, "JST", "yyyyMMdd") : '';
}

/** 日付の、日本時間での曜日の番号（日曜が 0）。 */
function jstDow_(date) {
  return parseInt(Utilities.formatDate(date, "JST", "u"), 10) % 7; // u:1=月..7=日 → %7で日=0
}

/** 日付を "yyyy/MM/dd（月）" の形にします。 */
function jstLabel_(date) {
  return `${Utilities.formatDate(date, "JST", "yyyy/MM/dd")}（${'日月火水木金土'.charAt(jstDow_(date))}）`;
}

/**
 * 投稿する文を組み立てます。シートの読み書きも、投稿もしません。
 *
 * 自動投稿を待つかどうかは、「いまのシートの行」と「先生が確かめた内容の行」の両方をここに通し、
 * 同じ文になるかで決めます（22_OutsideReview.gs の ocHoldPost_）。
 *
 * 日付の比較・判定はすべて日本時間（JST）で行います。スプレッドシートやスクリプトの
 * タイムゾーン設定に依存せず、「次の日付」「今日の日付」が日本時間でずれないようにするためです。
 * @param {Array[]} rows データベースの行（日付の列は Date）
 * @param {Object} dbCols 列マップ（1始まり）
 * @param {{today: Date, since: ?Date, manual: boolean, forFirstGrade: boolean}} options
 *   since は、待っていた自動投稿を出すときの、待ちはじめた日時（today は、最後に待った自動投稿の日時）
 * @returns {{skip: string, targetDate: ?Date, dateLabel: string, text: string}}
 *   skip は投稿しない理由（投稿するなら空文字）
 */
function composeSchedulePost_(rows, dbCols, options) {
  const rowsByDate = firstRowsByDate_(rows, dbCols);
  // 登校日（1校時に予定あり）
  const lessonKeys = [...rowsByDate.keys()].filter(key => rowsByDate.get(key)[dbCols.PERIOD1 - 1]).sort();
  const skip = message => ({ skip: message, targetDate: null, dateLabel: '', text: '' });

  // 待っていた自動投稿は、待っているあいだにその日が休みに変わっていることがある。そのときは、
  // 待ちはじめてからの、いちばん後の登校日のぶんとして組み立てる（その日の宿題も、まだ届いていない）
  const runKey = jstDateKey_(options.today);
  const sinceKey = options.since ? jstDateKey_(options.since) : runKey;
  const todayKey = lessonKeys.filter(key => key >= sinceKey && key <= runKey).pop() || runKey;

  // 本日（日本時間）の行データ。登校日でなければ null。「きょうのかだい」の組み立てに用いる。
  const todayRowData = lessonKeys.indexOf(todayKey) >= 0 ? rowsByDate.get(todayKey) : null;

  // 自動投稿では、休み中は投稿しない。休みに入る前の最終登校日に休み明けの予定を投稿済みのため、
  // ここで投稿すると同じ予定が重複して投稿されてしまう。
  // 一方、アプリのボタンから投稿するとき（手動の投稿・待っていた投稿）は、土日・休み中でも
  // 投稿できるよう、この判定をしない。
  if (!options.manual && !options.since && !todayRowData) return skip('本日は登校日ではないため投稿をスキップしました。');

  // 本日（日本時間）より後で、1校時に予定が入っている最も近い登校日を探す。
  // これにより休みを挟む場合でも、休み直前の登校日に次の登校日分が投稿される
  // （例：金曜日に翌週月曜日の予定を投稿）。
  const nextKey = lessonKeys.find(key => key > todayKey);
  if (!nextKey) return skip('次の登校日の予定が見つからないため投稿をスキップしました。');
  const foundRowData = rowsByDate.get(nextKey);
  const targetDate = foundRowData[dbCols.DATE - 1];

  // 担当学年が1年生のときは、子どもが自分で読めるように予定をひらがなで出す。
  // 見出し・曜日・教科名はここで直す。AIは使わないので、自動投稿でも同じに効く。
  const forFirstGrade = options.forFirstGrade;
  const label = (kanji, hiragana) => (forFirstGrade ? hiragana : kanji);
  const subjectText = (text) => (forFirstGrade ? subjectNamesToHiragana_(text) : text);
  const headingDate = forFirstGrade
    ? `${Utilities.formatDate(targetDate, "JST", "yyyy/MM/dd")}（${['にち', 'げつ', 'か', 'すい', 'もく', 'きん', 'ど'][jstDow_(targetDate)]}）`
    : jstLabel_(targetDate);

  // 次の登校日（あした）の行から値を取得するヘルパー。
  const nextCell = (key) => (dbCols[key] ? (foundRowData[dbCols[key] - 1] || '').toString().trim() : '');
  // 本日（きょう）の行から値を取得するヘルパー。本日の行が無い場合は空文字。
  const todayCell = (key) => (dbCols[key] && todayRowData ? (todayRowData[dbCols[key] - 1] || '').toString().trim() : '');

  // 「あしたのよてい📅」: 次の登校日の行事・朝学習・1〜6校時の教科名と単元名
  let postText = `あしたのよてい📅（${headingDate}）\n\n`;
  const event = nextCell('EVENT');
  if (event) postText += `${label('行事', 'ぎょうじ')}：${event}\n`;
  const morning = nextCell('MORNING');
  if (morning) postText += `${label('朝学習', 'あさがくしゅう')}：${subjectText(morning)}\n`;
  const periodLabels = ['１', '２', '３', '４', '５', '６'];
  for (let n = 1; n <= 6; n++) {
    const subject = nextCell('PERIOD' + n);
    if (!subject) continue;
    const unit = nextCell('UNIT' + n);
    postText += `${periodLabels[n - 1]}${label('時間目', 'じかんめ')}：${subjectText(subject)}`
      + (unit ? `「${unit}」` : '') + `\n`;
  }

  // 「きょうのかだい🏚️」: 本日の行の課題をリストアップ
  const homeworkItems = listifyCellText_(todayCell('HOMEWORK'));
  if (homeworkItems.length) {
    postText += `\nきょうのかだい🏚️\n`;
    homeworkItems.forEach(h => { postText += `・${h}\n`; });
  }

  // 「もちもの✏️」: 次の登校日（あした）の行の持ち物をリストアップ
  const itemList = listifyCellText_(nextCell('ITEMS'));
  if (itemList.length) {
    postText += `\nもちもの✏️\n`;
    itemList.forEach(it => { postText += `・${it}\n`; });
  }

  return { skip: '', targetDate: targetDate, dateLabel: jstLabel_(targetDate), text: postText };
}

/**
 * 日付ごとの行を引ける形にします。同じ日付の行が2つ以上あるときは、上の行です
 * （週案の画面と同じ。22_OutsideReview.gs は、2つあることを先生に知らせます）。
 * @returns {Map<string, Array>} "yyyyMMdd"（日本時間）→ 行
 */
function firstRowsByDate_(rows, dbCols) {
  const found = new Map();
  rows.forEach(row => {
    const key = jstDateKey_(row[dbCols.DATE - 1]);
    if (key && !found.has(key)) found.set(key, row);
  });
  return found;
}

/**
 * セル内のテキストを、リスト表示用の項目配列に分割します。
 * まず改行で分割し、1項目に収まる場合は読点（、，）やカンマ（,）でも分割します。
 * 空要素は取り除きます。
 * @param {*} value セルの値
 * @returns {string[]} 項目の配列（空のときは空配列）
 */
function listifyCellText_(value) {
  const raw = (value == null ? '' : value).toString().trim();
  if (!raw) return [];
  let parts = raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (parts.length <= 1) {
    parts = raw.split(/[、，,]/).map(s => s.trim()).filter(Boolean);
  }
  return parts;
}

/**
 * 本日（日本時間）の行データを探します。1校時に予定が入っている行だけを「登校日」とみなします。
 *
 * 予定の投稿（postScheduleToClassroom_core_）と「今日の様子」の下書き作成
 * （proposeTodaySituationFromWeb）の両方が本日の行を必要とするため、関数に切り出しています。
 * @param {Array[]} dbData データベースの全行
 * @param {Object} dbCols getDbColumns() の列マップ（1始まり）
 * @param {string} todayKey 本日の日付キー（JSTの yyyyMMdd）
 * @returns {?Array} 本日の行データ。登校日でなければ null
 */
function findTodayRowWithPeriod1_(dbData, dbCols, todayKey) {
  const row = firstRowsByDate_(dbData, dbCols).get(todayKey);
  return row && row[dbCols.PERIOD1 - 1] ? row : null;
}

/**
 * 1日分の行データから、AIに渡す授業内容のコンテキスト文字列を組み立てます。
 * 行事・朝学習・1〜6校時（教科・単元・学習内容）をまとめたテキストを返します。
 * @param {Array} rowData データベースの1行分の配列
 * @param {Object} dbCols getDbColumns() の列マップ（1始まり）
 * @returns {string} 授業内容のコンテキスト（空の場合は空文字）
 */
function buildLessonContext_(rowData, dbCols) {
  if (!rowData) return '';
  const cell = (key) => (dbCols[key] ? (rowData[dbCols[key] - 1] || '').toString().trim() : '');

  let ctx = '';
  const event = cell('EVENT');
  if (event) ctx += `行事: ${event}\n`;
  const morning = cell('MORNING');
  if (morning) ctx += `朝学習: ${morning}\n`;

  for (let n = 1; n <= 6; n++) {
    const subject = cell('PERIOD' + n);
    if (!subject) continue;
    const unit = cell('UNIT' + n);
    const content = cell('CONTENT' + n);
    let line = `${n}時間目: ${subject}`;
    if (unit) line += ` 「${unit}」`;
    if (content) line += ` ${content}`;
    ctx += line + '\n';
  }
  return ctx.trim();
}

/**
 * 指定されたクラス名から、Google ClassroomのコースIDを探し出します。
 *
 * **結果はキャッシュしません。** 以前はスクリプト全体のキャッシュ（ScriptCache）に
 * 「クラス名」だけを鍵にして6時間入れていた。1つのURLを多数の先生へ配る運用では
 * このキャッシュを全員が共有するため、別の学校の先生が同じ名前（「4年2組」など）の
 * クラスを持っていると、その先生には**他人のクラスのID**が返り、投稿が
 * 「権限がありません」で失敗していた（毎日の自動投稿は黙って失敗する）。
 * 投稿は1日に数回しか無く、一覧の取得は1往復で済むので、覚えておく利点のほうが小さい。
 *
 * 同じ名前の有効なクラスが複数あるとき（前年度のクラスをアーカイブしていない等）は、
 * いちばん新しく作られたものを使います。
 * @param {string} courseName クラス名
 * @returns {string} コースID
 */
function getCourseIdByName(courseName) {
  try {
    const matches = [];
    let pageToken = null;
    do {
      const response = Classroom.Courses.list({ pageSize: 100, courseStates: ['ACTIVE'], pageToken: pageToken });
      (response.courses || []).forEach(c => { if (c.name === courseName) matches.push(c); });
      pageToken = response.nextPageToken;
    } while (pageToken);

    if (matches.length === 0) throw new Error(`クラス「${courseName}」が見つかりません`);
    // 一覧は新しい順に返るが、それを当てにせず作成日時で選ぶ（同じなら先に出たほう）
    const course = matches.reduce((best, c) =>
      (String(c.creationTime || '') > String(best.creationTime || '') ? c : best));
    if (matches.length > 1) {
      logInfo(`クラス「${courseName}」が${matches.length}つあります。いちばん新しく作られたものへ投稿します。`
        + '前年度のクラスが残っている場合は、Classroom でアーカイブしてください。');
    }
    return course.id;
  } catch (e) {
    logError("getCourseIdByName", e);
    throw e;
  }
}

function listCoursesFromWeb() {
  try {
    let courses = [];
    let pageToken = null;
    do {
      const response = Classroom.Courses.list({ pageSize: 100, courseStates: ['ACTIVE'], pageToken: pageToken });
      if (response.courses) {
        courses = courses.concat(response.courses);
      }
      pageToken = response.nextPageToken;
    } while (pageToken);

    const names = courses.map(c => c.name);
    logInfo('クラス一覧(Web): ' + names.join(', '));
    return {
      success: true,
      courses: names,
      message: names.length ? `${names.length}件のクラスを取得しました。` : '有効なクラスが見つかりませんでした。'
    };
  } catch (e) {
    logError("listCoursesFromWeb", e);
    return { success: false, courses: [], message: `クラス一覧取得エラー: ${e.message}` };
  }
}

/**
 * Classroom へ添付するファイルを、そのクラスの参加者だけが開けるように共有します。
 *
 * Classroom はコースごとに参加者のグループ（courseGroupEmail）を維持しているので、
 * そこへ閲覧権限を与える。「リンクを知っている全員」にはしない（17_DriveApi.gs 参照）。
 * 追加の権限は要らない（コースの取得は classroom.courses.readonly、権限付与は
 * 自分が作ったファイルなので drive.file の範囲）ため、先生に再承認を求めずに済む。
 *
 * **共有に失敗しても投稿は続ける。** 投稿そのものが止まるほうが困るため、
 * ここでは例外を投げず、教員へ伝える注意文を返して呼び出し側に判断させる。
 * @param {string} fileId 共有するファイルのID
 * @param {string} courseId 対象コースのID
 * @returns {string} 教員へ伝える注意文（うまくいったときは空文字）
 */
function shareFileWithCourse_(fileId, courseId) {
  const manualHint = '児童が開けない場合は、Google ドライブでこのファイルをクラスへ共有してください。';
  try {
    const course = Classroom.Courses.get(courseId);
    const groupEmail = course && course.courseGroupEmail;
    if (!groupEmail) {
      // 個人アカウント運用の Classroom などでは、コースのグループが無いことがある。
      logInfo(`コース ${courseId} に共有用グループが無いため、共有設定は変更しませんでした。`);
      return `このクラスには共有用のグループが無いため、ファイルの共有設定は変更していません。${manualHint}`;
    }
    driveShareReaderWithGroup_(fileId, groupEmail);
    logInfo(`ファイル ${fileId} をクラスの参加者（${groupEmail}）へ共有しました。`);
    return '';
  } catch (e) {
    logError('shareFileWithCourse_', e);
    return `ファイルの共有設定を変更できませんでした。${manualHint}`;
  }
}
