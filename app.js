'use strict';

const $ = id => document.getElementById(id);
const STORE = 'maimai';
const PLATFORMS = ['賣貨便', '旋轉拍賣', '面交'];
const LABEL = { buy: '買進', sell: '賣出' };

/* ---------- 資料 ---------- */
// records：目前所有紀錄；queue：還沒傳到試算表的變更；conn：同步網址與密鑰
let db = load();
let view = 'buy';
const thisYear = () => String(new Date().getFullYear());
let period = thisYear(); // 年份，或 'none' 代表年月不明
let platform = 'all'; // 只用在賣出；'none' 代表未填平台
let editing = null;
let formType = 'buy';
let syncing = false;
let syncAgain = false;
let syncProblem = '';

function load() {
  const base = { records: [], queue: [], conn: null };
  try { return { ...base, ...JSON.parse(localStorage.getItem(STORE) || '{}') }; }
  catch { return base; }
}
function save(next) {
  localStorage.setItem(STORE, JSON.stringify(next)); // 空間不足會丟出錯誤，由呼叫端顯示
  db = next;
}
function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}
function applyOps(records, ops) {
  const map = new Map(records.map(r => [r.id, r]));
  for (const op of ops) op.op === 'del' ? map.delete(op.id) : map.set(op.id, op.rec);
  return [...map.values()];
}
const putOp = rec => ({ op: 'put', seq: newId(), id: rec.id, type: rec.type, rec });

function change(ops) {
  const cur = load(); // 重新讀取，避免蓋掉另一個分頁的變更
  const ids = new Set(ops.map(o => o.id));
  save({ ...cur, records: applyOps(cur.records, ops), queue: [...cur.queue.filter(o => !ids.has(o.id)), ...ops] });
  render();
  sync();
}

function cleanRecord(r) {
  if (!r || !LABEL[r.type]) return null;
  const name = String(r.name ?? '').trim().slice(0, 200);
  const rec = {
    id: String(r.id || newId()), type: r.type, name, price: parseAmount(r.price),
    ym: /^\d{4}-(0[1-9]|1[0-2])$/.test(r.ym) ? r.ym : ''
  };
  if (r.type === 'sell') rec.platform = String(r.platform ?? '').trim().slice(0, 200);
  return name && rec.price !== null ? rec : null;
}

/** 接受全形數字、逗號與 NT$；看不懂時回傳 null，不猜。 */
function parseAmount(value) {
  const s = String(value ?? '').normalize('NFKC').replace(/NT\$|[$,\s元]/gi, '');
  return /^\d{1,10}(\.\d{1,2})?$/.test(s) ? Number(s) : null;
}

const money = n => (n < 0 ? '-' : '') + '$' + Math.abs(n).toLocaleString('zh-TW', { maximumFractionDigits: 2 });
const sum = list => Math.round(list.reduce((t, r) => t + r.price, 0) * 100) / 100;
const ymLabel = ym => ym ? `${ym.slice(0, 4)} 年 ${Number(ym.slice(5))} 月` : '年月不明';

/* ---------- 畫面 ---------- */
function el(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function setView(next) {
  view = next;
  if (view === 'buy') platform = 'all'; // 買進沒有平台，賣出總額也回到全部
}

function render() {
  const years = [...new Set([thisYear(), ...db.records.filter(r => r.ym).map(r => r.ym.slice(0, 4))])].sort().reverse();
  const options = years.map(y => [y, y + ' 年']);
  if (db.records.some(r => !r.ym)) options.push(['none', '年月不明']);
  if (!options.some(o => o[0] === period)) period = thisYear();
  $('period').replaceChildren(...options.map(([v, t]) => new Option(t, v, false, v === period)));

  const inPeriod = db.records.filter(r => (period === 'none' ? !r.ym : r.ym.startsWith(period)));
  const buys = inPeriod.filter(r => r.type === 'buy');
  // 選項看全部賣出紀錄，換期間時才不會忽然少掉選項
  const allSells = db.records.filter(r => r.type === 'sell');
  const platforms = [...new Set([...PLATFORMS, ...allSells.map(r => r.platform).filter(Boolean)])].map(p => ['=' + p, p]);
  if (allSells.some(r => !r.platform)) platforms.push(['none', '未填']);
  if (platform !== 'all' && !platforms.some(o => o[0] === platform)) platform = 'all';
  $('platform').replaceChildren(...[['all', '全部'], ...platforms].map(([v, t]) => new Option(t, v, false, v === platform)));
  $('platformFilter').hidden = view !== 'sell';
  $('addRecord').classList.toggle('sell', view === 'sell');
  $('addRecord').setAttribute('aria-label', `新增${LABEL[view]}`);
  const sells = inPeriod.filter(r => r.type === 'sell'
    && (platform === 'all' || (platform === 'none' ? !r.platform : platform === '=' + r.platform)));
  $('buyCount').textContent = buys.length.toLocaleString();
  $('buyAmount').textContent = money(sum(buys));
  $('sellCount').textContent = sells.length.toLocaleString();
  $('sellAmount').textContent = money(sum(sells));
  document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === view));

  renderList(view === 'buy' ? buys : sells);
  renderStatus();
}

function renderList(records) {
  if (!records.length) {
    $('list').replaceChildren(el('p', 'empty', db.records.some(r => r.type === view)
      ? '沒有符合篩選條件的紀錄。' : `還沒有${LABEL[view]}紀錄。點下方的「+」新增。`));
    return;
  }
  const groups = new Map();
  for (const r of records) groups.set(r.ym, [...(groups.get(r.ym) || []), r]);
  const months = [...groups.keys()].sort().reverse(); // 空字串（不明）會排在最後
  $('list').replaceChildren(...months.flatMap(ym => {
    const ul = el('ul');
    const group = groups.get(ym);
    const head = el('h2', '', ymLabel(ym));
    head.append(el('span', 'subtotal', money(sum(group))));
    for (const r of group.reverse()) {
      const row = el('button', 'row');
      row.type = 'button';
      const main = el('span', 'main', r.name || '（未命名）');
      if (r.platform) main.append(el('small', '', r.platform));
      row.append(main, el('span', 'price', money(r.price)));
      row.onclick = () => openRecord(r.type, r);
      const li = el('li');
      li.append(row);
      ul.append(li);
    }
    return [head, ul];
  }));
}

function renderStatus() {
  const s = $('syncStatus');
  const waiting = db.queue.length;
  const bad = !!(db.conn && syncProblem);
  s.classList.toggle('bad', bad);
  // 同步出錯時在齒輪上加紅點，不用打開設定也會發現
  $('openSettings').classList.toggle('bad', bad);
  $('openSettings').setAttribute('aria-label', bad ? '設定（同步失敗）' : '設定');
  $('syncNow').hidden = !db.conn;
  $('syncNow').disabled = syncing;
  if (!db.conn) s.textContent = '只存在本機';
  else if (syncing) s.textContent = '同步中…';
  else if (syncProblem) s.textContent = waiting ? `${waiting} 筆待上傳` : '同步失敗';
  else s.textContent = waiting ? `${waiting} 筆待上傳` : '已同步';
}

/* ---------- 記一筆 ---------- */
const form = $('recordForm');

function fillDates(ym) {
  const now = new Date().getFullYear();
  const years = new Set(Array.from({ length: 20 }, (_, i) => String(now - i)));
  if (ym) years.add(ym.slice(0, 4));
  form.year.replaceChildren(new Option('不明', ''), ...[...years].sort().reverse().map(y => new Option(y + ' 年', y)));
  form.month.replaceChildren(...Array.from({ length: 12 }, (_, i) => new Option(`${i + 1} 月`, String(i + 1).padStart(2, '0'))));
  form.year.value = ym ? ym.slice(0, 4) : '';
  form.month.value = ym ? ym.slice(5) : String(new Date().getMonth() + 1).padStart(2, '0');
  form.month.disabled = !ym;
}

function openRecord(type, rec = null) {
  editing = rec;
  formType = type;
  form.reset();
  $('recordError').textContent = '';
  $('priceLabel').textContent = type === 'buy' ? '價格' : '淨利';
  $('sellFields').hidden = type !== 'sell';
  $('recordTitle').textContent = `${rec ? '修改' : '新增'}${LABEL[type]}`;
  $('saveNext').hidden = !!rec;
  $('deleteRecord').hidden = !rec;
  const d = new Date();
  fillDates(rec ? rec.ym : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  if (rec) {
    for (const f of ['name', 'price']) form.elements[f].value = rec[f];
  }
  resetNameLimit();
  renderPlatforms(rec?.platform);
  if (!$('recordDialog').open) $('recordDialog').showModal();
  form.elements.name.focus();
}

function renderPlatforms(selected = '') {
  // 試算表裡若有其他平台名稱，修改時仍保留原值
  const names = [...new Set([...PLATFORMS, selected])].filter(Boolean);
  $('platforms').replaceChildren(el('legend', '', '賣出平台'), ...names.map(n => {
    const label = el('label');
    const input = el('input');
    Object.assign(input, { type: 'radio', name: 'platform', value: n, checked: n === selected });
    label.append(input, el('span', '', n));
    return label;
  }));
}

/* 名稱限制在清單上一行放得下的寬度，以 Pixel 7（412px）和五位數金額為準。
   用實際寬度計算，因為英文和數字比中文窄；螢幕更窄時會跟著縮短。 */
const PHONE_WIDTH = 412;
const ROW_SPACE = 76; // 清單左右留白、框線，以及名稱和金額的間距
const ruler = document.createElement('canvas').getContext('2d');

function textWidth(text, weight = 400) {
  const { fontSize, fontFamily } = getComputedStyle(document.body);
  ruler.font = `${weight} ${fontSize} ${fontFamily}`;
  return ruler.measureText(text).width;
}
const nameWidth = () => Math.min(innerWidth, PHONE_WIDTH) - ROW_SPACE - textWidth('$99,999', 600);
let nameLimit = 0; // 每次開啟視窗時重新計算

/** 既有的長名稱可以保留或縮短，但不能再加長。 */
function resetNameLimit() {
  nameLimit = Math.max(nameWidth(), textWidth(form.elements.name.value));
  $('nameHint').hidden = true;
}
/** 超過時移除游標前剛輸入的字；有移除就回傳 true。 */
function limitName() {
  const input = form.elements.name;
  let before = Array.from(input.value.slice(0, input.selectionStart));
  let after = Array.from(input.value.slice(input.selectionStart));
  let cut = false;
  while (textWidth([...before, ...after].join('')) > nameLimit) {
    (before.length ? before : after).pop();
    cut = true;
  }
  if (cut) {
    const caret = before.join('').length;
    input.value = [...before, ...after].join('');
    input.setSelectionRange(caret, caret);
  }
  nameLimit = Math.max(nameWidth(), textWidth(input.value));
  $('nameHint').hidden = !cut;
  return cut;
}
// 注音、拼音選字途中不處理，等字選定後再檢查
form.elements.name.addEventListener('input', e => { if (!e.isComposing) limitName(); });
form.elements.name.addEventListener('compositionend', limitName);

form.year.onchange = () => { form.month.disabled = !form.year.value; };
form.onsubmit = e => {
  e.preventDefault();
  const fail = (msg, field) => { $('recordError').textContent = msg; form.elements[field].focus(); };
  if (limitName()) return fail('名稱太長，已縮短。請確認後再儲存。', 'name');
  if (!form.elements.name.value.trim()) return fail('請填寫名稱。', 'name');
  if (parseAmount(form.price.value) === null) return fail('請用數字填寫金額，例如 1200。', 'price');
  const rec = cleanRecord({
    id: editing?.id, type: formType, name: form.elements.name.value, price: form.price.value,
    ym: form.year.value ? `${form.year.value}-${form.month.value}` : '',
    platform: form.querySelector('[name=platform]:checked')?.value
  });
  setView(formType);
  // 切到這筆紀錄所在的期間與平台，避免看起來像沒存到
  period = rec.ym ? rec.ym.slice(0, 4) : 'none';
  if (platform !== 'all' && platform !== (rec.platform ? '=' + rec.platform : 'none')) platform = 'all';
  try { change([putOp(rec)]); }
  catch { return fail('無法儲存，這台裝置的儲存空間可能已滿。', 'name'); }
  if (e.submitter?.value === 'next') {
    // 保留年月與平台，方便連續輸入
    for (const k of ['name', 'price']) form.elements[k].value = '';
    resetNameLimit();
    $('recordError').textContent = '';
    form.elements.name.focus();
  } else $('recordDialog').close();
};
$('deleteRecord').onclick = () => {
  if (!confirm(`要刪除「${editing.name}」嗎？刪除後無法復原。`)) return;
  change([{ op: 'del', seq: newId(), id: editing.id, type: editing.type }]);
  $('recordDialog').close();
};

/* ---------- 同步 ---------- */
function validUrl(value) {
  try {
    const u = new URL(value);
    const local = location.hostname === 'localhost' && u.hostname === 'localhost';
    return local || (u.protocol === 'https:' && u.hostname === 'script.google.com' && u.pathname.endsWith('/exec'));
  } catch { return false; }
}

async function request(conn, ops) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 45000);
  try {
    // text/plain 可避免 Apps Script 不支援的跨網域預檢
    const res = await fetch(conn.url, {
      method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ key: conn.key, ops }), signal: stop.signal
    });
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('網址沒有正確回應。請確認部署時的存取權選了「所有人」。'); }
    if (data.error === 'bad_key') throw new Error('同步密鑰不正確。');
    if (!data.ok || !Array.isArray(data.records)) {
      throw new Error('試算表處理失敗。' + (data.message ? `原因：${String(data.message).slice(0, 300)}` : '請稍後再試。'));
    }
    return data.records;
  } catch (err) {
    if (err.name === 'AbortError' || err instanceof TypeError) throw new Error('連不上試算表。請檢查網路和同步網址。');
    throw err;
  } finally { clearTimeout(timer); }
}

async function sync() {
  if (!db.conn) return;
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  renderStatus();
  const { conn, queue } = load();
  try {
    const records = await request(conn, queue);
    const cur = load();
    if (cur.conn?.url === conn.url) {
      const sent = new Set(queue.map(o => o.seq));
      const rest = cur.queue.filter(o => !sent.has(o.seq)); // 同步途中新增的變更要留著
      save({ ...cur, records: applyOps(records, rest), queue: rest });
    }
    syncProblem = '';
  } catch (err) {
    syncProblem = err.message;
  }
  syncing = false;
  render();
  if (syncAgain) { syncAgain = false; sync(); }
}

const syncForm = $('syncForm');
function openSettings() {
  syncForm.url.value = db.conn?.url || '';
  syncForm.key.value = db.conn?.key || '';
  $('syncError').textContent = db.conn ? syncProblem : '';
  $('disconnect').hidden = !db.conn;
  $('backupMessage').textContent = '';
  $('settingsDialog').showModal();
}
syncForm.onsubmit = async e => {
  e.preventDefault();
  const conn = { url: syncForm.url.value.trim(), key: syncForm.key.value.trim() };
  const error = $('syncError');
  if (!validUrl(conn.url)) { error.textContent = '同步網址應以 https://script.google.com 開頭，以 /exec 結尾。'; return; }
  if (!conn.key) { error.textContent = '請填寫同步密鑰。'; return; }
  error.textContent = '';
  $('connect').disabled = true;
  $('connect').textContent = '連線中…';
  try {
    await request(conn, []); // 先確認連得上，再儲存設定
    const cur = load();
    // 第一次連線或換試算表時，把本機紀錄全部上傳
    const queue = cur.conn?.url === conn.url ? cur.queue : cur.records.map(putOp);
    save({ ...cur, conn, queue });
    await sync();
    if (syncProblem) error.textContent = syncProblem;
    else $('settingsDialog').close();
  } catch (err) {
    error.textContent = err.message;
  } finally {
    $('connect').disabled = false;
    $('connect').textContent = '連線並同步';
  }
};
$('disconnect').onclick = () => {
  const n = db.queue.length;
  if (!confirm((n ? `還有 ${n} 筆變更沒上傳。` : '') + '要中斷同步嗎？這台裝置和試算表上的紀錄都會保留。')) return;
  save({ ...load(), conn: null });
  syncProblem = '';
  $('settingsDialog').close();
  render();
};

/* ---------- 備份 ---------- */
$('exportData').onclick = () => {
  const blob = new Blob([JSON.stringify({ app: 'maimai', records: db.records }, null, 2)], { type: 'application/json' });
  const a = el('a');
  a.href = URL.createObjectURL(blob);
  const d = new Date();
  a.download = `spending_tracker_backup-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};
$('importData').onclick = () => $('importFile').click();
$('importFile').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const msg = $('backupMessage');
  try {
    const raw = JSON.parse(await file.text()).records;
    const good = raw.map(cleanRecord).filter(Boolean);
    const bad = raw.length - good.length;
    if (!good.length) { msg.textContent = '檔案裡沒有可以匯入的紀錄。'; return; }
    const buys = good.filter(r => r.type === 'buy').length;
    if (!confirm(`要匯入買進 ${buys} 筆、賣出 ${good.length - buys} 筆嗎？` + (bad ? `另有 ${bad} 筆格式不完整，會略過。` : ''))) return;
    change(good.map(putOp));
    msg.textContent = `已匯入 ${good.length} 筆。` + (bad ? `略過 ${bad} 筆。` : '');
  } catch { msg.textContent = '無法匯入。請選擇這個工具匯出的 .json 檔案，並確認裝置還有儲存空間。'; }
};

/* ---------- 手機鍵盤 ---------- */
// iPhone 的鍵盤會直接蓋在網頁上，所以要自己量出還看得到的範圍
const visible = window.visualViewport;
function fitToKeyboard() {
  if (visible.scale > 1.01) return; // 使用者正在放大畫面，不是鍵盤
  document.documentElement.style.setProperty('--view-top', visible.offsetTop + 'px');
  document.documentElement.style.setProperty('--view-height', visible.height + 'px');
}
if (visible) {
  visible.addEventListener('resize', fitToKeyboard);
  visible.addEventListener('scroll', fitToKeyboard);
  fitToKeyboard();
}
// 點儲存時不讓輸入框失焦，鍵盤就不會收起來又跳出
document.querySelector('.save-buttons').addEventListener('mousedown', e => e.preventDefault());

/* ---------- 啟動 ---------- */
document.querySelectorAll('[data-view]').forEach(b => { b.onclick = () => { setView(b.dataset.view); render(); }; });
$('addRecord').onclick = () => openRecord(view);
document.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => b.closest('dialog').close(); });
$('platform').onchange = e => { platform = e.target.value; render(); };
$('period').onchange = e => { period = e.target.value; render(); };
$('openSettings').onclick = openSettings;
$('syncNow').onclick = async () => { await sync(); $('syncError').textContent = syncProblem; };
addEventListener('online', sync);
addEventListener('storage', () => { db = load(); render(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js');
render();
sync();
