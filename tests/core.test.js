// 計算ロジック（core.js）のテスト。実行: node --test tests/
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
const exp = (date, amount, type = 'expense') => ({ id: ++id, ts: id, type, amount, date, cat: 'food' });
function setup(items = [], extra = {}) {
  global.S = {
    items, overrides: [], history: {},
    plan: { periodType: 'payday', payday: 25, payAdjust: true, income: 200000, saving: 30000,
            fixed: [{ id: 1, name: '固定費', amount: 90000 }], weekdayAmt: 2000, holidayAmt: 4500, holidayOff: true },
    ...extra,
  };
}
const cur = () => compute(getPeriod(todayKey()));

test('生活費予算は 月給 − 固定費 − 貯金目標 = 80,000円で、日予算の合計もちょうど80,000円', () => {
  setup();
  for (const day of ['2026-01-10', '2026-03-10', '2026-05-10', '2026-08-10', '2026-12-10']) {
    NOW = day + 'T12:00:00';
    const c = cur();
    assert.equal(c.life, 80000);
    assert.equal(sum(c.days, d => d.budget), 80000);
    c.days.forEach(d => assert.ok(Number.isInteger(d.budget)));
    // 平日:休日 ≒ 2000:4500
    assert.ok(Math.abs(c.baseO / c.baseW - 2.25) < 0.01, `${c.baseW} ${c.baseO}`);
  }
});

test('期間は給料日（25日、土日祝なら前の営業日）〜次の給料日の前日', () => {
  setup();
  assert.deepEqual(getPeriod('2026-12-01'), { start: '2026-11-25', end: '2026-12-24' });
  // 2027年1月25日は月曜、2026年10月25日は日曜 → 23日(金)
  assert.equal(getPeriod('2026-10-22').start, '2026-09-25');
  assert.equal(getPeriod('2026-10-23').start, '2026-10-23');
  assert.equal(getPeriod('2026-10-24').start, '2026-10-23');
  // 年またぎ
  assert.deepEqual(getPeriod('2027-01-05'), { start: '2026-12-25', end: '2027-01-24' });
});

test('予算より少なく使った分は余裕資金に入り、今日の残りはまだ入らない', () => {
  NOW = '2026-11-27T12:00:00';   // 期間3日目（25,26 は終わった日）
  setup([exp('2026-11-25', 1000), exp('2026-11-26', 0)]);
  const c = cur();
  const b25 = c.days[0].budget, b26 = c.days[1].budget;
  assert.equal(c.buffer, (b25 - 1000) + b26);
  assert.equal(c.savingForecast, 30000 + c.buffer);
});

test('使いすぎは余裕資金から補い、足りない分は貯金見込みが減る', () => {
  NOW = '2026-11-27T12:00:00';
  setup([exp('2026-11-25', 0)]);
  const b25 = cur().days[0].budget, b26 = cur().days[1].budget;
  // 25日は全く使わず（+b25）、26日に b26 + b25 + 3000 使う → 余裕資金0、貯金見込み −3000
  S.items.push(exp('2026-11-26', b26 + b25 + 3000));
  const c = cur();
  assert.equal(c.buffer, 0);
  assert.equal(c.savingForecast, 27000);
  assert.equal(c.need, 3000);
});

test('今日の使いすぎは、その場で余裕資金から引く', () => {
  NOW = '2026-11-26T12:00:00';
  setup([exp('2026-11-25', 0)]);
  const b25 = cur().days[0].budget, b26 = cur().days[1].budget;
  S.items.push(exp('2026-11-26', b26 + 500));
  assert.equal(cur().buffer, b25 - 500);
});

test('特別支出は余裕資金 → 貯金見込みの順に払い、通常生活費の残高は減らない', () => {
  NOW = '2026-11-27T12:00:00';
  setup([exp('2026-11-25', 0), exp('2026-11-26', 0)]);
  const before = cur();
  const buf = before.buffer;
  S.items.push(exp('2026-11-27', buf + 10000, 'special'));
  const c = cur();
  assert.equal(c.normalLeft, before.normalLeft);
  assert.equal(c.buffer, 0);
  assert.equal(c.savingForecast, 20000);
  assert.equal(c.need, 0, '特別支出だけでは再計算を提案しない');
});

test('期間が終わると、余裕資金の残りも貯金（実績）になる', () => {
  NOW = '2027-01-05T12:00:00';
  setup([exp('2026-12-01', 5000), exp('2026-12-02', 10000, 'special')]);
  const c = compute(getPeriod('2026-12-01'));
  assert.ok(c.ended);
  // 実績 = 月給 − 固定費 − 通常支出 − 特別支出
  assert.equal(c.savingForecast, 200000 - 90000 - 5000 - 10000);
});

test('再計算：通常モードは比率を保ち、節約モードは均等。合計は残りのお金と一致', () => {
  NOW = '2026-12-01T12:00:00';
  setup([exp('2026-11-28', 30000)]);
  const c = cur();
  assert.ok(c.need > 0);
  const money = c.life - sum(c.days.slice(0, c.todayIdx), d => d.spent);
  const r = recalcPlan(c, 'ratio');
  assert.equal(sum(Object.values(r.map)), money);
  assert.ok(Math.abs(r.holiday / r.weekday - 2.25) < 0.01);
  const e = recalcPlan(c, 'even');
  assert.equal(sum(Object.values(e.map)), money);
  assert.ok(Math.max(...Object.values(e.map)) - Math.min(...Object.values(e.map)) <= 1);
  // 適用すると提案は消え、貯金見込みは目標に戻る
  S.overrides.push({ start: c.period.start, from: r.from, mode: 'ratio', map: r.map });
  const c2 = cur();
  assert.equal(c2.need, 0);
  assert.equal(c2.savingForecast, 30000);
  assert.equal(r.savingForecast, 30000);
  assert.equal(r.short, 0);
});

test('再計算しても足りないときは、不足額と貯金見込みを出す', () => {
  NOW = '2026-12-01T12:00:00';
  setup([exp('2026-11-28', 90000)]);
  const c = cur();
  const r = recalcPlan(c, 'ratio');
  assert.equal(r.short, 10000);
  assert.equal(r.savingForecast, 20000);
  assert.equal(sum(Object.values(r.map)), 0);
});

test('過去の支出を直すと、残高もすぐ計算し直される', () => {
  NOW = '2026-11-27T12:00:00';
  setup([exp('2026-11-25', 5000)]);
  const a = cur().raw;
  S.items[0].amount = 1000;
  assert.equal(cur().raw, a + 4000);
  S.items = [];
  assert.equal(cur().buffer, sum(cur().days.slice(0, 2), d => d.budget));
});

test('固定費の支払い記録は、二重に引かない', () => {
  NOW = '2026-11-27T12:00:00';
  setup([exp('2026-11-25', 0)]);
  const a = cur();
  S.items.push({ id: 999, type: 'fixed', amount: 65000, date: '2026-11-25', fix: 1 });
  const b = cur();
  assert.equal(b.buffer, a.buffer);
  assert.equal(b.normalLeft, a.normalLeft);
});

test('設定を変えても、保存した過去の期間は変わらない', () => {
  NOW = '2027-01-05T12:00:00';
  setup([]);
  S.history['2026-11-25'] = planFor('2026-11-25');
  S.plan.income = 250000;
  assert.equal(compute(getPeriod('2026-12-01')).life, 80000);
  assert.equal(cur().life, 130000);
});

test('祝日は休日の額', () => {
  NOW = '2027-01-05T12:00:00';
  setup([]);
  const c = compute(getPeriod('2027-01-05'));
  const d = c.days.find(x => x.key === '2027-01-11');   // 成人の日
  assert.ok(d.off);
  assert.equal(d.base, c.baseO);
});
