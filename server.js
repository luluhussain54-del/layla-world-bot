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
const CHANNEL_URL = 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C';
const CHANNEL_INVITE_CODE = '0029VbEePbSHbFVCxcFCn00C';

const DATA_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const STICKERS_DIR = path.join(DATA_DIR, 'stickers');
const AUDIO_DIR = path.join(DATA_DIR, 'audio');
const AUTH_DIR = path.join(DATA_DIR, 'wa_auth');
const DB_FILE = path.join(DATA_DIR, 'stickers.json');

[DATA_DIR, UPLOADS_DIR, STICKERS_DIR, AUDIO_DIR, AUTH_DIR].forEach((dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify([], null, 2));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/stickers', express.static(STICKERS_DIR));
app.use('/audio', express.static(AUDIO_DIR));
app.use('/temp', express.static(UPLOADS_DIR));

const upload = multer({
  dest: UPLOADS_DIR,
  limits: { fileSize: 100 * 1024 * 1024 }
});

let sock = null;
let waStatus = 'disconnected';
let currentQR = null;
let connectedPhone = null;
let cachedChannelJid = process.env.CHANNEL_JID || null;

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'layla2026';

function readDB() {
  try {
    return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
  } catch {
    return [];
  }
}

function writeDB(data) {
  fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
}

async function resolveChannelJid(sockInstance) {
  if (cachedChannelJid) return cachedChannelJid;
  try {
    const meta = await sockInstance.newsletterMetadata('invite', CHANNEL_INVITE_CODE);
    if (meta?.id) {
      cachedChannelJid = meta.id;
      console.log('Resolved Channel JID:', cachedChannelJid);
      return cachedChannelJid;
    }
  } catch (err) {
    console.error('Channel JID lookup error:', err.message);
  }
  return null;
}

// تنظيف الرابط واستخراج رمز الريل (Shortcode) بدقة وحذف ?hvrq= وأي زوائد
async function resolveAndCleanUrl(rawUrl) {
  let target = rawUrl.trim();
  try {
    if (target.includes('/share/') || target.includes('vm.tiktok.com') || target.includes('vt.tiktok.com')) {
      const headRes = await fetch(target, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
        }
      });
      if (headRes.url) target = headRes.url;
    }
    const u = new URL(target);
    if (u.hostname.includes('instagram.com')) {
      const match = u.pathname.match(/\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
      if (match && match[2]) {
        return `https://www.instagram.com/reel/${match[2]}/`;
      }
      return `${u.origin}${u.pathname}`;
    }
    return target;
  } catch {
    return target;
  }
}

// جلب رابط الفيديو المباشر عبر عدة بوابات ومراوغة حظر IP الخاص بـ Railway
async function fetchViaFallbackApi(cleanedUrl, rawDownloadPath) {
  const randomUA = [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15'
  ][Math.floor(Math.random() * 3)];

  // 1. روابط تيك توك
  if (cleanedUrl.includes('tiktok.com')) {
    try {
      const tikRes = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(cleanedUrl)}`);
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

  // 2. روابط إنستغرام (مثل /reel/DeZu_FROvcf/)
  if (cleanedUrl.includes('instagram.com')) {
    const shortcodeMatch = cleanedUrl.match(/\/(reel|reels|p|tv)\/([A-Za-z0-9_-]+)/);
    const shortcode = shortcodeMatch ? shortcodeMatch[2] : null;

    // البوابة أ: واجهة GraphQL الرسمية لتضمين إنستغرام
    if (shortcode) {
      try {
        const docId = '8845758582119845';
        const variables = JSON.stringify({
          shortcode,
          fetch_tagged_user_count: null,
          hoisted_comment_id: null,
          hoisted_reply_id: null
        });
        const gqlRes = await fetch('https://www.instagram.com/graphql/query', {
          method: 'POST',
          headers: {
            'User-Agent': randomUA,
            'Content-Type': 'application/x-www-form-urlencoded',
            'X-IG-App-ID': '936619743392459',
            'X-FB-Friendly-Name': 'PolarisPostActionLoadPostQueryQuery'
          },
          body: new URLSearchParams({ doc_id: docId, variables }).toString()
        });
        if (gqlRes.ok) {
          const gqlJson = await gqlRes.json();
          const media = gqlJson?.data?.xdt_shortcode_media;
          const videoUrl = media?.video_url || media?.video_versions?.[0]?.url;
          if (videoUrl) {
            const vidRes = await fetch(videoUrl, { headers: { 'User-Agent': randomUA } });
            if (vidRes.ok) {
              fs.writeFileSync(rawDownloadPath, Buffer.from(await vidRes.arrayBuffer()));
              return true;
            }
          }
        }
      } catch {}

      // البوابة ب: صفحة التضمين عبر عدة بروكسيات لتجاوز حظر IP
      const embedTarget = `https://www.instagram.com/p/${shortcode}/embed/captioned/`;
      const proxies = [
        embedTarget,
        `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(embedTarget)}`,
        `https://api.allorigins.win/raw?url=${encodeURIComponent(embedTarget)}`
      ];

      for (const targetUrl of proxies) {
        try {
          const res = await fetch(targetUrl, { headers: { 'User-Agent': randomUA } });
          if (!res.ok) continue;
          const html = await res.text();
          const match = html.match(/"video_url":"([^"]+)"/) || html.match(/src="(https:\/\/[^"]+\.mp4[^"]*)"/);
          if (match && match[1]) {
            const directMp4 = match[1].replace(/\\u0026/g, '&').replace(/\\\//g, '/');
            const vidRes = await fetch(directMp4, { headers: { 'User-Agent': randomUA } });
            if (vidRes.ok) {
              fs.writeFileSync(rawDownloadPath, Buffer.from(await vidRes.arrayBuffer()));
              return true;
            }
          }
        } catch {}
      }
    }

    // البوابة ج: محركات التحميل السحابية (SaveIG / FastDL / SnapInsta)
    const downloaders = [
      { api: 'https://v3.saveig.app/api/ajaxSearch', origin: 'https://saveig.app' },
      { api: 'https://v3.fastdl.app/api/ajaxSearch', origin: 'https://fastdl.app' },
      { api: 'https://snapinsta.app/api/ajaxSearch', origin: 'https://snapinsta.app' }
    ];

    for (const dl of downloaders) {
      try {
        const body = new URLSearchParams({ q: cleanedUrl, t: 'media', lang: 'en' });
        const dlRes = await fetch(dl.api, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
            'Origin': dl.origin,
            'Referer': `${dl.origin}/`,
            'User-Agent': randomUA
          },
          body: body.toString()
        });
        if (!dlRes.ok) continue;
        const json = await dlRes.json();
        const htmlData = json?.data || '';
        const links = [...htmlData.matchAll(/href="(https:\/\/[^"]+)"/g)].map(m => m[1]);
        const mp4Link = links.find(u => u.includes('.mp4') || u.includes('snapcdn') || u.includes('scontent'));
        if (mp4Link) {
          const vidRes = await fetch(mp4Link.replace(/&amp;/g, '&'));
          if (vidRes.ok) {
            fs.writeFileSync(rawDownloadPath, Buffer.from(await vidRes.arrayBuffer()));
            return true;
          }
        }
      } catch {}
    }
  }

  return false;
}

// تنزيل الفيديو من الروابط بصيغة MP4 متوافقة 100% مع الآيفون والمتصفح
async function downloadCompatibleSocialVideo(url, outPath) {
  const cleanedUrl = await resolveAndCleanUrl(url);
  const rawDownload = outPath + '.raw.mp4';
  let downloaded = false;

  if (cleanedUrl.includes('tiktok.com') || cleanedUrl.includes('instagram.com')) {
    downloaded = await fetchViaFallbackApi(cleanedUrl, rawDownload);
  }

  if (!downloaded) {
    try {
      const ytArgs = [
        '--no-playlist',
        '--user-agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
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
    } catch {
      if (!downloaded) {
        downloaded = await fetchViaFallbackApi(cleanedUrl, rawDownload);
      }
      if (!downloaded) {
        throw new Error('تعذر جلب هذا الرابط تلقائياً بسبب قيود الموقع المصدر؛ يمكنكِ حفظ المقطع ورفعه من "اختيار ملف".');
      }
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

// فحص وجود مسار صوتي في الفيديو
async function videoHasAudio(filePath) {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v', 'error',
      '-select_streams', 'a',
      '-show_entries', 'stream=codec_type',
      '-of', 'csv=p=0',
      filePath
    ]);
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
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

async function sendNativeAudioSticker(sockInstance, targetJid, webpPath, oggPath, durationSec = 5) {
  const isNewsletter = targetJid.endsWith('@newsletter');
  const cleanTarget = isNewsletter ? targetJid : jidNormalizedUser(targetJid);
  const myCleanJid = jidNormalizedUser(sockInstance.user.id);

  let verifiedJid = cleanTarget;
  if (!isNewsletter) {
    try {
      if (!cleanTarget.endsWith('@lid')) {
        const [result] = await sockInstance.onWhatsApp(cleanTarget.split('@')[0]);
        if (result?.exists && result?.jid) {
          verifiedJid = result.jid;
        }
      }
    } catch {}
  }

  const [stickerMedia, audioMedia] = await Promise.all([
    prepareWAMessageMedia(
      { sticker: { url: webpPath }, isAnimated: true },
      { upload: sockInstance.waUploadToServer }
    ),
    prepareWAMessageMedia(
      { audio: { url: oggPath }, mimetype: 'audio/ogg; codecs=opus', ptt: false },
      { upload: sockInstance.waUploadToServer }
    )
  ]);

  const stickerMsg = stickerMedia.stickerMessage;
  const audioMsg = audioMedia.audioMessage;
  const nowSec = Math.floor(Date.now() / 1000);
  const finalSeconds = Math.max(1, Math.ceil(durationSec));

  let sidecarBuf = audioMsg.streamingSidecar;
  if (!sidecarBuf || sidecarBuf.length === 0) {
    try {
      const encAudioRes = await fetch(audioMsg.url);
      if (encAudioRes.ok) {
        const encAudioBuf = Buffer.from(await encAudioRes.arrayBuffer());
        sidecarBuf = computeSidecar(encAudioBuf, Buffer.from(audioMsg.mediaKey), 'Audio');
      }
    } catch {}
  }

  const cleanAudioMsg = {
    url: audioMsg.url,
    mimetype: 'audio/ogg; codecs=opus',
    fileSha256: audioMsg.fileSha256,
    fileLength: audioMsg.fileLength,
    seconds: finalSeconds,
    mediaKey: audioMsg.mediaKey,
    fileEncSha256: audioMsg.fileEncSha256,
    directPath: audioMsg.directPath,
    mediaKeyTimestamp: stickerMsg.mediaKeyTimestamp || nowSec,
    contextInfo: {
      mediaDomainInfo: {
        mediaKeyDomain: 'MEDIA_KEY_DOMAIN_E2EE',
        e2EeMediaKey: audioMsg.mediaKey
      }
    }
  };

  if (sidecarBuf && sidecarBuf.length > 0) {
    cleanAudioMsg.streamingSidecar = sidecarBuf;
  }

  stickerMsg.isAnimated = true;
  stickerMsg.stickerSentTs = Date.now().toString();
  stickerMsg.audioMessage = cleanAudioMsg;

  const nativePayload = {
    audioStickerMessage: {
      message: {
        stickerMessage: stickerMsg
      }
    }
  };

  const waMessage = generateWAMessageFromContent(
    verifiedJid,
    nativePayload,
    { userJid: myCleanJid }
  );

  await sockInstance.relayMessage(verifiedJid, waMessage.message, {
    messageId: waMessage.key.id
  });

  return waMessage;
}

async function connectToWhatsApp() {
  try {
    if (sock) {
      try {
        sock.ev.removeAllListeners();
      } catch {}
    }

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

        if (
          !rawFrom ||
          rawFrom.endsWith('@g.us') ||
          rawFrom.endsWith('@newsletter') ||
          rawFrom === 'status@broadcast'
        ) {
          continue;
        }

        const innerMsg =
          msg.message.deviceSentMessage?.message ||
          msg.message.ephemeralMessage?.message ||
          msg.message.viewOnceMessage?.message ||
          msg.message.viewOnceMessageV2?.message ||
          msg.message.viewOnceMessageV2Extension?.message ||
          msg.message;

        const text = (
          innerMsg?.conversation ||
          innerMsg?.extendedTextMessage?.text ||
          ''
        ).trim();

        if (!text) continue;

        if (text === 'اخر' || text === 'آخر' || text.toLowerCase() === 'last') {
          const db = readDB();
          if (!db.length) {
            await sock.sendMessage(
              replyJid,
              { text: 'لا توجد ستيكرات محفوظة في الموقع بعد.' },
              { quoted: msg }
            );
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
      if (qr) {
        currentQR = qr;
        waStatus = 'qr';
      }
      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
        waStatus = 'disconnected';
        currentQR = null;
        if (shouldReconnect) {
          setTimeout(() => connectToWhatsApp(), 4000);
        }
      } else if (connection === 'open') {
        waStatus = 'connected';
        currentQR = null;
        connectedPhone = sock.user?.id?.split(':')[0] || null;
        console.log('WhatsApp Connected:', connectedPhone);
        resolveChannelJid(sock).catch(() => {});
      }
    });
  } catch (err) {
    console.error('WA Init Error:', err);
    waStatus = 'disconnected';
  }
}

connectToWhatsApp();

app.post('/api/verify-admin', (req, res) => {
  const { password } = req.body;
  if (password === ADMIN_PASSWORD) {
    return res.json({ success: true });
  }
  return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
});

app.get('/api/wa-info', async (req, res) => {
  res.json({
    status: waStatus,
    qr: currentQR,
    phone: connectedPhone,
    channelUrl: CHANNEL_URL
  });
});

app.post('/api/pair-phone', async (req, res) => {
  try {
    const { password, phone } = req.body;
    if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
    if (!phone) return res.status(400).json({ error: 'أدخلي رقم الهاتف' });

    if (!sock) await connectToWhatsApp();
    await new Promise((r) => setTimeout(r, 2000));

    const cleanPhone = phone.replace(/[^0-9]/g, '');
    const rawCode = await sock.requestPairingCode(cleanPhone);
    const formattedCode = rawCode?.match(/.{1,4}/g)?.join('-') || rawCode;

    res.json({ success: true, code: formattedCode });
  } catch (err) {
    console.error('Pair error:', err);
    res.status(500).json({ error: 'تعذر توليد الكود: ' + err.message });
  }
});

app.post('/api/wa-reset', async (req, res) => {
  const { password } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  try {
    if (sock) await sock.logout();
  } catch {}
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  waStatus = 'disconnected';
  currentQR = null;
  connectedPhone = null;
  cachedChannelJid = null;
  connectToWhatsApp();
  res.json({ success: true });
});

app.post('/api/fetch-url', async (req, res) => {
  try {
    const { url, password } = req.body;
    if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
    if (!url) return res.status(400).json({ error: 'أدخلي الرابط' });
    const tempFileName = `${Date.now()}_social.mp4`;
    const outPath = path.join(UPLOADS_DIR, tempFileName);
    await downloadCompatibleSocialVideo(url, outPath);
    res.json({ success: true, tempFileName, previewUrl: `/temp/${tempFileName}` });
  } catch (err) {
    console.error('Fetch URL Error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/stickers', (req, res) => {
  res.json(readDB().reverse());
});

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
  const { password } = req.body;
  if (password !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  }
  const db = readDB();
  const item = db.find((s) => s.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'الستيكر غير موجود' });

  if (!sock || waStatus !== 'connected' || !sock.user?.id) {
    return res.status(400).json({ error: 'البوت غير متصل بالواتساب حالياً' });
  }

  const sPath = path.join(STICKERS_DIR, `${item.id}.webp`);
  const oPath = path.join(AUDIO_DIR, `${item.id}.ogg`);
  if (!fs.existsSync(sPath) || !fs.existsSync(oPath)) {
    return res.status(404).json({ error: 'ملفات الستيكر غير موجودة على السيرفر' });
  }

  try {
    const channelJid = await resolveChannelJid(sock);
    if (channelJid) {
      await sendNativeAudioSticker(sock, channelJid, sPath, oPath, item.duration || 5);
      return res.json({ success: true, target: 'channel' });
    }
    const targetPhone = (process.env.TARGET_PHONE || DEFAULT_TARGET_PHONE).replace(/[^0-9]/g, '');
    const receiverJid = `${targetPhone}@s.whatsapp.net`;
    await sendNativeAudioSticker(sock, receiverJid, sPath, oPath, item.duration || 5);
    res.json({ success: true, target: 'phone' });
  } catch (err) {
    res.status(500).json({ error: 'فشل الإرسال: ' + err.message });
  }
});

app.post('/api/delete/:id', (req, res) => {
  const { password } = req.body;
  if (password !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
  }
  const db = readDB();
  const index = db.findIndex((s) => s.id === req.params.id);
  if (index === -1) return res.status(404).json({ error: 'الستيكر غير موجود' });

  const [removed] = db.splice(index, 1);
  writeDB(db);

  [
    path.join(STICKERS_DIR, `${removed.id}.webp`),
    path.join(AUDIO_DIR, `${removed.id}.ogg`),
    path.join(AUDIO_DIR, `${removed.id}.m4a`)
  ].forEach((filePath) => {
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {}
  });

  res.json({ success: true });
});

app.post('/api/publish', upload.single('video'), async (req, res) => {
  try {
    const {
      password, title, category, publishToChannel,
      startTime, endTime, speed,
      cropX, cropY, cropW, cropH,
      overlayText, textColor, textX, textY,
      showWatermark, watermarkText,
      tempFileName, socialUrl
    } = req.body;

    if (password !== ADMIN_PASSWORD) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
    }

    const id = Date.now().toString();
    let inputVideoPath = null;

    if (req.file) {
      inputVideoPath = req.file.path;
    } else if (tempFileName) {
      inputVideoPath = path.join(UPLOADS_DIR, path.basename(tempFileName));
    } else if (socialUrl) {
      inputVideoPath = path.join(UPLOADS_DIR, `${id}_url.mp4`);
      await downloadCompatibleSocialVideo(socialUrl, inputVideoPath);
    } else {
      return res.status(400).json({ error: 'يرجى اختيار فيديو أو إدخال رابط' });
    }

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

    let targetFps = 14;
    let targetQuality = 58;
    let targetSize = 448;
    if (finalDuration > 30) {
      targetFps = 5;
      targetQuality = 28;
      targetSize = 256;
    } else if (finalDuration > 20) {
      targetFps = 6;
      targetQuality = 32;
      targetSize = 300;
    } else if (finalDuration > 12) {
      targetFps = 8;
      targetQuality = 38;
      targetSize = 350;
    } else if (finalDuration > 7) {
      targetFps = 10;
      targetQuality = 46;
      targetSize = 400;
    }

    const MAX_WEBP_BYTES = 475 * 1024;
    let attempt = 0;

    while (attempt < 6) {
      const filterSteps = [
        `crop=iw*${cw}:ih*${ch}:iw*${cx}:ih*${cy}`,
        `setpts=${(1 / spd).toFixed(4)}*PTS`,
        `scale=${targetSize}:${targetSize}:force_original_aspect_ratio=increase`,
        `crop=${targetSize}:${targetSize}`
      ];

      const wmEnabled = showWatermark !== 'false';
      if (wmEnabled) {
        const wmLabel = (watermarkText || '@Layla_world').trim().replace(/[:'\\]/g, '');
        const wmFontSize = Math.max(12, Math.round(targetSize * 0.04));
        filterSteps.push(
          `drawtext=text='${wmLabel}':fontcolor=white@0.92:fontsize=${wmFontSize}:box=1:boxcolor=black@0.45:boxborderw=4:x=w-text_w-8:y=h-text_h-8`
        );
      }

      if (overlayText && overlayText.trim()) {
        const colorMap = { white: 'white', yellow: '#FACC15', red: '#EF4444', green: '#10B981' };
        const fontColor = colorMap[textColor] || 'white';
        const tx = Math.max(0.05, Math.min(0.95, parseFloat(textX) || 0.5));
        const ty = Math.max(0.05, Math.min(0.95, parseFloat(textY) || 0.82));
        const safeText = overlayText.trim().replace(/[:'\\]/g, ' ');
        const textFontSize = Math.max(16, Math.round(targetSize * 0.058));
        filterSteps.push(
          `drawtext=text='${safeText}':fontcolor=${fontColor}:fontsize=${textFontSize}:borderw=2:bordercolor=black:x=(w*${tx})-(text_w/2):y=(h*${ty})-(text_h/2)`
        );
      }

      filterSteps.push(
        `format=rgba`,
        `fps=${targetFps}`
      );

      const vf = filterSteps.join(',');

      await execFileAsync('ffmpeg', [
        '-y', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath,
        '-t', String(finalDuration), '-vf', vf, '-vcodec', 'libwebp', '-lossless', '0',
        '-compression_level', '6', '-q:v', String(targetQuality), '-loop', '0', '-preset', 'default', '-an', stickerPath
      ]);

      await addStickerExif(stickerPath);

      const fileSize = fs.statSync(stickerPath).size;
      if (fileSize <= MAX_WEBP_BYTES) {
        break;
      }

      targetSize = Math.max(180, Math.round(targetSize * 0.82));
      targetQuality = Math.max(18, targetQuality - 8);
      targetFps = Math.max(4, targetFps - 2);
      attempt++;
    }

    const hasAudio = await videoHasAudio(inputVideoPath);

    if (hasAudio) {
      await execFileAsync('ffmpeg', [
        '-y', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath,
        '-vn', '-af', `atempo=${spd},apad=pad_dur=0.25`,
        '-t', String(finalDuration + 0.25), '-c:a', 'libopus',
        '-ac', '1', '-b:a', '32k', '-ar', '48000', oggPath
      ]);

      await execFileAsync('ffmpeg', [
        '-y', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath,
        '-vn', '-af', `atempo=${spd}`, '-t', String(finalDuration), '-c:a', 'aac',
        '-b:a', '96k', m4aPath
      ]);
    } else {
      await execFileAsync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=48000',
        '-t', String(finalDuration + 0.25), '-c:a', 'libopus', '-b:a', '32k', oggPath
      ]);
      await execFileAsync('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'anullsrc=channel_layout=mono:sample_rate=44100',
        '-t', String(finalDuration), '-c:a', 'aac', '-b:a', '96k', m4aPath
      ]);
    }

    if (fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);

    const item = {
      id,
      title: (title || 'ستيكر صوتي').trim(),
      category: (category || 'منوعات').trim(),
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

    let channelSent = false;
    let channelNote = '';

    if (publishToChannel === 'true') {
      if (sock && waStatus === 'connected' && sock.user?.id) {
        const channelJid = await resolveChannelJid(sock);
        const targetPhone = (process.env.TARGET_PHONE || DEFAULT_TARGET_PHONE).replace(/[^0-9]/g, '');
        const fallbackJid = `${targetPhone}@s.whatsapp.net`;

        try {
          if (channelJid) {
            await sendNativeAudioSticker(sock, channelJid, stickerPath, oggPath, item.duration);
            channelSent = true;
            channelNote = `\n✅ تم نشر الستيكر الصوتي (${item.duration}ث) مباشرة في القناة!`;
          } else {
            throw new Error('لم يتم العثور على معرف القناة');
          }
        } catch (channelErr) {
          try {
            await sendNativeAudioSticker(sock, fallbackJid, stickerPath, oggPath, item.duration);
            channelSent = true;
            channelNote = `\n⚠️ تعذر النشر المباشر بالقناة (${channelErr.message}) — تم إرساله لرقمكِ الخاص!`;
          } catch (sendErr) {
            channelNote = `\n${sendErr.message}`;
          }
        }
      } else {
        channelNote = '\n(تم الحفظ في المعرض — اربطي الواتساب أولاً للنشر التلقائي)';
      }
    }

    res.json({ success: true, item, channelSent, channelNote });
  } catch (err) {
    res.status(500).json({ error: 'حدث خطأ أثناء المعالجة: ' + err.message });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`LAYLA WORLD server running on port ${PORT}`);
});
