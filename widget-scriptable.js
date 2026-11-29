// ひび財布ウィジェット（iPhoneの「Scriptable」アプリ用）
// ひび財布の「設定 → ウィジェット」でコピーしたものを、Scriptable に新しいスクリプトとして貼り付けてください。
const KEY = '__KEY__';
const URL_ = 'https://hibi-saifu-push.hibisaifu-7k2m.workers.dev/widget/' + KEY;

const pad = n => String(n).padStart(2, '0');
const now = new Date();
const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
const yen = n => (Math.round(n) < 0 ? '−' : '') + Math.abs(Math.round(n)).toLocaleString('ja-JP') + '円';

let data = null;
try { data = await new Request(URL_).loadJSON(); } catch (e) {}

// やわらかい色（パステル）
const ink = new Color('#5b4636'), soft = new Color('#a08c7d');
const mint = new Color('#3ba37a'), coral = new Color('#f06a6a');
const card = new Color('#ffffff', 0.72);

const w = new ListWidget();
w.url = URLScheme.forRunningScript();   // タップするとScriptableで更新（Safariは開かない。データが別なので）
const bg = new LinearGradient();
bg.colors = [new Color('#fff3e2'), new Color('#ffe1ea')];
bg.locations = [0, 1];
bg.startPoint = new Point(0, 0); bg.endPoint = new Point(1, 1);
w.backgroundGradient = bg;
w.setPadding(12, 12, 12, 12);

function txt(parent, s, size, color, bold) {
  const t = parent.addText(s);
  t.font = bold ? Font.boldRoundedSystemFont(size) : Font.mediumRoundedSystemFont(size);
  t.textColor = color; t.lineLimit = 1; t.minimumScaleFactor = 0.5;
  return t;
}
function chip(parent, label, value, color) {
  const o = parent.addStack();
  o.backgroundColor = card; o.cornerRadius = 10; o.setPadding(4, 7, 4, 7);
  o.size = new Size(63, 0);   // 2つ並べてちょうどの幅
  const c = o.addStack(); c.layoutVertically();
  txt(c, label, 9, soft);
  txt(c, value, 12, color, true);
  o.addSpacer();
  return o;
}

const days = data && data.d ? data.d : [];
const i = days.findIndex(x => x[0] === today);

// コツと、ひとこと
const head = w.addStack(); head.centerAlignContent();
txt(head, data && data.icon ? data.icon : '🥚', 30);
head.addSpacer(6);
const hc = head.addStack(); hc.layoutVertically();
txt(hc, 'コツ Lv.' + (data && data.lv ? data.lv : 1), 12, ink, true);

if (i < 0) {
  txt(hc, data && data.d ? '新しい月だよ' : 'はじめまして', 10, soft);
  w.addSpacer();
  const m = w.addStack(); m.backgroundColor = card; m.cornerRadius = 14; m.setPadding(8, 10, 8, 10);
  const t = m.addText('ひび財布を開いてね 🌱'); t.font = Font.mediumRoundedSystemFont(12); t.textColor = ink;
  w.addSpacer();
} else {
  const d = days[i];
  const dayLeft = d[1] - d[2];
  const weekLeft = days.filter(x => x[3] === d[3]).reduce((s, x) => s + x[1] - x[2], 0);
  const monthLeft = data.life - days.reduce((s, x) => s + x[2], 0);
  const msg = dayLeft < 0 ? 'ちょい使いすぎ💦' : d[2] === 0 ? 'まだ0円！✨' : 'いい調子♪';
  txt(hc, msg, 10, soft);

  w.addSpacer(6);
  // 今日（大きく）
  const box = w.addStack();
  box.backgroundColor = card; box.cornerRadius = 14; box.setPadding(6, 10, 6, 10);
  const t = box.addStack(); t.layoutVertically();
  txt(t, dayLeft < 0 ? '今日オーバー' : '今日のこり', 9, soft);
  txt(t, yen(Math.abs(dayLeft)), 20, dayLeft < 0 ? coral : mint, true);
  box.addSpacer();

  w.addSpacer(5);
  const row = w.addStack();
  chip(row, '今週', yen(weekLeft), weekLeft < 0 ? coral : ink);
  row.addSpacer(5);
  chip(row, '今月', yen(monthLeft), monthLeft < 0 ? coral : ink);
}
w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);

if (config.runsInWidget) Script.setWidget(w); else await w.presentSmall();
Script.complete();
