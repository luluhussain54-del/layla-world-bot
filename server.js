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

[DATA_DIR, UPLOADS_DIR, STICKERS_DIR, AUDIO_DIR, AUTH_DIR].forEach((dir) => {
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
  const results = {};
  if (destinations.phone) {
    try {
      await sendFn(sockInstance, getPersonalTargetJid(), webpPath, oggPath, durationSec);
      results.phone = { ok: true };
    } catch (err) {
      results.phone = { ok: false, error: err.message };
    }
  }
  if (destinations.channel) {
    try {
      const channelJid = await resolveChannelJid(sockInstance);
      await sendFn(sockInstance, channelJid, webpPath, oggPath, durationSec);
      results.channel = { ok: true };
    } catch (err) {
      results.channel = { ok: false, error: err.message };
    }
  }
  return results;
}

function destinationsNote(results, botConnected) {
  if (!botConnected) return '\n(تم الحفظ في المعرض — اربطي الواتساب أولاً للإرسال التلقائي)';
  const lines = [];
  if (results.phone) lines.push(results.phone.ok ? '✅ وصل الستيكر الصوتي إلى رقمكِ' : `⚠️ تعذر الإرسال إلى رقمكِ: ${results.phone.error}`);
  if (results.channel) lines.push(results.channel.ok ? `✅ وصل الستيكر الصوتي إلى قناة ${CHANNEL_NAME}` : `⚠️ تعذر الإرسال إلى القناة: ${results.channel.error}`);
  return lines.length ? '\n' + lines.join('\n') : '';
}

async function resolveAndCleanUrl(rawUrl) {
  let target = rawUrl.trim();
  try {
    if (target.includes('/share/') || target.includes('vm.tiktok.com') || target.includes('vt.tiktok.com')) {
      const headRes = await fetch(target, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
        }
      });
      if (headRes.url) target = headRes.url;
    }
    const u = new URL(target);
    ['igsh', 'igshid', 'hvrq', 'utm_source', 'utm_medium', 'utm_campaign', 'fbclid', 'si'].forEach((p) => {
      u.searchParams.delete(p);
    });
    return u.toString();
  } catch {
    return target;
  }
}

async function fetchViaFallbackApi(cleanedUrl, rawDownloadPath) {
  const desktopUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

  if (cleanedUrl.includes('tiktok.com')) {
    try {
      const tikRes = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(cleanedUrl)}`, {
        headers: { 'User-Agent': desktopUA }
      });
      if (tikRes.ok) {
        const tikData = await tikRes.json();
        const videoUrl = tikData?.data?.play || tikData?.data?.hdplay;
        if (videoUrl) {
          const fRes = await fetch(videoUrl);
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
          const mRes = await fetch(mirrorUrl, {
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
              const vRes = await fetch(ogVid[1].replace(/&amp;/g, '&'), {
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
        const embedRes = await fetch(`https://www.instagram.com/p/${shortcode}/embed/captioned/`, {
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
            const vidRes = await fetch(rawLink, { headers: { 'User-Agent': desktopUA } });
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
      const cRes = await fetch(endpoint, {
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
        const vidRes = await fetch(mediaLink, { headers: { 'User-Agent': desktopUA } });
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
  let downloaded = await fetchViaFallbackApi(cleanedUrl, rawDownload);

  if (!downloaded) {
    try {
      const ytArgs = [
        '--no-playlist',
        '--force-ipv4',
        '--user-agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1',
        '-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b',
        '--merge-output-format', 'mp4',
        '-o', rawDownload
      ];
      if (process.env.SOCIAL_COOKIES) {
        const cookiePath = path.join(DATA_DIR, 'cookies.txt');
        fs.writeFileSync(cookiePath, process.env.SOCIAL_COOKIES, 'utf8');
        ytArgs.push('--cookies', cookiePath);
      }
      ytArgs.push(cleanedUrl);
      await execFileAsync('yt-dlp', ytArgs);
      downloaded = fs.existsSync(rawDownload);
    } catch (ytErr) {
      const reason = (ytErr.stderr || ytErr.message || '').split('\n').filter(Boolean).slice(-1)[0] || '';
      throw new Error(`تعذر جلب الفيديو من الرابط (${reason.slice(0, 120)})`);
    }
  }

  await execFileAsync('ffmpeg', [
    '-y', '-i', rawDownload,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart',
    outPath
  ]);
  if (fs.existsSync(rawDownload)) fs.unlinkSync(rawDownload);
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


/* ===== إطار الستيكر: احتواء كامل / قصّ يدوي / حجم وموضع يدوي =====
   frameMode: crop (افتراضي، مربع كامل) | fit-blur | fit-white
   frameZoom: 0.5–2 (1 = احتواء كامل داخل المربع، أكبر = تقريب وقصّ الحواف)
   frameX/frameY: 0–1 موضع المحاذاة (0.5 = المنتصف)
   frameBg: blur | white | pink  (خلفية المنطقة الفارغة)
   cropX/cropY/cropW/cropH: مستطيل القصّ اليدوي المُطبَّع من الاستوديو.
   بعد قصّ المستطيل يُحتوى داخل المربع دون قصّ إضافي (إلا إذا كبّرت المستخدمة الحجم). */
function clampNum(v, lo, hi, fallback) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
}
function parseFrameParams(body = {}) {
  const mode = ['fit-blur', 'fit-white', 'crop'].includes(body.frameMode) ? body.frameMode : 'crop'; // الافتراضي: مربع كامل العرض، لا شريط طويل ضيّق
  let bg = ['blur', 'white', 'pink'].includes(body.frameBg) ? body.frameBg : null;
  if (!bg) bg = mode === 'fit-white' ? 'white' : 'blur';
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
// هندسة الإطار: أبعاد الجزء المقصوص داخل المربع وموضعه
function computeFrameGeometry({ targetSize, srcW, srcH, cropW = 1, cropH = 1, zoom = 1, x = 0.5, y = 0.5 }) {
  const effW = Math.max(2, srcW * cropW);
  const effH = Math.max(2, srcH * cropH);
  const fitScale = Math.min(targetSize / effW, targetSize / effH);
  const dw = Math.max(2, Math.round(effW * fitScale * zoom));
  const dh = Math.max(2, Math.round(effH * fitScale * zoom));
  return {
    effW, effH, dw, dh,
    dx: Math.round((targetSize - dw) * x),
    dy: Math.round((targetSize - dh) * y),
    coverZoom: Math.max(effW, effH) / Math.min(effW, effH)
  };
}
async function getVideoDimensions(filePath) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error', '-select_streams', 'v:0',
      '-show_entries', 'stream=width,height:stream_side_data=rotation',
      '-of', 'json', filePath
    ]);
    const stream = (JSON.parse(stdout).streams || [])[0] || {};
    let w = stream.width || 0;
    let h = stream.height || 0;
    const rotation = Math.abs(((stream.side_data_list || []).find((d) => d.rotation !== undefined) || {}).rotation || 0);
    if ((rotation === 90 || rotation === 270) && w && h) [w, h] = [h, w];
    if (w > 0 && h > 0) return { width: w, height: h };
  } catch {}
  return { width: 540, height: 960 };
}
// بناء رسم ffmpeg: قصّ المستطيل ← احتواء داخل المربع بالحجم والموضع المطلوبين فوق الخلفية
function buildStickerFilterGraph(opts) {
  const {
    targetSize, targetFps, spd, srcW, srcH,
    cx, cy, cw, ch, frame,
    showWatermark, watermarkText, overlayText, textColor, textX, textY
  } = opts;
  const probe = computeFrameGeometry({ targetSize, srcW, srcH, cropW: cw, cropH: ch, zoom: 1 });
  const zoom = frame.zoom !== null && frame.zoom !== undefined
    ? frame.zoom
    : (frame.mode === 'crop' ? probe.coverZoom : 1);
  const geo = computeFrameGeometry({ targetSize, srcW, srcH, cropW: cw, cropH: ch, zoom, x: frame.x, y: frame.y });
  const S = targetSize;
  const parts = [
    `[0:v]crop=iw*${cw}:ih*${ch}:iw*${cx}:ih*${cy},setpts=${(1 / spd).toFixed(4)}*PTS,setsar=1[base]`
  ];
  if (frame.bg === 'blur') {
    const sigma = Math.max(8, Math.round(S * 0.04));
    parts.push(
      `[base]split=2[bgsrc][fgsrc]`,
      `[bgsrc]scale=${S}:${S}:force_original_aspect_ratio=increase:flags=lanczos,crop=${S}:${S},gblur=sigma=${sigma},eq=brightness=-0.04:saturation=1.15[bg]`,
      `[fgsrc]scale=${geo.dw}:${geo.dh}:flags=lanczos[fg]`
    );
  } else if (frame.bg === 'pink') {
    parts.push(
      `gradients=s=${S}x${S}:c0=0xfbcfe8:c1=0xddd6fe:x0=0:y0=0:x1=${S}:y1=${S}:duration=60[bg]`,
      `[base]scale=${geo.dw}:${geo.dh}:flags=lanczos[fg]`
    );
  } else {
    parts.push(
      `color=c=white:s=${S}x${S}:duration=60[bg]`,
      `[base]scale=${geo.dw}:${geo.dh}:flags=lanczos[fg]`
    );
  }
  const tail = [`[bg][fg]overlay=${geo.dx}:${geo.dy}:shortest=1`];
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
  tail.push('unsharp=5:5:0.5:5:5:0', 'format=rgba', `fps=${targetFps}`);
  parts.push(tail.join(',') + '[out]');
  return { graph: parts.join(';'), geometry: geo, zoom };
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
    if (!isAdminRequest(req)) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
    if (!url) return res.status(400).json({ error: 'أدخلي الرابط' });
    const tempFileName = `${Date.now()}_social.mp4`;
    const outPath = path.join(UPLOADS_DIR, tempFileName);
    await downloadCompatibleSocialVideo(url, outPath);
    res.json({ success: true, tempFileName, previewUrl: `/temp/${tempFileName}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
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
      '-y', '-i', rawPath, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', outPath
    ]);
    if (fs.existsSync(rawPath)) fs.unlinkSync(rawPath);
    res.json({ success: true, tempFileName, previewUrl: `/temp/${tempFileName}` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/stickers', (req, res) => res.json(readDB().reverse()));

app.post('/api/like/:id', (req, res) => {
  const db = readDB();
  const item = db.find((s) => s.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'غير موجود' });
  item.likes = (item.likes || 0) + 1;
  writeDB(db);
  res.json({ success: true, likes: item.likes });
});

app.post('/api/view/:id', (req, res) => {
  const db = readDB();
  const item = db.find((s) => s.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'غير موجود' });
  item.views = (item.views || 0) + 1;
  writeDB(db);
  res.json({ success: true, views: item.views });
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

app.post('/api/publish', upload.single('video'), async (req, res) => {
  try {
    const {
      password, title, category, publishToChannel, sendToPhone, sendToChannel, startTime, endTime, speed,
      cropX, cropY, cropW, cropH, overlayText, textColor, textX, textY,
      frameMode, frameZoom, frameX, frameY, frameBg,
      showWatermark, watermarkText, tempFileName, socialUrl
    } = req.body;

    if (!isAdminRequest(req)) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
    }

    const destinations = parseDestinations({ publishToChannel, sendToPhone, sendToChannel });
    if (destinations.explicit && !destinations.phone && !destinations.channel) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({ error: 'اختاري وجهة إرسال واحدة على الأقل: رقمكِ أو القناة' });
    }

    const id = Date.now().toString();
    let inputVideoPath = null;
    if (req.file) inputVideoPath = req.file.path;
    else if (tempFileName) inputVideoPath = path.join(UPLOADS_DIR, path.basename(tempFileName));
    else if (socialUrl) {
      inputVideoPath = path.join(UPLOADS_DIR, `${id}_url.mp4`);
      await downloadCompatibleSocialVideo(socialUrl, inputVideoPath);
    } else return res.status(400).json({ error: 'يرجى اختيار فيديو أو إدخال رابط' });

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
    const stickerPath = path.join(STICKERS_DIR, stickerFilename);
    const oggPath = path.join(AUDIO_DIR, oggFilename);
    const m4aPath = path.join(AUDIO_DIR, m4aFilename);

    // جودة عالية: نبدأ 512×512 دائمًا، والمحاولات تخفّض الجودة ثم الإطارات قبل الأبعاد
    let targetFps = 18, targetQuality = 72, targetSize = 512;
    if (finalDuration > 30) { targetFps = 8; targetQuality = 38; }
    else if (finalDuration > 20) { targetFps = 10; targetQuality = 45; }
    else if (finalDuration > 12) { targetFps = 12; targetQuality = 55; }
    else if (finalDuration > 7) { targetFps = 15; targetQuality = 64; }

    const frame = parseFrameParams({ frameMode, frameZoom, frameX, frameY, frameBg });
    const srcDims = await getVideoDimensions(inputVideoPath);

    const MAX_WEBP_BYTES = 475 * 1024;
    let attempt = 0;

    while (attempt < 9) {
      const { graph } = buildStickerFilterGraph({
        targetSize, targetFps, spd,
        srcW: srcDims.width, srcH: srcDims.height,
        cx, cy, cw, ch, frame,
        showWatermark, watermarkText, overlayText, textColor, textX, textY
      });
      await execFileAsync('ffmpeg', [
        '-y', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath,
        '-t', String(finalDuration), '-filter_complex', graph, '-map', '[out]', '-vcodec', 'libwebp', '-lossless', '0',
        '-compression_level', '6', '-q:v', String(targetQuality), '-loop', '0', '-preset', 'default', '-an', stickerPath
      ]);
      await addStickerExif(stickerPath);
      if (fs.statSync(stickerPath).size <= MAX_WEBP_BYTES) break;
      // نخفّض الجودة أولًا، ثم عدد الإطارات، والأبعاد آخر حل حفاظًا على الوضوح
      if (targetQuality > 34) targetQuality = Math.max(34, targetQuality - 10);
      else if (targetFps > 6) targetFps = Math.max(6, targetFps - 3);
      else targetSize = Math.max(256, Math.round(targetSize * 0.85));
      attempt++;
    }

    const hasAudio = await videoHasAudio(inputVideoPath);
    if (hasAudio) {
      await execFileAsync('ffmpeg', ['-y', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath, '-vn', '-af', `atempo=${spd},apad=pad_dur=0.25`, '-t', String(finalDuration + 0.25), '-c:a', 'libopus', '-ac', '1', '-b:a', '32k', '-ar', '48000', oggPath]);
      await execFileAsync('ffmpeg', ['-y', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath, '-vn', '-af', `atempo=${spd}`, '-t', String(finalDuration), '-c:a', 'aac', '-b:a', '96k', m4aPath]);
    } else {
      await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000', '-t', String(finalDuration + 0.25), '-c:a', 'libopus', '-b:a', '32k', oggPath]);
      await execFileAsync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=44100', '-t', String(finalDuration), '-c:a', 'aac', '-b:a', '96k', m4aPath]);
    }

    if (fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);

    const item = {
      id,
      title: (title || 'ستيكر صوتي').trim(),
      category: STICKER_CATEGORIES.includes((category || '').trim()) ? category.trim() : 'مضحك',
      stickerUrl: `/stickers/${stickerFilename}`,
      audioUrl: `/audio/${m4aFilename}`,
      duration: Math.max(1, Math.ceil(finalDuration)),
      likes: 0,
      views: 0,
      createdAt: new Date().toISOString()
    };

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
    const channelNote = (destinations.phone || destinations.channel)
      ? destinationsNote(deliveryResults, botConnected)
      : '';

    res.json({ success: true, item, channelNote, deliveryNote: channelNote, destinations: deliveryResults });
  } catch (err) {
    res.status(500).json({ error: 'حدث خطأ أثناء المعالجة: ' + err.message });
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
  computeFrameGeometry,
  buildStickerFilterGraph,
  getVideoDimensions,
  DATA_DIR,
  DB_FILE,
  AUTH_DIR,
  STICKERS_DIR,
  AUDIO_DIR,
  _resetChannelCache: () => { cachedChannelJid = null; }
};
// END OF SERVER.JS
