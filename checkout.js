/* RELA LP — Webチェックアウト（Supabaseマジックリンク + RevenueCat Web Billing）
 * 目的: LP上でログイン→購入まで完結させる。
 *   ・App User ID に Supabase の user_id を使い、アプリ本体(rela.website)/Android と
 *     同一ユーザーで名寄せ（課金の真実の源は RevenueCat が一元管理）。
 *   ・RevenueCat 公開キーはソースに直書きせず /api/rc-config（Vercel環境変数）から取得。
 * 前提: RevenueCatダッシュボードで Offering(default) に basic/standard/premium の
 *   パッケージ（識別子は下記と完全一致）が用意されていること。未整備なら「準備中」を表示。
 */

// Supabase はアプリ本体(renai-crm)と“同一プロジェクト”＝同じ user_id になる（名寄せの要）。
// ここに置くのは publishable(anon) キー＝公開前提なので安全。
import { campaignPrice, KEEP as CAMP_KEEP, NOTE as CAMP_NOTE } from './campaign.js?v=20261207a';   // 期間限定のキャンペーン価格(表示だけ)

const SUPABASE_URL = 'https://xmuvgobfompdwhgxnpis.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_ne7Q3eR3b-9vkfvk6JuLBw_h0FdkxYt';
const SUPABASE_SDK_URL = 'https://esm.sh/@supabase/supabase-js@2';
const RC_SDK_URL = 'https://esm.sh/@revenuecat/purchases-js@1';
const RC_CSS_URL = 'https://esm.sh/@revenuecat/purchases-js@1/dist/Purchases.css';

// UI表示名。identifier は RevenueCat Offering(default) のパッケージ識別子と完全一致必須。
// coins_180 は消費型(サブスクではない)コインパック。購入フローはサブスクと同じ。
// 英語版LP(/en/, <html lang="en">)では英語＋USD表示。JP側の文言・金額は従来どおり。
const EN = (typeof document !== 'undefined' && document.documentElement && document.documentElement.lang === 'en');
const PLAN_LABEL = EN ? {
  basic: 'BASIC (US$4.99/month)',
  standard: 'STANDARD (US$9.99/month)',
  premium: 'PREMIUM (US$24.99/month)',
  coins_180: 'RELA 180 Coins (US$2.99)'
} : {
  basic: 'BASIC（¥500/月）',
  standard: 'STANDARD（¥1,500/月）',
  premium: 'PREMIUM（¥3,800/月）',
  coins_180: 'RELA 180コイン（¥300）'
};
// 2026-12 #129: Web(この LP)の無料お試しは表示しない。0 にすると、確認画面・完了画面とも、お試しの文は一切出ない。
const WEB_TRIAL_DAYS = 0;
const COIN_PACKAGES = { coins_180: 180 }; // 消費型: 識別子→付与コイン枚数
// 申込み最終確認画面（特商法：金額・無料期間・自動更新・解約期限/方法を購入確定前に表示）用のメタ
// 英語版の価格表記は法務原稿(Legal Notice & Subscription Terms)と同じ "US$" で統一
const PLAN_META = EN ? {
  basic:     { name: 'BASIC',          price: 'US$4.99',  sub: true,  trial: 0 },
  standard:  { name: 'STANDARD',       price: 'US$9.99',  sub: true,  trial: WEB_TRIAL_DAYS },
  premium:   { name: 'PREMIUM',        price: 'US$24.99', sub: true,  trial: 0 },
  coins_180: { name: 'RELA 180 Coins', price: 'US$2.99',  sub: false, trial: 0 }
} : {
  basic:     { name: 'BASIC',        price: '¥500',   sub: true,  trial: 0 },
  standard:  { name: 'STANDARD',     price: '¥1,500', sub: true,  trial: WEB_TRIAL_DAYS },
  premium:   { name: 'PREMIUM',      price: '¥3,800', sub: true,  trial: 0 },
  coins_180: { name: 'RELA 180コイン', price: '¥300',   sub: false, trial: 0 }
};

// 申込み確認画面の「料金」の行の下に出す、キャンペーンの約束の1行。期間中のプラン(campaignPrice がある時)だけ。期間外・コインは ''。文言は campaign.js の KEEP/NOTE と同じ
function campaignPromiseRow(plan) {
  if (!campaignPrice(plan)) return '';
  const reg = PLAN_META[plan].price;
  const text = EN ? ('Campaign price (regular ' + reg + '). ' + CAMP_KEEP + ' ' + CAMP_NOTE)
                  : ('キャンペーン価格（通常 ' + reg + '）。' + CAMP_KEEP + '。' + CAMP_NOTE);
  return '<div class="rc-camp" style="padding:8px 13px;font-size:12px;line-height:1.55;color:#ffd98a;border-top:1px solid rgba(140,150,180,.12)">' + esc(text) + '</div>';
}

// 画面に出す値段: キャンペーン期間中はキャンペーン価格(期間は campaign.js)。開いたまま期間をまたいでも合うように、使うたびに決める
function planMeta(plan) {
  const m = PLAN_META[plan] || {};
  const c = campaignPrice(plan);
  return c ? Object.assign({}, m, { price: (EN ? 'US' : '') + c }) : m;
}
function planLabel(plan) {
  const label = PLAN_LABEL[plan] || '';
  return campaignPrice(plan) ? label.replace(PLAN_META[plan].price, planMeta(plan).price) : label;
}

let sb = null;           // Supabaseクライアント
let rc = null;           // RevenueCat Purchases インスタンス
let rcKey = null;        // /api/rc-config から取得した公開キー（null=未取得, ''=未設定）
let currentUser = null;  // ログイン中ユーザー

/* ============ 指示書#128: アプリと同じメールで購入してもらう ============ */
// アプリから #email= で渡されたメールを覚え、アドレス欄からはすぐ消す(# 以降はサーバーに送られない。ログインのメールから戻った後も使うので 24 時間だけ端末に置く)。
const APP_EMAIL_KEY = 'rela_app_email';
const APP_EMAIL_TTL = 24 * 3600 * 1000;
const isEmail = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v || '');
const appEmail = (function () {
  try {
    const u = new URL(location.href);
    const hp = new URLSearchParams(u.hash.replace(/^#/, ''));
    const q = (hp.get('email') || '').trim();
    if (hp.has('email')) {   // アドレス欄は #plans に戻し、料金プランの位置へ移す
      history.replaceState(null, '', u.pathname + u.search + '#plans');
      window.addEventListener('load', () => { const p = document.getElementById('plans'); if (p && p.scrollIntoView) p.scrollIntoView(); });
    }
    if (isEmail(q)) { localStorage.setItem(APP_EMAIL_KEY, JSON.stringify({ v: q, at: Date.now() })); return q; }
    const s = JSON.parse(localStorage.getItem(APP_EMAIL_KEY) || 'null');
    if (s && isEmail(s.v) && Date.now() - s.at < APP_EMAIL_TTL) return s.v;
  } catch (e) {}
  return '';
})();
const SAME_EMAIL_NOTICE = EN
  ? 'Buy with the same email you use in the app. If you use a different email, your purchase will not appear in the app.'
  : 'アプリと同じメールで購入してください。違うメールだとアプリに反映されません。';
const isOtherEmail = (v) => !!appEmail && !!(v || '').trim() && (v || '').trim().toLowerCase() !== appEmail.toLowerCase();
const NOTICE_BOX = 'margin:10px 0;padding:11px 13px;border:2px solid #ffd27a;border-radius:12px;background:rgba(255,210,122,.14);color:#ffe3a8;font-size:13px;font-weight:700;line-height:1.7;text-align:left;overflow-wrap:anywhere';
const WARN_BOX = 'margin:8px 0;padding:11px 13px;border:2px solid #ff8f7a;border-radius:12px;background:rgba(255,110,90,.18);color:#ffd0c6;font-size:13px;font-weight:700;line-height:1.7;text-align:left;overflow-wrap:anywhere';
function noticeBox() {
  return appEmail ? '<div class="rc-same-email" style="' + NOTICE_BOX + '">' + esc(SAME_EMAIL_NOTICE) + '<br>' + (EN ? 'Email in the app: ' : 'アプリのメール: ') + esc(appEmail) + '</div>' : '';
}
// メールを変えた時に、もう一度注意を出す
function emailWarnBox() {
  return '<div id="rc-email-warn" style="display:none;' + WARN_BOX + '">' + (EN ? 'This is not the email you use in the app. ' : 'アプリのメールと違います。') + esc(SAME_EMAIL_NOTICE) + '</div>';
}
document.addEventListener('input', (ev) => {
  if (!ev.target || ev.target.id !== 'rc-email') return;
  const w = document.getElementById('rc-email-warn');
  if (w) w.style.display = isOtherEmail(ev.target.value) ? 'block' : 'none';
});
// 確認画面: 端末に別のアカウントのログインが残っていることがある
function accountBox(plan) {
  if (!appEmail) return '';
  const cur = (currentUser && currentUser.email) || '';
  if (!isOtherEmail(cur)) return noticeBox();
  return '<div class="rc-other-account" style="' + WARN_BOX + '">' + (EN ? 'You are signed in as ' : 'いまログインしているのは ') + esc(cur) + (EN ? '. ' : ' です。') + esc(SAME_EMAIL_NOTICE) + '<br>' + (EN ? 'Email in the app: ' : 'アプリのメール: ') + esc(appEmail) + '</div>'
    + '<button class="btn btn-grad rc-btn" data-rc-relogin="' + esc(plan) + '">' + (EN ? 'Sign in with the app email instead' : 'アプリのメールでログインし直す') + '</button>';
}
// 料金プランの上にも出す
function paintPlansNotice() {
  const el = appEmail && document.getElementById('plans');
  if (!el || el.querySelector('.rc-same-email')) return;
  el.insertAdjacentHTML('afterbegin', '<div style="max-width:640px;margin:0 auto;padding:0 16px">' + noticeBox() + '</div>');
}

/* ============ Supabase ============ */
async function ensureSupabase() {
  if (sb) return sb;
  const mod = await import(SUPABASE_SDK_URL);
  const createClient = mod.createClient || (mod.default && mod.default.createClient);
  sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, detectSessionInUrl: true, autoRefreshToken: true }
  });
  return sb;
}
async function refreshUser() {
  await ensureSupabase();
  const { data } = await sb.auth.getSession();
  currentUser = data && data.session ? data.session.user : null;
  return currentUser;
}
// マジックリンク復帰直後はセッション確立が数百ms遅れることがあるので待つ
function waitForSession(ms) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (u) => { if (!done) { done = true; resolve(u); } };
    const { data } = sb.auth.onAuthStateChange((_e, session) => { if (session) finish(session.user); });
    setTimeout(() => { try { data && data.subscription && data.subscription.unsubscribe(); } catch (e) {} finish(currentUser); }, ms);
  });
}
async function sendMagicLink(email, plan) {
  await ensureSupabase();
  // メールのリンクを開くと ?checkout=<plan> 付きでLPに戻り、購入を自動再開する
  const redirectTo = location.origin + location.pathname + '?checkout=' + encodeURIComponent(plan);
  const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: redirectTo } });
  return error;
}

/* ============ RevenueCat ============ */
async function ensureRC(userId) {
  if (rcKey === null) {
    try { const r = await fetch('/api/rc-config'); const j = await r.json(); rcKey = (j && j.key) ? String(j.key) : ''; }
    catch (e) { rcKey = ''; }
  }
  if (!rcKey) return null; // 未設定 = 準備中
  const mod = await import(RC_SDK_URL);
  const Purchases = mod.Purchases || (mod.default && mod.default.Purchases) || mod.default;
  if (!document.getElementById('rc-css')) {
    const l = document.createElement('link');
    l.id = 'rc-css'; l.rel = 'stylesheet'; l.href = RC_CSS_URL;
    document.head.appendChild(l);
  }
  if (!rc) rc = Purchases.configure({ apiKey: rcKey, appUserId: String(userId) });
  else if (typeof rc.changeUser === 'function') { try { await rc.changeUser(String(userId)); } catch (e) {} }
  return rc;
}
function isCancel(e) {
  if (!e) return false;
  const s = (String(e.errorCode != null ? e.errorCode : (e.code != null ? e.code : '')) + ' ' + (e.name || '') + ' ' + (e.message || '')).toLowerCase();
  return e.userCancelled === true || s.indexOf('cancel') >= 0;
}

/* ============ モーダルUI ============ */
function $(id) { return document.getElementById(id); }
function openModal(html) { const m = $('rc-modal'); if (!m) return; $('rc-modal-body').innerHTML = html; m.classList.add('open'); }
function closeModal() { const m = $('rc-modal'); if (m) m.classList.remove('open'); }
window.__rcClose = closeModal;

function esc(s) { return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function viewLogin(plan) {
  if (EN) return '<h3 class="rc-h">Sign in to subscribe</h3>'
    + '<p class="rc-p">You are subscribing to ' + esc(planLabel(plan)) + '. We will email you a sign-in link. It applies in the app only if you use the same email as in the app.</p>'
    + noticeBox()
    + '<input id="rc-email" class="rc-input" type="email" inputmode="email" autocomplete="email" placeholder="you@example.com" value="' + esc(appEmail) + '" />'
    + emailWarnBox()
    + '<button id="rc-send" class="btn btn-grad rc-btn" data-plan="' + esc(plan) + '">Send sign-in link</button>'
    + '<p id="rc-msg" class="rc-msg"></p>'
    + '<button class="rc-x" data-rc-close aria-label="Close">×</button>';
  return viewLoginJa(plan);
}
function viewSent() {
  if (EN) return '<h3 class="rc-h">Email sent</h3>'
    + '<p class="rc-p">Open the link in the email to come back here and continue your purchase. If it does not arrive, please check your spam folder.</p>'
    + '<button class="btn btn-line rc-btn" data-rc-close>Close</button>';
  return viewSentJa();
}
function viewProcessing(t) {
  if (EN) return '<h3 class="rc-h">' + esc(t || 'Processing…') + '</h3><p class="rc-p">Please wait a moment.</p>';
  return viewProcessingJa(t);
}
function viewNotReady() {
  if (EN) return '<h3 class="rc-h">Coming soon</h3>'
    + '<p class="rc-p">Web checkout will open shortly. Please check back soon.</p>'
    + '<button class="btn btn-line rc-btn" data-rc-close>Close</button>';
  return viewNotReadyJa();
}
function enDate(d) { try { return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }); } catch (e) { return d.toDateString(); } }
// 2026-12-06 ヒロさん「スマホでご利用の場合は…とハッキリと伝える」: 買ったあと、アプリでの使い方が分からず離れる方がいたため、完了画面に次にすることを手順で出す
var STORE_IOS = 'https://apps.apple.com/jp/app/rela-ai-concierge/id6824163479?utm_source=lp&utm_medium=done&utm_campaign=ios';
var STORE_AND = 'https://play.google.com/store/apps/details?id=info.gooner.rela&utm_source=lp&utm_medium=done';
var PHONE_BOX = 'text-align:left;margin:14px 0 6px;padding:14px 16px;border-radius:12px;border:1px solid rgba(190,215,255,.45);background:rgba(20,28,60,.55);color:#e9ecf6;font-size:13.5px;line-height:1.75';
function phoneGuide() {
  var em = ''; try { em = (currentUser && currentUser.email) || ''; } catch (e) {}
  if (EN) return '<div style="' + PHONE_BOX + '"><b style="display:block;font-size:14.5px;margin-bottom:6px">Using RELA on your phone?</b>'
    + '1. Install the <b>RELA</b> app from the App Store (iPhone) or Google Play (Android).<br>'
    + '2. Open the app and sign in with <b>the same email address' + (em ? ' (' + esc(em) + ')' : '') + '</b> you used for this purchase.<br>'
    + '3. Your purchase will appear automatically. If it does not, close and reopen the app.'
    + '<div style="display:flex;gap:8px;margin-top:12px"><a class="btn btn-line rc-btn" style="flex:1;margin:0" href="' + STORE_IOS.replace('/jp/', '/') + '" target="_blank" rel="noopener">App Store</a><a class="btn btn-line rc-btn" style="flex:1;margin:0" href="' + STORE_AND + '" target="_blank" rel="noopener">Google Play</a></div></div>';
  return '<div style="' + PHONE_BOX + '"><b style="display:block;font-size:14.5px;margin-bottom:6px">スマホでご利用の場合は</b>'
    + '1. App Store（iPhone）または Google Play（Android）で <b>RELA</b> アプリを入れてください。<br>'
    + '2. アプリを開き、<b>このご購入と同じメールアドレス' + (em ? '（' + esc(em) + '）' : '') + '</b>でログインしてください。<br>'
    + '3. ご購入内容は自動で反映されます。反映されない場合は、アプリを開き直してください。'
    + '<div style="display:flex;gap:8px;margin-top:12px"><a class="btn btn-line rc-btn" style="flex:1;margin:0" href="' + STORE_IOS + '" target="_blank" rel="noopener">App Store</a><a class="btn btn-line rc-btn" style="flex:1;margin:0" href="' + STORE_AND + '" target="_blank" rel="noopener">Google Play</a></div></div>';
}
function viewDone(plan, info) {
  if (EN) {
    var isCoinEn = !!COIN_PACKAGES[plan];
    var noteEn = '<br><span style="opacity:.85">It applies to RELA (app / browser) signed in with the same account. If it takes a moment, reopen the app.</span>';
    // 無料体験(Standard): 法務指示書 2026-09-11 / Terms §6「体験終了日と初回課金日を確認メッセージにも表示」。RevenueCatの
    // entitlement(expirationDate=体験終了日)が取れればその日付、取れなければ申込みから3日後の概算で表示する。
    var trialEn = '';
    if (plan === 'standard' && WEB_TRIAL_DAYS) {
      var end = null;
      try { var ent = info && info.entitlements && info.entitlements.active && info.entitlements.active.standard; var raw = ent && (ent.expirationDate || ent.expiresDate); if (raw) end = new Date(raw); } catch (e) {}
      if (!end || isNaN(end.getTime())) end = new Date(Date.now() + 3 * 864e5);
      trialEn = '<br><b>Your 3-day free trial has started and ends on ' + esc(enDate(end)) + '.</b> Unless you cancel at least 24 hours before then, ' + esc(planMeta('standard').price) + ' plus applicable tax will be charged on that date and your Standard plan will renew automatically each month until canceled. A confirmation email with a link to manage or cancel your subscription will be sent to you.';
    }
    var bodyEn = isCoinEn ? (COIN_PACKAGES[plan] + ' coins have been added.' + noteEn) : (esc(planLabel(plan)) + ' is now active.' + trialEn + noteEn);
    return '<h3 class="rc-h">Thank you for your purchase</h3>'
      + '<p class="rc-p">' + bodyEn + '</p>'
      + phoneGuide()
      + '<a class="btn btn-grad rc-btn" href="https://rela.website/en/">Open RELA in this browser</a>';
  }
  return viewDoneJa(plan);
}
// 2026-12 #129: 契約中の人には購入ボタンを出さない(二重契約を防ぐ)。管理画面(managementURL)が無ければ問い合わせ先。
const SUPPORT_MAIL = 'info@gooner-info.co.jp';
function viewSubscribed(plan, url, store) {
  // 2026-12-06 ヒロさん(画面): App Store などで契約している方は管理画面(managementURL)が無く、「下のリンクから」と書いてあるのにリンクが無く、問い合わせ先だけが出ていた。
  // 契約した場所(store)ごとに、変更・解約のしかたをそのまま書く。
  var name = esc((PLAN_META[plan] || {}).name || '');
  var st = String(store || '').toLowerCase();
  var how;
  if (url) how = '<a class="btn btn-grad rc-btn" href="' + esc(url) + '" target="_blank" rel="noopener">' + (EN ? 'Change or cancel your plan' : 'プランの変更・解約はこちら') + '</a>';
  else if (st.indexOf('app_store') >= 0 || st.indexOf('mac_app_store') >= 0) how = '<p class="rc-p">' + (EN
      ? 'You subscribed through the <b>App Store</b>. To change or cancel, on your iPhone open <b>Settings → your name → Subscriptions → RELA</b>.'
      : 'このプランは <b>App Store</b> でご契約いただいています。変更・解約は、iPhone の <b>設定 → 一番上のお名前 → サブスクリプション → RELA</b> から行えます。') + '</p>';
  else if (st.indexOf('play_store') >= 0) how = '<p class="rc-p">' + (EN
      ? 'You subscribed through <b>Google Play</b>. To change or cancel, open the <b>Play Store → your profile → Payments &amp; subscriptions → Subscriptions → RELA</b>.'
      : 'このプランは <b>Google Play</b> でご契約いただいています。変更・解約は、<b>Play ストア → プロフィール → お支払いと定期購入 → 定期購入 → RELA</b> から行えます。') + '</p>';
  else if (st.indexOf('promo') >= 0) how = '<p class="rc-p">' + (EN
      ? 'This plan was granted to your account as a special offer, so there is nothing to cancel. For questions, contact <a href="mailto:' + SUPPORT_MAIL + '">' + SUPPORT_MAIL + '</a>.'
      : 'このプランは特典としてアカウントに付与されているため、解約のお手続きは不要です。ご不明な点は <a href="mailto:' + SUPPORT_MAIL + '">' + SUPPORT_MAIL + '</a> までお問い合わせください。') + '</p>';
  else how = '<p class="rc-p">' + (EN ? 'To change or cancel your plan, please contact ' : 'プランの変更・解約は、') + '<a href="mailto:' + SUPPORT_MAIL + '">' + SUPPORT_MAIL + '</a>' + (EN ? '.' : ' までお問い合わせください。') + '</p>';
  if (EN) return '<h3 class="rc-h">You are already subscribed (' + name + ' plan)</h3>'
    + '<p class="rc-p">To avoid a duplicate subscription, you cannot start another plan here.</p>'
    + how + '<button class="btn btn-line rc-btn" data-rc-close>Close</button>';
  return '<h3 class="rc-h">ご契約中です（' + name + 'プラン）</h3>'
    + '<p class="rc-p">二重の契約を防ぐため、ここから新しくプランをお申し込みいただくことはできません。</p>'
    + how + '<button class="btn btn-line rc-btn" data-rc-close>閉じる</button>';
}
function viewCheckFail() {
  if (EN) return '<h3 class="rc-h">Please try again</h3><p class="rc-p">We could not confirm your current plan. Please try again in a little while.</p><button class="btn btn-line rc-btn" data-rc-close>Close</button>';
  return '<h3 class="rc-h">もう一度お試しください</h3><p class="rc-p">ご契約の状況を確認できませんでした。時間をおいてもう一度お試しください。</p><button class="btn btn-line rc-btn" data-rc-close>閉じる</button>';
}
function viewError(msg) {
  if (EN) return '<h3 class="rc-h">Error</h3>'
    + '<p class="rc-p">' + esc(msg || 'We could not complete your purchase. Please try again later.') + '</p>'
    + '<button class="btn btn-line rc-btn" data-rc-close>Close</button>';
  return viewErrorJa(msg);
}
// 申込み最終確認画面(英語): 法務指示書 2026-09-11 §4/§5/§8 に準拠。
//   ・確定ボタンの直前に、価格・税・月次自動更新・24時間前解約・返金条件リンクを「通常サイズ」で表示(規約リンクの中だけに入れない)
//   ・ボタン文言に金額/プラン名を含める(Standard: "Start 3-Day Free Trial – Then US$9.99/month")
//   ・ボタン操作で継続課金に同意することを示す一文をボタン付近に表示
//   ・有料購入は18歳以上(または居住地の成年年齢以上)に限定
function viewConfirm(plan) {
  if (!EN) return viewConfirmJa(plan);
  var m = planMeta(plan);
  var r = [];
  function row(k, v) { r.push('<div class="rc-row"><span>' + k + '</span><b>' + v + '</b></div>'); }
  var TERMS = '<a href="terms.html" target="_blank" rel="noopener">Terms of Service</a>';
  var SUBT = '<a href="legal.html" target="_blank" rel="noopener">Subscription Terms</a>';
  var REFUND = '<a href="legal.html" target="_blank" rel="noopener">refund conditions</a>';
  var price = esc(m.price || '');
  var trialEnd = m.trial ? enDate(new Date(Date.now() + m.trial * 864e5)) : '';
  row('Plan', esc(m.name || '') + (m.sub ? ' (monthly subscription)' : ' (one-time purchase)'));
  row('Price', price + ' plus applicable tax' + (m.sub ? ' per month' : ''));
  r.push(campaignPromiseRow(plan));
  if (m.trial) {
    row('Free trial', m.trial + ' days, one per person and account. A payment method is required to start.');
    row('First charge', 'When the trial ends (about ' + esc(trialEnd) + '), unless you cancel at least 24 hours before then');
  } else if (m.sub) {
    row('First charge', 'Today, at sign-up');
  }
  if (m.sub) {
    row('Renewal', 'Renews automatically each month at the same price until canceled');
    row('Cancellation deadline', 'At least 24 hours before ' + (m.trial ? 'the trial ends or ' : '') + 'your next renewal date');
    row('How to cancel', 'In the Stripe billing portal, opened from the Plan screen in RELA or from the link in your purchase confirmation email. Selecting the Free plan in RELA does not cancel.');
  }
  row('Availability', m.sub ? ('Immediately after ' + (m.trial ? 'the trial starts' : 'payment')) : 'Coins are credited immediately after payment');
  row('Refunds', 'Digital services and Coins are generally non-refundable. See the ' + REFUND + '.');
  row('Eligibility', 'You must be at least 18 years old, or the age of majority where you live, to purchase.');
  var summary, btn, consent;
  if (m.trial) {
    summary = m.trial + '-day free trial, then ' + price + ' per month plus applicable tax. Your subscription renews automatically each month until canceled. Cancel at least 24 hours before the trial ends or your next renewal date to avoid the next charge. See the ' + TERMS + ' and ' + SUBT + '.';
    btn = 'Start ' + m.trial + '-Day Free Trial – Then ' + price + '/month';
    consent = 'By selecting the button, you agree to the ' + TERMS + ' and authorize recurring charges as described above.';
  } else if (m.sub) {
    summary = price + ' per month plus applicable tax, charged today. Your subscription renews automatically each month until canceled. Cancel at least 24 hours before your next renewal date to avoid the next charge. See the ' + TERMS + ', ' + SUBT + ', and ' + REFUND + '.';
    btn = 'Subscribe to ' + esc(m.name || '') + ' – ' + price + '/month';
    consent = 'By selecting the button, you agree to the ' + TERMS + ' and authorize recurring charges as described above.';
  } else {
    summary = 'One-time purchase of ' + esc(m.name || '') + ' for ' + price + ' plus applicable tax. Coins can be used only within RELA and are non-refundable after delivery, except as described in the ' + REFUND + '. See the ' + TERMS + ' and ' + SUBT + '.';
    btn = 'Buy ' + esc(m.name || '') + ' – ' + price;
    consent = 'By selecting the button, you agree to the ' + TERMS + ' and confirm your purchase as described above.';
  }
  return '<h3 class="rc-h">Review your order</h3>'
    + accountBox(plan)
    + '<div class="rc-terms">' + r.join('') + '</div>'
    + '<p class="rc-p" style="margin:12px 0 4px;color:#e9ecf6">' + summary + '</p>'
    + '<button id="rc-confirm" class="btn btn-grad rc-btn" data-plan-confirm="' + esc(plan) + '">' + btn + '</button>'
    + '<p class="rc-note" style="text-align:center">' + consent + '</p>'
    + '<p class="rc-links"><a href="legal.html" target="_blank" rel="noopener">Legal Notice &amp; Subscription Terms</a>　' + TERMS + '</p>'
    + '<button class="rc-x" data-rc-close aria-label="Close">×</button>';
}

/* ---- 日本語版(従来どおり・不変) ---- */
function viewLoginJa(plan) {
  return '<h3 class="rc-h">ログインして申し込む</h3>'
    + '<p class="rc-p">' + esc(planLabel(plan)) + ' に申し込みます。メールアドレスへログインリンクを送ります。アプリで登録したメールと同じメールの場合に、アプリでも有効になります。</p>'
    + noticeBox()
    + '<input id="rc-email" class="rc-input" type="email" inputmode="email" autocomplete="email" placeholder="you@example.com" value="' + esc(appEmail) + '" />'
    + emailWarnBox()
    + '<button id="rc-send" class="btn btn-grad rc-btn" data-plan="' + esc(plan) + '">ログインリンクを送る</button>'
    + '<p id="rc-msg" class="rc-msg"></p>'
    + '<button class="rc-x" data-rc-close aria-label="閉じる">×</button>';
}
function viewSentJa() {
  return '<h3 class="rc-h">メールを送りました</h3>'
    + '<p class="rc-p">メール内のリンクを開くと、この画面に戻って購入を続けられます。届かない場合は迷惑メールもご確認ください。</p>'
    + '<button class="btn btn-line rc-btn" data-rc-close>閉じる</button>';
}
function viewProcessingJa(t) { return '<h3 class="rc-h">' + esc(t || '処理中…') + '</h3><p class="rc-p">しばらくお待ちください。</p>'; }
function viewNotReadyJa() {
  return '<h3 class="rc-h">ただいま準備中です</h3>'
    + '<p class="rc-p">Web決済はまもなく開始します。少しお待ちください。</p>'
    + '<button class="btn btn-line rc-btn" data-rc-close>閉じる</button>';
}
function viewDoneJa(plan) {
  var isCoin = !!COIN_PACKAGES[plan];
  var reflectNote = '<br><span style="opacity:.85">同じアカウントでログインしたRELA（アプリ／ブラウザ）に反映されます。反映まで少し時間がかかる場合は、アプリを開き直してください。</span>';
  var body = isCoin
    ? (COIN_PACKAGES[plan] + 'コインを付与しました。' + reflectNote)
    : (esc(planLabel(plan)) + ' が有効になりました。' + reflectNote);
  return '<h3 class="rc-h">ご購入ありがとうございます</h3>'
    + '<p class="rc-p">' + body + '</p>'
    + phoneGuide()
    + '<a class="btn btn-grad rc-btn" href="https://rela.website/">このままブラウザでRELAをひらく</a>';
}
function viewErrorJa(msg) {
  return '<h3 class="rc-h">エラー</h3>'
    + '<p class="rc-p">' + esc(msg || '購入を完了できませんでした。時間をおいて再度お試しください。') + '</p>'
    + '<button class="btn btn-line rc-btn" data-rc-close>閉じる</button>';
}
// 申込み最終確認画面（特商法：ボタン押下で課金契約が成立することを明示）
function viewConfirmJa(plan) {
  var m = planMeta(plan);
  var r = [];
  function row(k, v) { r.push('<div class="rc-row"><span>' + k + '</span><b>' + v + '</b></div>'); }
  row('プラン', esc(m.name || '') + (m.sub ? '（月額プラン）' : '（単発購入）'));
  row('料金', esc(m.price || '') + '（税込）' + (m.sub ? ' ／ 月' : ''));
  r.push(campaignPromiseRow(plan));
  if (m.trial) {
    row('無料お試し', '初回 ' + m.trial + '日間 無料');
    row('初回課金日', '無料期間の終了後（お申し込みから約 ' + m.trial + '日後）');
  } else if (m.sub) {
    row('初回課金', 'お申し込み時');
  }
  if (m.sub) {
    row('更新', '以後、毎月 自動更新（解約するまで継続）');
    row('解約期限', '次回更新日の 24時間前 まで');
    row('解約方法', '購入時の確認メール内「サブスクリプションの管理」リンク（決済管理ポータル）から。' + (m.trial ? '無料期間中に解約すれば料金は発生しません。' : ''));
  }
  row('提供時期', '決済完了後' + (m.trial ? '（お試しはお申し込み後）' : '') + '、ただちに利用可能');
  row('返金', 'デジタル役務・コインの性質上、原則不可（詳細は特商法表記）');
  return '<h3 class="rc-h">お申し込み内容の確認</h3>'
    + accountBox(plan)
    + '<div class="rc-terms">' + r.join('') + '</div>'
    + '<p class="rc-note">下のボタンを押すと、上記の内容で'
    + (m.sub ? '<b>課金（自動更新サブスクリプション）契約が成立</b>します。' : '<b>購入が確定</b>します。') + '</p>'
    + '<button id="rc-confirm" class="btn btn-grad rc-btn" data-plan-confirm="' + esc(plan) + '">上記に同意して申し込む</button>'
    + '<p class="rc-links"><a href="tokushoho.html" target="_blank" rel="noopener">特定商取引法に基づく表記</a>　<a href="terms.html" target="_blank" rel="noopener">利用規約</a></p>'
    + '<button class="rc-x" data-rc-close aria-label="閉じる">×</button>';
}

/* ============ 購入フロー ============ */
// いま契約中のプラン(RevenueCat の active な entitlement)。契約中でなければ null。確かめられない時は例外(=購入させない側に倒す)
const SUB_PLANS = ['basic', 'standard', 'premium'];
async function activePlanOf(inst) {
  const info = await inst.getCustomerInfo();
  const act = (info && info.entitlements && info.entitlements.active) || {};
  const plan = SUB_PLANS.find((p) => act[p]);
  return plan ? { plan: plan, url: (info && info.managementURL) || '', store: String((act[plan] && act[plan].store) || '') } : null;   // store: app_store / play_store / rc_billing(Web) / promotional など
}
// サブスクの購入前の確認。通したら true。止めた時は、その理由の画面を出して false(コインは確認しない=契約中でも買える)
async function guardSubscription(plan, user) {
  if (!(PLAN_META[plan] || {}).sub) return true;
  const inst = await ensureRC(user.id);
  if (!inst) { openModal(viewNotReady()); return false; }
  try {
    const a = await activePlanOf(inst);
    if (a) { openModal(viewSubscribed(a.plan, a.url, a.store)); return false; }
  } catch (e) { console.warn('[RELA] subscription check failed', e); openModal(viewCheckFail()); return false; }
  return true;
}
async function runCheckout(plan) {
  if (!PLAN_LABEL[plan]) return;
  const user = await refreshUser();
  if (!user) { openModal(viewLogin(plan)); return; }
  if ((PLAN_META[plan] || {}).sub) {
    openModal(viewProcessing(EN ? 'Checking your plan…' : 'ご契約の状況を確認中…'));
    if (!(await guardSubscription(plan, user))) return;
  }
  // 未ログインでなければ、購入前に「申込み内容の最終確認」を必ず表示（特商法）
  openModal(viewConfirm(plan));
}
async function doPurchase(plan) {
  if (!PLAN_LABEL[plan]) return;
  openModal(viewProcessing(EN ? 'Preparing checkout…' : '購入手続きを準備中…'));
  const user = await refreshUser();
  if (!user) { openModal(viewLogin(plan)); return; }
  if (!(await guardSubscription(plan, user))) return;   // 確認画面を開いたままの間に契約が入った場合の守り
  const inst = await ensureRC(user.id);
  if (!inst) { openModal(viewNotReady()); return; }
  try {
    // 英語版(/en/)は USD 価格の Offering を取得(RevenueCat Web商品に追加したUSD価格)。JPは従来どおり既定通貨。
    const offerings = EN ? await inst.getOfferings({ currency: 'USD' }) : await inst.getOfferings();
    const cur = offerings && offerings.current;
    const pkgs = (cur && cur.availablePackages) || [];
    const pkg = pkgs.find(p => p.identifier === plan);
    if (!pkg) { openModal(viewNotReady()); return; } // ダッシュボード未整備
    // 支払い画面の言語はLPに合わせる(日本語LP=ja / 英語LP=en)。ログイン中のメールを入れておき、支払い画面で改めて聞かれないようにする
    const params = { rcPackage: pkg, selectedLocale: EN ? 'en' : 'ja' };
    if (isEmail(user.email)) params.customerEmail = user.email;
    const result = await inst.purchase(params);
    if (result && result.customerInfo) openModal(viewDone(plan, result.customerInfo));
    else openModal(viewError());
  } catch (e) {
    if (isCancel(e)) { closeModal(); return; }
    console.warn('[RELA] purchase failed', e);
    openModal(viewError());
  }
}

/* ============ イベント配線 ============ */
document.addEventListener('click', async (ev) => {
  const buyBtn = ev.target.closest ? ev.target.closest('[data-plan-buy]') : null;
  if (buyBtn) { ev.preventDefault(); runCheckout(buyBtn.getAttribute('data-plan-buy')); return; }

  // 申込み最終確認画面の「上記に同意して申し込む」→ 実際の購入へ
  const confirmBtn = ev.target.closest ? ev.target.closest('[data-plan-confirm]') : null;
  if (confirmBtn) { ev.preventDefault(); doPurchase(confirmBtn.getAttribute('data-plan-confirm')); return; }

  const relogin = ev.target.closest ? ev.target.closest('[data-rc-relogin]') : null;
  if (relogin) {
    ev.preventDefault();
    try { await sb.auth.signOut({ scope: 'local' }); } catch (e) {}
    currentUser = null;
    openModal(viewLogin(relogin.getAttribute('data-rc-relogin')));
    return;
  }
  if (ev.target.id === 'rc-send') {
    const plan = ev.target.getAttribute('data-plan');
    const email = (($('rc-email') || {}).value || '').trim();
    const msg = $('rc-msg');
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { if (msg) msg.textContent = EN ? 'Please enter a valid email address.' : 'メールアドレスを正しく入力してください。'; return; }
    ev.target.disabled = true; if (msg) msg.textContent = EN ? 'Sending…' : '送信中…';
    const err = await sendMagicLink(email, plan);
    if (err) { ev.target.disabled = false; if (msg) msg.textContent = EN ? 'Failed to send. Please try again later.' : '送信に失敗しました。時間をおいて再度お試しください。'; }
    else openModal(viewSent());
    return;
  }
  const closer = ev.target.closest ? ev.target.closest('[data-rc-close]') : null;
  if (closer) { closeModal(); return; }
  if (ev.target.id === 'rc-modal') closeModal(); // 背景クリックで閉じる
});

/* ============ 初期化: マジックリンク復帰後 ?checkout=plan で購入再開 ============ */
(async function init() {
  try { paintPlansNotice(); } catch (e) {}
  try {
    await ensureSupabase();
    const params = new URLSearchParams(location.search);
    const resume = params.get('checkout');
    await refreshUser();
    if (resume && !currentUser) currentUser = await waitForSession(3500);
    if (resume && currentUser) {
      history.replaceState(null, '', location.origin + location.pathname + '#plans');
      runCheckout(resume);
    }
  } catch (e) { /* 初期化失敗時もLPは通常表示のまま */ }
})();
