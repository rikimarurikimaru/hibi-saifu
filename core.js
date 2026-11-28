// ひび財布の計算ロジック（アプリ本体と Service Worker で共有）
// グローバル変数 S（データ全体）を参照する

/* ========== 基本ユーティリティ ========== */
const $ = s => document.querySelector(s);
const pad = n => String(n).padStart(2, '0');
const fmt = n => Math.round(n).toLocaleString('ja-JP');
const yen = n => (Math.round(n) < 0 ? '−' : '') + fmt(Math.abs(n)) + '円';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
const K = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const P = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (k, n) => { const d = P(k); d.setDate(d.getDate() + n); return K(d); };
const todayKey = () => K(new Date());
const WD = ['日', '月', '火', '水', '木', '金', '土'];
const md = k => { const d = P(k); return `${d.getMonth() + 1}月${d.getDate()}日`; };
const mdw = k => `${md(k)}(${WD[P(k).getDay()]})`;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const range = (a, b) => { const r = []; for (let k = a; k <= b; k = addDays(k, 1)) r.push(k); return r; };
const sum = (arr, f = x => x) => arr.reduce((s, x) => s + f(x), 0);

/* ========== 祝日（内閣府ルールに沿って計算） ========== */
const holCache = {};
function holidays(y) {
  if (holCache[y]) return holCache[y];
  const s = new Set();
  const add = (m, d) => s.add(`${y}-${pad(m)}-${pad(d)}`);
  [[1,1],[2,11],[2,23],[4,29],[5,3],[5,4],[5,5],[8,11],[11,3],[11,23]].forEach(([m, d]) => add(m, d));
  const nthMon = (m, n) => 1 + ((8 - new Date(y, m - 1, 1).getDay()) % 7) + (n - 1) * 7;
  add(1, nthMon(1, 2)); add(7, nthMon(7, 3)); add(9, nthMon(9, 3)); add(10, nthMon(10, 2));
  const b = y - 1980;
  add(3, Math.floor(20.8431 + 0.242194 * b - Math.floor(b / 4)));
  add(9, Math.floor(23.2488 + 0.242194 * b - Math.floor(b / 4)));
  const sandwich = [];
  for (const k of range(`${y}-01-02`, `${y}-12-30`))
    if (!s.has(k) && P(k).getDay() !== 0 && s.has(addDays(k, -1)) && s.has(addDays(k, 1))) sandwich.push(k);
  sandwich.forEach(k => s.add(k));
  [...s].sort().forEach(k => {
    if (P(k).getDay() === 0) { let n = addDays(k, 1); while (s.has(n)) n = addDays(n, 1); s.add(n); }
  });
  return holCache[y] = s;
}
const isHoliday = k => holidays(+k.slice(0, 4)).has(k);
const isWeekend = k => { const w = P(k).getDay(); return w === 0 || w === 6; };
const isOff = k => isWeekend(k) || (S.plan.holidayOff && isHoliday(k));


/* ========== 期間 ========== */
function payDate(y, m) {
  const first = new Date(y, m - 1, 1); y = first.getFullYear(); m = first.getMonth() + 1;
  const dim = new Date(y, m, 0).getDate();
  let k = `${y}-${pad(m)}-${pad(Math.min(S.plan.payday, dim))}`;
  if (S.plan.payAdjust) while (isWeekend(k) || isHoliday(k)) k = addDays(k, -1);
  return k;
}
function getPeriod(k) {
  const d = P(k), y = d.getFullYear(), m = d.getMonth() + 1;
  if (S.plan.periodType === 'month') return { start: `${y}-${pad(m)}-01`, end: K(new Date(y, m, 0)) };
  for (let i = 1; i >= -2; i--) {
    const s = payDate(y, m + i);
    if (s <= k) return { start: s, end: addDays(payDate(y, m + i + 1), -1) };
  }
}
function shiftPeriod(p, n) {
  while (n < 0) { p = getPeriod(addDays(p.start, -1)); n++; }
  while (n > 0) { p = getPeriod(addDays(p.end, 1)); n--; }
  return p;
}

/* ========== 予算の計算 ==========
   「月」は 給料日〜次の給料日の前日。生活費予算 L = 月給 − 固定費 − 貯金目標。

   ■ 3つの枠（どれも同じ支出データから計算するだけ。支出は登録日に1回だけ数える）
     日次目安   … 平日 2,000円・土日祝 4,500円。合計が L を超える月だけ、比率を保って減らす（整数円）
     週間予算   … 月〜日。週間予算 = その週の日次目安の合計。月をまたぐ週は月の境目で分ける（端数週）
                  → 1か月の週間予算の合計 = 日次目安の合計（≦ L）。支出は日付で1つの週・1つの月にだけ入る
     月間生活費 … 通常支出に対する月の上限 L

   ■ 余裕資金・貯金見込み（この式だけで出す。使い残し・超過を別に記録しないので二重計上にならない）
     raw = L + 臨時収入 − 終わった日の通常支出 − 今日以降の Σmax(日次目安, 通常支出) − 特別支出
     余裕資金   = max(0, raw)     … 目安との差（使い残し − 超過）と、目安の合計が L に満たない分
     貯金見込み = 貯金目標 + raw  … 余裕資金で足りない超過・特別支出はここが減る。月が終わると実績になる
   今日の目安の残りは、今日が終わるまで余裕資金に入れない（今日の超過は、その場で余裕資金から引く）。 */

// 支払い方法（将来、カードの締め日・請求額などを足せるよう一覧データにしておく）
const DEFAULT_PAYS = [
  { id: 'card', name: 'クレジットカード', short: 'カード', icon: '💳', kind: 'credit' },
  { id: 'cash', name: '現金', short: '現金', icon: '💴', kind: 'cash' },
  { id: 'paypay', name: 'PayPay', short: 'PayPay', icon: '📱', kind: 'qr' },
];
const payMethods = () => (S.payMethods && S.payMethods.length ? S.payMethods : DEFAULT_PAYS);
const payOf = id => payMethods().find(p => p.id === id) || { id: '', name: '未設定', short: '未設定', icon: '❔' };

// 月ごとの設定。終わった月は、そのときの設定を保存しておき（S.history）、あとで設定を変えても過去は変わらない
// 目標（毎月残す額）は金額と用途を持つ。特定の月だけ変える設定（S.goalMonths[月の開始日]）があればそれを使う。
// 目標金額は「通常生活費 = 月給 − 固定費 − 目標金額」に入る。用途は表示だけで、計算には使わない
function planFor(start) {
  const h = S.history && S.history[start];
  const pl = S.plan;
  const base = h || { income: +pl.income || 0, fixed: sum(pl.fixed, f => +f.amount || 0), saving: +pl.saving || 0,
           weekdayAmt: +pl.weekdayAmt || 0, holidayAmt: +pl.holidayAmt || 0,
           purpose: pl.goalPurpose || 'saving', purposeLabel: pl.goalLabel || '' };
  const g = S.goalMonths && S.goalMonths[start];
  const p = { purpose: 'saving', purposeLabel: '', ...base };
  if (g) Object.assign(p, { saving: +g.amount || 0, purpose: g.purpose || 'saving', purposeLabel: g.label || '', goalOverride: true });
  return p;
}
// 目標の用途ごとの呼び名
const GOAL_KINDS = { saving: '貯金', repay: '赤字返済', other: 'その他' };
function goalText(p) {
  const name = p.purpose === 'other' ? (p.purposeLabel || 'その他') : (GOAL_KINDS[p.purpose] || '貯金');
  return p.purpose === 'repay'
    ? { name, target: '返済目標', forecast: '返済に回せる見込み', actual: '返済に回せた額', status: '返済目標の達成状況' }
    : p.purpose === 'other'
      ? { name, target: `${name}の目標`, forecast: `${name}に回せる見込み`, actual: `${name}に回せた額`, status: `${name}の目標の達成状況` }
      : { name, target: '貯金目標', forecast: '貯金見込み', actual: '貯金実績', status: '貯金目標の達成状況' };
}
// 「2027年1月」＝ 1月の給料日から始まる月（開始日の年月で呼ぶ）
const monthName = start => `${+start.slice(0, 4)}年${+start.slice(5, 7)}月`;
function periodOfMonth(y, m) {   // その年月に始まる月
  return S.plan.periodType === 'month' ? getPeriod(`${y}-${pad(m)}-01`) : getPeriod(payDate(y, m));
}
const fixedTotal = () => sum(S.plan.fixed, f => +f.amount || 0);
const lifeBudget = p => p.income - p.fixed - p.saving;

// total を重みの比率で整数円に配る（端数は大きい順に1円ずつ。合計はちょうど total）
function allocate(total, weights) {
  if (!weights.length) return [];
  if (sum(weights) <= 0) weights = weights.map(() => 1);
  const Wt = sum(weights);
  const raw = weights.map(w => total * w / Wt);
  const out = raw.map(Math.floor);
  let rest = total - sum(out);
  raw.map((v, i) => [v - out[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1])
     .forEach(([, i]) => { if (rest > 0) { out[i]++; rest--; } });
  return out;
}
// 日次目安の基本額：平日額・休日額のまま。合計が L を超えるときだけ比率を保って L に収める
function baseBudgets(L, amounts) {
  return sum(amounts) > L ? allocate(Math.max(0, L), amounts) : amounts.slice();
}
const weekOf = k => addDays(k, -((P(k).getDay() + 6) % 7));   // その週の月曜

function compute(period) {
  const t = todayKey();
  const p = planFor(period.start);
  const keys = range(period.start, period.end), n = keys.length;
  const L = lifeBudget(p);
  const days = keys.map(k => ({ key: k, off: isOff(k), spent: 0, special: 0, extra: 0, items: [] }));
  const idxOf = {}; days.forEach((d, i) => idxOf[d.key] = i);
  for (const it of S.items) {
    const i = idxOf[it.date]; if (i === undefined) continue;
    const d = days[i]; d.items.push(it);
    const a = Math.round(+it.amount || 0);
    if (it.type === 'expense') d.spent += a;          // 通常支出
    else if (it.type === 'special') d.special += a;   // 特別支出（通常生活費とは別）
    else if (it.type === 'extra') d.extra += a;       // 臨時収入 → 余裕資金へ
    // 'fixed'（固定費の支払い）は月給から先に引いてあるので、ここでは数えない
  }
  // 日次目安：基本額 → 再計算を適用した日はその額（再計算は適用した日以降だけを書き換える）
  const base = baseBudgets(L, days.map(d => d.off ? p.holidayAmt : p.weekdayAmt));
  const ovs = (S.overrides || []).filter(o => o.start === period.start);
  days.forEach((d, i) => {
    d.base = base[i];
    d.budget = d.base;
    for (const o of ovs) if (o.map[d.key] !== undefined) d.budget = o.map[d.key];
    d.diff = d.budget - d.spent;     // その日の結果（＋使い残し / −超過）
    d.over = Math.max(0, -d.diff);   // 日次目安の超過額
    d.allow = d.budget;              // 通知などの古い呼び名
  });

  let todayIdx = keys.indexOf(t); if (todayIdx < 0) todayIdx = t > period.end ? n : -1;
  // 週（月〜日。月の境目で区切る）
  const weeks = [];
  days.forEach(d => {
    const wk = weekOf(d.key);
    let w = weeks[weeks.length - 1];
    if (!w || w.monday !== wk) weeks.push(w = { monday: wk, days: [] });
    w.days.push(d); d.week = weeks.length - 1;
  });
  weeks.forEach(w => {
    w.start = w.days[0].key; w.end = w.days[w.days.length - 1].key;
    w.partial = w.days.length < 7;
    w.budget = sum(w.days, d => d.budget);
    w.spent = sum(w.days, d => d.spent);
    w.left = w.budget - w.spent;
    w.daysLeft = w.days.filter(d => d.key >= t).length;     // 今日を含む残りの日数
  });

  const past = days.filter((d, i) => i < todayIdx), rest = days.filter((d, i) => i >= todayIdx);
  const normalSpent = sum(days, d => d.spent), specialSpent = sum(days, d => d.special), extras = sum(days, d => d.extra);
  const normalRaw = L + extras - sum(past, d => d.spent) - sum(rest, d => Math.max(d.budget, d.spent));
  const raw = normalRaw - specialSpent;
  const typical = off => { const v = days.filter(d => d.off === off).map(d => d.base); return v.length ? Math.min(...v) : 0; };
  return {
    period, plan: p, days, weeks, n, todayIdx,
    week: todayIdx >= 0 && todayIdx < n ? weeks[days[todayIdx].week] : null,   // 今週
    life: L, extras, normalSpent, specialSpent,
    normalLeft: L + extras - normalSpent,                 // 月間生活費の残高（特別支出では減らない）
    raw, buffer: Math.max(0, raw),                        // 余裕資金
    savingTarget: p.saving, savingForecast: p.saving + raw, // 貯金見込み（終わった月なら実績）
    need: Math.max(0, -normalRaw),                        // 残りの日の目安に足りない額（再計算の提案）
    budgetTotal: sum(days, d => d.budget), restBudget: sum(rest, d => d.budget),
    nW: days.filter(d => !d.off).length, nO: days.filter(d => d.off).length,
    baseW: typical(false), baseO: typical(true),
    overridden: ovs.length > 0, ended: todayIdx >= n,
  };
}

// 予算の再計算案。mode: 'ratio'（平日と休日の比率を保つ）/ 'even'（節約モード：毎日同じ額）
// 今日から月末までの日次目安だけを、まだ使えるお金（月間生活費の残り）で配り直す。過去の日・過去の週は変えない
function recalcPlan(c, mode) {
  // 今日の分はもう使い始めているので、今日は目安（超えていれば使った額）のまま。明日以降を配り直す
  const today = c.todayIdx >= 0 && c.todayIdx < c.n ? c.days[c.todayIdx] : null;
  const from = c.todayIdx + 1 > 0 ? c.todayIdx + 1 : 0;
  const rest = c.days.slice(from);
  if (!rest.length) return null;
  const money = c.life + c.extras - sum(c.days.slice(0, Math.max(0, c.todayIdx)), d => d.spent)
              - (today ? Math.max(today.budget, today.spent) : 0);
  const p = c.plan;
  const amts = allocate(Math.max(0, money), rest.map(d => mode === 'even' ? 1 : (d.off ? p.holidayAmt : p.weekdayAmt)));
  const map = {}; rest.forEach((d, i) => map[d.key] = amts[i]);
  const pick = off => { const v = rest.filter(d => d.off === off).map(d => map[d.key]); return v.length ? Math.min(...v) : null; };
  const after = d => map[d.key] !== undefined ? map[d.key] : d.budget;
  const wk = today ? c.weeks[today.week] : c.weeks[rest[0].week];
  // 再計算しても足りない額（もう使える額がない／今日以降すでに使った額のほうが多い）
  const short = Math.max(0, sum(rest, d => d.spent) - Math.max(0, money), -money);
  return { mode, from: rest[0].key, map, money, weekday: pick(false), holiday: pick(true), days: rest.length,
           beforeRest: sum(rest, d => d.budget), afterRest: sum(rest, d => map[d.key]),
           weekBefore: wk.budget, weekAfter: sum(wk.days, after),
           short, savingForecast: c.savingTarget + money - sum(rest, d => Math.max(map[d.key], d.spent)) - c.specialSpent };
}

// 特別支出を登録する前のシミュレーション（editId は編集中の記録。その記録を除いた状態から計算する）
function specialSim(date, amount, editId) {
  const items = S.items;
  S.items = editId ? items.filter(x => x.id !== editId) : items;
  try {
    const c = compute(getPeriod(date));
    const buffer = c.buffer;
    const fromBuffer = Math.min(buffer, amount), fromSaving = amount - fromBuffer;
    const forecastAfter = c.savingForecast - amount;
    return { amount, buffer, fromBuffer, fromSaving, forecastAfter, target: c.savingTarget,
             shortToTarget: Math.max(0, c.savingTarget - forecastAfter) };
  } finally { S.items = items; }
}

// 支払い方法ごとの利用額（通常支出＋特別支出）。生活費の計算には使わない
function payTotals(c) {
  const by = {}; payMethods().forEach(p => by[p.id] = 0); by[''] = 0;
  let total = 0;
  c.days.forEach(d => d.items.forEach(it => {
    if (it.type !== 'expense' && it.type !== 'special') return;
    const k = by[it.pay] !== undefined ? it.pay : '';
    by[k] += it.amount; total += it.amount;
  }));
  return { by, total };
}

// 月末のまとめ（終わった月の確定値）
function monthSummary(c) {
  return { start: c.period.start, end: c.period.end, life: c.life, normalSpent: c.normalSpent, specialSpent: c.specialSpent,
           extraSaving: c.buffer, saving: c.savingForecast, target: c.savingTarget, achieved: c.savingForecast >= c.savingTarget,
           pay: payTotals(c).by, purpose: c.plan.purpose, purposeLabel: c.plan.purposeLabel };
}

const dayLabel = k => isWeekend(k) ? '休日' : (isHoliday(k) ? '祝日' : '平日');
