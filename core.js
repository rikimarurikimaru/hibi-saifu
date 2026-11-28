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

/* ========== 予算の計算（仕様書 v1） ==========
   期間（＝この家計簿の「月」）は 給料日〜次の給料日の前日。
   生活費予算 L = 月給 − 固定費 − 貯金目標。これを 平日:休日 = 平日額:休日額 の比率で日ごとに配る（合計はちょうど L）。

   お金の考え方（二重に数えないよう、すべてここから出す）
     raw = L + 臨時収入 − 終わった日の通常支出 − 今日以降の Σmax(日予算, 通常支出) − 特別支出
     余裕資金   = max(0, raw)      … 節約した分。使いすぎ・特別支出はまずここから
     貯金見込み = 貯金目標 + raw   … 余裕資金で払えない分はここが減る。期間が終わると余裕資金も貯金になる
   今日の予算の残りは、今日が終わるまで余裕資金に入れない（使いすぎは、すぐに余裕資金から引く）。 */

// 期間ごとの設定。終わった期間は、そのときの設定を保存しておき（S.history）、あとで設定を変えても過去は変わらない
function planFor(start) {
  const h = S.history && S.history[start];
  if (h) return h;
  const pl = S.plan;
  return { income: +pl.income || 0, fixed: sum(pl.fixed, f => +f.amount || 0), saving: +pl.saving || 0,
           weekdayAmt: +pl.weekdayAmt || 0, holidayAmt: +pl.holidayAmt || 0 };
}
const fixedTotal = () => sum(S.plan.fixed, f => +f.amount || 0);
const lifeBudget = p => p.income - p.fixed - p.saving;

// total を重みの比率で整数円に配る（端数は大きい順に1円ずつ。合計はちょうど total）
function allocate(total, weights) {
  const W = sum(weights);
  if (!weights.length) return [];
  if (W <= 0) weights = weights.map(() => 1);
  const Wt = sum(weights);
  const raw = weights.map(w => total * w / Wt);
  const out = raw.map(Math.floor);
  let rest = total - sum(out);
  raw.map((v, i) => [v - out[i], i]).sort((a, b) => b[0] - a[0] || a[1] - b[1])
     .forEach(([, i]) => { if (rest > 0) { out[i]++; rest--; } });
  return out;
}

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
  // 日予算：比率で配分 → 再計算を適用した日はその額
  const base = allocate(Math.max(0, L), days.map(d => d.off ? p.holidayAmt : p.weekdayAmt));
  const ovs = (S.overrides || []).filter(o => o.start === period.start);
  days.forEach((d, i) => {
    d.base = base[i];
    d.budget = d.base;
    for (const o of ovs) if (o.map[d.key] !== undefined) d.budget = o.map[d.key];
    d.diff = d.budget - d.spent;     // その日の結果（＋節約 / −使いすぎ）
    d.allow = d.budget;              // 通知などの古い呼び名
  });

  let todayIdx = keys.indexOf(t); if (todayIdx < 0) todayIdx = t > period.end ? n : -1;
  const past = days.filter((d, i) => i < todayIdx), rest = days.filter((d, i) => i >= todayIdx);
  const normalSpent = sum(days, d => d.spent), specialSpent = sum(days, d => d.special), extras = sum(days, d => d.extra);
  const normalRaw = L + extras - sum(past, d => d.spent) - sum(rest, d => Math.max(d.budget, d.spent));
  const raw = normalRaw - specialSpent;
  const typical = off => { const v = days.filter(d => d.off === off).map(d => d.base); return v.length ? Math.min(...v) : 0; };
  return {
    period, plan: p, days, n, todayIdx,
    life: L, extras, normalSpent, specialSpent,
    normalLeft: L + extras - normalSpent,                 // 今月の通常生活費の残高（特別支出では減らない）
    raw, buffer: Math.max(0, raw),                        // 余裕資金
    savingTarget: p.saving, savingForecast: p.saving + raw, // 貯金見込み（終わった期間なら実績）
    need: Math.max(0, -normalRaw),                        // 残りの日の予算に足りない額（再計算の提案）
    restBudget: sum(rest, d => d.budget),
    nW: days.filter(d => !d.off).length, nO: days.filter(d => d.off).length,
    baseW: typical(false), baseO: typical(true),
    overridden: ovs.length > 0, ended: todayIdx >= n,
  };
}

// 予算の再計算案。mode: 'ratio'（平日と休日の比率を保つ）/ 'even'（節約モード：毎日同じ額）
// 今日から期間の最後まで、まだ使えるお金（通常生活費の残り）を配り直す
function recalcPlan(c, mode) {
  const from = Math.max(0, c.todayIdx);
  const rest = c.days.slice(from);
  if (!rest.length) return null;
  const money = c.life + c.extras - sum(c.days.slice(0, from), d => d.spent);
  const p = c.plan;
  const amts = allocate(Math.max(0, money), rest.map(d => mode === 'even' ? 1 : (d.off ? p.holidayAmt : p.weekdayAmt)));
  const map = {}; rest.forEach((d, i) => map[d.key] = amts[i]);
  const pick = off => { const v = rest.filter(d => d.off === off).map(d => map[d.key]); return v.length ? Math.min(...v) : null; };
  // 再計算しても足りない額（もう使える額がない／今日以降すでに使った額のほうが多い）
  const short = Math.max(0, sum(rest, d => d.spent) - Math.max(0, money), -money);
  return { mode, from: rest[0].key, map, money, weekday: pick(false), holiday: pick(true), days: rest.length,
           short, savingForecast: c.savingTarget + money - sum(rest, d => Math.max(map[d.key], d.spent)) - c.specialSpent };
}

const dayLabel = k => isWeekend(k) ? '休日' : (isHoliday(k) ? '祝日' : '平日');
