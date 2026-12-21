'use strict';

const $ = id => document.getElementById(id);
const STORE = 'maimai';
const PLATFORMS = ['賣貨便', '旋轉拍賣', '面交'];
// 喜好程度與便條紙顏色
const LIKINGS = { '超喜歡': '#e2534b', '喜歡': '#f49b3f', '可有可無': '#f9dc5c', '不想要了': '#a3aba7' };
const likingColor = name => LIKINGS[name] || '#c9b8e8';
const LABEL = { buy: '買進', sell: '賣出' };

/* ---------- 資料 ---------- */
// records：目前所有紀錄；queue：還沒傳到試算表的變更；conn：同步網址與密鑰
let db = load();
let view = 'buy';
const thisYear = () => String(new Date().getFullYear());
let period = thisYear(); // 年份，或 'none' 代表年月不明
let platform = 'all'; // 只用在賣出；'none' 代表未填平台
let liking = 'all'; // 只用在買進；'' 代表沒有標籤
let statsOpen = false; // 喜好統計平常只顯示比例條
let statsBy = 'amount'; // 統計依據：amount 金額、count 筆數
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
  else rec.liking = String(r.liking ?? '').trim().slice(0, 200);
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
  else { liking = 'all'; statsOpen = false; }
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

  renderLikingStats(buys);
  renderList(view === 'sell' ? sells : liking === 'all' ? buys : buys.filter(r => (r.liking || '') === liking));
  renderStatus();
}

/** 這段期間買進的喜好統計；點比例條展開，點標籤只看那一類，再點一次看全部。 */
function renderLikingStats(buys) {
  const box = $('likingStats');
  const names = [...new Set([...Object.keys(LIKINGS), ...buys.map(r => r.liking).filter(Boolean)])];
  const groups = [...names, ''].map(name => ({ name, list: buys.filter(r => (r.liking || '') === name) }));
  if (!groups.some(g => g.name === liking && g.list.length)) liking = 'all';
  box.hidden = view !== 'buy' || !buys.some(r => r.liking);
  if (box.hidden) { box.replaceChildren(); return; }

  const active = box.contains(document.activeElement) ? document.activeElement : null;
  const focused = active?.dataset.liking ?? null;
  const focusedBy = active?.dataset.by;
  // 沒有標籤的部分留灰底
  const size = list => (statsBy === 'count' ? list.length : sum(list));
  const shown = list => (statsBy === 'count' ? `${list.length} 筆` : money(sum(list)));
  const bar = el('div', 'liking-bar');
  const total = size(buys);
  for (const g of groups) {
    if (!g.name || !total || !size(g.list)) continue;
    const part = el('i');
    part.style.width = size(g.list) / total * 100 + '%';
    part.style.background = likingColor(g.name);
    bar.append(part);
  }
  const toggle = el('button', 'liking-toggle');
  toggle.type = 'button';
  toggle.setAttribute('aria-label', '喜好統計');
  toggle.setAttribute('aria-expanded', statsOpen);
  toggle.append(bar, el('span', 'chevron'));
  toggle.onclick = () => {
    statsOpen = !statsOpen;
    if (!statsOpen) liking = 'all'; // 收起後看不到篩選，所以回到全部
    render();
  };
  box.replaceChildren(toggle);
  if (active && focused === null && !focusedBy) toggle.focus();
  if (!statsOpen) return;

  const pick = (g, cls, ...content) => {
    const b = el('button', cls);
    b.type = 'button';
    b.dataset.liking = g.name;
    b.disabled = !g.list.length;
    b.setAttribute('aria-pressed', liking === g.name);
    b.append(...content);
    b.onclick = () => { liking = liking === g.name ? 'all' : g.name; render(); };
    return b;
  };
  const tiles = el('div', 'liking-tiles');
  tiles.append(...groups.filter(g => g.name).map(g => {
    const b = pick(g, 'liking-tile', el('span', 'liking-name', g.name),
      el('b', '', shown(g.list)));
    b.style.setProperty('--note', likingColor(g.name));
    return b;
  }));
  const foot = el('div', 'liking-foot');
  const by = el('div', 'liking-by');
  by.setAttribute('role', 'group');
  by.setAttribute('aria-label', '統計依據');
  by.append(...[['amount', '金額'], ['count', '筆數']].map(([key, text]) => {
    const b = button('', text, () => { statsBy = key; render(); });
    b.dataset.by = key;
    b.setAttribute('aria-pressed', statsBy === key);
    return b;
  }));
  foot.append(by);
  box.append(tiles, foot);
  const none = groups[groups.length - 1];
  if (none.list.length) foot.append(pick(none, 'liking-none', `未標　${shown(none.list)}`));
  if (focusedBy) by.querySelector(`[data-by=${focusedBy}]`).focus();
  if (focused !== null) [...box.querySelectorAll('button')].find(b => b.dataset.liking === focused)?.focus();
}

function renderList(records) {
  $('list').classList.toggle('buy', view === 'buy');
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
      if (r.liking) {
        const tab = el('span', 'tab');
        tab.style.background = likingColor(r.liking);
        tab.setAttribute('role', 'img');
        tab.setAttribute('aria-label', r.liking);
        row.append(tab);
      }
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
  $('likings').hidden = type !== 'buy';
  renderChoices($('likings'), '喜好程度', 'liking', type === 'buy' ? Object.keys(LIKINGS) : [], rec?.liking);
  renderChoices($('platforms'), '賣出平台', 'platform', PLATFORMS, rec?.platform);
  if (!$('recordDialog').open) $('recordDialog').showModal();
  // 修改時焦點放在標題，不選取欄位，手機鍵盤才不會跳出來
  (rec ? $('recordTitle') : form.elements.name).focus();
}

/** 單選按鈕；再點一次已選的項目可以取消。 */
function renderChoices(box, legend, name, options, selected = '') {
  // 試算表裡若有選項以外的文字，修改時仍保留原值
  const names = [...new Set([...options, selected])].filter(Boolean);
  let current = null;
  box.replaceChildren(el('legend', '', legend), ...names.map(n => {
    const label = el('label');
    const input = el('input');
    Object.assign(input, { type: 'radio', name, value: n, checked: n === selected });
    if (input.checked) current = input;
    input.onclick = () => {
      if (current === input) { input.checked = false; current = null; } else current = input;
    };
    const text = el('span', '', n);
    if (name === 'liking') {
      const note = el('i', 'note');
      note.style.background = likingColor(n);
      text.prepend(note);
    }
    label.append(input, text);
    return label;
  }));
}
const chosen = name => form.querySelector(`[name=${name}]:checked`)?.value;

/* 名稱限制在清單上一行放得下的寬度，以 Pixel 7（412px）和五位數金額為準。
   用實際寬度計算，因為英文和數字比中文窄；螢幕更窄時會跟著縮短。 */
const PHONE_WIDTH = 412;
const ROW_SPACE = { buy: 80, sell: 76 }; // 清單留白、框線、名稱和金額的間距；買進另有色條
const ruler = document.createElement('canvas').getContext('2d');

function textWidth(text, weight = 400) {
  const { fontSize, fontFamily } = getComputedStyle(document.body);
  ruler.font = `${weight} ${fontSize} ${fontFamily}`;
  return ruler.measureText(text).width;
}
const nameWidth = () => Math.min(innerWidth, PHONE_WIDTH) - ROW_SPACE[formType] - textWidth('$99,999', 600);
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
    platform: chosen('platform'), liking: chosen('liking')
  });
  setView(formType);
  // 切到這筆紀錄所在的期間與平台，避免看起來像沒存到
  period = rec.ym ? rec.ym.slice(0, 4) : 'none';
  if (platform !== 'all' && platform !== (rec.platform ? '=' + rec.platform : 'none')) platform = 'all';
  if (liking !== 'all' && liking !== (rec.liking || '')) liking = 'all';
  try { change([putOp(rec)]); }
  catch { return fail('無法儲存，這台裝置的儲存空間可能已滿。', 'name'); }
  if (e.submitter?.value === 'next') {
    // 保留年月與平台，方便連續輸入；喜好程度每件不同，所以清空
    renderChoices($('likings'), '喜好程度', 'liking', formType === 'buy' ? Object.keys(LIKINGS) : []);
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
    return data;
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
    const { records, version = 1 } = await request(conn, queue);
    let outdated = false;
    const cur = load();
    if (cur.conn?.url === conn.url) {
      const sent = new Set(queue.map(o => o.seq));
      // 舊版試算表程式不會存喜好程度，先留在待上傳，更新程式後才不會遺失
      const unsaved = o => version < 2 && !!o.rec?.liking;
      const rest = cur.queue.filter(o => !sent.has(o.seq) || unsaved(o)); // 同步途中新增的變更也要留著
      outdated = rest.some(unsaved);
      save({ ...cur, records: applyOps(records, rest), queue: rest });
    }
    syncProblem = outdated ? '喜好程度還沒同步。請先更新試算表的 Apps Script 程式。' : '';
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

/* ---------- 購買評估 ---------- */
// 每個答案：[文字, 等級, 原因]。等級 0 沒問題、1 要注意、2 該等等、3 不要買
const QUESTIONS = [
  ['價格合理嗎？', null], // 用輸入的價格判斷，見 judgePrice
  ['有沒有哪裡不喜歡？', [
    ['完全沒有', 0],
    ['有一點點', 3, '有一點點不喜歡就不要買']]],
  ['想好要放哪裡了嗎？', [
    ['已經有位置', 0],
    ['要先整理才放得下', 1, '先整理出位置再買'],
    ['還沒想到', 2, '還沒想好要放哪裡']]],
  ['想要它多久了？', [
    ['一週以上', 0],
    ['幾天', 1, '想要的時間還不長'],
    ['剛剛才看到', 2, '過幾天或許就不喜歡了']]],
  ['如果隨時都買得到，還會想買嗎？', [
    ['會', 0],
    ['不確定', 2, '可能只是怕錯過'],
    ['不會', 3, '錯過就是沒緣分，別被稀缺感綁架']]],
  ['已經有類似的東西了嗎？', [
    ['沒有', 0],
    ['有，會賣掉舊的', 0],
    ['有，而且都想留著', 1, '已經有類似的東西']]]
];
const VERDICTS = {
  ok: ['可以買', '看起來是想清楚了。', '買之前先注意這一點。'],
  wait: ['先等等', '放一個星期，還是想要再回來評估。'],
  stop: ['不要買', '這次先放過它吧。']
};
const PRICE_LIMIT = 10; // 商品比心理價格高出超過這個百分比，就不要買
const SHIPPING_NOTICE = 20; // 運費超過商品價格的這個百分比，要注意
const SHIPPING_WAIT = 50; // 超過這個百分比，就先等等
let answers = [];

/** part 是 whole 的百分之幾；先換成分再算，避免小數誤差。 */
function percentOf(part, whole) {
  return Math.round(part * 100) * 100 / Math.round(whole * 100);
}
function percentText(percent) {
  return percent > 0 && percent < 1 ? '不到 1%' : Math.ceil(percent) + '%';
}
/** 以下兩個回傳 [說明, 等級, 原因]，等級和 QUESTIONS 的答案相同。運費不影響 10% 的計算。 */
function judgePrice({ seen, target }) {
  const over = (Math.round(seen * 100) - Math.round(target * 100)) / 100;
  if (over <= 0) return [over ? `比心理價格便宜 ${money(-over)}` : '剛好是心理價格', 0];
  const percent = percentOf(over, target);
  const text = `比心理價格高 ${money(over)}（${percentText(percent)}）`;
  return [text, percent <= PRICE_LIMIT ? 2 : 3, text];
}
function judgeShipping({ seen, shipping }) {
  if (!shipping) return ['沒有運費', 0];
  if (!seen) return [`運費 ${money(shipping)}`, 2, '商品免費，但要付運費'];
  const percent = percentOf(shipping, seen);
  const text = `運費是商品價格的 ${percentText(percent)}`;
  return [text, percent <= SHIPPING_NOTICE ? 0 : percent <= SHIPPING_WAIT ? 1 : 2, text];
}

/** 有任何「不要買」就不買；有「該等等」或兩個以上要注意，就先等等。 */
function judge(levels) {
  if (levels.includes(3)) return 'stop';
  if (levels.includes(2) || levels.filter(l => l === 1).length >= 2) return 'wait';
  return 'ok';
}
function button(cls, text, onclick) {
  const b = el('button', cls, text);
  b.type = 'button';
  b.onclick = onclick;
  return b;
}
function questionHead(index) {
  const bar = el('div', 'progress');
  const fill = el('i');
  fill.style.width = (index + 1) / QUESTIONS.length * 100 + '%';
  bar.append(fill);
  return [bar, el('p', 'step', `${index + 1} / ${QUESTIONS.length}`), el('h3', '', QUESTIONS[index][0])];
}
function showPrice() {
  const box = el('form', 'prices');
  box.noValidate = true;
  const pair = el('div', 'pair');
  const field = (parent, text, value) => {
    const label = el('label', '', text);
    const input = el('input');
    Object.assign(input, { inputMode: 'decimal', autocomplete: 'off', value: value ?? '' });
    label.append(input);
    parent.append(label);
    return input;
  };
  const seen = field(pair, '看到的價格', answers[0]?.seen);
  const shipping = field(pair, '運費', answers[0]?.shipping);
  shipping.placeholder = '沒有就留空';
  box.append(pair);
  const target = field(box, '心理價格（不含運費）', answers[0]?.target);
  const note = el('p', 'hint');
  note.setAttribute('role', 'status');
  const next = el('button', 'primary', '下一題');
  const actions = el('div', 'actions');
  actions.append(next);
  box.append(note, actions);
  const read = () => ({
    seen: parseAmount(seen.value),
    shipping: shipping.value.trim() ? parseAmount(shipping.value) : 0,
    target: parseAmount(target.value)
  });
  const preview = () => {
    const p = read();
    note.className = 'hint';
    note.textContent = p.seen !== null && p.shipping !== null && p.target
      ? `${judgePrice(p)[0]}\n${judgeShipping(p)[0]}` : '';
  };
  box.oninput = preview;
  box.onsubmit = e => {
    e.preventDefault();
    const p = read();
    const wrong = p.seen === null ? seen : p.shipping === null ? shipping : !p.target ? target : null;
    if (wrong) {
      note.className = 'error';
      note.textContent = wrong === seen ? '請用數字填寫看到的價格。'
        : wrong === shipping ? '運費請填數字，沒有就留空。' : '請填寫大於 0 的心理價格。';
      wrong.focus();
      return;
    }
    answers[0] = p;
    showQuestion(1);
  };
  preview();
  showAdvice([...questionHead(0), box]);
  seen.focus();
}
function showQuestion(index) {
  if (index === 0) { showPrice(); return; }
  const options = QUESTIONS[index][1];
  const list = el('div', 'answers');
  list.append(...options.map((option, i) => button(answers[index] === i ? 'picked' : '', option[0], () => {
    answers[index] = i;
    if (index + 1 < QUESTIONS.length) showQuestion(index + 1); else showVerdict();
  })));
  showAdvice([...questionHead(index), list, button('quiet back', '上一題', () => showQuestion(index - 1))]);
}
function showVerdict() {
  const picked = answers.flatMap((a, i) => (i ? [QUESTIONS[i][1][a]] : [judgePrice(a), judgeShipping(a)]));
  const kind = judge(picked.map(p => p[1]));
  const box = el('div', 'verdict ' + kind);
  box.append(el('b', '', VERDICTS[kind][0]), el('p', '', VERDICTS[kind][1]));
  // 只列最嚴重的三點，避免失焦
  const reasons = picked.filter(p => p[1]).sort((a, b) => b[1] - a[1]).slice(0, 3);
  if (reasons.length) {
    if (kind === 'ok') box.lastChild.textContent = VERDICTS.ok[2];
    const ul = el('ul');
    ul.append(...reasons.map(r => el('li', '', r[2])));
    box.append(ul);
  }
  const actions = el('div', 'actions');
  actions.append(button('secondary', '重新評估', startAdvice));
  showAdvice([box, actions, button('quiet back', '上一題', () => showQuestion(QUESTIONS.length - 1))]);
}
function showAdvice(parts) {
  $('adviceBody').replaceChildren(...parts);
  $('adviceDialog').scrollTop = 0;
  // 換題後把焦點移到新內容，螢幕報讀才會唸出來
  const target = $('adviceBody').querySelector('.verdict, h3');
  target.tabIndex = -1;
  target.focus();
}
function startAdvice() {
  answers = [];
  if (!$('adviceDialog').open) $('adviceDialog').showModal();
  showQuestion(0);
}
$('openAdvice').onclick = startAdvice;

/* ---------- 跑馬燈 ---------- */
const REMINDERS = [
  '溢價的東西絕對不買',
  '有一點點不喜歡就不要買',
  '買之前先想好要放哪裡',
  '過幾天或許就不喜歡了',
  '運費也要算進成本',
  '錯過就是沒緣分，別被稀缺感綁架'
];
const TICKER_SPEED = 60; // 每秒移動幾 px
const stillMode = matchMedia('(prefers-reduced-motion: reduce)');
let reminders = [];
let lastReminder = '';

/** 每輪都把所有句子隨機播一次，換輪時也不會連續播同一句。 */
function nextReminder() {
  if (!reminders.length) {
    reminders = [...REMINDERS];
    for (let i = reminders.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [reminders[i], reminders[j]] = [reminders[j], reminders[i]];
    }
    if (reminders.at(-1) === lastReminder) reminders.unshift(reminders.pop());
  }
  return lastReminder = reminders.pop();
}
function playTicker() {
  const text = el('span', '', nextReminder());
  $('ticker').replaceChildren(text);
  if (stillMode.matches) { setTimeout(playTicker, 8000); return; }
  text.style.animationDuration = text.offsetWidth / TICKER_SPEED + 's';
  text.onanimationend = playTicker;
}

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
playTicker();
