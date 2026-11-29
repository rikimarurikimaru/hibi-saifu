// ひび財布ウィジェット（iPhoneの「Scriptable」アプリ用）
// ひび財布の「設定 → ウィジェット」でコピーしたものを、Scriptable に新しいスクリプトとして貼り付けてください。
const KEY = '__KEY__';
const URL_ = 'https://hibi-saifu-push.hibisaifu-7k2m.workers.dev/widget/' + KEY;
const APP = 'https://rikimarurikimaru.github.io/hibi-saifu/';

const pad = n => String(n).padStart(2, '0');
const now = new Date();
const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
const yen = n => (Math.round(n) < 0 ? '−' : '') + Math.abs(Math.round(n)).toLocaleString('ja-JP') + '円';

let data = null;
try { data = await new Request(URL_).loadJSON(); } catch (e) {}

const w = new ListWidget();
w.url = APP;
w.backgroundColor = Color.dynamic(new Color('#ffffff'), new Color('#1c1c1e'));
w.setPadding(12, 14, 12, 14);
const text = Color.dynamic(new Color('#1c1c1e'), new Color('#f2f2f7'));
const muted = Color.dynamic(new Color('#8e8e93'), new Color('#8e8e93'));
const green = new Color('#30a46c'), red = new Color('#e5484d');

function line(parent, label, value, size, color) {
  const s = parent.addStack(); s.centerAlignContent();
  const l = s.addText(label); l.font = Font.systemFont(size * 0.62); l.textColor = muted;
  s.addSpacer();
  const v = s.addText(value); v.font = Font.boldSystemFont(size); v.textColor = color; v.minimumScaleFactor = 0.6; v.lineLimit = 1;
}

const days = data && data.d ? data.d : [];
const i = days.findIndex(x => x[0] === today);
if (i < 0) {
  const t = w.addText(data && data.d ? 'ひび財布を開くと\n新しい月になります' : 'ひび財布を開くと\n数字が出ます');
  t.font = Font.systemFont(14); t.textColor = text;
} else {
  const d = days[i];
  const dayLeft = d[1] - d[2];
  const wk = days.filter(x => x[3] === d[3]);
  const weekLeft = wk.reduce((s, x) => s + x[1] - x[2], 0);
  const monthLeft = data.life - days.reduce((s, x) => s + x[2], 0);
  const head = w.addStack(); head.centerAlignContent();
  const h = head.addText(data.icon + ' Lv.' + data.lv); h.font = Font.boldSystemFont(13); h.textColor = text;
  head.addSpacer();
  const ht = head.addText('今日'); ht.font = Font.systemFont(11); ht.textColor = muted;
  w.addSpacer(2);
  const big = w.addText(dayLeft < 0 ? 'オーバー ' + yen(-dayLeft) : 'のこり ' + yen(dayLeft));
  big.font = Font.boldSystemFont(22); big.textColor = dayLeft < 0 ? red : green; big.minimumScaleFactor = 0.5; big.lineLimit = 1;
  w.addSpacer(6);
  line(w, '今週', yen(weekLeft), 15, weekLeft < 0 ? red : text);
  w.addSpacer(2);
  line(w, '今月', yen(monthLeft), 15, monthLeft < 0 ? red : text);
}
w.addSpacer();
const ft = w.addText(data && data.at ? '更新 ' + new Date(data.at).toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }) : '');
ft.font = Font.systemFont(9); ft.textColor = muted;
w.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);

if (config.runsInWidget) Script.setWidget(w); else await w.presentSmall();
Script.complete();
