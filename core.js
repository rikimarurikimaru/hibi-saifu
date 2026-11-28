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

/* ========== 予算計算 ==========
   各日に「重み」をつける（平日=1, 休日=倍率。金額指定なら金額そのもの）。
   自由に使えるお金を重みで配分し、余り/使いすぎをルールに沿って振り分ける。 */
const fixedTotal = () => sum(S.plan.fixed, f => +f.amount || 0);
const freeMoney = () => S.plan.income - fixedTotal() - S.plan.saving;
function compute(period) {
  const pl = S.plan, t = todayKey();
  const keys = range(period.start, period.end);
  const n = keys.length;
  const days = keys.map(k => {
    const off = isOff(k);
    const w = pl.dayMode === 'ratio' ? (off ? pl.ratio : 1) : pl.dayMode === 'fixed' ? 1 : (off ? pl.holidayAmt : pl.weekdayAmt);
    return { key: k, off, w: Math.max(0, +w || 0), spent: 0, special: 0, extraSpread: 0, extraToday: 0, items: [] };
  });
  const idxOf = {}; days.forEach((d, i) => idxOf[d.key] = i);
  // 使いすぎの調整（ユーザーが「調整する」を選んだ分）。対象の日の額を均等に減らす
  if (pl.dayMode === 'amount') for (const a of (S.adjusts || [])) for (const k of a.days) {
    const i = idxOf[k]; if (i !== undefined) days[i].uadj = (days[i].uadj || 0) + a.amount / a.days.length;
  }
  for (const it of S.items) {
    const i = idxOf[it.date]; if (i === undefined) continue;
    const d = days[i]; d.items.push(it);
    if (it.type === 'expense') d.spent += it.amount;
    else if (it.type === 'special') d.special += it.amount;   // 特別出費：日々の予算ではなく、期間の残りから引く
    else if (it.type === 'fixed') continue;          // 固定費の支払いはプランで引いてあるので、日々の予算には影響させない
    else if (it.extraMode === 'today') d.extraToday += it.amount;
    else d.extraSpread += it.amount;
  }
  const W = sum(days, d => d.w) || 1;
  // 期間に使えるお金は常に「収入 − 固定費 − 先取り貯金」。金額指定のときは、日々の額だけ指定どおりにする
  const free = freeMoney();
  const amountMode = pl.dayMode === 'amount';
  const fixedMode = pl.dayMode === 'fixed';   // 平日は常に指定額。余り・使いすぎ・臨時収入はすべて休日で調整
  const suf = new Array(n + 1).fill(0), sufOff = new Array(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i--) { suf[i] = suf[i + 1] + days[i].w; sufOff[i] = sufOff[i + 1] + (days[i].off ? days[i].w : 0); }
  // 平日の最低額は「倍率で自動」のときだけ（金額指定は指定額そのもの。使いすぎは同じ週の平日で調整する）
  const floor = (fixedMode || amountMode) ? 0 : Math.max(0, +pl.minWeekday || 0);
  const specialTotal = sum(days, d => d.special);
  let short = 0, saved = 0;
  // from日目以降に amt を重みで配る（offOnly なら休日だけ）。配り先がなければ false
  const spreadTo = (arr, amt, from, offOnly) => {
    const tot = offOnly ? sufOff[from] : suf[from];
    if (!tot) return false;
    for (let j = from; j < n; j++) if (!offOnly || days[j].off) arr[j] += amt * days[j].w / tot;
    return true;
  };

  // 基本の配分（平日の最低額を下回るなら、平日を最低額にして残りを休日へ）
  days.forEach(d => d.base = amountMode ? d.w : free * d.w / W);
  const nW = days.filter(d => !d.off).length;
  if (fixedMode) {
    const nO = n - nW, rest = free - pl.weekdayAmt * nW;
    days.forEach(d => d.base = d.off ? (nO ? Math.max(0, rest) / nO : 0) : pl.weekdayAmt);
    if (rest < 0) short += -rest;
  }
  else if (floor && nW && days.find(d => !d.off).base < floor) {
    const rest = free - floor * nW, offW = sum(days.filter(d => d.off), d => d.w);
    days.forEach(d => d.base = d.off ? (offW ? Math.max(0, rest) * d.w / offW : 0) : floor);
    if (rest < 0) short += -rest;
  }

  // 金額指定のとき、指定額の合計より手元のお金が多ければ、その差は「予備」。特別出費はここから引く
  let buffer = amountMode ? free - sum(days, d => d.base) - specialTotal : 0;
  if (buffer < 0) { short += -buffer; buffer = 0; }
  const fromBuffer = amt => { const x = Math.min(buffer, amt); buffer -= x; return amt - x; };

  let todayIdx = keys.indexOf(t); if (todayIdx < 0) todayIdx = t > period.end ? n : -1;

  // 平日固定：平日は毎日決まった額。休日は1日ごとの上限なしで「休日に使えるお金」をまとめて持つ
  if (fixedMode) {
    days.forEach((d, i) => {
      if (d.off) { d.pool = true; d.allow = d.spent; return; }   // 休日は「予算超え」の判定をしない
      d.allow = pl.weekdayAmt + d.extraToday;
      const r = d.allow - d.spent;
      if (i < todayIdx && r > 0 && pl.surplus === 'save') saved += r;   // 平日の余りを貯金に回す場合
    });
    const extras = sum(days, d => d.extraSpread + d.extraToday);
    const spent = sum(days, d => d.spent);
    const remain = free + extras - spent - specialTotal - saved;
    // これからの平日のために取っておく額（今日が平日なら今日の残りも）
    const reserve = sum(days.filter((d, i) => !d.off && i >= todayIdx), d => Math.max(0, d.allow - d.spent));
    const pool = remain - reserve;
    return { period, days, n, free, extras, total: free + extras, spent, special: specialTotal, saved, remain, todayIdx, fixed: true,
             pool, poolStart: free - pl.weekdayAmt * nW, short: pool < 0 ? -pool : 0,
             offLeft: days.filter((d, i) => d.off && i >= todayIdx).length,
             nW, nO: n - nW, baseW: pl.weekdayAmt, baseO: 0 };
  }
  // 今日以降は「予算を使い切る（超えたら実際の額）」前提で見込みを出す
  const used = (d, i) => i >= todayIdx ? Math.max(d.spent, d.allow) : d.spent;
  const adj = new Array(n).fill(0);
  days.forEach((d, k) => { if (d.extraSpread && !spreadTo(adj, d.extraSpread, k, fixedMode)) d.extraToday += d.extraSpread; });
  // 「明日」に回す先。平日固定なら次の休日
  const nextIdx = i => { for (let j = i + 1; j < n; j++) if (!fixedMode || days[j].off) return j; return -1; };

  days.forEach((d, i) => {
    let a = d.base + adj[i];
    if (floor && !d.off && a < floor) {          // 平日は最低額を守り、足りない分は残りの休日から引く
      const s = fromBuffer(floor - a); a = floor;
      if (s && !spreadTo(adj, -s, i + 1, true)) short += s;
    }
    d.plan = a + d.extraToday;                      // 予定の額（調整前）
    d.allow = d.plan - (d.uadj || 0);
    d.diff = d.allow - d.spent;                     // その日の結果（＋なら余り、−なら使いすぎ）
    if (amountMode) return;                          // 金額指定：毎日決まった額。余りも使いすぎも持ち越さない
    let r = d.allow - used(d, i);
    if (!r) return;
    const rule = r > 0 ? pl.surplus : pl.deficit;
    if (r > 0 && rule === 'save') { saved += r; return; }    // 余った分は貯金
    let ok = false;
    if (rule === 'next') { const j = nextIdx(i); if (j >= 0) { adj[j] += r; ok = true; } }
    else ok = spreadTo(adj, r, i + 1, fixedMode);
    if (!ok && r < 0) short += -r;                            // 引く先がない使いすぎ
  });
  const extras = sum(days, d => d.extraSpread + d.extraToday);
  const spent = sum(days, d => d.spent);
  const fw = days.find(d => !d.off), fo = days.find(d => d.off);
  return { period, days, n, free, extras, total: free + extras, spent, special: specialTotal, saved, short,
           remain: free + extras - spent - specialTotal - saved, todayIdx, buffer,
           diffSum: sum(days.slice(0, Math.max(0, todayIdx)), d => d.diff),   // 昨日までの±の合計
           nW, nO: n - nW,
           baseW: fw ? fw.base : 0, baseO: fo ? fo.base : 0 };
}
const dayLabel = k => isWeekend(k) ? '休日' : (isHoliday(k) ? '祝日' : '平日');

/* ========== 使いすぎの警告（金額指定） ========== */
const weekOf = k => addDays(k, -((P(k).getDay() + 6) % 7));   // その週の月曜
// 今週（月〜今日）と今日、予定よりいくら多く使ったか。pending はまだ調整していない分
function overStatus(c) {
  const i = c.todayIdx, d = c.days[i];
  if (S.plan.dayMode !== 'amount' || !d) return null;
  const t = d.key, wk = weekOf(t);
  const wdays = c.days.filter(x => weekOf(x.key) === wk && x.key <= t);
  const over = x => x.spent - x.plan;
  const week = Math.max(0, sum(wdays.filter(x => x.key < t), over) + Math.max(0, over(d)));
  const today = Math.max(0, over(d));
  const planned = sum((S.adjusts || []).filter(a => a.from === wk), a => a.amount * a.days.filter(k => k > t).length / a.days.length);
  const restWeek = c.days.filter(x => weekOf(x.key) === wk && x.key > t).map(x => x.key);
  const nextWeek = c.days.filter(x => weekOf(x.key) === addDays(wk, 7)).map(x => x.key);
  return { week, today, pending: Math.max(0, week - planned), planned, restWeek, nextWeek, wk,
           mine: (S.adjusts || []).filter(a => a.from === wk) };
}
