/* 期間限定のキャンペーン価格(LP の表示だけ)。期間外は何もしない = HTML に書いてある通常価格のまま。
 * ここを変えても請求額は変わらない。請求額は RevenueCat Web Billing の設定で決まる。
 *   [data-camp-card="basic|standard|premium"] … 料金カードの値段(通常価格に取り消し線を付けて、下に約束の文を足す)
 *   [data-camp-price="…"]                     … 文章の中の月額(値段の文字だけ差し替える)
 */
export const CAMPAIGN_START = Date.parse('2026-12-03T21:00:00+09:00');
export const CAMPAIGN_END = Date.parse('2027-01-15T23:59:59+09:00');

const EN = document.documentElement.lang === 'en';
const PRICE = EN
  ? { basic: '$1.99', standard: '$3.99', premium: '$9.99' }
  : { basic: '¥300', standard: '¥500', premium: '¥1,500' };
// 2026-12-06 ヒロさん: 「1/15までが特別価格」と誤解されないよう、加入の締め切り(1/15)と、続く期間(解約するまで)を言い分ける。アプリのキャンペーン帯と同じ言い方
export const KEEP = EN ? 'Join by Jan 15 and keep this price until you cancel.' : '1/15までのご加入で、解約するまでずっとこの価格';
export const NOTE = EN ? '*Rejoining after cancelling is at the regular price.' : '※解約後の再加入は通常価格';

export function campaignOn() {
  const t = Date.now();
  return t >= CAMPAIGN_START && t < CAMPAIGN_END + 1000;
}
// 期間中のプランの値段。期間外・対象外(コインなど)は null
export function campaignPrice(plan) {
  return (campaignOn() && PRICE[plan]) || null;
}

function paintCard(el) {
  if (el.__campOrig == null) el.__campOrig = el.innerHTML;
  const next = el.nextElementSibling;
  if (next && next.classList.contains('camp-note')) next.remove();
  el.innerHTML = el.__campOrig;
  const price = campaignPrice(el.getAttribute('data-camp-card'));
  if (!price) return;
  const first = el.firstChild;   // 値段の文字(後ろの <small>/月</small> はそのまま)
  const was = document.createElement('s');
  was.className = 'camp-was';
  was.textContent = first.textContent.trim();
  first.textContent = price;
  el.insertBefore(was, first);
  const note = document.createElement('div');
  note.className = 'camp-note';
  note.appendChild(document.createTextNode(KEEP));
  const small = document.createElement('small');
  small.textContent = NOTE;
  note.appendChild(small);
  el.after(note);
}
function paintText(el) {
  if (el.__campOrig == null) el.__campOrig = el.textContent;
  const price = campaignPrice(el.getAttribute('data-camp-price'));
  el.textContent = price ? (el.__campOrig.startsWith('US$') ? 'US' + price : price) : el.__campOrig;
}

let painted = null;
export function paintCampaign() {
  const on = campaignOn();
  if (on === painted) return;
  painted = on;
  document.querySelectorAll('[data-camp-card]').forEach(paintCard);
  document.querySelectorAll('[data-camp-price]').forEach(paintText);
}
paintCampaign();
// 開いたままでも、開始・終了で切り替わる
setInterval(paintCampaign, 10000);
document.addEventListener('visibilitychange', paintCampaign);
