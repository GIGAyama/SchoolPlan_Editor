// 初期設定ウィザード（App_Js_13_SystemTools.html）の検査。
//
// 終わりの画面に、できたことと、できなかったことが、そのとおりに出るかを見る。
import test from 'node:test';
import assert from 'node:assert/strict';
import { bootClient, setWeek, makeDays } from './helpers/webapp-sandbox.mjs';
import { createDocument } from './helpers/tiny-dom.mjs';

const settle = async () => { for (let i = 0; i < 12; i++) await null; };

/** 年間カレンダーを作ることにして、すべての画面で「次へ」を押す。サーバーの答えは answers（関数なら、呼び出しを受けとる）。 */
async function finish(app, answers) {
  const shown = [];
  const fields = { wizGenCal: { checked: true }, wizCalYear: { value: '2027' }, wizCalStartMonday: { value: '2027-04-05' } };
  app.context.Swal.fire = options => {
    shown.push(options);
    if (options.willClose) options.willClose({ querySelector: selector => fields[selector.slice(1)] || null });
    return Promise.resolve({ isConfirmed: true });
  };
  app.run('openSetupWizard({ manual: true });');
  for (let i = 0; i < 20; i++) {
    await settle();
    for (const call of app.inflight.splice(0)) {
      const answer = answers[call.name];
      if (typeof answer === 'function') answer(call);
      else call.handlers.ok(answer);
    }
    app.clock.advance(0);
  }
  return shown.at(-1);
}

const ANSWERS = {
  getAppSettings: { grade: '4' }, getSetupStatus: { hasGrade: true }, saveGrade: { success: true, data: {} },
  saveAppSettings: { success: true }, markSetupWizardDone: { success: true }, generateAnnualCalendar: { success: true }
};

function boot() {
  const doc = createDocument();
  doc.documentElement = doc.createElement('html');
  const app = bootClient({ document: doc, extraFiles: ['App_Js_13_SystemTools.html'], serverMethods: Object.keys(ANSWERS) });
  app.run('takeGrade_ = renderSaveNotice_ = p2PrepareWeeks_ = function () {};');
  setWeek(app, '2026/08/17', makeDays());
  app.inflight.length = 0;
  return app;
}

test('年間カレンダーを作れたか・作れなかったかを、終わりの画面で知らせる', async () => {
  const made = await finish(boot(), ANSWERS);
  assert.equal(made.title, '初期設定が完了しました！');
  assert.match(made.html, /年間カレンダーを生成しました/);

  const failed = await finish(boot(), { ...ANSWERS, generateAnnualCalendar: { success: false, error: 'だめでした' } });
  assert.match(failed.html, /年間カレンダーの生成に失敗しました: だめでした/);

  // 書いた週案をまだ保存できていないうちは、カレンダーを作り直さない。そのことも知らせる
  const unsaved = boot();
  unsaved.run('toggleEditMode();');
  unsaved.STATE.weekData.days[0].event = '避難訓練';
  unsaved.run('saveWeeklyPlan();');
  const calls = [];
  const last = await finish(unsaved, { ...ANSWERS,
    saveWeeklyPlanDataProtected: call => call.handlers.fail(new Error('NetworkError')),
    generateAnnualCalendar: call => calls.push(call) });
  assert.equal(calls.length, 0);
  assert.match(last.html, /まだ保存できていない週案があるため、年間カレンダーは生成していません/);
});
