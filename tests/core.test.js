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
const exp = (date, amount, type = 'expense', pay = 'card') => ({ id: ++id, ts: id, type, amount, date, cat: 'food', pay });
function setup(items = []) {
  global.S = {
    items, overrides: [], history: {},
    plan: { periodType: 'payday', payday: 25, payAdjust: true, income: 200000, saving: 30000,
            fixed: [{ id: 1, name: '固定費', amount: 90000 }], weekdayAmt: 2000, holidayAmt: 4500, holidayOff: true },
  };
}
const at = d => { NOW = d + 'T12:00:00'; };
const cur = () => compute(getPeriod(todayKey()));
const day = (c, k) => c.days.find(d => d.key === k);

/* 例に使う月：2026-11-25(水) 〜 2026-12-24(木)。平日22日・土日8日 → 目安の合計 80,000円（ちょうど） */
/* 2027-01-25(月) 〜 2027-02-24(水)：31日。平日 20日・休日 11日（祝日を含む） → 2000*20+4500*11 = 89,500 > 80,000 */

test('生活費予算 = 月給 − 固定費 − 貯金目標 = 80,000円', () => {
  setup(); at('2026-12-01');
  assert.equal(cur().life, 80000);
});

test('目安は平日2,000円・土日4,500円。合計が80,000円以下の月はそのまま', () => {
  setup(); at('2026-12-01');
  const c = cur();
  c.days.forEach(d => assert.equal(d.budget, d.off ? 4500 : 2000));
  assert.equal(c.budgetTotal, 80000);
});

test('目安の合計が80,000円を超える月は、比率を保って80,000円に収める（整数円）', () => {
  setup(); at('2027-02-01');
  const c = cur();
  assert.ok(2000 * c.nW + 4500 * c.nO > 80000);
  assert.equal(c.budgetTotal, 80000);
  c.days.forEach(d => assert.ok(Number.isInteger(d.budget)));
  assert.ok(Math.abs(c.baseO / c.baseW - 2.25) < 0.01);
});

test('目安の合計が80,000円より少ない月は、差額が月初から余裕資金になる', () => {
  // 2月の給料日 2027-02-25(木)〜2027-03-24(水)：28日
  setup(); at('2027-02-25');
  const c = cur();
  const total = 2000 * c.nW + 4500 * c.nO;
  assert.ok(total < 80000, String(total));
  assert.equal(c.budgetTotal, total);
  assert.equal(c.buffer, 80000 - total);
});

test('平日に2,000円未満しか使わなかった → 差額が余裕資金に入る', () => {
  setup([exp('2026-11-30', 1200)]); at('2026-12-01');   // 11/30(月)
  const c = cur();
  assert.equal(day(c, '2026-11-30').diff, 800);
  // 11/25〜11/29 は記録なし（全額使い残し）。月曜の分だけ確認する
  const others = sum(c.days.filter(d => d.key < '2026-11-30'), d => d.budget);
  assert.equal(c.buffer, others + 800);
});

test('平日に2,000円を超えた → 超過額を表示し、余裕資金から補う', () => {
  setup([exp('2026-11-25', 2000), exp('2026-11-26', 2000), exp('2026-11-27', 2000), exp('2026-11-28', 4500), exp('2026-11-29', 4500),
         exp('2026-11-30', 2600)]); at('2026-12-01');
  const c = cur();
  assert.equal(day(c, '2026-11-30').over, 600);
  assert.equal(c.buffer, 0);
  assert.equal(c.savingForecast, 29400);      // 余裕資金がないので貯金見込みが減る
});

test('土日に4,500円未満 / 超えた', () => {
  setup([exp('2026-11-28', 3000), exp('2026-11-29', 5300)]); at('2026-11-30');
  const c = cur();
  assert.equal(day(c, '2026-11-28').diff, 1500);
  assert.equal(day(c, '2026-11-29').over, 800);
  // 余裕資金 = 25〜27日（記録なし 6,000）＋ 1,500 − 800
  assert.equal(c.buffer, 6000 + 1500 - 800);
});

test('日次目安は超えたが週間予算には余裕がある → 日の超過と週の残りを別々に出す', () => {
  // 11/30(月)〜12/6(日) の週。月曜に3,000円
  setup([exp('2026-11-30', 3000)]); at('2026-11-30');
  const c = cur();
  assert.equal(day(c, '2026-11-30').over, 1000);
  assert.equal(c.week.budget, 2000 * 5 + 4500 * 2);
  assert.equal(c.week.spent, 3000);
  assert.equal(c.week.left, 19000 - 3000);
  assert.equal(c.week.daysLeft, 7);
});

test('週間予算を超えた', () => {
  setup([exp('2026-11-30', 15000), exp('2026-12-01', 6000)]); at('2026-12-01');
  const c = cur();
  assert.equal(c.week.left, 19000 - 21000);
  assert.equal(c.week.daysLeft, 6);
});

test('月をまたぐ週は月の境目で分け、週間予算の合計 = 日次目安の合計。支出は1つの週にだけ入る', () => {
  setup([exp('2026-12-24', 1000), exp('2026-12-25', 7000)]); at('2026-12-24');
  const a = compute(getPeriod('2026-12-24')), b = compute(getPeriod('2026-12-25'));
  // 12/21(月)〜12/27(日) の週が、12/24(木)まで と 12/25(金)から に分かれる
  const wa = a.weeks[a.weeks.length - 1], wb = b.weeks[0];
  assert.equal(wa.start, '2026-12-21'); assert.equal(wa.end, '2026-12-24'); assert.ok(wa.partial);
  assert.equal(wb.start, '2026-12-25'); assert.equal(wb.end, '2026-12-27'); assert.ok(wb.partial);
  assert.equal(wa.spent, 1000); assert.equal(wb.spent, 7000);
  for (const c of [a, b]) assert.equal(sum(c.weeks, w => w.budget), c.budgetTotal);
  assert.equal(sum(a.weeks, w => w.spent) + sum(b.weeks, w => w.spent), 8000);
  // 月初の端数週（11/25(水)〜11/29(日)）
  const n = compute(getPeriod('2026-11-25'));
  assert.equal(n.weeks[0].start, '2026-11-25'); assert.equal(n.weeks[0].end, '2026-11-29');
});

test('月間生活費が足りなくなりそう → 再計算（通常は比率を保つ／節約は均等）。過去の日・週・支出は変えない', () => {
  setup([exp('2026-11-28', 30000)]); at('2026-12-02');
  const c = cur();
  assert.ok(c.need > 0);
  // 今日（12/2）までの目安は変えない。明日から配り直す
  const pastBudgets = c.days.filter(d => d.key <= '2026-12-02').map(d => d.budget);
  const money = c.life - sum(c.days.filter(d => d.key < '2026-12-02'), d => d.spent) - 2000;
  const r = recalcPlan(c, 'ratio');
  assert.equal(r.from, '2026-12-03');
  assert.equal(r.afterRest, money);
  assert.ok(Math.abs(r.holiday / r.weekday - 2.25) < 0.01);
  const e = recalcPlan(c, 'even');
  assert.ok(Math.max(...Object.values(e.map)) - Math.min(...Object.values(e.map)) <= 1);
  // 今週（11/30〜12/6）の新しい週間予算 = 月・火・水（今日）の目安 + 木〜日の新しい目安
  assert.equal(r.weekAfter, 2000 * 3 + sum(c.week.days.filter(d => d.key > '2026-12-02'), d => r.map[d.key]));
  S.overrides.push({ start: c.period.start, from: r.from, mode: 'ratio', map: r.map });
  const c2 = cur();
  assert.deepEqual(c2.days.filter(d => d.key <= '2026-12-02').map(d => d.budget), pastBudgets);
  assert.equal(c2.need, 0);
  assert.equal(c2.savingForecast, 30000);
  assert.equal(S.items.length, 1);
});

test('再計算しても足りないときは、不足額と貯金見込みを出す', () => {
  setup([exp('2026-11-28', 90000)]); at('2026-12-01');
  // 使える額 = 80,000 − 90,000 − 今日の目安 2,000 = −12,000
  const r = recalcPlan(cur(), 'ratio');
  assert.equal(r.short, 12000);
  assert.equal(r.savingForecast, 18000);
});

test('今日だけ使いすぎた → 明日からの目安を減らせば、貯金見込みは目標に戻る', () => {
  setup([exp('2026-11-25', 2000), exp('2026-11-26', 2000), exp('2026-11-27', 2000), exp('2026-11-28', 6000)]); at('2026-11-28');
  const c = cur();
  assert.equal(c.need, 1500);
  const r = recalcPlan(c, 'ratio');
  assert.equal(r.from, '2026-11-29');
  assert.equal(r.afterRest, r.beforeRest - 1500);
  S.overrides.push({ start: c.period.start, from: r.from, mode: 'ratio', map: r.map });
  assert.equal(cur().need, 0);
  assert.equal(cur().savingForecast, 30000);
  assert.equal(cur().week.budget, c.week.budget - sum(c.week.days.filter(d => d.key > '2026-11-28'), d => d.budget - r.map[d.key]));
});

test('特別支出：余裕資金 → 貯金見込みの順。登録前のシミュレーションと登録後が一致し、月間生活費は減らない', () => {
  setup([]); at('2026-11-27');   // 25,26日の使い残し 4,000円
  const before = cur();
  assert.equal(before.buffer, 4000);
  const sim = specialSim('2026-11-27', 10000);
  assert.deepEqual([sim.fromBuffer, sim.fromSaving, sim.forecastAfter, sim.shortToTarget], [4000, 6000, 24000, 6000]);
  S.items.push(exp('2026-11-27', 10000, 'special'));
  const c = cur();
  assert.equal(c.buffer, 0);
  assert.equal(c.savingForecast, sim.forecastAfter);
  assert.equal(c.normalLeft, before.normalLeft);
  assert.equal(c.need, 0, '特別支出だけでは再計算を提案しない');
  // 編集時のシミュレーションは、その記録を除いて計算する
  assert.equal(specialSim('2026-11-27', 10000, S.items[0].id).forecastAfter, 24000);
});

test('過去の支出を編集・削除すると、余裕資金・週・月がすぐ計算し直される', () => {
  setup([exp('2026-11-30', 5000)]); at('2026-12-02');
  const a = cur();
  S.items[0].amount = 1000;
  const b = cur();
  assert.equal(b.raw, a.raw + 4000);
  assert.equal(b.week.spent, 1000);
  assert.equal(b.normalLeft, 79000);
  S.items = [];
  const c = cur();
  assert.equal(c.week.spent, 0);
  assert.equal(c.normalLeft, 80000);
  assert.equal(c.buffer, sum(c.days.filter(d => d.key < '2026-12-02'), d => d.budget));
});

test('月末に余裕資金が残った → 追加貯金として実績になる', () => {
  setup([exp('2026-12-01', 50000), exp('2026-12-02', 5000, 'special')]); at('2027-01-05');
  const c = compute(getPeriod('2026-12-01'));
  assert.ok(c.ended);
  const m = monthSummary(c);
  assert.equal(m.extraSaving, 80000 - 50000 - 5000);
  assert.equal(m.saving, 200000 - 90000 - 50000 - 5000);   // 月給 − 固定費 − 通常支出 − 特別支出
  assert.equal(m.saving, m.target + m.extraSaving);
  assert.ok(m.achieved);
});

test('支払い方法は集計だけで、生活費の計算は変わらない', () => {
  setup([exp('2026-11-30', 1000, 'expense', 'card'), exp('2026-11-30', 500, 'expense', 'cash'),
         exp('2026-11-30', 300, 'expense', 'paypay'), exp('2026-11-30', 8000, 'special', 'card'),
         { id: 77, type: 'expense', amount: 200, date: '2026-11-30', cat: 'food' }]);   // 古い記録（支払い方法なし）
  at('2026-12-01');
  const c = cur();
  const p = payTotals(c);
  assert.deepEqual(p.by, { card: 9000, cash: 500, paypay: 300, '': 200 });
  assert.equal(p.total, 10000);
  assert.equal(c.normalSpent, 2000);
  const cardOnly = cur().raw;
  S.items.forEach(i => i.pay = 'cash');
  assert.equal(cur().raw, cardOnly);
});

test('期間は給料日（土日祝なら前の営業日）〜次の給料日の前日。年をまたいでも正しい', () => {
  setup();
  assert.deepEqual(getPeriod('2026-12-01'), { start: '2026-11-25', end: '2026-12-24' });
  assert.equal(getPeriod('2026-10-22').start, '2026-09-25');
  assert.equal(getPeriod('2026-10-24').start, '2026-10-23');   // 10/25 は日曜 → 23日(金)
  assert.deepEqual(getPeriod('2027-01-05'), { start: '2026-12-25', end: '2027-01-24' });
});

test('固定費の支払い記録は二重に引かない／祝日は土日の額／終わった月は当時の設定のまま', () => {
  setup([exp('2026-11-25', 0)]); at('2026-11-27');
  const a = cur();
  S.items.push({ id: 999, type: 'fixed', amount: 65000, date: '2026-11-25', fix: 1 });
  assert.equal(cur().raw, a.raw);
  at('2027-01-05');
  const j = compute(getPeriod('2027-01-05'));
  assert.equal(day(j, '2027-01-11').budget, j.baseO);   // 成人の日
  S.history['2026-11-25'] = planFor('2026-11-25');
  S.plan.income = 250000;
  assert.equal(compute(getPeriod('2026-12-01')).life, 80000);
  assert.equal(cur().life, 130000);
});

test('目標：通常30,000円・貯金。2027年1月だけ40,000円・赤字返済 → その月の通常生活費は70,000円、2月は元に戻る', () => {
  setup([]);
  S.plan.goalPurpose = 'saving';
  const jan = periodOfMonth(2027, 1), feb = periodOfMonth(2027, 2);
  assert.deepEqual(jan, { start: '2027-01-25', end: '2027-02-24' });
  assert.equal(monthName(jan.start), '2027年1月');
  S.goalMonths = { [jan.start]: { amount: 40000, purpose: 'repay' } };
  at('2027-01-26');
  const j = compute(jan);
  assert.equal(j.life, 70000);
  assert.equal(j.savingTarget, 40000);
  assert.equal(j.plan.purpose, 'repay');
  assert.equal(goalText(j.plan).status, '返済目標の達成状況');
  assert.equal(j.budgetTotal, 70000);                       // 目安の合計は 70,000円に収まる
  assert.equal(sum(j.weeks, w => w.budget), 70000);
  const f = compute(feb);
  assert.equal(f.life, 80000);
  assert.equal(f.savingTarget, 30000);
  assert.equal(goalText(f.plan).name, '貯金');
});

test('目標の用途だけを変えても、通常生活費・日次目安・週間予算は変わらない', () => {
  setup([exp('2026-11-30', 3000)]); at('2026-12-01');
  const a = cur();
  S.plan.goalPurpose = 'repay';
  const b = cur();
  assert.equal(b.life, a.life);
  assert.deepEqual(b.days.map(d => d.budget), a.days.map(d => d.budget));
  assert.deepEqual(b.weeks.map(w => w.budget), a.weeks.map(w => w.budget));
  assert.equal(b.savingForecast, a.savingForecast);
  S.plan.goalPurpose = 'other'; S.plan.goalLabel = '旅行';
  assert.equal(goalText(cur().plan).name, '旅行');
});
