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

/* ========== 予算の計算（シンプル版） ==========
   「月」は 給料日〜次の給料日の前日（例：25日〜翌月24日）。

   ■ 3つの見方（どれも同じ支出データを日付で集計するだけ。支出は登録日に1回だけ数える）
     日次 … 目標：平日・土日（祝日も土日扱いにできる）に設定した金額のまま。月によって変えない
             残額 = 今日の目標 − 今日の支出
     週次 … 月〜日。週間予算 = その週の各日の目標の合計。月の境目で区切る（翌月の日は翌月の週に入る）
             週間残額 = 週間予算 − その週の支出
     月次 … 生活費予算 = その月の日次目標の合計（平日目標×平日数 ＋ 土日目標×土日数。月ごとに変わる）
             月間残額 = 生活費予算 − 月の支出合計（実際の支出だけで計算）
   貯蓄可能額 = 予定（総収入 − 固定費合計 − 生活費の外の支出 − 生活費予算）＋ 節約した分
     節約した分 = 終わった日の（目標 − 支出）の合計。今日以降は、目標を超えた分だけをすぐ引く（使い残しは日が終わってから足す）
     → 月末には 総収入 − 固定費 − 生活費の外の支出 − 実際の支出 になる（実際に残るお金と同じ）
   「生活費の外」にした支出（outside: true。服・家電・前月の未払い分など、たまの大きい出費）は
   日・週・月の生活費に入れず、その月の貯蓄可能額から引く。カテゴリー・支払い方法の集計には入る */

// 支払い方法（将来、カードの締め日などを足せるよう一覧データにしておく）
const DEFAULT_PAYS = [
  { id: 'card', name: 'クレジットカード', short: 'カード', icon: '💳', kind: 'credit' },
  { id: 'cash', name: '現金', short: '現金', icon: '💴', kind: 'cash' },
  { id: 'paypay', name: 'PayPay', short: 'PayPay', icon: '📱', kind: 'qr' },
];
const payMethods = () => (S.payMethods && S.payMethods.length ? S.payMethods : DEFAULT_PAYS);
const payOf = id => payMethods().find(p => p.id === id) || { id: '', name: '未設定', short: '未設定', icon: '❔' };

const fixedTotal = (list = S.plan.fixed) => sum(list || [], f => +f.amount || 0);
// 通常設定から、計算に使う設定を作る
function planFromSettings(pl) {
  return { income: +pl.income || 0, fixedList: (pl.fixed || []).map(f => ({ ...f })), fixed: fixedTotal(pl.fixed),
           weekdayAmt: +pl.weekdayAmt || 0, holidayAmt: +pl.holidayAmt || 0 };
}
// その月の設定：月ごとの設定（S.monthSettings）＞ 終わった月に保存した設定（S.history）＞ 通常設定
function planFor(start) {
  const ms = S.monthSettings && S.monthSettings[start];
  if (ms) return { ...planFromSettings(ms), custom: true };
  const h = S.history && S.history[start];
  if (h && h.weekdayAmt !== undefined) return h;
  return planFromSettings(S.plan);
}
const monthName = start => `${+start.slice(0, 4)}年${+start.slice(5, 7)}月`;   // 開始日の年月で呼ぶ（11/25〜 は 11月分）
const weekOf = k => addDays(k, -((P(k).getDay() + 6) % 7));   // その週の月曜
// その月の日次目標の合計（設定を保存する前のチェックにも使う）
const targetSum = (p, period) => sum(range(period.start, period.end), k => isOff(k) ? p.holidayAmt : p.weekdayAmt);

function compute(period) {
  const t = todayKey();
  const p = planFor(period.start);
  const keys = range(period.start, period.end), n = keys.length;
  const days = keys.map(k => {
    const off = isOff(k);
    return { key: k, off, budget: off ? p.holidayAmt : p.weekdayAmt, spent: 0, outside: 0, fixedPaid: 0, items: [] };
  });
  const idxOf = {}; days.forEach((d, i) => idxOf[d.key] = i);
  let extraFixed = 0;
  for (const it of S.items) {
    const i = idxOf[it.date]; if (i === undefined) continue;
    const d = days[i]; d.items.push(it);
    const outside = (it.type === 'expense' && it.outside) || (it.type === 'fixed' && it.fix === 'once');
    if (outside) { const a = Math.round(+it.amount || 0); extraFixed += a; d.outside += a; continue; }   // その日の生活費の外の支出
    if (it.type === 'fixed') { d.fixedPaid += Math.round(+it.amount || 0); continue; }   // 記録した固定費の支払い（支出合計の表示にだけ足す）
    // 支出（前に「特別支出」で記録したものも支出として数える）。固定費の支払い・臨時収入は生活費に入れない
    if (it.type === 'expense' || it.type === 'special') d.spent += Math.round(+it.amount || 0);
  }
  days.forEach(d => { d.diff = d.budget - d.spent; d.over = Math.max(0, -d.diff); d.allow = d.budget; });

  let todayIdx = keys.indexOf(t); if (todayIdx < 0) todayIdx = t > period.end ? n : -1;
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
    w.outside = sum(w.days, d => d.outside);           // 生活費の外の支出（支出合計の表示にだけ足す）
    w.fixedPaid = sum(w.days, d => d.fixedPaid);
    w.total = w.spent + w.outside + w.fixedPaid;       // 表示用の支出合計
    w.left = w.budget - w.spent;
    w.usage = w.budget > 0 ? w.spent / w.budget : 0;
    w.daysLeft = w.days.filter(d => d.key >= t).length;
  });
  const spent = sum(days, d => d.spent), life = sum(days, d => d.budget);   // 生活費予算 = 日次目標の合計
  return {
    period, plan: p, days, weeks, n, todayIdx,
    week: todayIdx >= 0 && todayIdx < n ? weeks[days[todayIdx].week] : null,
    life, spent, left: life - spent, usage: life > 0 ? spent / life : 0,
    extraFixed, outside: extraFixed,                    // 生活費の外の支出
    fixedPaid: sum(days, d => d.fixedPaid),             // 記録した固定費の支払い
    get total() { return this.spent + this.outside + this.fixedPaid; },   // 表示用の支出合計（生活費＋生活費の外＋固定費）
    savablePlan: p.income - p.fixed - extraFixed - life,                 // 予定の貯蓄可能額
    saved: days.reduce((s, d, i) => s + (i < todayIdx ? d.diff : Math.min(0, d.diff)), 0),   // 節約した分（−なら使いすぎ）
    get savable() { return this.savablePlan + this.saved; },              // 貯蓄可能額
    targetSum: life,
    nW: days.filter(d => !d.off).length, nO: days.filter(d => d.off).length,
    ended: todayIdx >= n,
  };
}

// 支払い方法ごとの利用額（集計だけ。生活費の計算には使わない）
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

const dayLabel = k => isWeekend(k) ? '休日' : (isHoliday(k) ? '祝日' : '平日');

/* ========== 育つキャラクター「コツ」 ==========
   貯めた額 = 終わった月の貯蓄可能額（実際に残った額）＋ 今月の節約分。これでレベルが上がる（1万円ごと）。
   連続記録 = 記録した日（支出などの記録がある日、または「今日は使わなかった」を押した日）が続いた日数。
   連続が途切れても、レベル（貯めた額）は下がらない。 */
const STAGES = [
  { lv: 1, icon: '🥚', name: 'たまご' }, { lv: 2, icon: '🐣', name: 'うまれたて' }, { lv: 4, icon: '🐥', name: 'ひよこ' },
  { lv: 7, icon: '🐔', name: 'たくましい' }, { lv: 11, icon: '🦚', name: 'りっぱ' }, { lv: 16, icon: '🐉', name: 'でんせつ' },
];
const LV_STEP = 10000;
function totalSaved() {
  const cur = getPeriod(todayKey());
  if (!S.items.length) return 0;
  const first = S.items.reduce((m, i) => i.date < m ? i.date : m, S.items[0].date);
  let total = 0;
  for (let p = getPeriod(first < cur.start ? first : cur.start); p.start <= cur.start; p = shiftPeriod(p, 1)) {
    const c = compute(p);
    total += c.ended ? c.savable : c.saved;
    // 使い始める前の日（最初の記録より前）は、記録していないだけなので「節約」に数えない
    total -= sum(c.days.filter(d => d.key < first && d.key < todayKey()), d => d.diff);
  }
  return Math.max(0, total);
}
function growth(total = totalSaved()) {
  const lv = Math.floor(total / LV_STEP) + 1;
  const stage = STAGES.filter(s => s.lv <= lv).pop();
  return { total, lv, stage, next: lv * LV_STEP, toNext: lv * LV_STEP - total, progress: (total % LV_STEP) / LV_STEP };
}
const recordedDays = () => { const set = new Set(S.items.map(i => i.date)); Object.keys(S.zeroDays || {}).forEach(k => set.add(k)); return set; };
// 今日まで続いている記録の日数（今日まだ記録がなければ、昨日までの連続を数える）
function streak() {
  const set = recordedDays(), t = todayKey();
  let k = set.has(t) ? t : addDays(t, -1), n = 0;
  while (set.has(k)) { n++; k = addDays(k, -1); }
  return { days: n, today: set.has(t) };
}
