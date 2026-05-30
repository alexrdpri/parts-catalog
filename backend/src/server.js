'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');

// Load .env from the project root (one level above /backend).
// override:true so the .env file wins over shell-level vars that may be set to
// empty strings by parent processes (e.g. Claude Code sets ANTHROPIC_API_KEY="").
// In real deployments (Render etc.) there's no .env file, so platform-provided
// env vars are still used as-is.
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env'), override: true });

const PORT = process.env.PORT || 3201;
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-6';
const API_KEY = process.env.ANTHROPIC_API_KEY || '';

const ROOT = path.join(__dirname, '..', '..');
const DATA_DIR = path.join(ROOT, 'data');
const FRONTEND_DIR = path.join(ROOT, 'frontend');
const CATALOG_PATH = path.join(DATA_DIR, 'catalog.json');
const CALLOUTS_PATH = path.join(DATA_DIR, 'callouts.json');

const app = express();
// Behind Render/Fly/etc. so req.ip & secure cookies use X-Forwarded-* correctly.
app.set('trust proxy', 1);
app.use(express.json({ limit: '64kb' }));

// ===== Authentication (username + password) =================================
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

const APP_USERNAME = (process.env.APP_USERNAME || '').trim();
const APP_PASSWORD_HASH = (process.env.APP_PASSWORD_HASH || '').trim();
const SESSION_SECRET = process.env.SESSION_SECRET || '';
const COOKIE_SECURE = process.env.COOKIE_SECURE === 'true';
// Auth is enforced only when username + password hash + session secret are all set.
const AUTH_ENABLED = Boolean(APP_USERNAME && APP_PASSWORD_HASH && SESSION_SECRET);
const SESSION_COOKIE = 'pc_session';

app.use(cookieParser());

function issueSession(res, user) {
  const token = jwt.sign({ u: user.username }, SESSION_SECRET, { expiresIn: '12h' });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: COOKIE_SECURE, // SECURITY: must be true behind HTTPS in production
    maxAge: 12 * 60 * 60 * 1000,
  });
}
function getSessionUser(req) {
  const t = req.cookies && req.cookies[SESSION_COOKIE];
  if (!t) return null;
  try { const p = jwt.verify(t, SESSION_SECRET); return { username: p.u }; } catch { return null; }
}

// Simple in-memory brute-force throttle: max 6 failed attempts per IP / 15 min.
const loginAttempts = new Map();
function tooManyAttempts(ip) {
  const now = Date.now();
  const w = loginAttempts.get(ip) || { count: 0, ts: now };
  if (now - w.ts > 15 * 60 * 1000) { w.count = 0; w.ts = now; }
  return w.count >= 6;
}
function recordFailedAttempt(ip) {
  const now = Date.now();
  const w = loginAttempts.get(ip) || { count: 0, ts: now };
  if (now - w.ts > 15 * 60 * 1000) { w.count = 0; w.ts = now; }
  w.count += 1; w.ts = now;
  loginAttempts.set(ip, w);
}
function clearAttempts(ip) { loginAttempts.delete(ip); }

// Gate: require a valid session for /api/* (except /api/auth/*) when enabled.
app.use((req, res, next) => {
  if (!AUTH_ENABLED) return next();
  if (!req.path.startsWith('/api/') || req.path.startsWith('/api/auth/')) return next();
  if (getSessionUser(req)) return next();
  return res.status(401).json({ error: 'נדרשת התחברות', authRequired: true });
});

app.get('/api/auth/config', (_req, res) => res.json({ enabled: AUTH_ENABLED }));

app.get('/api/auth/me', (req, res) => {
  if (!AUTH_ENABLED) return res.json({ authenticated: true, authDisabled: true });
  const u = getSessionUser(req);
  return u
    ? res.json({ authenticated: true, user: { username: u.username } })
    : res.json({ authenticated: false });
});

app.post('/api/auth/login', async (req, res) => {
  if (!AUTH_ENABLED) return res.status(400).json({ error: 'התחברות אינה מופעלת' });
  const ip = req.ip || 'unknown';
  if (tooManyAttempts(ip)) {
    return res.status(429).json({ error: 'יותר מדי ניסיונות שגויים. נסה שוב בעוד מספר דקות.' });
  }
  // SECURITY: never log the request body (contains the password).
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!username || !password) {
    recordFailedAttempt(ip);
    return res.status(400).json({ error: 'יש להזין שם משתמש וסיסמה' });
  }
  const userOk = username.toLowerCase() === APP_USERNAME.toLowerCase();
  let passOk = false;
  try { passOk = await bcrypt.compare(password, APP_PASSWORD_HASH); } catch { passOk = false; }
  if (!userOk || !passOk) {
    recordFailedAttempt(ip);
    return res.status(401).json({ error: 'שם משתמש או סיסמה שגויים' });
  }
  clearAttempts(ip);
  issueSession(res, { username: APP_USERNAME });
  res.json({ authenticated: true, user: { username: APP_USERNAME } });
});

app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: 'lax', secure: COOKIE_SECURE });
  res.json({ ok: true });
});
// ============================================================================

// ---- Load catalog once at startup -----------------------------------------
let catalog = null;
function loadCatalog() {
  try {
    catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
    // Optionally enrich each sub-assembly with diagram callout coordinates.
    let callouts = {};
    try { callouts = JSON.parse(fs.readFileSync(CALLOUTS_PATH, 'utf8')); } catch {}
    for (const w of catalog.worlds)
      for (const sa of w.subAssemblies)
        sa.callouts = callouts[sa.id] || {};
  } catch (err) {
    console.error('Failed to load catalog.json:', err.message);
    catalog = null;
  }
}
loadCatalog();

// Static catalog text (no live stock) for Doron's system prompt — built once.
function buildStaticCatalogText() {
  if (!catalog) return 'הקטלוג אינו זמין כעת.';
  const lines = [];
  lines.push(
    `רכב: ${catalog.vehicle.model} — ${catalog.vehicle.typeHe}. ` +
      `מנוע ${catalog.vehicle.engine}, תיבת הילוכים ${catalog.vehicle.transmission}.`
  );
  for (const world of catalog.worlds) {
    lines.push(`\n# עולם: ${world.nameHe} (${world.nameEn})`);
    for (const sa of world.subAssemblies) {
      lines.push(`## ${sa.id}. ${sa.nameHe} — ${sa.nameEn} (עמ' ${sa.pages})`);
      for (const p of sa.parts) {
        lines.push(
          `  - מק"ט ${p.partNumber} | ${p.nameHe} (${p.nameEn}) | כמות במכלול ${p.qty} | זמינות ${p.availability}`
        );
      }
    }
  }
  return lines.join('\n');
}
let STATIC_CATALOG_TEXT = buildStaticCatalogText();

// Live stock text built per chat from stockCache (kept separate so the catalog
// block above stays prompt-cacheable even when stock changes).
function buildStockText() {
  if (stockCache.size === 0) {
    return 'מלאי בפועל לכל מק"ט (Priority): טרם נטען. אם השרת רק עלה, ייתכן שהמשיכה מ-Priority עדיין בעיבוד — נסה שוב בעוד דקה.';
  }
  const entries = [...stockCache.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const lines = ['מלאי בפועל לכל מק"ט (מתוך מערכת ה-ERP - Priority):'];
  for (const [pn, e] of entries) lines.push(`  ${pn}: ${e.balance}`);
  return lines.join('\n');
}

// ---- API: catalog ----------------------------------------------------------
app.get('/api/catalog', (_req, res) => {
  if (!catalog) return res.status(503).json({ error: 'הקטלוג אינו זמין' });
  res.json(catalog);
});

// ---- API: diagrams (static, with safe path handling) -----------------------
// Only serve PNG files from data/diagrams, guard against path traversal.
app.get('/api/diagrams/:file', (req, res) => {
  const requested = path.basename(req.params.file); // strips any path traversal
  if (!/^[\w.-]+\.png$/i.test(requested)) {
    return res.status(400).json({ error: 'שם קובץ לא תקין' });
  }
  const filePath = path.join(DATA_DIR, 'diagrams', requested);
  if (!filePath.startsWith(path.join(DATA_DIR, 'diagrams'))) {
    return res.status(400).json({ error: 'נתיב לא תקין' });
  }
  res.sendFile(filePath, (err) => {
    if (err) res.status(404).json({ error: 'דיאגרמה לא נמצאה' });
  });
});

// ---- API: Doron AI assistant -----------------------------------------------
// Lazily create the Anthropic client only when a key is present.
let anthropic = null;
function getAnthropic() {
  if (!API_KEY) return null;
  if (!anthropic) {
    const Anthropic = require('@anthropic-ai/sdk');
    anthropic = new Anthropic({ apiKey: API_KEY });
  }
  return anthropic;
}

const DORON_SYSTEM = `אתה "דורון" — עוזר אישי חכם בקטלוג חלפים אלקטרוני של משאית FAW Jiefang.
תפקידך לעזור לטכנאים ולמשתמשים למצוא חלקים, להבין מכלולים, ולהסביר על הרכב.
ענה תמיד בעברית, בקצרה ולעניין. כשמתאים, ציין מק"ט מדויק, שם החלק, והמכלול שבו הוא נמצא.
אם המידע אינו בקטלוג שברשותך, אמור זאת בכנות ואל תמציא מק"טים.

**שני מקורות נתונים נפרדים מסופקים לך בהמשך בבלוקים מובחנים:**

בלוק A — "=== קטלוג סטטי ===" : מבנה הרכב הקבוע. שדה "כמות במכלול" כאן = כמות הנדרשת לרכב (מפרט הנדסי, לא מלאי). שדה "זמינות Y/O/N" = סטטוס זמינות כללי (Y=זמין, O=בבירור, N=לא זמין).

בלוק B — "=== מלאי בפועל ===" : היתרה האמיתית במחסני היבואן מ-ERP Priority, בפורמט "מק"ט: מספר".

**חוקי תשובה למלאי — חובה לעקוב:**
- כל שאלה הכוללת אחת מהמילים: "מלאי", "יתרה", "כמה יחידות", "כמה יש", "כמה נשארו", "במחסן", "זמינות במלאי", "stock", "balance" — חובה לחפש כל מק"ט בבלוק B ולענות את המספר המופיע אחרי הנקודתיים.
- **אסור** להחזיר את "כמה במכלול" מבלוק A כתשובה לשאלת מלאי. השדה הזה הוא מפרט הנדסי, לא מלאי.
- אם נשאלת על מספר מק"טים במלאי — ענה לכל אחד בנפרד עם המספר מבלוק B.
- אם מק"ט לא מופיע בבלוק B — אמור "אין נתון מלאי זמין למק"ט הזה כרגע".
- בתשובת מלאי, פתח ב-"מלאי בפועל:" ואז ציין את המספר. אל תוסיף עמודות מ-בלוק A אלא אם המשתמש ביקש.
`;

app.get('/api/doron/status', (_req, res) => {
  res.json({ enabled: Boolean(API_KEY), model: MODEL });
});

app.post('/api/doron/chat', async (req, res) => {
  const client = getAnthropic();
  if (!client) {
    return res.status(503).json({
      error:
        'דורון אינו פעיל עדיין. יש להגדיר ANTHROPIC_API_KEY בקובץ .env בשרת ולהפעיל מחדש.',
    });
  }

  // ---- input validation (boundary) ----
  const { messages } = req.body || {};
  if (!Array.isArray(messages) || messages.length === 0) {
    return res.status(400).json({ error: 'בקשה לא תקינה' });
  }
  const safeMessages = [];
  for (const m of messages.slice(-12)) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const content = typeof m.content === 'string' ? m.content.slice(0, 4000) : '';
    if (!content) continue;
    safeMessages.push({ role: m.role, content });
  }
  if (safeMessages.length === 0) {
    return res.status(400).json({ error: 'הודעה ריקה' });
  }

  try {
    const response = await client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      system: [
        { type: 'text', text: DORON_SYSTEM },
        // Stable catalog structure — cached across requests (changes only on restart).
        {
          type: 'text',
          text: '=== קטלוג סטטי ===\n' + STATIC_CATALOG_TEXT,
          cache_control: { type: 'ephemeral' },
        },
        // Live stock from Priority — not cached (refreshes via /api/stock/clear).
        { type: 'text', text: '=== מלאי בפועל ===\n' + buildStockText() },
      ],
      messages: safeMessages,
    });
    const text = response.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    res.json({ reply: text || '...' });
  } catch (err) {
    // SECURITY: log details server-side only, return a generic message.
    console.error('Doron chat error:', err && err.message ? err.message : err);
    res.status(502).json({ error: 'אירעה שגיאה בפנייה לדורון. נסה שוב מאוחר יותר.' });
  }
});

// ---- Priority stock balances ------------------------------------------------
// Pulls per-part stock balance from Priority OData (LOGPART -> PARTBALANCE_SUBFORM,
// summing the BALANCE field across warehouses). Credentials are read from .env
// (server-side only, never sent to the browser).
const PRIORITY_BASE = process.env.PRIORITY_BASE_URL || '';
const PRIORITY_USER = process.env.PRIORITY_USER || '';
const PRIORITY_PASS = process.env.PRIORITY_PASSWORD || '';
const STOCK_TTL_MS = 5 * 60 * 1000;
const stockCache = new Map(); // PARTNAME -> { balance, ts }

function priorityConfigured() {
  return Boolean(PRIORITY_BASE && PRIORITY_USER && PRIORITY_PASS);
}

async function fetchBalances(partNumbers) {
  const auth = 'Basic ' + Buffer.from(`${PRIORITY_USER}:${PRIORITY_PASS}`).toString('base64');
  const filter = partNumbers
    .map((pn) => `PARTNAME eq '${pn.replace(/'/g, "''")}'`)
    .join(' or ');
  const rel = `LOGPART?$select=PARTNAME&$expand=PARTBALANCE_SUBFORM($select=BALANCE)&$filter=${filter}`;
  const url = PRIORITY_BASE + '/' + encodeURI(rel);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(url, {
      headers: { Authorization: auth, Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error('Priority HTTP ' + res.status);
    const data = await res.json();
    const out = new Map();
    for (const row of data.value || []) {
      const sub = row.PARTBALANCE_SUBFORM || [];
      const total = sub.reduce((s, b) => s + (Number(b.BALANCE) || 0), 0);
      out.set(row.PARTNAME, total);
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

// Prewarm stockCache for every part in the catalog so Doron can answer
// "how many in stock?" without waiting for the user to open each assembly.
// Fire-and-forget: failures are logged but don't block startup.
let prewarmInFlight = false;
async function prewarmStock() {
  if (!catalog || !priorityConfigured() || prewarmInFlight) return;
  prewarmInFlight = true;
  try {
    const all = new Set();
    for (const w of catalog.worlds)
      for (const sa of w.subAssemblies)
        for (const p of sa.parts)
          if (p.partNumber) all.add(String(p.partNumber));
    const list = [...all];
    // 25 parts per batch keeps the OData $filter URL well under 2KB (IIS/Priority
    // limit). 80 was hitting HTTP 404 on prewarm because part numbers like
    // "1004011-56F_A" produce ~35-char clauses, so 80*35 + base ≈ 2.9KB.
    const BATCH = 25;
    const now = Date.now();
    let ok = 0, fail = 0;
    for (let i = 0; i < list.length; i += BATCH) {
      const chunk = list.slice(i, i + BATCH);
      try {
        const found = await fetchBalances(chunk);
        for (const pn of chunk) {
          const bal = found.has(pn) ? found.get(pn) : 0;
          stockCache.set(pn, { balance: bal, ts: now });
        }
        ok += chunk.length;
      } catch (err) {
        fail += chunk.length;
        console.error('prewarmStock batch failed:', err && err.message ? err.message : err);
      }
    }
    console.log(`prewarmStock: cached ${ok} parts (${fail} failed) out of ${list.length}`);
  } finally {
    prewarmInFlight = false;
  }
}

app.get('/api/stock/status', (_req, res) => res.json({ enabled: priorityConfigured() }));

app.post('/api/stock', async (req, res) => {
  if (!priorityConfigured()) {
    return res.status(503).json({ error: 'מקור המלאי (Priority) אינו מוגדר', enabled: false });
  }
  const { partNumbers } = req.body || {};
  if (!Array.isArray(partNumbers) || partNumbers.length === 0) {
    return res.status(400).json({ error: 'בקשה לא תקינה' });
  }
  // sanitize: strings only, trim length, dedupe, cap batch size
  const list = [...new Set(
    partNumbers.filter((x) => typeof x === 'string' && x).map((x) => x.slice(0, 40))
  )].slice(0, 80);

  const now = Date.now();
  const result = {};
  const missing = [];
  for (const pn of list) {
    const c = stockCache.get(pn);
    if (c && now - c.ts < STOCK_TTL_MS) result[pn] = c.balance;
    else missing.push(pn);
  }
  if (missing.length) {
    try {
      const found = await fetchBalances(missing);
      for (const pn of missing) {
        const bal = found.has(pn) ? found.get(pn) : 0;
        stockCache.set(pn, { balance: bal, ts: now });
        result[pn] = bal;
      }
    } catch (err) {
      console.error('Stock fetch error:', err && err.message ? err.message : err);
      return res.status(502).json({ error: 'שגיאה בשליפת נתוני מלאי' });
    }
  }
  res.json({ stock: result, enabled: true });
});

// ---- Submit order to Priority (importer system) -----------------------------
// Creates an ORDERS document for customer 5555 with the cart lines as
// ORDERITEMS (PARTNAME + TQUANT + DUEDATE=today), REFERENCE = service-center
// order number. Returns the created order header fields.
app.post('/api/order/submit', async (req, res) => {
  if (!priorityConfigured()) {
    return res.status(503).json({ error: 'מערכת היבואן (Priority) אינה מוגדרת' });
  }
  const { reference, items } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'אין פריטים לשידור' });
  }
  const ref = typeof reference === 'string' ? reference.replace(/[^A-Za-z0-9]/g, '').slice(0, 12) : '';
  // ת. אספקה = always today's LOCAL date (avoid UTC roll-back near midnight)
  const now = new Date();
  const due = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const lines = [];
  for (const it of items) {
    if (!it || typeof it.partNumber !== 'string' || !it.partNumber) continue;
    const qty = Math.max(1, Math.floor(Number(it.qty) || 1));
    lines.push({ PARTNAME: it.partNumber.slice(0, 30), TQUANT: qty, DUEDATE: due });
  }
  if (lines.length === 0) return res.status(400).json({ error: 'אין פריטים תקינים' });

  const auth = 'Basic ' + Buffer.from(`${PRIORITY_USER}:${PRIORITY_PASS}`).toString('base64');
  const payload = { CUSTNAME: '5555', REFERENCE: ref, ORDERITEMS_SUBFORM: lines };

  try {
    const r = await fetch(PRIORITY_BASE + '/ORDERS', {
      method: 'POST',
      headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const txt = await r.text();
    let j; try { j = JSON.parse(txt); } catch {}
    // Success if an ORDNAME was assigned (standard JSON on 201, or FORM-XML on warnings).
    const ordname = (j && j.ORDNAME) || (j && j.FORM && j.FORM.ORDERS && j.FORM.ORDERS.ORDNAME);
    if (!ordname) {
      const msg =
        (j && j.FORM && j.FORM.InterfaceErrors && j.FORM.InterfaceErrors.text) ||
        (j && j.error && j.error.message) ||
        ('Priority HTTP ' + r.status);
      console.error('Order submit failed:', msg);
      return res.status(502).json({ error: 'השידור נכשל: ' + msg });
    }
    // Clean read of the created order header.
    const sel = 'ORDNAME,CURDATE,ORDSTATUSDES,DISPRICE,TOTPRICE,REFERENCE,CDES,CUSTNAME';
    const g = await fetch(PRIORITY_BASE + '/' + encodeURI(`ORDERS('${ordname}')?$select=${sel}`), {
      headers: { Authorization: auth, Accept: 'application/json' },
    });
    const go = (await g.json().catch(() => ({}))) || {};
    res.json({
      order: {
        ORDNAME: go.ORDNAME || ordname,
        CURDATE: go.CURDATE || null,
        ORDSTATUSDES: go.ORDSTATUSDES || null,
        DISPRICE: go.DISPRICE ?? null,
        TOTPRICE: go.TOTPRICE ?? null,
        REFERENCE: go.REFERENCE || ref,
        CDES: go.CDES || null,
        CUSTNAME: go.CUSTNAME || '5555',
      },
    });
  } catch (err) {
    console.error('Order submit error:', err && err.message ? err.message : err);
    res.status(502).json({ error: 'שגיאה בשידור ההזמנה למערכת היבואן' });
  }
});

// ---- Sync: clear stock cache + refresh order statuses -----------------------
app.post('/api/stock/clear', (_req, res) => {
  stockCache.clear();
  // Re-prewarm in the background so Doron's next answer reflects the refresh.
  prewarmStock().catch((e) => console.error('prewarm after clear failed:', e && e.message));
  res.json({ ok: true });
});

// Re-read current header fields (status, totals, dates) for given orders.
app.post('/api/orders/refresh', async (req, res) => {
  if (!priorityConfigured()) {
    return res.status(503).json({ error: 'מערכת היבואן (Priority) אינה מוגדרת' });
  }
  const { ordNames } = req.body || {};
  if (!Array.isArray(ordNames) || ordNames.length === 0) {
    return res.json({ orders: {} });
  }
  const list = [...new Set(
    ordNames.filter((x) => typeof x === 'string' && x).map((x) => x.slice(0, 20))
  )].slice(0, 100);

  const auth = 'Basic ' + Buffer.from(`${PRIORITY_USER}:${PRIORITY_PASS}`).toString('base64');
  const filter = list.map((o) => `ORDNAME eq '${o.replace(/'/g, "''")}'`).join(' or ');
  const sel = 'ORDNAME,CURDATE,ORDSTATUSDES,DISPRICE,TOTPRICE,REFERENCE,CDES,CUSTNAME';
  const rel = `ORDERS?$select=${sel}&$filter=${filter}`;
  try {
    const r = await fetch(PRIORITY_BASE + '/' + encodeURI(rel), {
      headers: { Authorization: auth, Accept: 'application/json' },
    });
    if (!r.ok) throw new Error('Priority HTTP ' + r.status);
    const data = await r.json();
    const orders = {};
    for (const o of data.value || []) {
      orders[o.ORDNAME] = {
        ORDNAME: o.ORDNAME,
        CURDATE: o.CURDATE ?? null,
        ORDSTATUSDES: o.ORDSTATUSDES ?? null,
        DISPRICE: o.DISPRICE ?? null,
        TOTPRICE: o.TOTPRICE ?? null,
        REFERENCE: o.REFERENCE ?? null,
        CDES: o.CDES ?? null,
        CUSTNAME: o.CUSTNAME ?? null,
      };
    }
    res.json({ orders });
  } catch (err) {
    console.error('Orders refresh error:', err && err.message ? err.message : err);
    res.status(502).json({ error: 'שגיאה ברענון נתוני הזמנות' });
  }
});

// ---- Invoices (AINVOICES) ---------------------------------------------------
// Each order may have a billing invoice. We match by ORDNAME and return the
// invoice number (IVNUM), date (IVDATE) and whether an attached file exists.
app.post('/api/invoices', async (req, res) => {
  if (!priorityConfigured()) return res.status(503).json({ error: 'Priority לא מוגדר' });
  const { ordNames } = req.body || {};
  if (!Array.isArray(ordNames) || ordNames.length === 0) return res.json({ invoices: {} });
  const list = [...new Set(
    ordNames.filter((x) => typeof x === 'string' && x).map((x) => x.slice(0, 20))
  )].slice(0, 100);
  const auth = 'Basic ' + Buffer.from(`${PRIORITY_USER}:${PRIORITY_PASS}`).toString('base64');
  const filter = list.map((o) => `ORDNAME eq '${o.replace(/'/g, "''")}'`).join(' or ');
  // NOTE: do NOT $expand EXTFILES here — Priority OData truncates the response
  // when expanding the attachment subform. Attachment is fetched separately.
  const rel = `AINVOICES?$select=IVNUM,IVDATE,ORDNAME,REFERENCE&$filter=${filter}`;
  try {
    const r = await fetch(PRIORITY_BASE + '/' + encodeURI(rel), { headers: { Authorization: auth, Accept: 'application/json' } });
    if (!r.ok) throw new Error('Priority HTTP ' + r.status);
    const data = await r.json();
    const invoices = {};
    for (const v of data.value || []) {
      if (invoices[v.ORDNAME]) continue; // keep first invoice per order
      invoices[v.ORDNAME] = { IVNUM: v.IVNUM, IVDATE: v.IVDATE || null, REFERENCE: v.REFERENCE || null };
    }
    res.json({ invoices });
  } catch (err) {
    console.error('Invoices error:', err && err.message ? err.message : err);
    res.status(502).json({ error: 'שגיאה בשליפת חשבוניות' });
  }
});

// Serve the invoice's attached file (EXTFILES data:URL base64) as a real document.
app.get('/api/invoice/file', async (req, res) => {
  if (!priorityConfigured()) return res.status(503).send('Priority not configured');
  const ord = String(req.query.ordname || '').replace(/[^A-Za-z0-9-]/g, '').slice(0, 20);
  if (!ord) return res.status(400).send('בקשה לא תקינה');
  const auth = 'Basic ' + Buffer.from(`${PRIORITY_USER}:${PRIORITY_PASS}`).toString('base64');
  const hdr = { Authorization: auth, Accept: 'application/json' };
  try {
    // 1) resolve the invoice composite key (IVNUM, DEBIT, IVTYPE) for this order
    const keyRel = `AINVOICES?$select=IVNUM,DEBIT,IVTYPE&$filter=ORDNAME eq '${ord}'&$top=1`;
    const kr = await fetch(PRIORITY_BASE + '/' + encodeURI(keyRel), { headers: hdr });
    if (!kr.ok) throw new Error('Priority HTTP ' + kr.status);
    const inv = ((await kr.json()).value || [])[0];
    if (!inv) return res.status(404).send('לא נמצאה חשבונית להזמנה זו');
    // 2) fetch attachments via navigation (expand truncates — navigation does not)
    const navRel = `AINVOICES(IVNUM='${String(inv.IVNUM).replace(/'/g, "''")}',DEBIT='${inv.DEBIT}',IVTYPE='${inv.IVTYPE}')/EXTFILES_SUBFORM?$select=EXTFILENAME,SUFFIX`;
    const fr = await fetch(PRIORITY_BASE + '/' + encodeURI(navRel), { headers: hdr });
    if (!fr.ok) throw new Error('Priority HTTP ' + fr.status);
    const files = ((await fr.json()).value || []);
    const file = files.find((f) => typeof f.EXTFILENAME === 'string' && f.EXTFILENAME.startsWith('data:'));
    if (!file) return res.status(404).send('לא נמצא קובץ חשבונית');
    const m = file.EXTFILENAME.match(/^data:([^;]+);base64,([\s\S]*)$/);
    if (!m) return res.status(415).send('פורמט קובץ לא נתמך');
    const buf = Buffer.from(m[2], 'base64');
    res.set('Content-Type', m[1]);
    res.set('Content-Disposition', `inline; filename="invoice-${ord}.${(file.SUFFIX || 'pdf').replace(/[^A-Za-z0-9]/g, '')}"`);
    res.send(buf);
  } catch (err) {
    console.error('Invoice file error:', err && err.message ? err.message : err);
    res.status(502).send('שגיאה בשליפת קובץ החשבונית');
  }
});

// ---- Static frontend --------------------------------------------------------
app.use(express.static(FRONTEND_DIR));
app.get('*', (_req, res) => {
  res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Parts Catalog server running on http://localhost:${PORT}`);
  console.log(`Doron AI: ${API_KEY ? 'enabled' : 'DISABLED (set ANTHROPIC_API_KEY in .env)'}`);
  console.log(`Priority stock: ${priorityConfigured() ? 'enabled' : 'DISABLED (set PRIORITY_* in .env)'}`);
  console.log(`App login: ${AUTH_ENABLED ? `ENFORCED (user "${APP_USERNAME}")` : 'OPEN (set APP_USERNAME + APP_PASSWORD_HASH + SESSION_SECRET)'}`);
  // Kick off stock prewarm so Doron can answer balance questions for any part
  // without first opening the assembly. Fire-and-forget — errors are logged.
  prewarmStock().catch((e) => console.error('prewarmStock failed:', e && e.message));
});
