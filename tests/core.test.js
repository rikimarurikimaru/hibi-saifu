// 計算ロジック（core.js）のテスト。実行: node --test tests/core.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('vm');
const fs = require('fs');
const path = require('path');

// 「今日」を差し替えられるようにする
const RealDate = Date;
let NOW = '2026-12-01T12:00:00';
global.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return new RealDate(NOW).getTime(); } };
global.document = {};
vm.runInThisContext(fs.readFileSync(path.join(__dirname, '..', 'core.js'), 'utf8'));

let id = 0;
const exp = (date, amount, pay = 'card', type = 'expense') => ({ id: ++id, ts: id, type, amount, date, cat: 'food', pay });
function setup(items = []) {
  global.S = {
    items, history: {}, monthSettings: {},
    plan: { periodType: 'payday', payday: 25, payAdjust: true, income: 200000,
            fixed: [{ id: 1, name: '家賃', amount: 65000 }, { id: 2, name: 'そのほか', amount: 25000 }],
            weekdayAmt: 2000, holidayAmt: 4500, holidayOff: true },
  };
}
const at = d => { NOW = d + 'T12:00:00'; };
const cur = () => compute(getPeriod(todayKey()));
const day = (c, k) => c.days.find(d => d.key === k);

test('生活費予算 = その月の日次目標の合計。貯蓄可能額 = 総収入 − 固定費合計 − 生活費予算（月ごとに変わる）', () => {
  setup(); at('2026-12-01');
  let c = cur();
  assert.equal(c.life, 2000 * 22 + 4500 * 8);   // 11月分：80,000円
  assert.equal(c.savablePlan, 30000);
  at('2027-01-05');                              // 12月分（年末年始の祝日あり）：平日19日・土日祝12日
  c = cur();
  assert.equal(c.life, 2000 * 19 + 4500 * 12);  // 92,000円
  assert.equal(c.savablePlan, 200000 - 90000 - 92000);
  S.plan.weekdayAmt = 3000; S.plan.holidayAmt = 10000;
  assert.ok(cur().savablePlan < 0);
});

test('予算管理期間は25日〜翌月24日（11月分・12月分・1月分）', () => {
  setup();
  assert.deepEqual(getPeriod('2026-12-01'), { start: '2026-11-25', end: '2026-12-24' });
  assert.deepEqual(getPeriod('2027-01-05'), { start: '2026-12-25', end: '2027-01-24' });
  assert.deepEqual(getPeriod('2027-02-01'), { start: '2027-01-25', end: '2027-02-24' });
  assert.equal(monthName('2026-11-25'), '2026年11月');
});

test('日次：目標は設定した金額のまま（月によって変えない）。目標1,800円・支出2,300円なら500円オーバー', () => {
  setup([exp('2026-12-01', 1500), exp('2026-12-01', 800)]); at('2026-12-01');
  S.plan.weekdayAmt = 1800;
  const d = day(cur(), '2026-12-01');
  assert.equal(d.budget, 1800);
  assert.equal(d.spent, 2300);
  assert.equal(d.over, 500);
  // どの月でも目標は設定どおり
  setup(); at('2027-01-05');
  cur().days.forEach(x => assert.equal(x.budget, x.off ? 4500 : 2000));
});

test('週次：週間予算 = 各日の目標の合計（平日2,000×5 + 土日4,500×2 = 19,000）。支出12,000なら残り7,000', () => {
  setup([exp('2026-11-30', 5000), exp('2026-12-01', 4000), exp('2026-12-02', 3000)]); at('2026-12-02');
  const w = cur().week;
  assert.equal(w.start, '2026-11-30'); assert.equal(w.end, '2026-12-06');
  assert.equal(w.budget, 19000);
  assert.equal(w.spent, 12000);
  assert.equal(w.left, 7000);
  assert.ok(Math.abs(w.usage - 12000 / 19000) < 1e-9);
  assert.equal(w.daysLeft, 5);
});

test('日の超過は、週に余裕があってもそのまま出る', () => {
  setup([exp('2026-11-30', 3000)]); at('2026-11-30');
  const c = cur();
  assert.equal(day(c, '2026-11-30').over, 1000);
  assert.equal(c.week.left, 16000);
});

test('月をまたぐ週：月末が木曜なら、翌月の金〜日は翌月の週に入る。同じ支出を二重に数えない', () => {
  setup([exp('2026-12-24', 1000), exp('2026-12-25', 7000)]); at('2026-12-24');
  const a = compute(getPeriod('2026-12-24')), b = compute(getPeriod('2026-12-25'));
  const wa = a.weeks[a.weeks.length - 1], wb = b.weeks[0];
  assert.deepEqual([wa.start, wa.end, wa.partial], ['2026-12-21', '2026-12-24', true]);
  assert.deepEqual([wb.start, wb.end, wb.partial], ['2026-12-25', '2026-12-27', true]);
  assert.equal(wa.budget, 2000 * 4);
  assert.equal(wa.spent, 1000); assert.equal(wb.spent, 7000);
  assert.equal(a.spent + b.spent, 8000);
  for (const c of [a, b]) {
    assert.equal(sum(c.weeks, w => w.budget), c.targetSum);
    assert.equal(sum(c.weeks, w => w.spent), c.spent);
    assert.equal(sum(c.days, d => d.spent), c.spent);
  }
});

test('月次：月間残額 = 生活費予算 − 実際の支出合計', () => {
  setup([exp('2026-11-26', 3000), exp('2026-12-10', 12000, 'cash'), exp('2026-12-24', 500, 'paypay')]); at('2026-12-20');
  const c = cur();
  assert.equal(c.life, 80000);
  assert.equal(c.spent, 15500);
  assert.equal(c.left, 64500);
  assert.ok(Math.abs(c.usage - 15500 / 80000) < 1e-9);
  S.plan.weekdayAmt = 1000;   // 目標を下げると生活費予算も下がる（支出はそのまま）
  assert.equal(cur().life, 1000 * 22 + 4500 * 8);
  assert.equal(cur().left, 1000 * 22 + 4500 * 8 - 15500);
});

test('支払い方法は集計だけ。前からの記録（支払い方法なし）は「未設定」。生活費には1回だけ入る', () => {
  setup([exp('2026-11-30', 1000, 'card'), exp('2026-11-30', 500, 'cash'), exp('2026-11-30', 300, 'paypay'),
         { id: 77, type: 'expense', amount: 200, date: '2026-11-30', cat: 'food' }]);
  at('2026-12-01');
  const c = cur();
  assert.deepEqual(payTotals(c).by, { card: 1000, cash: 500, paypay: 300, '': 200 });
  assert.equal(payTotals(c).total, 2000);
  assert.equal(c.spent, 2000);
  S.items.forEach(i => i.pay = 'cash');
  assert.equal(cur().spent, 2000);
});

test('前に「特別支出」で記録したものも、消さずに支出として数える。固定費の支払い記録は数えない', () => {
  setup([exp('2026-11-30', 10000, 'card', 'special'), { id: 90, type: 'fixed', amount: 65000, date: '2026-11-30', fix: 1 },
         { id: 91, type: 'extra', amount: 5000, date: '2026-11-30' }]);
  at('2026-12-01');
  const c = cur();
  assert.equal(c.spent, 10000);
  assert.equal(c.left, 70000);
  assert.equal(day(c, '2026-11-30').spent, 10000);
});

test('過去の支出を編集・削除すると、日・週・月がすぐ計算し直される', () => {
  setup([exp('2026-11-30', 5000)]); at('2026-12-02');
  S.items[0].amount = 1000;
  let c = cur();
  assert.deepEqual([day(c, '2026-11-30').spent, c.week.spent, c.spent, c.left], [1000, 1000, 1000, 79000]);
  S.items = [];
  c = cur();
  assert.deepEqual([c.week.spent, c.spent, c.left], [0, 0, 80000]);
});

test('月ごとの設定：その月だけ変わり、翌月以降と通常設定には影響しない', () => {
  setup(); at('2027-01-30');
  S.monthSettings['2027-01-25'] = { income: 220000, fixed: [{ id: 1, name: '家賃', amount: 65000 }], weekdayAmt: 1500, holidayAmt: 4000 };
  const j = compute(getPeriod('2027-01-30'));
  assert.equal(j.life, targetSum({ weekdayAmt: 1500, holidayAmt: 4000 }, j.period));
  assert.deepEqual([j.plan.fixed, j.savablePlan, day(j, '2027-02-01').budget], [65000, 220000 - 65000 - j.life, 1500]);
  const f = compute(getPeriod('2027-03-01'));
  assert.deepEqual([f.plan.fixed, day(f, '2027-03-01').budget, f.savablePlan], [90000, 2000, 200000 - 90000 - f.life]);
  assert.equal(S.plan.weekdayAmt, 2000);
});

test('終わった月は、そのときの設定のまま残る', () => {
  setup(); at('2027-01-05');
  S.history['2026-11-25'] = planFor('2026-11-25');
  S.plan.weekdayAmt = 1500;
  const nov = compute(getPeriod('2026-12-01'));
  assert.equal(nov.life, 80000);
  assert.equal(day(nov, '2026-12-01').budget, 2000);
  assert.equal(cur().life, 1500 * 19 + 4500 * 12);   // 今の月は新しい設定
});

test('その月の日次目標の合計', () => {
  setup();
  const p = planFor('2026-11-25');
  assert.equal(targetSum(p, getPeriod('2026-12-01')), 80000);   // 11月分はちょうど
  assert.equal(targetSum(p, getPeriod('2027-01-05')), 92000);   // 12月分
  assert.equal(targetSum({ ...p, weekdayAmt: 2100 }, getPeriod('2026-12-01')), 82200);
});

test('祝日は「祝日も土日扱い」がオンなら土日の目標', () => {
  setup(); at('2027-01-05');
  assert.equal(day(cur(), '2027-01-11').budget, 4500);   // 成人の日
  S.plan.holidayOff = false;
  assert.equal(day(cur(), '2027-01-11').budget, 2000);
});

test('生活費の外の支出（前月のスマホ代 未払い分 12,000円）は、日・週・月の生活費に入れず、その月の貯蓄可能額から引く', () => {
  setup([exp('2026-12-01', 1500), { ...exp('2026-12-01', 12000), outside: true, memo: '前月のスマホ代' }]);
  at('2026-12-01');
  const c = cur();
  assert.equal(day(c, '2026-12-01').spent, 1500);
  assert.equal(c.week.spent, 1500);
  assert.equal(c.spent, 1500);
  assert.equal(c.left, 80000 - 1500);
  assert.equal(c.extraFixed, 12000);
  assert.equal(c.savablePlan, 30000 - 12000);
  // 決まった固定費の支払い記録は、設定で引いてあるので二重に引かない
  S.items.push({ id: 501, type: 'fixed', fix: 1, amount: 65000, date: '2026-12-02' });
  assert.equal(cur().savablePlan, 18000);
  // 翌月には影響しない
  assert.equal(compute(getPeriod('2027-01-05')).extraFixed, 0);
});

test('生活費の外の支出も支払い方法の集計には入る。前の形式（固定費の「今回だけ」）も同じに数える', () => {
  setup([{ ...exp('2026-12-01', 8000, 'cash'), outside: true }, { id: 600, type: 'fixed', fix: 'once', amount: 3000, date: '2026-12-01' }]);
  at('2026-12-01');
  const c = cur();
  assert.equal(c.spent, 0);
  assert.equal(c.outside, 11000);
  assert.equal(c.savablePlan, 30000 - 11000);
  assert.equal(payTotals(c).by.cash, 8000);
});

test('目標より使わなかった分は、日が終わると貯蓄可能額に足される（使いすぎは、その場で引く）', () => {
  // 11/30(月)〜。11/25〜29 は記録どおり目標ちょうど使った
  const full = [exp('2026-11-25', 2000), exp('2026-11-26', 2000), exp('2026-11-27', 2000), exp('2026-11-28', 4500), exp('2026-11-29', 4500)];
  setup([...full, exp('2026-11-30', 1200)]); at('2026-11-30');
  let c = cur();
  assert.equal(c.saved, 0);                    // 今日の使い残し 800円 は、まだ足さない
  assert.equal(c.savable, 30000);
  at('2026-12-01');
  c = cur();
  assert.equal(c.saved, 800);                  // 日が終わったので足す
  assert.equal(c.savable, 30800);
  S.items.push(exp('2026-12-01', 3000));       // 今日 1,000円オーバー → すぐ引く
  c = cur();
  assert.equal(c.saved, -200);
  assert.equal(c.savable, 29800);
});

test('月末の貯蓄可能額 = 総収入 − 固定費 − 生活費の外 − 実際の支出（実際に残るお金と同じ）', () => {
  setup([exp('2026-12-01', 50000), { ...exp('2026-12-02', 5000), outside: true }]); at('2027-01-05');
  const c = compute(getPeriod('2026-12-01'));
  assert.ok(c.ended);
  assert.equal(c.savable, 200000 - 90000 - 5000 - 50000);
});

test('キャラクター：貯めた額でレベルが上がる（1万円ごと）。連続記録は途切れてもレベルは下がらない', () => {
  // 12月分（終わった月）：月給20万 − 固定費9万 − 支出5万 = 6万円残った
  setup([exp('2026-12-01', 50000)]); at('2027-01-10');
  // 今月（12/25〜）の節約分：12/25〜1/9 の目標の合計（記録なし）
  const c = cur(), saved = c.saved;
  const g = growth();
  const before = 2000 * 4 + 4500 * 2;   // 11/25〜11/30（最初の記録より前）は数えない
  assert.equal(g.total, 60000 - before + saved);
  assert.equal(g.lv, Math.floor((60000 - before + saved) / 10000) + 1);
  assert.equal(growth(0).stage.icon, '🥚');
  assert.equal(growth(15000).stage.icon, '🐣');
  assert.equal(growth(35000).stage.icon, '🐥');
  assert.equal(growth(160000).stage.icon, '🐉');
  assert.equal(growth(25000).toNext, 5000);
});

test('連続記録：記録した日か「使わなかった日」が続いた日数。今日まだなら昨日まで', () => {
  setup([exp('2026-12-01', 500), exp('2026-12-02', 800)]); at('2026-12-03');
  S.zeroDays = { '2026-11-30': true };
  assert.deepEqual(streak(), { days: 3, today: false });
  S.zeroDays['2026-12-03'] = true;
  assert.deepEqual(streak(), { days: 4, today: true });
  at('2026-12-05');
  assert.deepEqual(streak(), { days: 0, today: false });
});

test('貯めた額には、使い始める前の日（最初の記録より前）を数えない', () => {
  setup([exp('2026-11-28', 1000)]); at('2026-11-30');
  // 11/25〜27 は使い始める前。11/28 は 4,500 − 1,000 = 3,500、11/29 は記録なし 4,500
  assert.equal(totalSaved(), 3500 + 4500);
});

test('総支出合計 = 生活費の支出 ＋ 生活費の外 ＋ 設定の固定費（記録した固定費の支払いは二重に数えない）', () => {
  setup([exp('2026-12-01', 1500), { ...exp('2026-12-01', 12000), outside: true },
    { id: 700, type: 'fixed', fix: 1, amount: 65000, date: '2026-12-01' }]);
  at('2026-12-01');
  const c = cur();
  assert.equal(c.total, 1500 + 12000 + c.plan.fixed);   // 12/1は28日（11/28）を過ぎているので固定費も入る
  assert.equal(c.spent, 1500);
  assert.equal(c.left, 80000 - 1500);
  assert.equal(c.savablePlan, 30000 - 12000);
});

test('固定費は毎月28日に引く（25日〜27日は総支出に入らない）', () => {
  setup([exp('2026-11-26', 1000)]);
  at('2026-11-27');
  assert.equal(cur().fixedDay, '2026-11-28');
  assert.equal(cur().fixedOut, 0);
  assert.equal(cur().total, 1000);
  at('2026-11-28');
  assert.equal(cur().total, 1000 + cur().plan.fixed);
});
