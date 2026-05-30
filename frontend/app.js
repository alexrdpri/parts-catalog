'use strict';

const state = {
  catalog: null,
  worldId: null,
  saId: null,
  area: 'catalog',
  order: [],
};

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, html) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (html != null) n.innerHTML = html;
  return n;
};

const AV_TEXT = { Y: 'זמין', O: 'בבירור', N: 'לא זמין' };

// ============ Auth (username/password) ============
async function boot() {
  let cfg;
  try { cfg = await (await fetch('/api/auth/config')).json(); } catch { cfg = { enabled: false }; }
  if (!cfg.enabled) return initApp(); // auth not configured → app open
  let me;
  try { me = await (await fetch('/api/auth/me')).json(); } catch { me = { authenticated: false }; }
  if (me.authenticated) { showUser(me.user); return initApp(); }
  showLogin();
}

function showUser(user) {
  if (!user) return;
  $('#user-name').textContent = user.username || '';
  $('#user-chip').hidden = false;
  $('#logout-btn').onclick = async () => {
    try { await fetch('/api/auth/logout', { method: 'POST' }); } catch {}
    location.reload();
  };
}

function showLogin() {
  const overlay = $('#login-overlay');
  const form = $('#login-form');
  const msg = $('#login-msg');
  const btn = $('#login-submit');
  overlay.hidden = false;
  $('#login-user').focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    msg.textContent = '';
    btn.disabled = true; const orig = btn.textContent; btn.textContent = 'מתחבר…';
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: $('#login-user').value, password: $('#login-pass').value }),
      });
      const data = await res.json();
      if (!res.ok) { msg.textContent = data.error || 'ההתחברות נכשלה'; return; }
      $('#login-pass').value = '';
      overlay.hidden = true;
      showUser(data.user);
      initApp();
    } catch { msg.textContent = 'שגיאת תקשורת'; }
    finally { btn.disabled = false; btn.textContent = orig; }
  };
}

// ============ App init (after auth) ============
async function initApp() {
  try {
    const res = await fetch('/api/catalog');
    if (!res.ok) throw new Error('catalog');
    state.catalog = await res.json();
  } catch {
    $('#sa-grid').innerHTML =
      '<div class="empty-state">לא ניתן לטעון את הקטלוג. ודא שהשרת פועל.</div>';
    return;
  }
  const v = state.catalog.vehicle;
  $('#vehicle-chip').textContent = `${v.model} · מנוע ${v.engine}`;
  renderWorlds();
  loadOrder();
  initAreas();
  showHome(); // start collapsed: worlds overview, nothing expanded
  initSearch();
  initDoron();
  initSync();
}

// ============ Sync with Priority ============
function initSync() {
  $('#sync-btn').onclick = refreshFromPriority;
  renderLastSync();
}
function renderLastSync() {
  const ts = Number(localStorage.getItem('pc_last_sync') || 0);
  $('#last-sync').textContent = ts
    ? 'סנכרון אחרון: ' + new Date(ts).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
    : 'טרם סונכרן';
}
async function refreshFromPriority() {
  const btn = $('#sync-btn');
  btn.disabled = true; btn.classList.add('syncing');
  try {
    // 1) invalidate stock cache so balances are pulled fresh
    await fetch('/api/stock/clear', { method: 'POST' }).catch(() => {});
    // 2) refresh status/totals of submitted orders
    const hist = loadOrders();
    const ordNames = hist.map((o) => o.ORDNAME).filter(Boolean);
    if (ordNames.length) {
      const res = await fetch('/api/orders/refresh', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ordNames }),
      });
      if (res.ok) {
        const upd = (await res.json()).orders || {};
        let changed = false;
        for (const o of hist) { if (upd[o.ORDNAME]) { Object.assign(o, upd[o.ORDNAME]); changed = true; } }
        if (changed) saveOrders(hist);
        if (state.area === 'orders') renderOrders();
      }
    }
    // 3) reload stock for the currently open sub-assembly
    if (state.area === 'catalog' && state.saId != null) {
      const sa = getSA(getWorld(state.worldId) || {}, state.saId);
      if (sa) loadStock(sa);
    }
    setLastSync(Date.now());
  } catch {
    /* keep previous last-sync on failure */
  } finally {
    btn.disabled = false; btn.classList.remove('syncing');
  }
}
function setLastSync(ts) {
  localStorage.setItem('pc_last_sync', String(ts));
  renderLastSync();
}

// Landing screen: no world selected, sidebar collapsed, grid shows all worlds.
function showHome() {
  enterCatalogArea();
  state.worldId = null;
  state.saId = null;
  document.querySelectorAll('.world-btn').forEach((b) => b.classList.remove('active'));
  document.querySelectorAll('.sub-item').forEach((b) => b.classList.remove('active'));
  setExpanded(null);
  $('#sa-detail').hidden = true;
  $('#sa-grid').hidden = false;
  renderHome();
  renderBreadcrumb();
}

function renderHome() {
  const grid = $('#sa-grid');
  grid.innerHTML = '<div class="home-head">בחר מערכת לצפייה</div>';
  for (const w of state.catalog.worlds) {
    const card = el('div', 'sa-card world-card');
    card.onclick = () => selectWorld(w.id);
    card.innerHTML = `
      <div class="world-thumb">${worldIcon(w.id)}</div>
      <div class="sa-card-body">
        <div class="sa-card-title">${w.nameHe}</div>
        <div class="sa-card-meta">${w.subAssemblies.length} מכלולים · ${w.nameEn}</div>
      </div>`;
    grid.appendChild(card);
  }
}

function getWorld(id) { return state.catalog.worlds.find((w) => w.id === id); }
function getSA(world, id) { return world.subAssemblies.find((s) => s.id === id); }

// ============ Sidebar ============
function renderWorlds() {
  const nav = $('#worlds');
  nav.innerHTML = '';
  for (const w of state.catalog.worlds) {
    const wrap = el('div', 'world-item');
    const btn = el('button', 'world-btn');
    btn.dataset.world = w.id;
    btn.innerHTML = `
      <span class="world-ico">${worldIcon(w.id)}</span>
      <span>${w.nameHe}</span>
      <span class="world-count">${w.subAssemblies.length}</span>`;
    btn.onclick = () => {
      if (state.expandedWorldId === w.id) setExpanded(null); // collapse if already open
      else selectWorld(w.id);
    };
    wrap.appendChild(btn);

    const sub = el('div', 'sub-list');
    sub.dataset.subOf = w.id;
    sub.hidden = true;
    for (const sa of w.subAssemblies) {
      const sb = el('button', 'sub-item');
      sb.dataset.sa = sa.id;
      sb.innerHTML = `<span class="sub-num">${sa.id}</span><span>${sa.nameHe}</span>`;
      sb.onclick = (e) => { e.stopPropagation(); selectSA(w.id, sa.id); };
      sub.appendChild(sb);
    }
    wrap.appendChild(sub);
    nav.appendChild(wrap);
  }
}

// Show only the given world's sub-list (null = collapse all).
function setExpanded(worldId) {
  state.expandedWorldId = worldId;
  document.querySelectorAll('.sub-list').forEach((s) => {
    s.hidden = s.dataset.subOf !== worldId;
  });
}

function selectWorld(worldId) {
  enterCatalogArea();
  state.worldId = worldId;
  state.saId = null;
  document.querySelectorAll('.world-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.world === worldId)
  );
  setExpanded(worldId);
  document.querySelectorAll('.sub-item').forEach((b) => b.classList.remove('active'));
  $('#sa-detail').hidden = true;
  $('#sa-grid').hidden = false;
  renderGrid();
  renderBreadcrumb();
}

function selectSA(worldId, saId) {
  enterCatalogArea();
  state.worldId = worldId;
  state.saId = saId;
  document.querySelectorAll('.world-btn').forEach((b) =>
    b.classList.toggle('active', b.dataset.world === worldId)
  );
  setExpanded(worldId);
  document.querySelectorAll('.sub-item').forEach((b) =>
    b.classList.toggle('active', Number(b.dataset.sa) === saId && state.worldId === worldId)
  );
  renderDetail();
  renderBreadcrumb();
}

// ============ Breadcrumb ============
function renderBreadcrumb() {
  const bc = $('#breadcrumb');
  const w = getWorld(state.worldId);
  if (!w) { bc.innerHTML = `<span class="crumb-active">קטלוג</span>`; return; }
  let html = `<a data-home>קטלוג</a><span class="sep">›</span>`;
  if (state.saId == null) {
    html += `<span class="crumb-active">${w.nameHe}</span>`;
  } else {
    const sa = getSA(w, state.saId);
    html += `<a data-world="${w.id}">${w.nameHe}</a><span class="sep">›</span><span class="crumb-active">${sa.id}. ${sa.nameHe}</span>`;
  }
  bc.innerHTML = html;
  const home = bc.querySelector('[data-home]');
  if (home) home.onclick = () => showHome();
  const wlink = bc.querySelector('[data-world]');
  if (wlink) wlink.onclick = () => selectWorld(wlink.dataset.world);
}

// ============ Grid ============
function renderGrid() {
  const grid = $('#sa-grid');
  const w = getWorld(state.worldId);
  grid.innerHTML = '';
  for (const sa of w.subAssemblies) {
    const card = el('div', 'sa-card');
    card.onclick = () => selectSA(w.id, sa.id);
    card.innerHTML = `
      <div class="sa-thumb"><img src="/api/diagrams/${sa.diagram}" alt="${sa.nameHe}" loading="lazy"></div>
      <div class="sa-card-body">
        <span class="sa-card-num">מכלול ${sa.id}</span>
        <div class="sa-card-title">${sa.nameHe}</div>
        <div class="sa-card-meta">${sa.parts.length} חלקים · ${sa.nameEn}</div>
      </div>`;
    grid.appendChild(card);
  }
}

// ============ Detail ============
function renderDetail() {
  const w = getWorld(state.worldId);
  const sa = getSA(w, state.saId);
  $('#sa-grid').hidden = true;
  $('#sa-detail').hidden = false;

  $('#sa-title').textContent = sa.nameHe;
  $('#sa-count').textContent = `${sa.parts.length} חלקים · ${sa.nameEn}`;
  $('#diagram-caption').textContent = `איור ${sa.id} · ${sa.nameHe} (${sa.nameEn}) · עמ׳ ${sa.pages}`;

  const img = $('#diagram-img');
  img.src = `/api/diagrams/${sa.diagram}`;
  resetZoom();

  const body = $('#parts-body');
  body.innerHTML = '';
  for (const p of sa.parts) {
    const tr = el('tr');
    tr.dataset.sn = p.sn;
    const noteHtml = p.noteHe ? `<div class="cell-note">${p.noteHe}</div>` : '';
    tr.innerHTML = `
      <td class="col-sn"><span class="cell-sn">${p.sn}</span></td>
      <td><span class="cell-pn">${p.partNumber}</span></td>
      <td>
        <div class="cell-name-he">${p.nameHe}</div>
        <div class="cell-name-en">${p.nameEn}</div>
        ${noteHtml}
      </td>
      <td class="cell-qty">${p.qty}</td>
      <td class="cell-av"><span class="badge badge-${p.availability}" title="${AV_TEXT[p.availability] || ''}">${p.availability}</span></td>
      <td class="cell-stock loading" data-pn="${p.partNumber}">…</td>
      <td class="cell-order"><button class="add-btn" title="הוסף להזמנה">+</button></td>`;
    tr.onmouseenter = () => tr.classList.add('hl');
    tr.onmouseleave = () => tr.classList.remove('hl');
    tr.onclick = () => selectCallout(p);
    const addBtn = tr.querySelector('.add-btn');
    addBtn.onclick = (e) => { e.stopPropagation(); addToOrder(p, w.nameHe, addBtn); };
    body.appendChild(tr);
  }
  hideCallout();  // fresh sub-assembly: clear any previous marker / selection
  loadStock(sa);
}

// Highlight a part: mark all rows sharing its S/N + draw a red marker on the diagram.
function selectCallout(part) {
  const body = $('#parts-body');
  body.querySelectorAll('tr.sel').forEach((r) => r.classList.remove('sel'));
  const sn = String(part.sn);
  body.querySelectorAll(`tr[data-sn="${CSS.escape(sn)}"]`).forEach((r) => r.classList.add('sel'));
  showCallout(sn);
}

function showCallout(sn) {
  const marker = $('#callout-marker');
  const w = getWorld(state.worldId);
  const sa = w && getSA(w, state.saId);
  const c = sa && sa.callouts && sa.callouts[String(sn)];
  if (!c) { marker.hidden = true; return; }
  // Slight padding so the ring sits AROUND the digit, not on top of it.
  const pad = 0.012;
  marker.style.left = ((c.x - pad) * 100) + '%';
  marker.style.top = ((c.y - pad) * 100) + '%';
  marker.style.width = ((c.w + pad * 2) * 100) + '%';
  marker.style.height = ((c.h + pad * 2) * 100) + '%';
  marker.hidden = false;
  // Retrigger the pulse animation
  marker.style.animation = 'none';
  void marker.offsetWidth;
  marker.style.animation = '';
}

function hideCallout() {
  const marker = $('#callout-marker');
  if (marker) marker.hidden = true;
  document.querySelectorAll('#parts-body tr.sel').forEach((r) => r.classList.remove('sel'));
}

// Fetch live stock balances from Priority for the parts in this sub-assembly.
async function loadStock(sa) {
  const cells = [...document.querySelectorAll('#parts-body .cell-stock')];
  const partNumbers = [...new Set(sa.parts.map((p) => p.partNumber))];
  try {
    const res = await fetch('/api/stock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ partNumbers }),
    });
    // Guard against a slow response after the user navigated away
    const stillSame = state.area === 'catalog' && getSA(getWorld(state.worldId) || {}, state.saId) === sa;
    if (!stillSame) return;
    if (!res.ok) {
      cells.forEach((c) => { c.textContent = '—'; c.className = 'cell-stock unknown'; });
      return;
    }
    const data = await res.json();
    const stock = data.stock || {};
    cells.forEach((c) => {
      const pn = c.dataset.pn;
      const bal = stock[pn];
      if (bal == null) { c.textContent = '—'; c.className = 'cell-stock unknown'; }
      else { c.textContent = bal; c.className = 'cell-stock' + (Number(bal) === 0 ? ' zero' : ' has'); }
    });
  } catch {
    cells.forEach((c) => { c.textContent = '—'; c.className = 'cell-stock unknown'; });
  }
}

// ============ Diagram zoom + pan ============
const zoom = { scale: 1, x: 0, y: 0, dragging: false, sx: 0, sy: 0 };
function applyZoom() {
  const stage = $('#diagram-stage');
  stage.style.transform = `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.scale})`;
  $('#zoom-level').textContent = Math.round(zoom.scale * 100) + '%';
}
function resetZoom() { zoom.scale = 1; zoom.x = 0; zoom.y = 0; applyZoom(); }
function initZoomControls() {
  $('#zoom-in').onclick = () => { zoom.scale = Math.min(5, zoom.scale + 0.25); applyZoom(); };
  $('#zoom-out').onclick = () => { zoom.scale = Math.max(0.5, zoom.scale - 0.25); applyZoom(); };
  $('#zoom-reset').onclick = resetZoom;

  const vp = $('#diagram-viewport');
  vp.addEventListener('wheel', (e) => {
    e.preventDefault();
    const delta = e.deltaY < 0 ? 0.15 : -0.15;
    zoom.scale = Math.min(5, Math.max(0.5, zoom.scale + delta));
    applyZoom();
  }, { passive: false });
  vp.addEventListener('mousedown', (e) => {
    zoom.dragging = true; zoom.sx = e.clientX - zoom.x; zoom.sy = e.clientY - zoom.y;
    vp.classList.add('grabbing');
  });
  window.addEventListener('mousemove', (e) => {
    if (!zoom.dragging) return;
    zoom.x = e.clientX - zoom.sx; zoom.y = e.clientY - zoom.sy; applyZoom();
  });
  window.addEventListener('mouseup', () => { zoom.dragging = false; vp.classList.remove('grabbing'); });
}

// ============ Search ============
function initSearch() {
  const input = $('#search');
  const box = $('#search-results');
  let idx = null;

  function buildIndex() {
    idx = [];
    for (const w of state.catalog.worlds)
      for (const sa of w.subAssemblies)
        for (const p of sa.parts)
          idx.push({ w, sa, p });
  }

  input.addEventListener('input', () => {
    if (!idx) buildIndex();
    const q = input.value.trim().toLowerCase();
    if (q.length < 2) { box.hidden = true; return; }
    const hits = idx.filter(({ p }) =>
      p.partNumber.toLowerCase().includes(q) ||
      p.nameHe.includes(q) ||
      p.nameEn.toLowerCase().includes(q)
    ).slice(0, 30);

    box.innerHTML = '';
    if (!hits.length) {
      box.appendChild(el('div', 'sr-empty', 'לא נמצאו תוצאות'));
    } else {
      for (const h of hits) {
        const item = el('div', 'sr-item');
        item.innerHTML = `
          <span class="sr-pn">${h.p.partNumber}</span>
          <span class="sr-name">${h.p.nameHe} <span style="color:var(--text-mute)">· ${h.p.nameEn}</span></span>
          <span class="sr-where">${h.w.nameHe} › ${h.sa.id}</span>`;
        item.onclick = () => {
          selectSA(h.w.id, h.sa.id);
          box.hidden = true; input.value = '';
          setTimeout(() => {
            const row = document.querySelector(`#parts-body tr[data-sn="${h.p.sn}"]`);
            if (row) { row.classList.add('hl'); row.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
          }, 60);
        };
        box.appendChild(item);
      }
    }
    box.hidden = false;
  });

  document.addEventListener('click', (e) => {
    if (!e.target.closest('.search-wrap')) box.hidden = true;
  });
}

// ============ Areas (Catalog / Ordering) ============
function initAreas() {
  document.querySelectorAll('.area-btn').forEach((b) => {
    b.onclick = () => showArea(b.dataset.area);
  });
  $('#order-export').onclick = exportOrderCsv;
  $('#order-print').onclick = printOrder;
  $('#order-clear').onclick = clearOrder;
  $('#order-submit').onclick = submitOrder;

  // Orders-details view toggle (cards / table), persisted.
  document.querySelectorAll('.vt-btn').forEach((b) => {
    b.onclick = () => { localStorage.setItem('pc_orders_view', b.dataset.view); renderOrders(); };
  });

  // Service-center order number: alphanumeric only, max 12, persisted.
  const ref = $('#order-ref');
  ref.value = localStorage.getItem('pc_order_ref') || '';
  ref.addEventListener('input', () => {
    const clean = ref.value.replace(/[^A-Za-z0-9]/g, '').slice(0, 12);
    if (ref.value !== clean) ref.value = clean;
    localStorage.setItem('pc_order_ref', clean);
  });
}

function getOrderRef() {
  return (localStorage.getItem('pc_order_ref') || '').trim();
}

function enterCatalogArea() {
  state.area = 'catalog';
  document.querySelectorAll('.area-btn').forEach((b) => b.classList.toggle('active', b.dataset.area === 'catalog'));
  $('#worlds-section').hidden = false;
  $('#order-view').hidden = true;
  $('#orders-view').hidden = true;
}

function showArea(area) {
  state.area = area;
  document.querySelectorAll('.area-btn').forEach((b) => b.classList.toggle('active', b.dataset.area === area));
  // hide every main section first, then reveal the active one
  $('#sa-grid').hidden = true;
  $('#sa-detail').hidden = true;
  $('#order-view').hidden = true;
  $('#orders-view').hidden = true;
  if (area === 'order') {
    $('#worlds-section').hidden = true;
    $('#order-view').hidden = false;
    $('#breadcrumb').innerHTML = '<span class="crumb-active">עגלת קניות</span>';
    renderOrder();
  } else if (area === 'orders') {
    $('#worlds-section').hidden = true;
    $('#orders-view').hidden = false;
    $('#breadcrumb').innerHTML = '<span class="crumb-active">פרטים על הזמנות</span>';
    renderOrders();
  } else {
    $('#worlds-section').hidden = false;
    if (state.saId != null) $('#sa-detail').hidden = false;
    else $('#sa-grid').hidden = false;
    renderBreadcrumb();
  }
}

// ============ Order (Parts Ordering) ============
function loadOrder() {
  try { state.order = JSON.parse(localStorage.getItem('pc_order') || '[]'); }
  catch { state.order = []; }
  if (!Array.isArray(state.order)) state.order = [];
  updateOrderBadge();
}
function saveOrder() { localStorage.setItem('pc_order', JSON.stringify(state.order)); }

function updateOrderBadge() {
  const badge = $('#order-badge');
  badge.textContent = state.order.length;
  badge.hidden = state.order.length === 0;
}

function addToOrder(part, worldHe, btn) {
  const existing = state.order.find((o) => o.partNumber === part.partNumber);
  if (existing) existing.qty += 1;
  else state.order.push({ partNumber: part.partNumber, nameHe: part.nameHe, nameEn: part.nameEn, worldHe, qty: 1 });
  saveOrder();
  updateOrderBadge();
  if (btn) {
    btn.classList.add('added'); btn.textContent = '✓';
    setTimeout(() => { btn.classList.remove('added'); btn.textContent = '+'; }, 800);
  }
}
function setOrderQty(partNumber, qty) {
  const item = state.order.find((o) => o.partNumber === partNumber);
  if (!item) return;
  item.qty = Math.max(1, Math.floor(qty) || 1);
  saveOrder();
}
function removeFromOrder(partNumber) {
  state.order = state.order.filter((o) => o.partNumber !== partNumber);
  saveOrder(); updateOrderBadge(); renderOrder();
}
function clearOrder() {
  if (!state.order.length) return;
  if (!confirm('לנקות את כל ההזמנה?')) return;
  state.order = []; saveOrder(); updateOrderBadge(); renderOrder();
}

function renderOrder() {
  const body = $('#order-body');
  body.innerHTML = '';
  $('#order-empty').hidden = state.order.length > 0;
  document.querySelector('.order-table-wrap').hidden = state.order.length === 0;
  for (const o of state.order) {
    const tr = el('tr');
    tr.innerHTML = `
      <td><span class="cell-pn">${o.partNumber}</span></td>
      <td><div class="cell-name-he">${o.nameHe}</div><div class="cell-name-en">${o.nameEn}</div></td>
      <td>${o.worldHe}</td>
      <td class="col-oqty"><input class="oqty-input" type="number" min="1" value="${o.qty}"></td>
      <td class="col-rm"><button class="rm-btn" title="הסר">✕</button></td>`;
    const input = tr.querySelector('.oqty-input');
    input.onchange = () => setOrderQty(o.partNumber, Number(input.value));
    tr.querySelector('.rm-btn').onclick = () => removeFromOrder(o.partNumber);
    body.appendChild(tr);
  }
  const totalQty = state.order.reduce((s, o) => s + o.qty, 0);
  $('#order-summary').textContent = state.order.length
    ? `${state.order.length} שורות · ${totalQty} פריטים סה"כ`
    : '';
}

// ---- Submit order to importer (Priority) ----
function loadOrders() { try { return JSON.parse(localStorage.getItem('pc_orders') || '[]'); } catch { return []; } }
function saveOrders(arr) { localStorage.setItem('pc_orders', JSON.stringify(arr)); }

async function submitOrder() {
  if (!state.order.length) { alert('עגלת הקניות ריקה'); return; }
  if (!confirm('לשדר את ההזמנה למערכת היבואן?')) return;
  const btn = $('#order-submit');
  const orig = btn.textContent;
  btn.disabled = true; btn.textContent = 'משדר…';
  try {
    const res = await fetch('/api/order/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        reference: getOrderRef(),
        items: state.order.map((o) => ({ partNumber: o.partNumber, qty: o.qty })),
      }),
    });
    const data = await res.json();
    if (!res.ok) { alert(data.error || 'השידור נכשל'); return; }
    const hist = loadOrders();
    hist.unshift({ ...data.order, submittedAt: Date.now() });
    saveOrders(hist);
    // clear cart + reference after successful transmission
    state.order = []; saveOrder(); updateOrderBadge();
    localStorage.removeItem('pc_order_ref');
    const ref = $('#order-ref'); if (ref) ref.value = '';
    showArea('orders');
    alert('ההזמנה שודרה בהצלחה. מספר הזמנה: ' + data.order.ORDNAME);
  } catch {
    alert('שגיאת תקשורת בשידור ההזמנה');
  } finally {
    btn.disabled = false; btn.textContent = orig;
  }
}

function fmtDate(s) {
  if (!s) return '—';
  const d = new Date(s);
  return isNaN(d) ? String(s) : d.toLocaleDateString('he-IL');
}
function fmtMoney(n) {
  if (n == null || n === '') return '—';
  return Number(n).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ₪';
}

function invoiceIcon() {
  return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2h9l5 5v15H6z"/><path d="M14 2v6h6M9 13h6M9 17h6M9 9h2"/></svg>';
}

function renderOrders() {
  const mode = localStorage.getItem('pc_orders_view') || 'cards';
  document.querySelectorAll('.vt-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === mode));
  const list = $('#orders-list');
  const hist = loadOrders();
  $('#orders-empty').hidden = hist.length > 0;
  list.className = 'orders-list ' + (mode === 'table' ? 'as-table' : 'as-cards');
  list.innerHTML = '';
  if (!hist.length) return;
  if (mode === 'table') renderOrdersTable(list, hist);
  else renderOrdersCards(list, hist);
  loadInvoices(hist.map((o) => o.ORDNAME).filter(Boolean));
}

function renderOrdersCards(list, hist) {
  for (const o of hist) {
    const card = el('div', 'order-card ord-item');
    card.dataset.ord = o.ORDNAME || '';
    card.innerHTML = `
      <div class="oc-top">
        <span class="oc-name">${escapeHtml(o.ORDNAME || '—')}</span>
        <span class="oc-status">${escapeHtml(o.ORDSTATUSDES || '')}</span>
      </div>
      <div class="oc-row"><span class="oc-label">תאריך הזמנה</span><span class="oc-val">${fmtDate(o.CURDATE)}</span></div>
      <div class="oc-row"><span class="oc-label">מספר הזמנה מרכז שרות</span><span class="oc-val">${escapeHtml(o.REFERENCE || '—')}</span></div>
      <div class="oc-row"><span class="oc-label">לקוח</span><span class="oc-val">${escapeHtml((o.CUSTNAME || '') + (o.CDES ? ' · ' + o.CDES : ''))}</span></div>
      <div class="oc-row"><span class="oc-label">סכום לפני מע"מ</span><span class="oc-val">${fmtMoney(o.DISPRICE)}</span></div>
      <div class="oc-row oc-total"><span class="oc-label">סכום כולל מע"מ</span><span class="oc-val">${fmtMoney(o.TOTPRICE)}</span></div>
      <div class="oc-row"><span class="oc-label">מס' חשבונית</span><span class="oc-val oc-ivnum">${o.IVNUM ? escapeHtml(o.IVNUM) : '…'}</span></div>
      <div class="oc-row"><span class="oc-label">תאריך חשבונית</span><span class="oc-val oc-ivdate">${o.IVDATE ? fmtDate(o.IVDATE) : '…'}</span></div>
      <div class="oc-invoice-actions"></div>`;
    list.appendChild(card);
    if (o.IVNUM) addInvoiceButton(card, o.ORDNAME);
  }
}

function renderOrdersTable(list, hist) {
  const table = el('table', 'orders-table');
  table.innerHTML = `<thead><tr>
      <th>מס' הזמנה</th><th>תאריך</th><th>סטטוס</th><th>מס' מרכז שרות</th><th>לקוח</th>
      <th>לפני מע"מ</th><th>כולל מע"מ</th><th>מס' חשבונית</th><th>תאריך חשבונית</th><th>חשבונית</th>
    </tr></thead><tbody></tbody>`;
  const tb = table.querySelector('tbody');
  for (const o of hist) {
    const tr = el('tr', 'ord-item');
    tr.dataset.ord = o.ORDNAME || '';
    tr.innerHTML = `
      <td><span class="cell-pn">${escapeHtml(o.ORDNAME || '—')}</span></td>
      <td>${fmtDate(o.CURDATE)}</td>
      <td>${escapeHtml(o.ORDSTATUSDES || '')}</td>
      <td>${escapeHtml(o.REFERENCE || '—')}</td>
      <td>${escapeHtml((o.CUSTNAME || '') + (o.CDES ? ' · ' + o.CDES : ''))}</td>
      <td>${fmtMoney(o.DISPRICE)}</td>
      <td>${fmtMoney(o.TOTPRICE)}</td>
      <td class="oc-ivnum">${o.IVNUM ? escapeHtml(o.IVNUM) : '…'}</td>
      <td class="oc-ivdate">${o.IVDATE ? fmtDate(o.IVDATE) : '…'}</td>
      <td class="oc-invoice-actions"></td>`;
    tb.appendChild(tr);
    if (o.IVNUM) addInvoiceButton(tr, o.ORDNAME);
  }
  list.appendChild(table);
}

function addInvoiceButton(card, ordname) {
  const act = card.querySelector('.oc-invoice-actions');
  if (!act || act.querySelector('.inv-view-btn')) return;
  const btn = el('button', 'inv-view-btn', `${invoiceIcon()}<span>הצג חשבונית</span>`);
  btn.title = 'הצג חשבונית';
  btn.onclick = () => window.open('/api/invoice/file?ordname=' + encodeURIComponent(ordname), '_blank');
  act.appendChild(btn);
}

// Fetch invoice number / date / file flag for the listed orders and update cards.
async function loadInvoices(ordNames) {
  if (!ordNames.length) return;
  let inv;
  try {
    const r = await fetch('/api/invoices', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ordNames }),
    });
    if (!r.ok) return;
    inv = (await r.json()).invoices || {};
  } catch { return; }

  // persist onto history
  const hist = loadOrders();
  let changed = false;
  for (const o of hist) {
    const i = inv[o.ORDNAME];
    if (i) { o.IVNUM = i.IVNUM; o.IVDATE = i.IVDATE; changed = true; }
  }
  if (changed) saveOrders(hist);

  // update DOM (works for both card and table-row views)
  for (const card of document.querySelectorAll('.ord-item')) {
    const i = inv[card.dataset.ord];
    const ivnumEl = card.querySelector('.oc-ivnum');
    const ivdateEl = card.querySelector('.oc-ivdate');
    if (i && i.IVNUM) {
      if (ivnumEl) ivnumEl.textContent = i.IVNUM;
      if (ivdateEl) ivdateEl.textContent = fmtDate(i.IVDATE);
      addInvoiceButton(card, card.dataset.ord);
    } else {
      if (ivnumEl) ivnumEl.textContent = '—';
      if (ivdateEl) ivdateEl.textContent = '—';
    }
  }
}

function exportOrderCsv() {
  if (!state.order.length) { alert('ההזמנה ריקה'); return; }
  const esc = (v) => { v = String(v ?? ''); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
  const rows = [];
  const ref = getOrderRef();
  if (ref) { rows.push(['מספר הזמנה מרכז שרות', ref]); rows.push([]); }
  rows.push(['מק"ט', 'תיאור עברי', 'תיאור אנגלי', 'מכלול אב', 'כמות']);
  for (const o of state.order) rows.push([o.partNumber, o.nameHe, o.nameEn, o.worldHe, o.qty]);
  const csv = '﻿' + rows.map((r) => r.map(esc).join(',')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'הזמנת חלפים.csv';
  a.click();
  URL.revokeObjectURL(a.href);
}

function printOrder() {
  if (!state.order.length) { alert('ההזמנה ריקה'); return; }
  const rows = state.order.map((o, i) =>
    `<tr><td>${i + 1}</td><td>${o.partNumber}</td><td>${escapeHtml(o.nameHe)}</td><td>${escapeHtml(o.worldHe)}</td><td style="text-align:center">${o.qty}</td></tr>`
  ).join('');
  const w = window.open('', '_blank');
  w.document.write(`<!doctype html><html dir="rtl" lang="he"><head><meta charset="utf-8"><title>הזמנת חלפים</title>
  <style>body{font-family:Arial,sans-serif;padding:24px;color:#111}h1{font-size:20px}table{width:100%;border-collapse:collapse;margin-top:12px}th,td{border:1px solid #999;padding:6px 8px;font-size:13px;text-align:right}th{background:#eee}</style>
  </head><body><h1>הזמנת חלפים — ${state.catalog.vehicle.model}</h1>
  ${getOrderRef() ? `<div style="margin:6px 0 4px;font-size:14px"><b>מספר הזמנה מרכז שרות:</b> ${escapeHtml(getOrderRef())}</div>` : ''}
  <table><thead><tr><th>#</th><th>מק"ט</th><th>תיאור</th><th>מכלול אב</th><th>כמות</th></tr></thead><tbody>${rows}</tbody></table>
  <scr` + `ipt>window.onload=()=>window.print()</scr` + `ipt></body></html>`);
  w.document.close();
}

// ============ Doron AI ============
function initDoron() {
  const fab = $('#doron-fab');
  const panel = $('#doron-panel');
  const messages = $('#doron-messages');
  const form = $('#doron-form');
  const text = $('#doron-text');
  const send = $('#doron-send');
  // Conversation history persists across page reloads (localStorage).
  const HISTORY_KEY = 'pc_doron_chat';
  const HISTORY_CAP = 40; // last 40 messages = ~20 turns
  const history = (() => { try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]'); } catch { return []; } })();
  let enabled = true;

  function addMsg(role, content) {
    const m = el('div', `msg msg-${role === 'user' ? 'user' : 'bot'}`, escapeHtml(content));
    messages.appendChild(m);
    messages.scrollTop = messages.scrollHeight;
    return m;
  }
  function saveHistory() {
    while (history.length > HISTORY_CAP) history.shift();
    try { localStorage.setItem(HISTORY_KEY, JSON.stringify(history)); } catch {}
  }
  function showWelcome() {
    addMsg('bot', 'שלום, אני דורון 👋 העוזר האישי שלך לקטלוג החלפים. אפשר לשאול אותי על חלק, מק״ט או מכלול — למשל: "איפה נמצא שרוול הצילינדר?"');
  }
  function clearConversation() {
    if (history.length && !confirm('להתחיל שיחה חדשה? ההיסטוריה הקודמת תימחק.')) return;
    history.length = 0;
    try { localStorage.removeItem(HISTORY_KEY); } catch {}
    messages.innerHTML = '';
    showWelcome();
    text.focus();
  }

  fab.onclick = async () => {
    panel.hidden = false; fab.style.display = 'none';
    if (!messages.childElementCount) {
      if (history.length) {
        // Replay prior conversation visually
        for (const m of history) addMsg(m.role === 'user' ? 'user' : 'bot', m.content);
      } else {
        showWelcome();
      }
      try {
        const s = await (await fetch('/api/doron/status')).json();
        enabled = s.enabled;
        $('#doron-status').textContent = enabled ? `עוזר אישי · ${s.model}` : 'לא פעיל — חסר מפתח API';
        if (!enabled && !history.length) addMsg('bot', 'שים לב: דורון עדיין לא הופעל. יש להגדיר ANTHROPIC_API_KEY בקובץ .env בשרת ולהפעיל אותו מחדש.');
      } catch {}
    }
    text.focus();
  };
  $('#doron-close').onclick = () => { panel.hidden = true; fab.style.display = ''; };
  $('#doron-clear').onclick = clearConversation;

  form.onsubmit = async (e) => {
    e.preventDefault();
    const q = text.value.trim();
    if (!q) return;
    addMsg('user', q);
    history.push({ role: 'user', content: q });
    saveHistory();
    text.value = '';
    send.disabled = true;

    const typing = addMsg('bot', '…דורון מקליד');
    typing.classList.add('msg-typing');

    try {
      const res = await fetch('/api/doron/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: history }),
      });
      const data = await res.json();
      typing.remove();
      if (!res.ok) {
        addMsg('bot', data.error || 'אירעה שגיאה.');
      } else {
        addMsg('bot', data.reply);
        history.push({ role: 'assistant', content: data.reply });
        saveHistory();
      }
    } catch {
      typing.remove();
      addMsg('bot', 'אין חיבור לשרת. נסה שוב.');
    } finally {
      send.disabled = false;
      text.focus();
    }
  };
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

// ============ World icons (modern line-style, per world) ============
function svgIcon(inner) {
  return `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
}
const WORLD_ICONS = {
  engine: '<rect x="5" y="9" width="9" height="8" rx="1.2"/><path d="M8.5 9V6.2h4V9"/><path d="M14 11h4.2V15"/><path d="M5 12.5H2.5"/><path d="M18.2 11.3 21 8.6"/>',
  'oil-supply': '<rect x="4" y="4" width="8" height="16" rx="1.2"/><path d="M4.5 9.5h7"/><path d="M12 7h2.6a2 2 0 0 1 2 2v7.2a1.6 1.6 0 0 0 3.2 0V11l-2.2-2.2"/><path d="M3.5 20.5h9"/>',
  urea: '<path d="M12 3.2c3.6 4.6 5.5 7.4 5.5 10.3a5.5 5.5 0 0 1-11 0c0-2.9 1.9-5.7 5.5-10.3z"/><path d="M9 14.5c.4 1.8 1.8 2.6 3.2 2.4"/>',
  intake: '<path d="M3 8h10.5A2.8 2.8 0 1 0 10.7 5"/><path d="M3 12h13.2A2.8 2.8 0 1 1 13.4 15"/><path d="M3 16h8.4A2.4 2.4 0 1 1 9 18.4"/>',
  exhaust: '<path d="M3 17h7.5l2.2-2.2H17"/><circle cx="18.4" cy="11.6" r="1.6"/><circle cx="20.4" cy="8.3" r="1.1"/><circle cx="16.2" cy="8.7" r=".9"/>',
  cooling: '<path d="M12 2.5v19"/><path d="M3.8 7.2 20.2 16.8"/><path d="M20.2 7.2 3.8 16.8"/><path d="M9.6 4.6 12 6.1l2.4-1.5M9.6 19.4 12 17.9l2.4 1.5"/>',
  clutch: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.3"/><path d="M12 4v3M12 17v3M4 12h3M17 12h3"/>',
  transmission: '<circle cx="12" cy="4.2" r="1.7"/><path d="M12 5.9V12"/><path d="M7 12v6M17 12v6M7 12h10"/>',
  'propeller-shaft': '<path d="M6 12h12" stroke-width="2.8"/><circle cx="4.5" cy="12" r="2.2"/><circle cx="19.5" cy="12" r="2.2"/>',
  'rear-axle': '<path d="M5 12h14" stroke-width="2.3"/><circle cx="4" cy="12" r="2"/><circle cx="20" cy="12" r="2"/><circle cx="12" cy="12" r="3.2"/>',
  frame: '<path d="M4 7.5h16M4 16.5h16M8 7.5v9M12 7.5v9M16 7.5v9"/>',
  suspension: '<path d="M9 3.5h6M9 20.5h6"/><path d="M10 5.6 14 7.6 10 9.6 14 11.6 10 13.6 14 15.6 10 17.6 14 18.6"/>',
  'front-axle': '<path d="M5 12h14" stroke-width="2.3"/><circle cx="4" cy="12" r="2"/><circle cx="20" cy="12" r="2"/><path d="M11 12V8.5M13 12V8.5M11 8.5h2"/>',
  steering: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="2.2"/><path d="M12 9.8V4.2M10.2 13.2 5.4 17.4M13.8 13.2 18.6 17.4"/>',
  braking: '<circle cx="11" cy="12" r="7"/><circle cx="11" cy="12" r="2.5"/><rect x="15.4" y="9" width="3.4" height="6" rx="1"/><path d="M11 7.2h.01M6.5 14h.01M14.5 15.5h.01"/>',
  electric: '<path d="M13 2 5 13.5h6L9.5 22 19 10h-6.5L13 2z"/>',
  tools: '<path d="M15.5 6.5a3.8 3.8 0 0 1-4.9 4.9L4 18l2 2 6.6-6.6a3.8 3.8 0 0 0 4.9-4.9l-2.4 2.4-2.5-2.5 2.4-2.4z"/>',
  'cab-mounting': '<path d="M3.5 16.5V8.5l4-2.5h5.5v10.5"/><path d="M4 9.5h8.5"/><circle cx="7.5" cy="18" r="1.6"/><path d="M16 16.5V11h3l2 3v2.5"/><circle cx="18.5" cy="18" r="1.6"/>',
  body: '<path d="M3 16.5v-5l3-4h7.5l3 3.2H21v5.8"/><path d="M3 12.5h13.5"/><circle cx="7.5" cy="17.5" r="1.7"/><circle cx="17" cy="17.5" r="1.7"/>',
  'air-conditioner': '<circle cx="12" cy="12" r="2"/><path d="M12 10c-.5-3 .8-5-.4-7.2-2.5.8-2.6 4.2-.1 6.8M14 12c3 .5 5-.8 7.2.4-.8 2.5-4.2 2.6-6.8.1M12 14c.5 3-.8 5 .4 7.2 2.5-.8 2.6-4.2.1-6.8M10 12c-3-.5-5 .8-7.2-.4.8-2.5 4.2-2.6 6.8-.1"/>',
};
function worldIcon(id) {
  return svgIcon(WORLD_ICONS[id] || WORLD_ICONS.engine);
}

function gearIcon() {
  return '<svg viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M19.43 12.98c.04-.32.07-.64.07-.98s-.03-.66-.07-.98l2.11-1.65a.5.5 0 0 0 .12-.64l-2-3.46a.5.5 0 0 0-.61-.22l-2.49 1a7.03 7.03 0 0 0-1.69-.98l-.38-2.65A.49.49 0 0 0 14 1h-4a.49.49 0 0 0-.49.42l-.38 2.65c-.61.25-1.17.59-1.69.98l-2.49-1a.5.5 0 0 0-.61.22l-2 3.46a.5.5 0 0 0 .12.64l2.11 1.65c-.04.32-.07.65-.07.98s.03.66.07.98l-2.11 1.65a.5.5 0 0 0-.12.64l2 3.46c.14.24.42.34.68.22l2.49-1c.52.39 1.08.73 1.69.98l.38 2.65c.04.24.25.42.49.42h4c.24 0 .45-.18.49-.42l.38-2.65c.61-.25 1.17-.59 1.69-.98l2.49 1c.26.12.54.02.68-.22l2-3.46a.5.5 0 0 0-.12-.64l-2.11-1.65zM12 15.5A3.5 3.5 0 1 1 12 8.5a3.5 3.5 0 0 1 0 7z"/></svg>';
}

initZoomControls();
boot();
