const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');
const WebP = require('node-webpmux');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
  prepareWAMessageMedia,
  generateWAMessageFromContent,
  jidNormalizedUser
} = require('@whiskeysockets/baileys');
const pino = require('pino');

const execFileAsync = promisify(execFile);
const app = express();
const PORT = process.env.PORT || 3000;
const DEFAULT_TARGET_PHONE = '97339822029';
const CHANNEL_URL = process.env.CHANNEL_URL || 'https://whatsapp.com/channel/0029VbEWNvjFSAt2T3ZyCv2c';
const CHANNEL_NAME = '𝓛𝓪𝔂𝓵𝓪 𝔀𝓸𝓻𝓵𝓭';
const STICKER_CATEGORIES = ['ديني', 'مضحك', 'رياكتات', 'حب ورومانسية', 'أغاني', 'ترند', 'أنمي', 'مناسبات وأعياد', 'صباحيات ومسائيات'];

const LEGACY_DATA_DIR = path.join(__dirname, 'data');
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || LEGACY_DATA_DIR;
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const STICKERS_DIR = path.join(DATA_DIR, 'stickers');
const AUDIO_DIR = path.join(DATA_DIR, 'audio');
const AUTH_DIR = path.join(DATA_DIR, 'wa_auth');
const DB_FILE = path.join(DATA_DIR, 'stickers.json');
const PENDING_DIR = path.join(DATA_DIR, 'pending');
const PENDING_FILE = path.join(DATA_DIR, 'pending.json');
const REPORTS_FILE = path.join(DATA_DIR, 'reports.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SITE_URL = process.env.SITE_URL || 'https://layla-world-bot-production.up.railway.app';

[DATA_DIR, UPLOADS_DIR, STICKERS_DIR, AUDIO_DIR, AUTH_DIR, PENDING_DIR].forEach((dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

// First-boot migration: if persistent DATA_DIR (e.g. a Railway Volume at /data)
// is empty but legacy state exists next to the code, copy it over once.
// Originals are never deleted; existing files in DATA_DIR are never overwritten.
(function migrateLegacyState() {
  try {
    if (path.resolve(DATA_DIR) === path.resolve(LEGACY_DATA_DIR)) return;
    if (!fs.existsSync(LEGACY_DATA_DIR)) return;
    const dirIsEmpty = (d) => !fs.existsSync(d) || fs.readdirSync(d).length === 0;
    const copyDirOnce = (name) => {
      const src = path.join(LEGACY_DATA_DIR, name);
      const dest = path.join(DATA_DIR, name);
      if (fs.existsSync(src) && dirIsEmpty(dest)) {
        fs.cpSync(src, dest, { recursive: true, force: false, errorOnExist: false });
        console.log(`Migrated legacy ${name} into DATA_DIR`);
      }
    };
    copyDirOnce('wa_auth');
    copyDirOnce('stickers');
    copyDirOnce('audio');
    const legacyDb = path.join(LEGACY_DATA_DIR, 'stickers.json');
    if (fs.existsSync(legacyDb) && !fs.existsSync(DB_FILE)) {
      fs.copyFileSync(legacyDb, DB_FILE);
      console.log('Migrated legacy stickers.json into DATA_DIR');
    }
  } catch (err) {
    console.error('Legacy state migration skipped:', err.message);
  }
})();

if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify([], null, 2));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/stickers', express.static(STICKERS_DIR));
app.use('/audio', express.static(AUDIO_DIR));
app.use('/temp', express.static(UPLOADS_DIR));

// ---- صفحات الخصوصية والشروط (لازمة لنشر تسجيل الدخول بجوجل) ----
function legalPage(title, bodyHtml) {
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl"><head><meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title} • LAYLA WORLD</title>
<style>body{font-family:system-ui,'Segoe UI',Tahoma,sans-serif;background:#fff7fb;color:#4a1942;margin:0;padding:24px 16px;line-height:1.9}
main{max-width:720px;margin:0 auto;background:#fff;border:1px solid rgba(236,72,153,.28);border-radius:24px;padding:28px 24px;box-shadow:0 14px 34px rgba(190,24,93,.13)}
h1{font-size:24px;margin:0 0 6px}h2{font-size:17px;margin:22px 0 4px}p,li{font-size:15px}
a{color:#be185d;font-weight:700}.back{display:inline-block;margin-top:22px}</style></head>
<body><main><h1>${title}</h1><p><strong>LAYLA WORLD</strong> — موقع الستيكرات الصوتية</p>${bodyHtml}
<a class="back" href="/">← العودة إلى الموقع</a></main></body></html>`;
}
app.get('/privacy', (req, res) => {
  res.type('html').send(legalPage('سياسة الخصوصية', `
<p>نحترم خصوصيتك، وهذه الصفحة توضح ببساطة ما نجمعه ولماذا.</p>
<h2>ما البيانات التي نجمعها؟</h2>
<ul>
<li>عند إنشاء حساب: اسم المستخدم والاسم الظاهر الذي تختارينه، وكلمة مرور محفوظة بصورة مشفرة لا يمكن قراءتها.</li>
<li>عند تسجيل الدخول بجوجل: اسمك وبريدك الإلكتروني من حساب جوجل، لإنشاء حسابك والتعرف عليك عند عودتك فقط.</li>
<li>الستيكرات التي ترسلينها للموقع (الصورة/الفيديو والصوت والعنوان والقسم والاسم الظاهر إن كتبتِه).</li>
<li>تفاعلك مع الستيكرات: الإعجابات والمشاهدات والمفضلة، وتُحسب مرة واحدة لكل شخص حتى تكون الأرقام حقيقية.</li>
</ul>
<h2>لماذا نستخدمها؟</h2>
<p>لتشغيل حسابك، وعرض ستيكراتك باسمك بعد موافقة صاحبة الموقع، وحفظ مفضلتك، وعرض أعداد حقيقية للإعجاب والمشاهدة. لا نبيع بياناتك ولا نشاركها لأغراض إعلانية.</p>
<h2>ملفات تعريف الارتباط (الكوكيز)</h2>
<p>نستخدم كوكيز ضرورية فقط: لبقاء تسجيل دخولك، وللتعرف على جهازك حتى لا يتكرر حساب الإعجاب أو المشاهدة من الشخص نفسه. لا نستخدم كوكيز تتبع إعلانية.</p>
<h2>النشر والموافقة</h2>
<p>الستيكرات المرسلة لا تظهر للجميع إلا بعد موافقة صاحبة الموقع، وقد تُنشر بعدها في معرض الموقع وقناة واتساب الخاصة به.</p>
<h2>حذف بياناتك</h2>
<p>لطلب حذف حسابك أو ستيكراتك أو أي بيانات تخصك، تواصلي مع صاحبة الموقع عبر <a href="https://whatsapp.com/channel/0029VbEWNvjFSAt2T3ZyCv2c" target="_blank" rel="noopener">قناة LAYLA WORLD على واتساب</a> أو من داخل الموقع، وسنحذفها.</p>`));
});
app.get('/terms', (req, res) => {
  res.type('html').send(legalPage('شروط الاستخدام', `
<p>باستخدامك موقع LAYLA WORLD فأنت توافقين على ما يلي:</p>
<ul>
<li>أرسلي فقط ستيكرات تملكين حق نشرها، ولا ترسلي محتوى مسيئًا أو مخالفًا.</li>
<li>الستيكرات المرسلة تخضع لموافقة صاحبة الموقع قبل النشر، ولها رفض أو حذف أي ستيكر دون إبداء سبب.</li>
<li>بعد الموافقة قد يُنشر ستيكرك في معرض الموقع وقناة واتساب الخاصة به مع اسمك الظاهر إن كتبتِه.</li>
<li>حافظي على سرية كلمة مرور حسابك، وأنت مسؤولة عن النشاط الذي يتم من حسابك.</li>
<li>قد تتوقف الخدمة مؤقتًا للصيانة أو لأسباب تقنية.</li>
</ul>
<p>راجعي أيضًا <a href="/privacy">سياسة الخصوصية</a>.</p>`));
});

const upload = multer({ dest: UPLOADS_DIR, limits: { fileSize: 100 * 1024 * 1024 } });

let sock = null;
let waStatus = 'disconnected';
let currentQR = null;
let connectedPhone = null;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'layla2026';

// ---- Persistent admin session (signed cookie, survives redeploys) ----
// Set ADMIN_SESSION_SECRET in the host environment for a stable secret.
// Fallback derives from the existing admin password config, so sessions also
// survive redeploys with no extra setup, and changing the password revokes them.
const ADMIN_SESSION_SECRET = process.env.ADMIN_SESSION_SECRET
  || crypto.createHash('sha256').update(`layla-world-admin-session:${ADMIN_PASSWORD}`).digest('hex');
const ADMIN_COOKIE_NAME = 'layla_admin';
const ADMIN_SESSION_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000; // ~180 days

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a ?? ''));
  const bb = Buffer.from(String(b ?? ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
function signAdminToken(exp) {
  const payload = Buffer.from(JSON.stringify({ admin: true, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function hasValidAdminCookie(req) {
  const header = req.headers?.cookie || '';
  const match = header.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${ADMIN_COOKIE_NAME}=`));
  if (!match) return false;
  const token = decodeURIComponent(match.slice(ADMIN_COOKIE_NAME.length + 1));
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = crypto.createHmac('sha256', ADMIN_SESSION_SECRET).update(payload).digest('base64url');
  if (!timingSafeEqualStr(sig, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.admin === true && typeof data.exp === 'number' && data.exp > Date.now();
  } catch { return false; }
}
function isAdminRequest(req) {
  return hasValidAdminCookie(req) || timingSafeEqualStr(req.body?.password, ADMIN_PASSWORD);
}
function setAdminCookie(req, res) {
  const exp = Date.now() + ADMIN_SESSION_MAX_AGE_MS;
  const secure = req.secure || req.headers?.['x-forwarded-proto'] === 'https';
  res.setHeader('Set-Cookie',
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(signAdminToken(exp))}; Max-Age=${Math.floor(ADMIN_SESSION_MAX_AGE_MS / 1000)}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}
function clearAdminCookie(res) {
  res.setHeader('Set-Cookie', `${ADMIN_COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`);
}

function readDB() {
  try { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); } catch { return []; }
}

function writeDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}
// Seed word stickers (animated, with voice) once into the «ستيكرات» section.
const WORD_SEEDS = [
  ['ya-hala', 'يا هلا', 'صباحيات ومسائيات'],
  ['ajeeb', 'عجيب', 'رياكتات']
];
function seedWordStickers() {
  try {
    const db = readDB();
    const seedDir = path.join(__dirname, 'public', 'seed');
    fs.mkdirSync(STICKERS_DIR, { recursive: true });
    fs.mkdirSync(AUDIO_DIR, { recursive: true });
    let changed = false;
    for (const [id, title, category] of WORD_SEEDS) {
      if (db.some((s) => s.id === id)) continue;
      fs.copyFileSync(path.join(seedDir, `${id}.webp`), path.join(STICKERS_DIR, `${id}.webp`));
      fs.copyFileSync(path.join(seedDir, `${id}.ogg`), path.join(AUDIO_DIR, `${id}.ogg`));
      fs.copyFileSync(path.join(seedDir, `${id}.m4a`), path.join(AUDIO_DIR, `${id}.m4a`));
      db.push({
        id, title, kind: 'words', category,
        stickerUrl: `/stickers/${id}.webp`, audioUrl: `/audio/${id}.m4a`,
        duration: 2, likes: 0, views: 0, baseLikes: 0, baseViews: 0,
        likedBy: [], favoritedBy: [], viewedBy: [],
        submitterName: 'LAYLA WORLD', memberId: null, memberUsername: '',
        createdAt: new Date().toISOString()
      });
      changed = true;
    }
    if (changed) writeDB(db);
  } catch (e) { console.error('[seed words]', e.message); }
}
seedWordStickers();
function readJsonFile(file, fallback) {
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); return Array.isArray(v) ? v : fallback; } catch { return fallback; }
}
function writeJsonFile(file, data) { fs.writeFileSync(file, JSON.stringify(data, null, 2)); }
const readPending = () => readJsonFile(PENDING_FILE, []);
const lastSubmitAt = new Map();
const writePending = (d) => writeJsonFile(PENDING_FILE, d);
const readReports = () => readJsonFile(REPORTS_FILE, []);
const writeReports = (d) => writeJsonFile(REPORTS_FILE, d);
const readUsers = () => readJsonFile(USERS_FILE, []);
const writeUsers = (d) => writeJsonFile(USERS_FILE, d);

// Pending submissions expire after 30 days (files + metadata removed).
function cleanupPending() {
  const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
  const list = readPending();
  const keep = [];
  for (const item of list) {
    if (new Date(item.createdAt).getTime() < cutoff) {
      [`${item.id}.webp`, `${item.id}.ogg`, `${item.id}.m4a`].forEach((f) => {
        try { fs.unlinkSync(path.join(PENDING_DIR, f)); } catch {}
      });
    } else keep.push(item);
  }
  if (keep.length !== list.length) writePending(keep);
  return keep;
}

// Instant WhatsApp notification to Layla when a submission arrives.
// One message per submission; failures never block the submission.
async function notifyPendingSubmission(item, sockInstance = sock) {
  try {
    if (!sockInstance || waStatus !== 'connected' || !sockInstance.user?.id) return { ok: false, skipped: true };
    const text = `📥 ستيكر جديد بانتظار موافقتك في LAYLA WORLD\n🎀 ${item.title || 'ستيكر صوتي'} • قسم ${item.category || ''}` +
      (item.submitterName ? `\nمن: ${item.submitterName}` : '') +
      `\nراجعيه ووافقي عليه من موقعك: ${SITE_URL}`;
    await sockInstance.sendMessage(getPersonalTargetJid(), { text });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}


// ---- Real likes & views: one per visitor per sticker ----
// Anonymous persistent device cookie (no accounts, no raw IPs stored).
// Only sha256 hashes of the random visitor id are kept in stickers.json.
const VISITOR_COOKIE_NAME = 'layla_visitor';
const VISITOR_COOKIE_MAX_AGE_MS = 365 * 24 * 60 * 60 * 1000; // ~1 year
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers?.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

// Returns the visitor's hashed id, issuing a long-lived cookie if needed.
function getVisitorHash(req, res) {
  let id = parseCookies(req)[VISITOR_COOKIE_NAME];
  if (!id || !UUID_RE.test(id)) {
    id = crypto.randomUUID();
    const secure = req.secure || req.headers?.['x-forwarded-proto'] === 'https';
    res.append('Set-Cookie',
      `${VISITOR_COOKIE_NAME}=${id}; Max-Age=${Math.floor(VISITOR_COOKIE_MAX_AGE_MS / 1000)}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
  }
  return crypto.createHash('sha256').update(`layla-world-visitor:${id}`).digest('hex');
}


// ---- Member accounts: username + password, scrypt-hashed, session cookie ----
const MEMBER_COOKIE_NAME = 'layla_member';
const MEMBER_SESSION_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;
const authAttempts = new Map();
function authRateLimited(key) {
  const now = Date.now();
  const arr = (authAttempts.get(key) || []).filter((t) => now - t < 10 * 60 * 1000);
  arr.push(now);
  authAttempts.set(key, arr);
  return arr.length > 12;
}
function hashPassword(password, salt) {
  return crypto.scryptSync(String(password), salt, 64).toString('hex');
}
function verifyPassword(password, user) {
  try {
    const candidate = Buffer.from(hashPassword(password, user.salt), 'hex');
    const stored = Buffer.from(user.passwordHash, 'hex');
    return candidate.length === stored.length && crypto.timingSafeEqual(candidate, stored);
  } catch { return false; }
}
function publicUser(user) {
  return user ? { id: user.id, username: user.username, displayName: user.displayName || user.username, createdAt: user.createdAt } : null;
}
function issueMemberSession(req, res, user) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  user.sessions = (user.sessions || []).filter((x) => x.exp > Date.now());
  user.sessions.push({ tokenHash, exp: Date.now() + MEMBER_SESSION_MAX_AGE_MS });
  const secure = req.secure || req.headers?.['x-forwarded-proto'] === 'https';
  res.append('Set-Cookie',
    `${MEMBER_COOKIE_NAME}=${token}; Max-Age=${Math.floor(MEMBER_SESSION_MAX_AGE_MS / 1000)}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}
function getMember(req) {
  const token = parseCookies(req)[MEMBER_COOKIE_NAME];
  if (!token) return null;
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const user = readUsers().find((u) => !u.disabled && (u.sessions || []).some((x) => x.tokenHash === tokenHash && x.exp > Date.now()));
  return user || null;
}
// Identity for likes/views/favorites/submissions: account when logged in,
// otherwise the anonymous visitor cookie. Still exactly one per person.
function getIdentity(req, res) {
  const member = getMember(req);
  if (member) {
    return { member, hash: crypto.createHash('sha256').update(`layla-world-member:${member.id}`).digest('hex') };
  }
  return { member: null, hash: getVisitorHash(req, res) };
}
// On login/register, merge the guest identity into the account (dedupe).
function mergeGuestIdentity(req, memberHash) {
  try {
    const guestId = parseCookies(req)[VISITOR_COOKIE_NAME];
    if (!guestId || !UUID_RE.test(guestId)) return;
    const guestHash = crypto.createHash('sha256').update(`layla-world-visitor:${guestId}`).digest('hex');
    if (guestHash === memberHash) return;
    const db = readNormalizedDB();
    let changed = false;
    for (const item of db) {
      for (const key of ['likedBy', 'viewedBy', 'favoritedBy']) {
        const idx = item[key].indexOf(guestHash);
        if (idx >= 0) {
          item[key].splice(idx, 1);
          if (!item[key].includes(memberHash)) item[key].push(memberHash);
          changed = true;
        }
      }
      normalizeStickerCounts(item);
    }
    if (changed) writeDB(db);
  } catch {}
}

function uniqueHashList(value) {
  return Array.isArray(value) ? [...new Set(value.filter((v) => typeof v === 'string' && v))] : [];
}

// Migrate legacy counters once: existing likes/views become the historical
// base; from now on total = base + unique visitors. Never negative.
function normalizeStickerCounts(item) {
  let changed = false;
  if (typeof item.baseLikes !== 'number') { item.baseLikes = Math.max(0, Number(item.likes) || 0); changed = true; }
  if (typeof item.baseViews !== 'number') { item.baseViews = Math.max(0, Number(item.views) || 0); changed = true; }
  const likedBy = uniqueHashList(item.likedBy);
  const viewedBy = uniqueHashList(item.viewedBy);
  const favoritedBy = uniqueHashList(item.favoritedBy);
  if (JSON.stringify(favoritedBy) !== JSON.stringify(item.favoritedBy || null)) { item.favoritedBy = favoritedBy; changed = true; }
  if (JSON.stringify(likedBy) !== JSON.stringify(item.likedBy || null)) { item.likedBy = likedBy; changed = true; }
  if (JSON.stringify(viewedBy) !== JSON.stringify(item.viewedBy || null)) { item.viewedBy = viewedBy; changed = true; }
  item.baseLikes = Math.max(0, item.baseLikes);
  item.baseViews = Math.max(0, item.baseViews);
  const likes = item.baseLikes + item.likedBy.length;
  const views = item.baseViews + item.viewedBy.length;
  if (item.likes !== likes) { item.likes = likes; changed = true; }
  if (item.views !== views) { item.views = views; changed = true; }
  return changed;
}

function readNormalizedDB() {
  const db = readDB();
  let changed = false;
  for (const item of db) changed = normalizeStickerCounts(item) || changed;
  if (changed) writeDB(db);
  return db;
}

// Public shape: totals + whether *this* visitor liked/viewed. Hashes and
// base counters never leave the server.
function publicSticker(item, visitorHash) {
  const { likedBy, viewedBy, favoritedBy, baseLikes, baseViews, memberId, visitorHash: _vh, ...rest } = item;
  return {
    ...rest,
    likes: Math.max(0, (baseLikes || 0) + (likedBy?.length || 0)),
    views: Math.max(0, (baseViews || 0) + (viewedBy?.length || 0)),
    likedByMe: Boolean(visitorHash && likedBy?.includes(visitorHash)),
    viewedByMe: Boolean(visitorHash && viewedBy?.includes(visitorHash)),
    favoriteByMe: Boolean(visitorHash && favoritedBy?.includes(visitorHash))
  };
}

// Light rate limit against double-tap / scripted spam per visitor+sticker.
const lastCountActionAt = new Map();
function countActionTooFast(key) {
  const now = Date.now();
  const last = lastCountActionAt.get(key) || 0;
  if (now - last < 150) return true;
  lastCountActionAt.set(key, now);
  if (lastCountActionAt.size > 5000) {
    for (const [k, t] of lastCountActionAt) if (now - t > 60000) lastCountActionAt.delete(k);
  }
  return false;
}

function getPersonalTargetJid() {
  const targetPhone = (process.env.TARGET_PHONE || DEFAULT_TARGET_PHONE).replace(/[^0-9]/g, '');
  return `${targetPhone}@s.whatsapp.net`;
}

function parseBoolean(value) {
  return value === true || value === 'true' || value === '1' || value === 'on';
}

// وجهتا الإرسال: رقمها الشخصي وقناة الواتساب.
// التوافق الخلفي: الحقل القديم publishToChannel كان يرسل فعليًا إلى رقمها.
function parseDestinations(body = {}) {
  const hasNewFields = body.sendToPhone !== undefined || body.sendToChannel !== undefined;
  if (!hasNewFields) {
    return { phone: parseBoolean(body.publishToChannel), channel: false, explicit: false };
  }
  return {
    phone: parseBoolean(body.sendToPhone),
    channel: parseBoolean(body.sendToChannel),
    explicit: true
  };
}

let cachedChannelJid = null;

async function resolveChannelJid(sockInstance) {
  if (cachedChannelJid) return cachedChannelJid;
  if (!sockInstance || typeof sockInstance.newsletterMetadata !== 'function') {
    throw new Error('ربط القناة غير متاح في نسخة البوت الحالية');
  }
  const inviteCode = new URL(CHANNEL_URL).pathname.split('/').filter(Boolean).pop();
  if (!inviteCode) throw new Error('رابط القناة غير صالح');
  const metadata = await sockInstance.newsletterMetadata('invite', inviteCode);
  // إن أظهرت البيانات دور رقم البوت في القناة وكان واضحًا أنه ليس مشرفًا/مالكًا،
  // نفشل برسالة واضحة بدل إرسال يرفضه واتساب بصمت.
  const viewerRole = String(
    metadata?.viewer_metadata?.role || metadata?.viewerMetadata?.role || metadata?.role || ''
  ).toLowerCase();
  if (['subscriber', 'follower', 'guest', 'member', 'viewer'].includes(viewerRole)) {
    throw new Error('رقم البوت ليس مشرفًا في القناة — اجعليه مشرفًا ثم أعيدي المحاولة');
  }
  let jid = metadata?.id || metadata?.jid || metadata?.newsletterJid;
  if (jid && /^[0-9]+$/.test(String(jid))) jid = `${jid}@newsletter`;
  if (!jid || !String(jid).endsWith('@newsletter')) {
    throw new Error('تعذر التعرف على القناة من رابطها');
  }
  cachedChannelJid = String(jid);
  return cachedChannelJid;
}

// يرسل الستيكر الصوتي الأصلي نفسه إلى كل وجهة مختارة،
// ويبلّغ عن نجاح/فشل كل وجهة على حدة دون أن تمنع إحداهما الأخرى.
async function sendToDestinations(sockInstance, destinations, webpPath, oggPath, durationSec, sendFn = sendNativeAudioSticker) {
  try {
    await ensureStickerSendable(webpPath, oggPath, durationSec);
  } catch (err) {
    const results = {};
    if (destinations.phone) results.phone = { ok: false, error: err.message };
    if (destinations.channel) results.channel = { ok: false, error: err.message };
    return results;
  }
  // الوجهتان مستقلتان: تُرسلان بالتوازي (رفع الوسائط وتأكيد القناة معًا)
  // مع الحفاظ على نتيجة كل وجهة على حدة وفحص ACK القناة داخل sendFn.
  const jobs = [];
  const results = {};
  if (destinations.phone) {
    jobs.push((async () => {
      try {
        await sendFn(sockInstance, getPersonalTargetJid(), webpPath, oggPath, durationSec);
        results.phone = { ok: true };
      } catch (err) {
        results.phone = { ok: false, error: err.message };
      }
    })());
  }
  if (destinations.channel) {
    jobs.push((async () => {
      try {
        const channelJid = await resolveChannelJid(sockInstance);
        const sentMsg = await sendFn(sockInstance, channelJid, webpPath, oggPath, durationSec);
        const serverId = sentMsg?.key?.server_id;
        results.channel = { ok: true, msgId: serverId && serverId !== true ? String(serverId) : null };
      } catch (err) {
        results.channel = { ok: false, error: err.message };
      }
    })());
  }
  await Promise.all(jobs);
  return results;
}

function destinationsNote(results, botConnected) {
  if (!botConnected) return '\n(تم الحفظ في المعرض — اربطي الواتساب أولاً للإرسال التلقائي)';
  const lines = [];
  if (results.phone) lines.push(results.phone.ok ? '✅ وصل الستيكر الصوتي إلى رقمكِ' : `⚠️ تعذر الإرسال إلى رقمكِ: ${results.phone.error}`);
  if (results.channel) lines.push(results.channel.ok ? `✅ وصل الستيكر الصوتي إلى قناة ${CHANNEL_NAME}` : `⚠️ تعذر الإرسال إلى القناة: ${results.channel.error}`);
  return lines.length ? '\n' + lines.join('\n') : '';
}


/* ===== جلب الفيديو من الروابط العامة =====
   ترتيب المحاولات: yt-dlp (محدّث في صورة Docker) بعدة طرق، ثم gallery-dl،
   ثم صفحة التضمين/المرايا، وأخيرًا رسالة عربية واضحة — لا يظهر خطأ إنجليزي
   خام للمستخدمة أبدًا، والخطأ الخام يُسجَّل في سجل الخادم فقط. */
function fetchWithTimeout(url, opts = {}, ms = 8000) {
  return fetch(url, { ...opts, signal: AbortSignal.timeout(ms) });
}

function canonicalSocialUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl).trim());
    const host = u.hostname.replace(/^m\./, 'www.');
    if (host.endsWith('instagram.com')) {
      const m = u.pathname.match(/\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
      if (m) return `https://www.instagram.com/${m[1] === 'reels' ? 'reel' : m[1]}/${m[2]}/`;
      u.hostname = 'www.instagram.com'; u.search = ''; u.hash = '';
      return u.toString();
    }
    if (host.endsWith('tiktok.com')) {
      u.hostname = host; u.search = ''; u.hash = '';
      return u.toString();
    }
    if (host === 'youtu.be') {
      const id = u.pathname.split('/').filter(Boolean)[0];
      if (id) return `https://www.youtube.com/watch?v=${id}`;
    }
    if (host.endsWith('youtube.com')) {
      const v = u.searchParams.get('v');
      const shorts = u.pathname.match(/\/shorts\/([A-Za-z0-9_-]+)/);
      if (shorts) return `https://www.youtube.com/shorts/${shorts[1]}`;
      if (v) return `https://www.youtube.com/watch?v=${v}`;
    }
    ['igsh', 'igshid', 'hvrq', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term',
     'utm_content', 'fbclid', 'si', 'feature', 'is_from_webapp', 'sender_device']
      .forEach((k) => u.searchParams.delete(k));
    u.hash = '';
    return u.toString();
  } catch {
    return String(rawUrl || '').trim();
  }
}

const FETCH_SUGGESTION = 'جرّبي رابطًا آخر، أو نزّلي الفيديو على هاتفك ثم ارفعيه من الاستوديو 🌸';
function friendlyFetchError(raw, url = '') {
  const t = String(raw || '').toLowerCase();
  const host = String(url || '').toLowerCase();
  let msg;
  if (/empty media response|login required|log in|checkpoint|challenge_required|401 unauthorized|403 forbidden/.test(t) && host.includes('instagram')) {
    msg = 'إنستغرام رفض جلب هذا الفيديو من الخادم حاليًا (يطلب تسجيل دخول من جهته)، مع أن المنشور عام.';
  } else if (/private|not accessible|may not be accessible|restricted video|account is private/.test(t)) {
    msg = 'هذا المنشور خاص أو غير متاح للعامة، فلا يمكن جلبه.';
  } else if (/please wait a few minutes|rate.?limit|too many requests|http error 429/.test(t)) {
    msg = 'المنصة حدّت من الطلبات مؤقتًا. انتظري بضع دقائق ثم حاولي مجددًا.';
  } else if (/confirm your age|age.?restricted|sign in to confirm/.test(t)) {
    msg = 'هذا الفيديو مقيّد بالعمر ويتطلب تسجيل دخول في يوتيوب، فلا يمكن جلبه من هنا.';
  } else if (/members-only|join this channel|premium/.test(t)) {
    msg = 'هذا الفيديو للمشتركين فقط في قناته، فلا يمكن جلبه.';
  } else if (/not available in your country|geo|blocked it in your country/.test(t)) {
    msg = 'هذا الفيديو غير متاح في بلد الخادم.';
  } else if (/video unavailable|removed|deleted|http error 404|not found/.test(t)) {
    msg = 'الفيديو غير موجود أو حُذف من المنصة.';
  } else if (/unsupported url|no video formats|no suitable|unable to extract|is not a valid url/.test(t)) {
    msg = 'لم أتعرف على فيديو في هذا الرابط. تأكدي أنه رابط منشور أو ريل مباشر.';
  } else if (/timed? ?out|timeout|econnreset|enotfound|network|connection/.test(t)) {
    msg = 'انقطع الاتصال بالمنصة أثناء الجلب. حاولي مرة أخرى بعد قليل.';
  } else if (host.includes('tiktok')) {
    msg = 'تعذر جلب فيديو تيك توك من هذا الرابط حاليًا.';
  } else if (host.includes('instagram')) {
    msg = 'تعذر جلب فيديو إنستغرام من هذا الرابط حاليًا، فقد تكون المنصة حاجبة الخادم مؤقتًا.';
  } else {
    msg = 'تعذر جلب الفيديو من هذا الرابط حاليًا.';
  }
  const err = new Error(`${msg} ${FETCH_SUGGESTION}`);
  err.userFriendly = true;
  return err;
}

// رسالة آمنة للعرض: العربية الواضحة فقط، وأي خطأ خام يبقى في سجل الخادم.
function publicErrorMessage(err, fallback = 'حدث خطأ غير متوقع، حاولي مجددًا 🌸') {
  if (err?.userFriendly) return err.message;
  const m = String(err?.message || '');
  if (/[\u0600-\u06FF]/.test(m) && !/ERROR:|error:/i.test(m)) return m;
  return fallback;
}

async function resolveAndCleanUrl(rawUrl) {
  let target = rawUrl.trim();
  try {
    if (target.includes('/share/') || target.includes('vm.tiktok.com') || target.includes('vt.tiktok.com')) {
      const headRes = await fetchWithTimeout(target, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
        }
      });
      if (headRes.url) target = headRes.url;
    }
    return canonicalSocialUrl(target);
  } catch {
    return canonicalSocialUrl(target);
  }
}

async function fetchViaFallbackApi(cleanedUrl, rawDownloadPath) {
  const desktopUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  if (cleanedUrl.includes('tiktok.com')) {
    try {
      const tikRes = await fetchWithTimeout(`https://www.tikwm.com/api/?url=${encodeURIComponent(cleanedUrl)}`, {
        headers: { 'User-Agent': desktopUA }
      });
      if (tikRes.ok) {
        const tikData = await tikRes.json();
        const videoUrl = tikData?.data?.play || tikData?.data?.hdplay;
        if (videoUrl) {
          const fRes = await fetchWithTimeout(videoUrl);
          if (fRes.ok) {
            fs.writeFileSync(rawDownloadPath, Buffer.from(await fRes.arrayBuffer()));
            return true;
          }
        }
      }
    } catch {}
  }

  if (cleanedUrl.includes('instagram.com')) {
    const shortcodeMatch = cleanedUrl.match(/\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
    const shortcode = shortcodeMatch ? shortcodeMatch[2] : null;

    if (shortcode) {
      const igMirrors = [
        `https://kkinstagram.com/reel/${shortcode}/`,
        `https://eeinstagram.com/reel/${shortcode}/`,
        `https://vxinstagram.com/reel/${shortcode}/`,
        `https://d.ddinstagram.com/reel/${shortcode}/`
      ];

      for (const mirrorUrl of igMirrors) {
        try {
          const mRes = await fetchWithTimeout(mirrorUrl, {
            headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)' },
            redirect: 'follow'
          });
          if (!mRes.ok) continue;
          const contentType = mRes.headers.get('content-type') || '';
          if (contentType.includes('video')) {
            const buf = Buffer.from(await mRes.arrayBuffer());
            if (buf.length > 10000) {
              fs.writeFileSync(rawDownloadPath, buf);
              return true;
            }
          } else {
            const html = await mRes.text();
            const ogVid =
              html.match(/<meta[^>]+property=["']og:video["'][^>]+content=["']([^"']+)["']/i) ||
              html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:video["']/i) ||
              html.match(/<source[^>]+src=["']([^"']+\.mp4[^"']*)["']/i);
            if (ogVid && ogVid[1]) {
              const vRes = await fetchWithTimeout(ogVid[1].replace(/&amp;/g, '&'), {
                headers: { 'User-Agent': desktopUA }
              });
              if (vRes.ok) {
                const buf = Buffer.from(await vRes.arrayBuffer());
                if (buf.length > 10000) {
                  fs.writeFileSync(rawDownloadPath, buf);
                  return true;
                }
              }
            }
          }
        } catch {}
      }

      try {
        const embedRes = await fetchWithTimeout(`https://www.instagram.com/p/${shortcode}/embed/captioned/`, {
          headers: {
            'User-Agent': desktopUA,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
            'Sec-Fetch-Dest': 'iframe',
            'Sec-Fetch-Mode': 'navigate',
            'Sec-Fetch-Site': 'cross-site'
          }
        });
        if (embedRes.ok) {
          const html = await embedRes.text();
          const videoMatch =
            html.match(/"video_url":"([^"]+)"/) ||
            html.match(/class="EmbeddedMediaImage"[^>]+src="([^"]+\.mp4[^"]*)"/) ||
            html.match(/https:\\\/\\\/[^"'\s]+\.mp4[^"'\s]*/);

          if (videoMatch) {
            const rawLink = (videoMatch[1] || videoMatch[0])
              .replace(/\\u0026/g, '&')
              .replace(/\\\//g, '/')
              .replace(/&amp;/g, '&');
            const vidRes = await fetchWithTimeout(rawLink, { headers: { 'User-Agent': desktopUA } });
            if (vidRes.ok) {
              const buf = Buffer.from(await vidRes.arrayBuffer());
              if (buf.length > 10000) {
                fs.writeFileSync(rawDownloadPath, buf);
                return true;
              }
            }
          }
        }
      } catch {}
    }
  }

  const cobaltEndpoints = [
    'https://api.cobalt.tools/',
    'https://cobalt-api.kwiatekmiki.com/',
    'https://cobalt.canine.tools/',
    'https://co.eepy.today/'
  ];
  for (const endpoint of cobaltEndpoints) {
    try {
      const cRes = await fetchWithTimeout(endpoint, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'User-Agent': desktopUA
        },
        body: JSON.stringify({
          url: cleanedUrl,
          videoQuality: '720',
          filenameStyle: 'basic'
        })
      });
      if (!cRes.ok) continue;
      const cData = await cRes.json();
      const mediaLink = cData?.url || cData?.picker?.[0]?.url;
      if (mediaLink) {
        const vidRes = await fetchWithTimeout(mediaLink, { headers: { 'User-Agent': desktopUA } });
        if (vidRes.ok) {
          const buf = Buffer.from(await vidRes.arrayBuffer());
          if (buf.length > 10000) {
            fs.writeFileSync(rawDownloadPath, buf);
            return true;
          }
        }
      }
    } catch {}
  }

  return false;
}

async function downloadCompatibleSocialVideo(url, outPath) {
  const cleanedUrl = await resolveAndCleanUrl(url);
  const rawDownload = outPath + '.raw.mp4';
  const desktopUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const iphoneUA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1';
  const rawErrors = [];
  const haveFile = () => fs.existsSync(rawDownload) && fs.statSync(rawDownload).size > 10000;
  const clearPartial = () => { try { if (fs.existsSync(rawDownload)) fs.unlinkSync(rawDownload); } catch {} };

  // 1) yt-dlp بعدة طرق: وكيل آيفون، ثم متصفح مكتبي مع تقليد بصمة المتصفح
  //    (curl-cffi في صورة Docker)، ثم المستخرج العام. كل محاولة بمهلة محددة.
  const ytAttempts = [
    ['--user-agent', iphoneUA],
    ['--user-agent', desktopUA, '--impersonate', 'chrome',
     '--add-header', `Referer:${new URL(cleanedUrl).origin}/`],
    ['--user-agent', desktopUA, '--force-generic-extractor']
  ];
  for (const extra of ytAttempts) {
    clearPartial();
    try {
      const ytArgs = [
        '--no-playlist', '--force-ipv4', '--no-progress', '--no-warnings',
        '--socket-timeout', '15', '--retries', '2', '--fragment-retries', '2',
        '-f', 'bv*[height<=1920][ext=mp4]+ba[ext=m4a]/b[height<=1920][ext=mp4]/bv*[height<=1920]+ba/b[height<=1920]/bv*+ba/b',
        '--merge-output-format', 'mp4',
        ...extra,
        '-o', rawDownload
      ];
      if (process.env.SOCIAL_COOKIES) {
        const cookiePath = path.join(DATA_DIR, 'cookies.txt');
        fs.writeFileSync(cookiePath, process.env.SOCIAL_COOKIES, 'utf8');
        ytArgs.push('--cookies', cookiePath);
      }
      ytArgs.push(cleanedUrl);
      await execFileAsync('yt-dlp', ytArgs, { timeout: 45000, maxBuffer: 4 * 1024 * 1024 });
      if (haveFile()) break;
      rawErrors.push('yt-dlp finished without a file');
    } catch (ytErr) {
      const raw = String(ytErr.stderr || ytErr.message || ytErr);
      rawErrors.push(raw);
      console.error('[fetch-url] yt-dlp attempt failed:', raw.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300));
    }
  }

  // 2) gallery-dl كبديل إضافي لإنستغرام/تيك توك (قد ينجح حيث يفشل yt-dlp).
  if (!haveFile() && /(instagram|tiktok)\.com/.test(cleanedUrl)) {
    clearPartial();
    const gDir = rawDownload + '.gallery';
    try {
      fs.mkdirSync(gDir, { recursive: true });
      await execFileAsync('gallery-dl', ['-D', gDir, cleanedUrl],
        { timeout: 45000, maxBuffer: 4 * 1024 * 1024 });
      const media = fs.readdirSync(gDir)
        .filter((f) => /\.(mp4|mov|webm|m4v)$/i.test(f))
        .map((f) => path.join(gDir, f))
        .filter((f) => fs.statSync(f).size > 10000)
        .sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];
      if (media) fs.copyFileSync(media, rawDownload);
      else rawErrors.push('gallery-dl finished without a video file');
    } catch (gErr) {
      const raw = String(gErr.stderr || gErr.message || gErr);
      rawErrors.push(raw);
      console.error('[fetch-url] gallery-dl failed:', raw.split('\n').filter(Boolean).slice(-2).join(' | ').slice(0, 300));
    } finally {
      try { fs.rmSync(gDir, { recursive: true, force: true }); } catch {}
    }
  }

  // 3) صفحة التضمين/المرايا وواجهات الجلب البديلة الموجودة أصلًا.
  if (!haveFile()) {
    try {
      await fetchViaFallbackApi(cleanedUrl, rawDownload);
    } catch (fErr) {
      rawErrors.push(String(fErr.message || fErr));
    }
  }

  if (!haveFile()) {
    clearPartial();
    console.error('[fetch-url] all fetch attempts failed for', cleanedUrl);
    // نفضّل تفسير خطأ yt-dlp الأول لأنه الأوضح عادة (مثل empty media response).
    throw friendlyFetchError(rawErrors.join('\n'), cleanedUrl);
  }

  try {
    // إن كان المصدر H.264/AAC أصلًا ننسخه دون إعادة ترميز: أسرع بكثير
    // ويحفظ الجودة الأصلية كاملة بدل خفضها بـcrf.
    let compatible = false;
    try {
      const { stdout } = await execFileAsync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name', '-of', 'csv=p=0', rawDownload]);
      const codecs = stdout.trim().split('\n').map((l) => l.trim());
      compatible = codecs.some((l) => l.startsWith('h264')) && codecs.every((l) => /^(h264|aac|mp3|opus|,)/.test(l) || l === '');
    } catch {}
    if (compatible) {
      try {
        await execFileAsync('ffmpeg', ['-y', '-i', rawDownload, '-c', 'copy', '-movflags', '+faststart', outPath],
          { timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
      } catch { compatible = false; }
    }
    if (!compatible) {
      await execFileAsync('ffmpeg', [
        '-y', '-threads', '0', '-i', rawDownload,
        '-c:v', 'libx264', '-preset', 'faster', '-crf', '18', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart',
        outPath
      ], { timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
    }
  } catch (ffErr) {
    console.error('[fetch-url] ffmpeg convert failed:', String(ffErr.stderr || ffErr.message).slice(-300));
    throw friendlyFetchError('unable to extract', cleanedUrl);
  } finally {
    clearPartial();
  }
}

async function videoHasAudio(filePath) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', filePath
    ]);
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}


/* ===== إطار الستيكر: الشكل يتبع مستطيل القصّ نفسه =====
   frameMode: crop (افتراضي) | fit-blur | fit-white (توافق قديم)
   frameZoom: 0.5–2 (1 = المستطيل كاملًا كما هو، أكبر = تقريب، أصغر = تصغير فوق خلفية)
   frameX/frameY: 0–1 موضع المحاذاة (0.5 = المنتصف)
   frameBg: none (افتراضي) | blur | white | pink — تظهر فقط عند تصغير الحجم <100%
   cropX/cropY/cropW/cropH: مستطيل القصّ اليدوي المُطبَّع من الاستوديو.
   أبعاد الناتج = نسبة المستطيل، أطول ضلع = targetSize، بلا مربع إجباري ولا حشو:
   فيديو كامل 9:16 يخرج طويلًا ~288×512، والمربع 512×512، والعريض 512×H. */
function clampNum(v, lo, hi, fallback) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
}
function parseFrameParams(body = {}) {
  const mode = ['fit-blur', 'fit-white', 'crop'].includes(body.frameMode) ? body.frameMode : 'crop';
  let bg = ['none', 'blur', 'white', 'pink'].includes(body.frameBg) ? body.frameBg : null;
  if (!bg) bg = mode === 'fit-white' ? 'white' : (mode === 'fit-blur' ? 'blur' : 'none');
  let zoom = null;
  if (body.frameZoom !== undefined && body.frameZoom !== null && body.frameZoom !== '') {
    zoom = parseFloat(body.frameZoom);
    if (!Number.isFinite(zoom)) zoom = null;
    else {
      if (zoom > 2.5) zoom = zoom / 100; // قبول النسبة المئوية أيضًا (50–200)
      zoom = Math.max(0.5, Math.min(2, zoom));
    }
  }
  return {
    mode,
    bg,
    zoom, // null = يُحسب من الوضع (احتواء=1، قصّ=ملء الإطار)
    x: clampNum(body.frameX, 0, 1, 0.5),
    y: clampNum(body.frameY, 0, 1, 0.5)
  };
}
// أبعاد الناتج من نسبة مستطيل القصّ: أطول ضلع = targetSize، أعداد زوجية، حد أدنى 64
function computeOutputDims({ targetSize = 512, srcW, srcH, cropW = 1, cropH = 1 }) {
  const effW = Math.max(2, srcW * cropW);
  const effH = Math.max(2, srcH * cropH);
  const scale = targetSize / Math.max(effW, effH);
  const even = (v) => Math.max(64, Math.round(v / 2) * 2);
  return { outW: even(effW * scale), outH: even(effH * scale), effW, effH };
}
// هندسة الإطار: أبعاد الجزء المقصوص داخل لوحة بنفس نسبته وموضعه
function computeFrameGeometry({ targetSize = 512, targetW, targetH, srcW, srcH, cropW = 1, cropH = 1, zoom = 1, x = 0.5, y = 0.5 }) {
  const dims = (targetW && targetH)
    ? { outW: targetW, outH: targetH, effW: Math.max(2, srcW * cropW), effH: Math.max(2, srcH * cropH) }
    : computeOutputDims({ targetSize, srcW, srcH, cropW, cropH });
  const { outW, outH, effW, effH } = dims;
  const fitScale = Math.min(outW / effW, outH / effH);
  const dw = Math.max(2, Math.round(effW * fitScale * zoom));
  const dh = Math.max(2, Math.round(effH * fitScale * zoom));
  return {
    effW, effH, outW, outH, dw, dh,
    dx: Math.round((outW - dw) * x),
    dy: Math.round((outH - dh) * y),
    coverZoom: Math.max(effW, effH) / Math.min(effW, effH)
  };
}
// أبعاد WebP من ترويسة VP8X مباشرة (ffprobe يعيد 0×0 للمتحرك)
function getWebpDimensions(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(30);
    fs.readSync(fd, buf, 0, 30, 0);
    fs.closeSync(fd);
    if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP' && buf.toString('ascii', 12, 16) === 'VP8X') {
      return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 };
    }
  } catch {}
  return null;
}
async function getVideoDimensions(filePath) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height,avg_frame_rate,r_frame_rate:stream_side_data=rotation',
      '-of', 'json', filePath
    ]);
    const stream = (JSON.parse(stdout).streams || [])[0] || {};
    let w = stream.width || 0;
    let h = stream.height || 0;
    const parseRate = (r) => { const [a, b] = String(r || '').split('/').map(Number); return b > 0 ? a / b : 0; };
    const fps = parseRate(stream.avg_frame_rate) || parseRate(stream.r_frame_rate) || 0;
    const rotation = Math.abs(((stream.side_data_list || []).find((d) => d.rotation !== undefined) || {}).rotation || 0);
    if ((rotation === 90 || rotation === 270) && w && h) [w, h] = [h, w];
    if (w > 0 && h > 0) return { width: w, height: h, fps };
  } catch {}
  return { width: 540, height: 960 };
}
// بناء رسم ffmpeg: قصّ المستطيل ← تحجيمه لأبعاد ناتج بنفس نسبته (بلا حشو إلا عند التصغير)
function buildStickerFilterGraph(opts) {
  const {
    targetSize, targetFps, spd, srcW, srcH,
    cx, cy, cw, ch, frame,
    showWatermark, watermarkText, overlayText, textColor, textX, textY
  } = opts;
  const zoom = frame.zoom !== null && frame.zoom !== undefined ? frame.zoom : 1;
  const geo = computeFrameGeometry({ targetSize, srcW, srcH, cropW: cw, cropH: ch, zoom, x: frame.x, y: frame.y });
  const W = geo.outW, H = geo.outH;
  const S = Math.min(W, H); // لحجم الخطوط والضبابية فقط
  const needsBg = zoom < 0.999; // عند 100%+ يملأ القصّ اللوحة تمامًا فلا خلفية ولا حشو
  const parts = [
    `[0:v]crop=iw*${cw}:ih*${ch}:iw*${cx}:ih*${cy},setpts=${(1 / spd).toFixed(4)}*PTS,fps=${targetFps},setsar=1[base]`
  ];
  if (!needsBg) {
    // الشكل الطبيعي: المستطيل المقصوص نفسه هو الستيكر، بلا خلفية ولا أشرطة
    const cropWpx = Math.min(geo.dw, W), cropHpx = Math.min(geo.dh, H);
    parts.push(`[base]scale=${geo.dw}:${geo.dh}:flags=lanczos,crop=${cropWpx}:${cropHpx}:${Math.max(0, -geo.dx)}:${Math.max(0, -geo.dy)},pad=${W}:${H}:${Math.max(0, geo.dx)}:${Math.max(0, geo.dy)}:color=black@0[framed]`);
  } else if (frame.bg === 'pink') {
    parts.push(
      `gradients=s=${W}x${H}:c0=0xfbcfe8:c1=0xddd6fe:x0=0:y0=0:x1=${W}:y1=${H}:duration=60[bg]`,
      `[base]scale=${geo.dw}:${geo.dh}:flags=lanczos[fg]`
    );
  } else if (frame.bg === 'white') {
    parts.push(
      `color=c=white:s=${W}x${H}:duration=60[bg]`,
      `[base]scale=${geo.dw}:${geo.dh}:flags=lanczos[fg]`
    );
  } else { // blur (الافتراضي عند التصغير فقط)
    const sigma = Math.max(8, Math.round(S * 0.04));
    parts.push(
      `[base]split=2[bgsrc][fgsrc]`,
      `[bgsrc]scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos,crop=${W}:${H},gblur=sigma=${sigma},eq=brightness=-0.04:saturation=1.15[bg]`,
      `[fgsrc]scale=${geo.dw}:${geo.dh}:flags=lanczos[fg]`
    );
  }
  const tail = needsBg ? [`[bg][fg]overlay=${geo.dx}:${geo.dy}:shortest=1`] : ['[framed]null'];
  if (showWatermark !== 'false') {
    const wmLabel = (watermarkText || '@Layla_world').trim().replace(/[:'\\]/g, '');
    const wmFontSize = Math.max(12, Math.round(S * 0.04));
    tail.push(`drawtext=text='${wmLabel}':fontcolor=white@0.92:fontsize=${wmFontSize}:box=1:boxcolor=black@0.45:boxborderw=4:x=w-text_w-8:y=h-text_h-8`);
  }
  if (overlayText && overlayText.trim()) {
    const colorMap = { white: 'white', yellow: '#FACC15', red: '#EF4444', green: '#10B981', pink: '#EC4899' };
    const fontColor = colorMap[textColor] || 'white';
    const tx = clampNum(textX, 0.05, 0.95, 0.5);
    const ty = clampNum(textY, 0.05, 0.95, 0.82);
    const safeText = overlayText.trim().replace(/[:'\\]/g, ' ');
    const textFontSize = Math.max(16, Math.round(S * 0.058));
    tail.push(`drawtext=text='${safeText}':fontcolor=${fontColor}:fontsize=${textFontSize}:borderw=2:bordercolor=black:x=(w*${tx})-(text_w/2):y=(h*${ty})-(text_h/2)`);
  }
  tail.push('format=yuva420p'); // بلا حدة CAS: قياسًا كانت تضخّم حبيبات المصدر وتستهلك الميزانية (مربع 8ث: cas.6 ‏SSIM.785/q10 ← بلا cas ‏.793/q21، وفوتوغرافي .915/q32 ← .917/q38)
  parts.push(tail.join(',') + '[out]');
  return { graph: parts.join(';'), geometry: geo, zoom, outW: W, outH: H };
}

function computeSidecar(encryptedFileBuffer, mediaKeyBuffer, mediaTypeLabel) {
  const info = Buffer.from(`WhatsApp ${mediaTypeLabel} Keys`);
  const prk = crypto.createHmac('sha256', Buffer.alloc(32, 0)).update(mediaKeyBuffer).digest();
  let t = Buffer.alloc(0);
  let okm = Buffer.alloc(0);
  for (let i = 1; okm.length < 112; i++) {
    t = crypto.createHmac('sha256', prk).update(Buffer.concat([t, info, Buffer.from([i])])).digest();
    okm = Buffer.concat([okm, t]);
  }
  const iv = okm.subarray(0, 16);
  const macKey = okm.subarray(48, 80);
  const chunks = [];
  const chunkSize = 64 * 1024;
  for (let offset = 0; offset < encryptedFileBuffer.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize + 16, encryptedFileBuffer.length);
    const slice = encryptedFileBuffer.subarray(offset, end);
    const chunkIv = offset === 0 ? iv : encryptedFileBuffer.subarray(offset - 16, offset);
    const mac = crypto.createHmac('sha256', macKey).update(Buffer.concat([chunkIv, slice])).digest();
    chunks.push(mac.subarray(0, 10));
    if (end >= encryptedFileBuffer.length) break;
  }
  return Buffer.concat(chunks);
}

async function addStickerExif(webpPath, packName = 'LAYLA WORLD', author = '@Layla_world') {
  const img = new WebP.Image();
  await img.load(webpPath);
  const json = {
    'sticker-pack-id': 'com.laylaworld.soundstickers',
    'sticker-pack-name': packName,
    'sticker-pack-publisher': author,
    emojis: ['🔊', '✨']
  };
  const exifAttr = Buffer.from([
    0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  const jsonBuff = Buffer.from(JSON.stringify(json), 'utf8');
  const exif = Buffer.concat([exifAttr, jsonBuff]);
  exif.writeUIntLE(jsonBuff.length, 14, 4);
  img.exif = exif;
  await img.save(webpPath);
}

// حد واتساب للستيكر المتحرك 500KB — نستهدف 440KB بهامش أمان حتى لا يظهر
// «Can't send this sticker because it's too large» عند الحفظ/الإرسال.
// تقليل الحجم بالإطارات والجودة والضغط فقط: الفيديو الكامل يبقى كاملًا
// بشكله (طويل يبقى طويلًا) دون قصّ أو مربع إجباري، والأبعاد آخر حل
// وبنفس النسبة تمامًا (تصغير متناسب لا قصّ).
const MAX_WEBP_BYTES = 440 * 1024;
// الستيكر الصوتي = WebP + صوت opus معًا؛ نبقي مجموعهما تحت 485KB بهامش
// أمان (440+صوت مقطع 12 ثانية ≈512KB قد يتجاوز حد واتساب مجتمعًا).
const MAX_SOUND_STICKER_TOTAL_BYTES = 485 * 1024;
function webpCapForAudio(audioBytes) {
  return Math.max(220 * 1024, Math.min(MAX_WEBP_BYTES, MAX_SOUND_STICKER_TOTAL_BYTES - Math.max(0, audioBytes || 0)));
}
function estimatedAudioBytes(durationSec) {
  return Math.ceil((Math.max(1, Number(durationSec) || 5) + 0.25) * 5200); // opus 40k + حاويات
}
function webpEncodeArgs(q) {
  return ['-vcodec', 'libwebp', '-lossless', '0', '-compression_level', '6',
    '-q:v', String(q), '-loop', '0', '-preset', 'photo', '-threads', '0', '-an'];
}
// يرمّز عبر encode({fps,quality,size}) ويعيد المحاولة حتى يصبح الحجم
// النهائي (بعد EXIF) تحت الحد — أو يرمي خطأ واضحًا بدل نشر ستيكر كبير
// يرفضه واتساب. الوضوح أولًا: q ثم fps، والأبعاد آخر حل.
async function fitWebpUnderCap(encode, outPath, initial, capBytes = MAX_WEBP_BYTES) {
  // الوضوح أولًا وملء ميزانية الحجم: نبدأ بجودة عالية، وعند التجاوز
  // نخفّض الإطارات قبل الجودة (وضوح كل إطار أهم من النعومة)، والأبعاد
  // آخر حل وبنفس النسبة. وعندما يكون الناتج أصغر بكثير من الحد نرفع
  // الجودة مرة لاستغلال الميزانية بدل تركها فارغة (كان سبب ضعف الوضوح).
  let { fps, quality, size } = initial;
  const fpsFloor = Math.min(initial.fpsFloor || 5, 5); // لا نحبس الإطارات فوق 5 عند الحاجة القصوى
  let lastSize = Infinity;
  let best = null; // أفضل نسخة تحت الحد {path, bytes, fps, quality, size}
  const bestPath = outPath + '.best.webp';
  let raised = false;
  for (let attempt = 0; attempt < 20; attempt++) {
    await encode({ fps, quality, size });
    await addStickerExif(outPath); // EXIF قبل فحص الحجم النهائي
    lastSize = fs.statSync(outPath).size;
    if (lastSize <= capBytes) {
      if (!best || quality > best.quality) {
        fs.copyFileSync(outPath, bestPath);
        best = { bytes: lastSize, fps, quality, size };
      }
      const fill = lastSize / capBytes;
      if (!raised && fill < 0.92 && quality < 88 && attempt < 16) {
        // ميزانية فارغة: ارفعي الجودة بحذر (منحنى WebP حاد فوق 80)
        raised = true;
        const bump = Math.max(4, Math.min(14, Math.round((0.92 / fill - 1) * 22)));
        quality = Math.min(88, quality + bump);
        console.log(`[sticker-size] ${lastSize} bytes under cap, raising q to ${quality} for clarity`);
        continue;
      }
      fs.copyFileSync(bestPath, outPath);
      try { fs.unlinkSync(bestPath); } catch {}
      return { ...best, attempts: attempt + 1 };
    }
    const ratio = capBytes / lastSize;
    console.log(`[sticker-size] attempt ${attempt + 1}: ${lastSize} bytes (fps=${fps} q=${quality} size=${size}) > cap ${capBytes}`);
    if (best && raised) {
      // الرفع تجاوز الحد: نرجع لأفضل نسخة تحت الحد بدل خفض جديد
      fs.copyFileSync(bestPath, outPath);
      try { fs.unlinkSync(bestPath); } catch {}
      return { ...best, attempts: attempt + 1 };
    }
    // خفض حاسم محسوب من نسبة التجاوز: المحتوى المفصّل/المحبّب (مثل ريل
    // رسوم يتحرك كاملًا) قد يبدأ بملايين البايتات، والخطوات الصغيرة كانت
    // تستنفد المحاولات فوق الحد بقليل. نخفض الإطارات والجودة والأبعاد
    // معًا بقدر التجاوز، مع ضمان تقدّم فعلي كل محاولة وحدود دنيا آمنة.
    const prev = { fps, quality, size };
    if (ratio > 0.82 && quality > 40) {
      quality = Math.max(40, Math.floor(quality * Math.pow(ratio, 0.9)));
    } else {
      if (fps > 4) fps = Math.max(4, Math.floor(fps * Math.max(0.5, Math.sqrt(ratio))));
      if (quality > 24) quality = Math.max(24, Math.floor(quality * Math.pow(ratio, 0.30)));
      if (ratio < 0.45 && size > 256) {
        size = Math.max(256, Math.floor(size * Math.pow(ratio, 0.18) / 16) * 16);
        quality = Math.max(quality, 38); // أبعاد أصغر تسمح بجودة أوضح
      }
    }
    if (fps === prev.fps && quality === prev.quality && size === prev.size) {
      if (fps > 4) fps -= 1;
      else if (quality > 18) quality = Math.max(18, quality - 4);
      else if (size > 256) size = Math.max(256, size - 32);
      else break;
    }
  }
  try { if (fs.existsSync(bestPath)) fs.unlinkSync(bestPath); } catch {}
  const err = new Error('الستيكر كبير جدًا على واتساب حتى بعد الضغط — جرّبي مقطعًا أقصر قليلًا 🌸');
  err.userFriendly = true;
  throw err;
}
// ستيكرات قديمة محفوظة أكبر من الحد: تُضغط قبل إعادة الإرسال (وتُستبدل
// النسخة المحفوظة بالنسخة المضغوطة) حتى يقبلها واتساب، بنفس الشكل كاملًا.
async function ensureStickerSendable(webpPath, oggPath, durationSec = 5) {
  const audioBytes = (oggPath && fs.existsSync(oggPath)) ? fs.statSync(oggPath).size : estimatedAudioBytes(durationSec);
  const capBytes = webpCapForAudio(audioBytes);
  try {
    if (fs.existsSync(webpPath) && fs.statSync(webpPath).size > capBytes) {
      const tmpPath = webpPath + '.fit.webp';
      const dur = Math.max(1, Number(durationSec) || 5);
      const initial = dur > 20 ? { fps: 7, quality: 72, size: 512, fpsFloor: 4 }
        : dur > 12 ? { fps: 8, quality: 78, size: 512, fpsFloor: 5 }
        : { fps: 9, quality: 82, size: 512, fpsFloor: 5 };
      // ffmpeg لا يفك WebP المتحرك (ANIM) — نستخرج الإطارات بـPillow ثم نعيد الترميز
      const framesDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'layla-frames-'));
      try {
        const py = [
          'import sys, json',
          'from PIL import Image',
          'im = Image.open(sys.argv[1])',
          'n = getattr(im, "n_frames", 1)',
          'total = 0',
          'for i in range(n):',
          '    im.seek(i)',
          '    total += im.info.get("duration", 100) or 100',
          '    im.convert("RGBA").save(f"{sys.argv[2]}/frame_{i:04d}.png")',
          'print(json.dumps({"count": n, "totalMs": total}))'
        ].join('\n');
        const { stdout } = await execFileAsync('python3', ['-c', py, webpPath, framesDir]);
        const info = JSON.parse(stdout.trim().split('\n').pop());
        const origFps = Math.max(1, info.count / Math.max(0.1, info.totalMs / 1000));
        initial.fps = Math.max(4, Math.min(initial.fps, Math.ceil(origFps))); // لا إطارات مكررة فوق الأصل
        await fitWebpUnderCap(async ({ fps, quality, size }) => {
          await execFileAsync('ffmpeg', [
            '-y', '-threads', '0', '-framerate', String(origFps), '-i', path.join(framesDir, 'frame_%04d.png'),
            '-vf', `fps=${fps},scale=w='if(gt(iw,ih),min(${size},iw),-2)':h='if(gt(iw,ih),-2,min(${size},ih))':flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuva420p`,
            ...webpEncodeArgs(quality), tmpPath
          ]);
        }, tmpPath, initial, capBytes);
        fs.renameSync(tmpPath, webpPath);
      } finally {
        fs.rmSync(framesDir, { recursive: true, force: true });
      }
    }
    // صوت أوضح وأخف: opus أحادي 40k يكفي تمامًا ويبقى تحت أي حد
    if (oggPath && fs.existsSync(oggPath)) {
      const dur = Math.max(1, Number(durationSec) || 5);
      if (fs.statSync(oggPath).size > dur * 7000) {
        const tmpOgg = oggPath + '.fit.ogg';
        await execFileAsync('ffmpeg', ['-y', '-i', oggPath, '-vn', '-c:a', 'libopus', '-ac', '1', '-b:a', '40k', '-ar', '48000', tmpOgg]);
        fs.renameSync(tmpOgg, oggPath);
      }
    }
  } catch (e) {
    console.error('[ensureStickerSendable]', e.message);
    try { if (fs.existsSync(webpPath + '.fit.webp')) fs.unlinkSync(webpPath + '.fit.webp'); } catch {}
    try { if (oggPath && fs.existsSync(oggPath + '.fit.ogg')) fs.unlinkSync(oggPath + '.fit.ogg'); } catch {}
    // أبدًا لا نرسل النسخة الكبيرة بصمت: واتساب سيرفضها عند الحفظ/الإرسال.
    if (fs.existsSync(webpPath) && fs.statSync(webpPath).size > capBytes) {
      const err = new Error('تعذر ضغط هذا الستيكر لحجم يقبله واتساب — أعيدي إنشاءه من الاستوديو بمقطع أقصر قليلًا 🌸');
      err.userFriendly = true;
      throw err;
    }
  }
}

// relayMessage للقنوات يكتمل عند كتابة الـstanza فقط، ولا يرمي خطأ عند رفض
// الخادم (ACK error مثل 479 أو غياب صلاحية المشرف) — فيُبلَّغ عن نجاح كاذب.
// ننتظر حدث messages.update الحقيقي: SERVER_ACK مع server_id = نُشر فعلًا،
// وERROR = رُفض، ونرمي خطأ واضحًا بدل ادعاء النجاح.
function waitForNewsletterAck(sockInstance, channelJid, messageId, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    if (!sockInstance?.ev?.on) return resolve(null);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('لم يؤكد واتساب نشر الستيكر في القناة (انتهت مهلة التأكيد) — تأكدي أن رقم البوت مشرف في القناة'));
    }, timeoutMs);
    const onUpdate = (updates) => {
      for (const { key, update } of updates || []) {
        if (!key || key.id !== messageId || key.remoteJid !== channelJid) continue;
        if (update?.status === 0) { // WAMessageStatus.ERROR
          cleanup();
          const code = update.messageStubParameters?.[0];
          reject(new Error(`رفض واتساب النشر في القناة${code ? ` (خطأ ${code})` : ''} — تأكدي أن رقم البوت مشرف في القناة`));
          return;
        }
        if (update?.status >= 2) { // SERVER_ACK أو أعلى
          cleanup();
          resolve(update.key?.server_id || key.server_id || true);
          return;
        }
      }
    };
    const cleanup = () => {
      clearTimeout(timer);
      if (typeof sockInstance.ev.off === 'function') sockInstance.ev.off('messages.update', onUpdate);
      else if (typeof sockInstance.ev.removeListener === 'function') sockInstance.ev.removeListener('messages.update', onUpdate);
    };
    sockInstance.ev.on('messages.update', onUpdate);
  });
}

async function sendNativeAudioSticker(sockInstance, targetJid, webpPath, oggPath, durationSec = 5) {
  const isNewsletter = String(targetJid).endsWith('@newsletter');
  const cleanTarget = isNewsletter ? String(targetJid) : jidNormalizedUser(targetJid);
  const myCleanJid = jidNormalizedUser(sockInstance.user.id);
  let verifiedJid = cleanTarget;
  try {
    if (!isNewsletter && !cleanTarget.endsWith('@lid')) {
      const [result] = await sockInstance.onWhatsApp(cleanTarget.split('@')[0]);
      if (result?.exists && result?.jid) verifiedJid = result.jid;
    }
  } catch {}

  // القنوات ليست مشفّرة E2EE: بدون تمرير jid القناة يرفع Baileys الوسائط
  // مشفّرة بمسارات المحادثات (/o1/ + mediaKey) فيسقطها خادم واتساب بصمت
  // (ACK 479) ولا يظهر شيء في القناة. تمرير jid يجعله يرفعها خامًا بمسارات
  // /newsletter/newsletter-sticker و/newsletter/newsletter-audio مع media handle.
  const prepareOpts = isNewsletter
    ? { upload: sockInstance.waUploadToServer, jid: cleanTarget }
    : { upload: sockInstance.waUploadToServer };
  const [stickerMedia, audioMedia] = await Promise.all([
    prepareWAMessageMedia({ sticker: { url: webpPath }, isAnimated: true }, prepareOpts),
    prepareWAMessageMedia({ audio: { url: oggPath }, mimetype: 'audio/ogg; codecs=opus', ptt: false }, prepareOpts)
  ]);

  const stickerMsg = stickerMedia.stickerMessage;
  const audioMsg = audioMedia.audioMessage;
  const nowSec = Math.floor(Date.now() / 1000);
  const finalSeconds = Math.max(1, Math.ceil(durationSec));

  let sidecarBuf = isNewsletter ? null : audioMsg.streamingSidecar;
  if (!isNewsletter && (!sidecarBuf || sidecarBuf.length === 0)) {
    try {
      const encAudioRes = await fetch(audioMsg.url);
      if (encAudioRes.ok) {
        const encAudioBuf = Buffer.from(await encAudioRes.arrayBuffer());
        sidecarBuf = computeSidecar(encAudioBuf, Buffer.from(audioMsg.mediaKey), 'Audio');
      }
    } catch {}
  }

  // نسخة القناة: حقول خام فقط — أي mediaKey/fileEncSha256/contextInfo E2EE
  // أو streamingSidecar يجعل الخادم/العميل يبحث عن مفاتيح فك تشفير غير موجودة.
  const cleanAudioMsg = isNewsletter
    ? {
        url: audioMsg.url,
        mimetype: 'audio/ogg; codecs=opus',
        fileSha256: audioMsg.fileSha256,
        fileLength: audioMsg.fileLength,
        seconds: finalSeconds,
        directPath: audioMsg.directPath
      }
    : {
        url: audioMsg.url,
        mimetype: 'audio/ogg; codecs=opus',
        fileSha256: audioMsg.fileSha256,
        fileLength: audioMsg.fileLength,
        seconds: finalSeconds,
        mediaKey: audioMsg.mediaKey,
        fileEncSha256: audioMsg.fileEncSha256,
        directPath: audioMsg.directPath,
        mediaKeyTimestamp: stickerMsg.mediaKeyTimestamp || nowSec,
        contextInfo: { mediaDomainInfo: { mediaKeyDomain: 'MEDIA_KEY_DOMAIN_E2EE', e2EeMediaKey: audioMsg.mediaKey } }
      };
  if (sidecarBuf && sidecarBuf.length > 0) cleanAudioMsg.streamingSidecar = sidecarBuf;

  if (isNewsletter) {
    delete stickerMsg.mediaKey;
    delete stickerMsg.fileEncSha256;
    delete stickerMsg.mediaKeyTimestamp;
  }
  stickerMsg.isAnimated = true;
  try {
    const dims = getWebpDimensions(webpPath) || await getVideoDimensions(webpPath);
    if (dims.width > 0 && dims.height > 0) { stickerMsg.width = dims.width; stickerMsg.height = dims.height; }
  } catch {}
  stickerMsg.stickerSentTs = Date.now().toString();
  stickerMsg.audioMessage = cleanAudioMsg;

  const waMessage = generateWAMessageFromContent(
    verifiedJid,
    { audioStickerMessage: { message: { stickerMessage: stickerMsg } } },
    { userJid: myCleanJid }
  );
  if (isNewsletter) {
    // سجّل مستمع التأكيد قبل الإرسال حتى لا يفوتنا ACK سريع،
    // ولا نعلن النجاح إلا بعد تأكيد الخادم الفعلي.
    const ackPromise = waitForNewsletterAck(sockInstance, verifiedJid, waMessage.key.id);
    ackPromise.catch(() => {}); // يمنع unhandled rejection إن فشل relay نفسه أولًا
    await sockInstance.relayMessage(verifiedJid, waMessage.message, { messageId: waMessage.key.id });
    waMessage.key.server_id = await ackPromise;
  } else {
    await sockInstance.relayMessage(verifiedJid, waMessage.message, { messageId: waMessage.key.id });
  }
  return waMessage;
}

async function connectToWhatsApp() {
  try {
    if (sock) { try { sock.ev.removeAllListeners(); } catch {} }
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
    const { version } = await fetchLatestBaileysVersion();
    sock = makeWASocket({
      version,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      auth: state,
      browser: Browsers.ubuntu('Chrome'),
      syncFullHistory: false
    });
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('messages.upsert', async ({ messages }) => {
      for (const msg of messages) {
        if (!msg.message) continue;
        const rawFrom = msg.key.remoteJid;
        const replyJid = msg.key.remoteJidAlt || rawFrom;
        if (!rawFrom || rawFrom.endsWith('@g.us') || rawFrom.endsWith('@newsletter') || rawFrom === 'status@broadcast') continue;

        const innerMsg =
          msg.message.deviceSentMessage?.message ||
          msg.message.ephemeralMessage?.message ||
          msg.message.viewOnceMessage?.message ||
          msg.message.viewOnceMessageV2?.message ||
          msg.message.viewOnceMessageV2Extension?.message ||
          msg.message;
        const text = (innerMsg?.conversation || innerMsg?.extendedTextMessage?.text || '').trim();
        if (!text) continue;

        if (text === 'اخر' || text === 'آخر' || text.toLowerCase() === 'last') {
          const db = readDB();
          if (!db.length) {
            await sock.sendMessage(replyJid, { text: 'لا توجد ستيكرات محفوظة في الموقع بعد.' }, { quoted: msg });
            continue;
          }
          const targetItem = db[db.length - 1];
          const sPath = path.join(STICKERS_DIR, `${targetItem.id}.webp`);
          const oPath = path.join(AUDIO_DIR, `${targetItem.id}.ogg`);
          if (fs.existsSync(sPath) && fs.existsSync(oPath)) {
            try {
              await sendNativeAudioSticker(sock, replyJid, sPath, oPath, targetItem.duration || 5);
            } catch (e) {
              await sock.sendMessage(replyJid, { text: '⚠️ ' + e.message }, { quoted: msg });
            }
          }
        }
      }
    });

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) { currentQR = qr; waStatus = 'qr'; }
      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        waStatus = 'disconnected';
        currentQR = null;
        if (statusCode !== DisconnectReason.loggedOut) setTimeout(() => connectToWhatsApp(), 4000);
      } else if (connection === 'open') {
        waStatus = 'connected';
        currentQR = null;
        connectedPhone = sock.user?.id?.split(':')[0] || null;
      }
    });
  } catch (err) {
    console.error('WA Init Error:', err);
    waStatus = 'disconnected';
  }
}


app.post('/api/verify-admin', (req, res) => {
  if (isAdminRequest(req)) {
    setAdminCookie(req, res); // issue/refresh the long-lived session cookie
    return res.json({ success: true, admin: true });
  }
  return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
});

app.get('/api/admin-session', (req, res) => {
  const admin = hasValidAdminCookie(req);
  if (admin) setAdminCookie(req, res); // sliding renewal on each visit
  res.json({ admin });
});

app.post('/api/admin-logout', (req, res) => {
  clearAdminCookie(res);
  res.json({ success: true });
});

app.get('/api/wa-info', (req, res) => {
  res.json({ status: waStatus, qr: currentQR, phone: connectedPhone, channelUrl: CHANNEL_URL, channelName: CHANNEL_NAME });
});

app.post('/api/pair-phone', async (req, res) => {
  try {
    const { password, phone } = req.body;
    if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
    if (!phone) return res.status(400).json({ error: 'أدخلي رقم الهاتف' });
    if (!sock) await connectToWhatsApp();
    await new Promise((r) => setTimeout(r, 2000));
    const cleanPhone = phone.replace(/[^0-9]/g, '');
    const rawCode = await sock.requestPairingCode(cleanPhone);
    const formattedCode = rawCode?.match(/.{1,4}/g)?.join('-') || rawCode;
    res.json({ success: true, code: formattedCode });
  } catch (err) {
    res.status(500).json({ error: 'تعذر توليد الكود: ' + err.message });
  }
});

app.post('/api/wa-reset', async (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  try { if (sock) await sock.logout(); } catch {}
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  waStatus = 'disconnected';
  currentQR = null;
  connectedPhone = null;
  connectToWhatsApp();
  res.json({ success: true });
});

app.post('/api/fetch-url', async (req, res) => {
  try {
    const { url, password } = req.body;
    if (!isAdminRequest(req) && authRateLimited(`fetch:${getIdentity(req, res).hash}`)) {
      return res.status(429).json({ error: 'محاولات كثيرة، انتظري قليلًا ثم حاولي مجددًا' });
    }
    if (!url) return res.status(400).json({ error: 'أدخلي الرابط' });
    const tempFileName = `${Date.now()}_social.mp4`;
    const outPath = path.join(UPLOADS_DIR, tempFileName);
    await downloadCompatibleSocialVideo(url, outPath);
    res.json({ success: true, tempFileName, previewUrl: `/temp/${tempFileName}` });
  } catch (err) {
    console.error('[fetch-url]', err.message);
    res.status(500).json({ error: publicErrorMessage(err, 'تعذر جلب الفيديو من هذا الرابط حاليًا. ' + FETCH_SUGGESTION) });
  }
});

app.post('/api/save-direct-video', async (req, res) => {
  try {
    const { videoUrl, password } = req.body;
    if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
    if (!videoUrl) return res.status(400).json({ error: 'الرابط غير صالح' });
    const tempFileName = `${Date.now()}_direct.mp4`;
    const rawPath = path.join(UPLOADS_DIR, tempFileName + '.raw.mp4');
    const outPath = path.join(UPLOADS_DIR, tempFileName);
    const vidRes = await fetch(videoUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15' }
    });
    if (!vidRes.ok) throw new Error('تعذر تنزيل ملف الفيديو');
    fs.writeFileSync(rawPath, Buffer.from(await vidRes.arrayBuffer()));
    await execFileAsync('ffmpeg', [
      '-y', '-i', rawPath, '-c:v', 'libx264', '-preset', 'faster', '-crf', '18', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', outPath
    ]);
    if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
    res.json({ success: true, tempFileName, previewUrl: `/temp/${tempFileName}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/stickers', (req, res) => {
  const visitorHash = getIdentity(req, res).hash;
  const db = readNormalizedDB();
  res.json([...db].reverse().map((item) => publicSticker(item, visitorHash)));
});

// Real likes: one per visitor. Press = like, press again = unlike.
// Repeated pressing can never inflate the count beyond 1 per visitor.
app.post('/api/like/:id', (req, res) => {
  const visitorHash = getIdentity(req, res).hash;
  if (countActionTooFast(`like:${visitorHash}:${req.params.id}`)) {
    return res.status(429).json({ error: 'مهلًا قليلًا' });
  }
  const db = readNormalizedDB();
  const item = db.find((s) => String(s.id) === String(req.params.id));
  if (!item) return res.status(404).json({ error: 'غير موجود' });
  const idx = item.likedBy.indexOf(visitorHash);
  let liked;
  if (idx >= 0) { item.likedBy.splice(idx, 1); liked = false; }
  else { item.likedBy.push(visitorHash); liked = true; }
  normalizeStickerCounts(item);
  writeDB(db);
  res.json({ success: true, likes: item.likes, liked });
});

// Real views: one per visitor per sticker, however often they replay it.
app.post('/api/view/:id', (req, res) => {
  const visitorHash = getIdentity(req, res).hash;
  if (countActionTooFast(`view:${visitorHash}:${req.params.id}`)) {
    return res.status(429).json({ error: 'مهلًا قليلًا' });
  }
  const db = readNormalizedDB();
  const item = db.find((s) => String(s.id) === String(req.params.id));
  if (!item) return res.status(404).json({ error: 'غير موجود' });
  const alreadyViewed = item.viewedBy.includes(visitorHash);
  if (!alreadyViewed) {
    item.viewedBy.push(visitorHash);
    normalizeStickerCounts(item);
    writeDB(db);
  }
  res.json({ success: true, views: item.views, viewed: true, alreadyViewed });
});

// Personal favorites: per-visitor (same anonymous cookie), toggle ⭐.
// Favorites are private to the visitor; no public count is exposed.
app.post('/api/favorite/:id', (req, res) => {
  const visitorHash = getIdentity(req, res).hash;
  if (countActionTooFast(`favorite:${visitorHash}:${req.params.id}`)) {
    return res.status(429).json({ error: 'مهلًا قليلًا' });
  }
  const db = readNormalizedDB();
  const item = db.find((s) => String(s.id) === String(req.params.id));
  if (!item) return res.status(404).json({ error: 'غير موجود' });
  const idx = item.favoritedBy.indexOf(visitorHash);
  let favorite;
  if (idx >= 0) { item.favoritedBy.splice(idx, 1); favorite = false; }
  else { item.favoritedBy.push(visitorHash); favorite = true; }
  writeDB(db);
  res.json({ success: true, favorite });
});

app.post('/api/resend/:id', async (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  const db = readDB();
  const item = db.find((s) => s.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'الستيكر غير موجود' });
  if (!sock || waStatus !== 'connected' || !sock.user?.id) return res.status(400).json({ error: 'البوت غير متصل بالواتساب حالياً' });
  const sPath = path.join(STICKERS_DIR, `${item.id}.webp`);
  const oPath = path.join(AUDIO_DIR, `${item.id}.ogg`);
  if (!fs.existsSync(sPath) || !fs.existsSync(oPath)) return res.status(404).json({ error: 'ملفات الستيكر غير موجودة' });
  const destinations = parseDestinations(req.body);
  if (destinations.explicit && !destinations.phone && !destinations.channel) {
    return res.status(400).json({ error: 'اختاري وجهة إرسال واحدة على الأقل: رقمكِ أو القناة' });
  }
  if (!destinations.explicit) destinations.phone = true;
  try {
    const results = await sendToDestinations(sock, destinations, sPath, oPath, item.duration || 5);
    if (results.channel?.msgId) { item.channelMsgId = results.channel.msgId; writeDB(db); }
    const anyOk = Object.values(results).some((r) => r.ok);
    res.status(anyOk ? 200 : 500).json({
      success: anyOk,
      destinations: results,
      deliveryNote: destinationsNote(results, true).trim(),
      error: anyOk ? undefined : 'فشل الإرسال إلى كل الوجهات المختارة'
    });
  } catch (err) {
    res.status(500).json({ error: 'فشل الإرسال: ' + err.message });
  }
});

app.post('/api/delete/:id', (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  const db = readDB();
  const index = db.findIndex((s) => s.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'الستيكر غير موجود' });
  const [removed] = db.splice(index, 1);
  writeDB(db);
  [path.join(STICKERS_DIR, `${removed.id}.webp`), path.join(AUDIO_DIR, `${removed.id}.ogg`), path.join(AUDIO_DIR, `${removed.id}.m4a`)]
    .forEach((p) => { try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch {} });
  res.json({ success: true });
});


// ---- Member account endpoints ----
app.post('/api/auth/register', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const displayName = String(req.body?.displayName || '').trim().slice(0, 40);
  if (authRateLimited(`register:${req.ip}`)) return res.status(429).json({ error: 'محاولات كثيرة، انتظري قليلًا ثم حاولي مجددًا' });
  if (!/^[\p{L}\p{N}_.-]{3,24}$/u.test(username)) return res.status(400).json({ error: 'اسم المستخدم من 3 إلى 24 حرفًا أو رقمًا دون مسافات' });
  if (password.length < 6) return res.status(400).json({ error: 'كلمة المرور 6 أحرف على الأقل' });
  const users = readUsers();
  if (users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
    return res.status(409).json({ error: 'اسم المستخدم هذا مسجّل من قبل، جرّبي اسمًا آخر' });
  }
  const salt = crypto.randomBytes(16).toString('hex');
  const user = {
    id: crypto.randomUUID(), username, displayName: displayName || username,
    salt, passwordHash: hashPassword(password, salt),
    createdAt: new Date().toISOString(), disabled: false, sessions: []
  };
  issueMemberSession(req, res, user);
  users.push(user);
  writeUsers(users);
  mergeGuestIdentity(req, crypto.createHash('sha256').update(`layla-world-member:${user.id}`).digest('hex'));
  res.json({ success: true, user: publicUser(user) });
});

app.post('/api/auth/login', (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (authRateLimited(`login:${req.ip}:${username.toLowerCase()}`)) return res.status(429).json({ error: 'محاولات كثيرة، انتظري قليلًا ثم حاولي مجددًا' });
  const users = readUsers();
  const user = users.find((u) => u.username.toLowerCase() === username.toLowerCase());
  if (!user || user.disabled || !verifyPassword(password, user)) {
    return res.status(401).json({ error: 'اسم المستخدم أو كلمة المرور غير صحيحة' });
  }
  issueMemberSession(req, res, user);
  writeUsers(users);
  mergeGuestIdentity(req, crypto.createHash('sha256').update(`layla-world-member:${user.id}`).digest('hex'));
  res.json({ success: true, user: publicUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  const token = parseCookies(req)[MEMBER_COOKIE_NAME];
  if (token) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const users = readUsers();
    let changed = false;
    for (const u of users) {
      const before = (u.sessions || []).length;
      u.sessions = (u.sessions || []).filter((x) => x.tokenHash !== tokenHash);
      if (u.sessions.length !== before) changed = true;
    }
    if (changed) writeUsers(users);
  }
  res.append('Set-Cookie', `${MEMBER_COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax`);
  res.json({ success: true });
});

app.get('/api/auth/me', (req, res) => {
  res.json({ user: publicUser(getMember(req)) });
});

// ---- Google sign-in (OAuth 2.0 authorization code, no extra deps) ----
// Enabled only when GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET are set
// (Railway variables). Until then the button explains setup is needed.
const GOOGLE_STATE_COOKIE = 'layla_google_state';
function googleConfig() {
  return {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    redirectUri: process.env.GOOGLE_REDIRECT_URI
      || 'https://layla-world-bot-production.up.railway.app/api/auth/google/callback',
    authUrl: process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    userinfoUrl: process.env.GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo'
  };
}
function googleEnabled() { const c = googleConfig(); return !!(c.clientId && c.clientSecret); }

app.get('/api/auth/config', (req, res) => {
  res.json({ googleEnabled: googleEnabled() });
});

app.get('/api/auth/google', (req, res) => {
  if (!googleEnabled()) return res.redirect('/?google=setup#account');
  const c = googleConfig();
  const state = crypto.randomBytes(24).toString('hex');
  const secure = req.secure || req.headers?.['x-forwarded-proto'] === 'https';
  res.append('Set-Cookie',
    `${GOOGLE_STATE_COOKIE}=${state}; Max-Age=600; Path=/api/auth/google; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
  const params = new URLSearchParams({
    client_id: c.clientId, redirect_uri: c.redirectUri, response_type: 'code',
    scope: 'openid email profile', state, prompt: 'select_account'
  });
  res.redirect(`${c.authUrl}?${params.toString()}`);
});

app.get('/api/auth/google/callback', async (req, res) => {
  const fail = () => res.redirect('/?google=error#account');
  try {
    if (!googleEnabled()) return res.redirect('/?google=setup#account');
    const c = googleConfig();
    const state = String(req.query.state || '');
    const cookieState = parseCookies(req)[GOOGLE_STATE_COOKIE] || '';
    res.append('Set-Cookie', `${GOOGLE_STATE_COOKIE}=; Max-Age=0; Path=/api/auth/google; HttpOnly; SameSite=Lax`);
    if (!state || state.length !== cookieState.length
      || !crypto.timingSafeEqual(Buffer.from(state), Buffer.from(cookieState))) return fail();
    const code = String(req.query.code || '');
    if (!code) return fail();
    const tokenRes = await fetch(c.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: c.clientId, client_secret: c.clientSecret,
        redirect_uri: c.redirectUri, grant_type: 'authorization_code'
      }).toString()
    });
    if (!tokenRes.ok) return fail();
    const token = await tokenRes.json().catch(() => ({}));
    if (!token.access_token) return fail();
    const infoRes = await fetch(c.userinfoUrl, {
      headers: { Authorization: `Bearer ${token.access_token}` }
    });
    if (!infoRes.ok) return fail();
    const info = await infoRes.json().catch(() => ({}));
    const googleId = String(info.sub || '');
    if (!googleId) return fail();
    const email = String(info.email || '').trim().toLowerCase();
    const displayName = String(info.name || '').trim().slice(0, 40);
    const users = readUsers();
    let user = users.find((u) => u.googleId === googleId);
    if (!user && email && info.email_verified) {
      // Safe link: same verified email as an existing member account.
      user = users.find((u) => (u.email || '').toLowerCase() === email);
      if (user) user.googleId = googleId;
    }
    if (!user) {
      let base = (email.split('@')[0] || displayName || 'member')
        .replace(/[^\p{L}\p{N}_.-]+/gu, '').slice(0, 20) || 'member';
      if (base.length < 3) base = `${base}member`.slice(0, 20);
      let username = base; let n = 1;
      while (users.some((u) => u.username.toLowerCase() === username.toLowerCase())) {
        n += 1; username = `${base.slice(0, 18)}${n}`;
      }
      user = {
        id: crypto.randomUUID(), username, displayName: displayName || username,
        email, googleId, salt: null, passwordHash: null,
        createdAt: new Date().toISOString(), disabled: false, sessions: []
      };
      users.push(user);
    }
    if (user.disabled) return fail();
    if (displayName && !user.displayName) user.displayName = displayName;
    if (email && !user.email) user.email = email;
    issueMemberSession(req, res, user);
    writeUsers(users);
    mergeGuestIdentity(req, crypto.createHash('sha256').update(`layla-world-member:${user.id}`).digest('hex'));
    res.redirect('/?google=success#account');
  } catch { return fail(); }
});

// Own stickers: approved (in gallery) + pending (awaiting approval).
app.get('/api/my-stickers', (req, res) => {
  const member = getMember(req);
  if (!member) return res.status(401).json({ error: 'سجّلي الدخول أولاً' });
  const { hash } = getIdentity(req, res);
  const approved = readNormalizedDB().filter((i) => i.memberId === member.id)
    .reverse().map((i) => ({ ...publicSticker(i, hash), status: 'approved' }));
  const pending = cleanupPending().filter((i) => i.memberId === member.id)
    .reverse().map((i) => ({
      id: i.id, title: i.title, category: i.category, createdAt: i.createdAt, status: 'pending',
      stickerUrl: `/api/pending/${i.id}/file/sticker`, audioUrl: `/api/pending/${i.id}/file/audio`
    }));
  res.json({ approved, pending });
});

// ---- Pending submissions (admin approval) ----
app.get('/api/pending', (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  const list = cleanupPending().slice().reverse().map((i) => ({
    id: i.id, title: i.title, category: i.category, submitterName: i.submitterName || '',
    memberUsername: i.memberUsername || '', createdAt: i.createdAt, duration: i.duration,
    stickerUrl: `/api/pending/${i.id}/file/sticker`, audioUrl: `/api/pending/${i.id}/file/audio`
  }));
  res.json(list);
});

app.get('/api/pending/:id/file/:kind', (req, res) => {
  const item = readPending().find((i) => String(i.id) === String(req.params.id));
  if (!item) return res.status(404).json({ error: 'غير موجود' });
  const member = getMember(req);
  const ownPending = member && item.memberId === member.id;
  if (!isAdminRequest(req) && !ownPending) return res.status(401).json({ error: 'غير مصرّح' });
  const file = req.params.kind === 'audio' ? `${item.id}.m4a` : `${item.id}.webp`;
  const filePath = path.join(PENDING_DIR, file);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'الملف غير موجود' });
  res.sendFile(filePath);
});

app.post('/api/pending/:id/approve', async (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  const pending = cleanupPending();
  const idx = pending.findIndex((i) => String(i.id) === String(req.params.id));
  if (idx < 0) return res.status(404).json({ error: 'الستيكر غير موجود' });
  const [item] = pending.splice(idx, 1);
  const destinations = parseDestinations(req.body || {});
  if (destinations.explicit && !destinations.phone && !destinations.channel) {
    return res.status(400).json({ error: 'اختاري وجهة إرسال واحدة على الأقل: رقمكِ أو القناة' });
  }
  if (!destinations.explicit) { destinations.phone = true; destinations.channel = true; }
  const newId = Date.now().toString();
  const move = (from, to) => { if (fs.existsSync(from)) fs.renameSync(from, to); };
  move(path.join(PENDING_DIR, `${item.id}.webp`), path.join(STICKERS_DIR, `${newId}.webp`));
  move(path.join(PENDING_DIR, `${item.id}.ogg`), path.join(AUDIO_DIR, `${newId}.ogg`));
  move(path.join(PENDING_DIR, `${item.id}.m4a`), path.join(AUDIO_DIR, `${newId}.m4a`));
  const editTitle = String(req.body?.title || '').trim().slice(0, 80);
  const editCategory = String(req.body?.category || '').trim();
  const galleryItem = {
    id: newId, title: editTitle || item.title,
    category: STICKER_CATEGORIES.includes(editCategory) ? editCategory : item.category,
    stickerUrl: `/stickers/${newId}.webp`, audioUrl: `/audio/${newId}.m4a`,
    duration: item.duration || 5, likes: 0, views: 0, baseLikes: 0, baseViews: 0,
    likedBy: [], favoritedBy: [], viewedBy: [],
    submitterName: item.submitterName || '', memberId: item.memberId || null,
    memberUsername: item.memberUsername || '', createdAt: new Date().toISOString()
  };
  const db = readDB();
  db.push(galleryItem);
  writeDB(db);
  writePending(pending);
  let deliveryResults = {};
  const botConnected = Boolean(sock && waStatus === 'connected' && sock.user?.id);
  if (botConnected) {
    deliveryResults = await sendToDestinations(sock, destinations,
      path.join(STICKERS_DIR, `${newId}.webp`), path.join(AUDIO_DIR, `${newId}.ogg`), galleryItem.duration);
  }
  if (deliveryResults.channel?.msgId) { galleryItem.channelMsgId = deliveryResults.channel.msgId; writeDB(db); }
  res.json({ success: true, item: publicSticker(galleryItem, null), deliveryNote: destinationsNote(deliveryResults, botConnected), destinations: deliveryResults });
});

app.post('/api/pending/:id/reject', (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  const pending = readPending();
  const idx = pending.findIndex((i) => String(i.id) === String(req.params.id));
  if (idx < 0) return res.status(404).json({ error: 'الستيكر غير موجود' });
  const [item] = pending.splice(idx, 1);
  [`${item.id}.webp`, `${item.id}.ogg`, `${item.id}.m4a`].forEach((f) => {
    try { fs.unlinkSync(path.join(PENDING_DIR, f)); } catch {}
  });
  writePending(pending);
  res.json({ success: true });
});


// ---- Admin edit: move sticker to correct قسم + fix title ----
app.post('/api/edit/:id', (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  const db = readNormalizedDB();
  const item = db.find((x) => String(x.id) === String(req.params.id));
  if (!item) return res.status(404).json({ error: 'الستيكر غير موجود' });
  const title = String(req.body?.title || '').trim().slice(0, 80);
  const category = String(req.body?.category || '').trim();
  if (title) item.title = title;
  if (category) {
    if (!STICKER_CATEGORIES.includes(category)) return res.status(400).json({ error: 'قسم غير صالح' });
    item.category = category;
  }
  writeDB(db);
  res.json({ success: true, item: publicSticker(item, getIdentity(req, res).hash) });
});

// ---- Reports ----
app.post('/api/report/:id', (req, res) => {
  const { hash, member } = getIdentity(req, res);
  if (countActionTooFast(`report:${hash}:${req.params.id}`)) return res.status(429).json({ error: 'مهلًا قليلًا' });
  const item = readDB().find((s) => String(s.id) === String(req.params.id));
  if (!item) return res.status(404).json({ error: 'غير موجود' });
  const reports = readReports();
  if (reports.some((r) => String(r.stickerId) === String(item.id) && r.reporterHash === hash && r.status === 'open')) {
    return res.json({ success: true, alreadyReported: true });
  }
  reports.push({
    id: crypto.randomUUID(), stickerId: String(item.id), stickerTitle: item.title || '',
    reason: String(req.body?.reason || '').trim().slice(0, 200),
    reporterHash: hash, memberUsername: member ? member.username : '',
    status: 'open', createdAt: new Date().toISOString()
  });
  writeReports(reports);
  res.json({ success: true });
});

app.get('/api/reports', (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  const db = readDB();
  res.json(readReports().filter((r) => r.status === 'open').slice().reverse().map((r) => {
    const item = db.find((s) => String(s.id) === String(r.stickerId));
    return { id: r.id, stickerId: r.stickerId, stickerTitle: r.stickerTitle, reason: r.reason,
      memberUsername: r.memberUsername, createdAt: r.createdAt,
      stickerUrl: item ? item.stickerUrl : '', audioUrl: item ? item.audioUrl : '' };
  }));
});

app.post('/api/reports/:id/dismiss', (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  const reports = readReports();
  const report = reports.find((r) => r.id === req.params.id);
  if (!report) return res.status(404).json({ error: 'غير موجود' });
  report.status = 'dismissed';
  writeReports(reports);
  res.json({ success: true });
});

// ---- Admin member list ----
app.get('/api/admin/members', (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  res.json(readUsers().map((u) => ({ ...publicUser(u), disabled: Boolean(u.disabled) })));
});
app.post('/api/admin/members/:id/disable', (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  const users = readUsers();
  const user = users.find((u) => u.id === req.params.id);
  if (!user) return res.status(404).json({ error: 'غير موجود' });
  user.disabled = !user.disabled;
  if (user.disabled) user.sessions = [];
  writeUsers(users);
  res.json({ success: true, disabled: user.disabled });
});
app.post('/api/admin/members/:id/delete', (req, res) => {
  if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  const users = readUsers();
  const idx = users.findIndex((u) => u.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'غير موجود' });
  users.splice(idx, 1);
  writeUsers(users);
  res.json({ success: true });
});

app.post(['/api/publish', '/api/submit'], upload.fields([{ name: 'video', maxCount: 1 }, { name: 'image', maxCount: 1 }, { name: 'audio', maxCount: 1 }]), async (req, res) => {
  try {
    const {
      password, title, category, publishToChannel, sendToPhone, sendToChannel, startTime, endTime, speed,
      cropX, cropY, cropW, cropH, overlayText, textColor, textX, textY,
      frameMode, frameZoom, frameX, frameY, frameBg,
      showWatermark, watermarkText, tempFileName, socialUrl, submitterName
    } = req.body;
    const isSubmit = req.path === '/api/submit';
    const identity = getIdentity(req, res);
    const videoFile = req.files?.video?.[0] || null;
    const imageFile = req.files?.image?.[0] || null;
    const audioFile = req.files?.audio?.[0] || null;
    const voiceMode = Boolean(imageFile && audioFile);
    const cleanupUploads = () => { [videoFile, imageFile, audioFile].forEach((f) => { try { if (f) fs.unlinkSync(f.path); } catch {} }); };

    if (!isSubmit && !isAdminRequest(req)) {
      cleanupUploads();
      return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
    }
    if (isSubmit) {
      const pending = cleanupPending();
      if (pending.filter((i) => i.visitorHash === identity.hash).length >= 5) {
        cleanupUploads();
        return res.status(429).json({ error: 'لديك 5 ستيكرات بانتظار الموافقة، انتظري موافقة ليلى أولاً 🌸' });
      }
      if (countActionTooFast(`submit-cooldown:${identity.hash}`)) {
        // countActionTooFast window is 150ms; longer cooldown below via timestamp map
      }
      const now = Date.now();
      if (now - (lastSubmitAt.get(identity.hash) || 0) < 5000) {
        cleanupUploads();
        return res.status(429).json({ error: 'مهلًا قليلًا قبل إرسال ستيكر آخر 🌸' });
      }
      lastSubmitAt.set(identity.hash, now);
    }

    const destinations = parseDestinations({ publishToChannel, sendToPhone, sendToChannel });
    if (!isSubmit && destinations.explicit && !destinations.phone && !destinations.channel) {
      cleanupUploads();
      return res.status(400).json({ error: 'اختاري وجهة إرسال واحدة على الأقل: رقمكِ أو القناة' });
    }

    const id = Date.now().toString() + Math.floor(Math.random() * 1000);
    let inputVideoPath = null;
    if (voiceMode) inputVideoPath = imageFile.path;
    else if (videoFile) inputVideoPath = videoFile.path;
    else if (tempFileName) inputVideoPath = path.join(UPLOADS_DIR, path.basename(tempFileName));
    else if (socialUrl) {
      inputVideoPath = path.join(UPLOADS_DIR, `${id}_url.mp4`);
      await downloadCompatibleSocialVideo(socialUrl, inputVideoPath);
    } else { cleanupUploads(); return res.status(400).json({ error: 'يرجى اختيار فيديو أو إدخال رابط' }); }

    const start = Math.max(0, parseFloat(startTime) || 0);
    const end = Math.max(start + 0.5, parseFloat(endTime) || 10);
    const spd = Math.min(Math.max(parseFloat(speed) || 1, 0.5), 2.5);
    const rawDuration = end - start;
    const finalDuration = Math.min(rawDuration / spd, 40);

    const cx = Math.max(0, Math.min(0.95, parseFloat(cropX) || 0));
    const cy = Math.max(0, Math.min(0.95, parseFloat(cropY) || 0));
    const cw = Math.max(0.05, Math.min(1 - cx, parseFloat(cropW) || 1));
    const ch = Math.max(0.05, Math.min(1 - cy, parseFloat(cropH) || 1));

    const stickerFilename = `${id}.webp`;
    const oggFilename = `${id}.ogg`;
    const m4aFilename = `${id}.m4a`;
    const stickerPath = path.join(isSubmit ? PENDING_DIR : STICKERS_DIR, stickerFilename);
    const oggPath = path.join(isSubmit ? PENDING_DIR : AUDIO_DIR, oggFilename);
    const m4aPath = path.join(isSubmit ? PENDING_DIR : AUDIO_DIR, m4aFilename);

    // وضوح أولًا (قياس SSIM على ريل حقيقي ومصدر فوتوغرافي): إطارات أقل
    // بجودة أعلى أوضح بكثير بنفس الحجم (8ث مربع: fps12/q13/SSIM.891
    // ← fps8/q32/.915)، وfitWebpUnderCap يملأ الميزانية ويرفع الجودة.
    let targetFps = 12, targetQuality = 85, targetSize = 512, fpsFloor = 6;
    if (finalDuration > 30) { targetFps = 6; targetQuality = 68; fpsFloor = 4; }
    else if (finalDuration > 20) { targetFps = 7; targetQuality = 72; fpsFloor = 4; }
    else if (finalDuration > 12) { targetFps = 8; targetQuality = 78; fpsFloor = 5; }
    else if (finalDuration > 7) { targetFps = 9; targetQuality = 82; fpsFloor = 5; }
    else if (finalDuration > 4) { targetFps = 10; targetQuality = 84; fpsFloor = 6; }

    const frame = parseFrameParams({ frameMode, frameZoom, frameX, frameY, frameBg });
    let voiceDuration = finalDuration;
    // ترميز WebP: preset picture + compression 3 بنفس q والأبعاد (512) —
    // جودة/وضوح كما هما أو أفضل وحجم أصغر، دون بطء compression 6.
    const webpArgs = webpEncodeArgs;
    if (voiceMode) {
      try {
        const { stdout } = await execFileAsync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', audioFile.path]);
        const d = parseFloat(stdout);
        if (d > 0) voiceDuration = Math.min(d, 40);
      } catch {}
      const imgDims = await getVideoDimensions(imageFile.path);
      // وضع الصوت أيضًا تحت حد واتساب، مع بقاء الصورة كاملة بشكلها
      const encodeVoiceSticker = async ({ fps, quality, size }) => {
        const { outW: vW, outH: vH } = computeOutputDims({ targetSize: size, srcW: imgDims.width, srcH: imgDims.height, cropW: cw, cropH: ch });
        let voiceWmFilter = '';
        if (showWatermark !== 'false') {
          const wmLabel = (watermarkText || '@Layla_world').trim().replace(/[:'\\]/g, '');
          const wmFontSize = Math.max(12, Math.round(Math.min(vW, vH) * 0.04));
          voiceWmFilter = `,drawtext=text='${wmLabel}':fontcolor=white@0.92:fontsize=${wmFontSize}:box=1:boxcolor=black@0.45:boxborderw=4:x=w-text_w-8:y=h-text_h-8`;
        }
        const frames = Math.max(15, Math.round(voiceDuration * fps));
        await execFileAsync('ffmpeg', [
          '-y', '-threads', '0', '-loop', '1', '-i', imageFile.path,
          '-vf', `crop=iw*${cw}:ih*${ch}:iw*${cx}:ih*${cy},scale=${vW * 2}:${vH * 2}:force_original_aspect_ratio=increase,crop=${vW * 2}:${vH * 2},zoompan=z='1+0.10*sin(on/18)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=${vW}x${vH}:fps=${fps}${voiceWmFilter},format=yuva420p`,
          '-t', String(voiceDuration), ...webpArgs(quality), stickerPath
        ]);
      };
      const voiceInitial = voiceDuration > 20 ? { fps: 7, quality: 78, size: 512, fpsFloor: 4 }
        : voiceDuration > 12 ? { fps: 8, quality: 82, size: 512, fpsFloor: 5 }
        : { fps: 10, quality: 88, size: 512, fpsFloor: 6 };
      await Promise.all([
        fitWebpUnderCap(encodeVoiceSticker, stickerPath, voiceInitial, webpCapForAudio(estimatedAudioBytes(voiceDuration))),
        execFileAsync('ffmpeg', ['-y', '-i', audioFile.path, '-vn', '-af', 'apad=pad_dur=0.25', '-t', String(voiceDuration + 0.25), '-c:a', 'libopus', '-ac', '1', '-b:a', '40k', '-ar', '48000', oggPath]),
        execFileAsync('ffmpeg', ['-y', '-i', audioFile.path, '-vn', '-t', String(voiceDuration), '-c:a', 'aac', '-b:a', '96k', m4aPath])
      ]);
      cleanupUploads();
    } else {
    // فحص واحد للأبعاد والصوت معًا بدل فحصين
    const [srcDims, hasAudio] = await Promise.all([getVideoDimensions(inputVideoPath), videoHasAudio(inputVideoPath)]);
    // لا تتجاوز إطارات المصدر أبدًا: ترميز مصدر 6fps بـ12fps يضاعف
    // الإطارات المكررة ويهدر نصف الميزانية (ريل DhAPcCBoRA9 مربع 8ث:
    // fps12 ‏320×320 SSIM.729 ← fps6 ‏448×448 .780 بنفس الحجم).
    if (srcDims.fps > 0) targetFps = Math.max(4, Math.min(targetFps, Math.ceil(srcDims.fps * spd)));
    const encodeSticker = () => fitWebpUnderCap(async ({ fps, quality, size }) => {
      const { graph } = buildStickerFilterGraph({
        targetSize: size, targetFps: fps, spd,
        srcW: srcDims.width, srcH: srcDims.height,
        cx, cy, cw, ch, frame,
        showWatermark, watermarkText, overlayText, textColor, textX, textY
      });
      await execFileAsync('ffmpeg', [
        '-y', '-threads', '0', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath,
        '-t', String(finalDuration), '-filter_complex', graph, '-map', '[out]',
        ...webpArgs(quality), stickerPath
      ]);
    }, stickerPath, { fps: targetFps, quality: targetQuality, size: targetSize, fpsFloor }, webpCapForAudio(estimatedAudioBytes(finalDuration)));
    const encodeAudio = async () => {
      if (hasAudio) {
        await Promise.all([
          execFileAsync('ffmpeg', ['-y', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath, '-vn', '-af', `atempo=${spd},apad=pad_dur=0.25`, '-t', String(finalDuration + 0.25), '-c:a', 'libopus', '-ac', '1', '-b:a', '40k', '-ar', '48000', oggPath]),
          execFileAsync('ffmpeg', ['-y', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath, '-vn', '-af', `atempo=${spd}`, '-t', String(finalDuration), '-c:a', 'aac', '-b:a', '96k', m4aPath])
        ]);
      } else {
        await Promise.all([
          execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000', '-t', String(finalDuration + 0.25), '-c:a', 'libopus', '-b:a', '40k', oggPath]),
          execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=44100', '-t', String(finalDuration), '-c:a', 'aac', '-b:a', '96k', m4aPath])
        ]);
      }
    };
    // ترميز الستيكر واستخراج الصوت بالتوازي (مدخل واحد للقراءة فقط)
    await Promise.all([encodeSticker(), encodeAudio()]);

    if (fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);
    }

    const effectiveDuration = voiceMode ? voiceDuration : finalDuration;
    const item = {
      id,
      title: (title || 'ستيكر صوتي').trim(),
      category: STICKER_CATEGORIES.includes((category || '').trim()) ? category.trim() : 'مضحك',
      stickerUrl: `/stickers/${stickerFilename}`,
      audioUrl: `/audio/${m4aFilename}`,
      duration: Math.max(1, Math.ceil(effectiveDuration)),
      likes: 0,
      views: 0,
      baseLikes: 0,
      baseViews: 0,
      likedBy: [],
      favoritedBy: [],
      viewedBy: [],
      submitterName: identity.member ? (identity.member.displayName || identity.member.username) : String(submitterName || '').trim().slice(0, 40),
      memberId: identity.member ? identity.member.id : null,
      memberUsername: identity.member ? identity.member.username : '',
      createdAt: new Date().toISOString()
    };

    if (isSubmit) {
      const pending = cleanupPending();
      pending.push({ ...item, visitorHash: identity.hash, stickerUrl: undefined, audioUrl: undefined });
      writePending(pending);
      const notification = await notifyPendingSubmission(item);
      return res.json({ success: true, pending: true, id: item.id, notified: notification.ok });
    }

    const db = readDB();
    db.push(item);
    writeDB(db);

    let deliveryResults = {};
    const botConnected = Boolean(sock && waStatus === 'connected' && sock.user?.id);
    if (destinations.phone || destinations.channel) {
      if (botConnected) {
        deliveryResults = await sendToDestinations(sock, destinations, stickerPath, oggPath, item.duration);
      }
    }
    if (deliveryResults.channel?.msgId) { item.channelMsgId = deliveryResults.channel.msgId; writeDB(db); }
    const channelNote = (destinations.phone || destinations.channel)
      ? destinationsNote(deliveryResults, botConnected)
      : '';

    res.json({ success: true, item: publicSticker(item, null), channelNote, deliveryNote: channelNote, destinations: deliveryResults });
  } catch (err) {
    console.error('[publish]', err.message);
    res.status(500).json({ error: err.userFriendly ? err.message : 'حدث خطأ أثناء المعالجة: ' + publicErrorMessage(err) });
  }
});

if (require.main === module) {
  connectToWhatsApp();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`LAYLA WORLD server running on port ${PORT}`);
  });
}

module.exports = {
  app,
  STICKER_CATEGORIES,
  CHANNEL_URL,
  CHANNEL_NAME,
  parseDestinations,
  resolveChannelJid,
  sendToDestinations,
  sendNativeAudioSticker,
  waitForNewsletterAck,
  destinationsNote,
  parseFrameParams,
  friendlyFetchError,
  canonicalSocialUrl,
  publicErrorMessage,
  downloadCompatibleSocialVideo,
  computeFrameGeometry,
  computeOutputDims,
  buildStickerFilterGraph,
  MAX_WEBP_BYTES,
  MAX_SOUND_STICKER_TOTAL_BYTES,
  webpCapForAudio,
  estimatedAudioBytes,
  fitWebpUnderCap,
  ensureStickerSendable,
  webpEncodeArgs,
  getVideoDimensions,
  getWebpDimensions,
  notifyPendingSubmission,
  cleanupPending,
  PENDING_DIR,
  PENDING_FILE,
  REPORTS_FILE,
  USERS_FILE,
  DATA_DIR,
  DB_FILE,
  AUTH_DIR,
  STICKERS_DIR,
  AUDIO_DIR,
  _resetChannelCache: () => { cachedChannelJid = null; }
};
// END OF SERVER.JS
