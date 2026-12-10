const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const util = require('util');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers
} = require('@whiskeysockets/baileys');

const execFilePromise = util.promisify(execFile);
const app = express();
const PORT = process.env.PORT || 8080;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

function checkAdminPassword(password, res) {
  if (!ADMIN_PASSWORD) {
    res.status(503).json({ error: 'إعداد كلمة مرور الإدارة غير مكتمل. أضيفي ADMIN_PASSWORD في إعدادات الاستضافة.' });
    return false;
  }
  if (password !== ADMIN_PASSWORD) {
    res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
    return false;
  }
  return true;
}

const ALLOWED_VIDEO_HOSTS = [
  'youtube.com', 'youtu.be', 'instagram.com', 'tiktok.com',
  'facebook.com', 'fb.watch', 'x.com', 'twitter.com'
];

function validateSocialUrl(rawUrl) {
  let parsed;
  try { parsed = new URL(String(rawUrl || '').trim()); }
  catch { throw new Error('الرابط غير صالح'); }
  if (parsed.protocol !== 'https:') throw new Error('يجب أن يبدأ الرابط بـ https');
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_VIDEO_HOSTS.some(domain => host === domain || host.endsWith('.' + domain))) {
    throw new Error('الرابط من موقع غير مدعوم');
  }
  return parsed.toString();
}

function downloadSocialVideo(url, outputPath) {
  return execFilePromise('yt-dlp', [
    '--no-playlist', '--no-warnings',
    '-f', 'best[ext=mp4]/best',
    '-o', outputPath,
    url
  ], { timeout: 120000, maxBuffer: 2 * 1024 * 1024 });
}

const DEFAULT_CHANNEL_LINK = 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C';
const INVITE_CODE = '0029VbEePbSHbFVCxcFCn00C';

const dirs = [
  path.join(__dirname, 'public'),
  path.join(__dirname, 'public', 'stickers'),
  path.join(__dirname, 'public', 'audio'),
  path.join(__dirname, 'uploads'),
  path.join(__dirname, 'auth_info')
];
dirs.forEach(dir => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

const DB_FILE = path.join(__dirname, 'stickers_db.json');
const CONFIG_FILE = path.join(__dirname, 'config.json');

if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify([], null, 2));
if (!fs.existsSync(CONFIG_FILE)) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify({
    channelJid: process.env.CHANNEL_JID || '',
    channelLink: DEFAULT_CHANNEL_LINK
  }, null, 2));
}

app.use(express.json({ limit: '100kb' }));
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({
  dest: path.join(__dirname, 'uploads'),
  limits: { fileSize: 50 * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (!file.mimetype || !file.mimetype.startsWith('video/')) {
      return cb(new Error('يرجى اختيار ملف فيديو فقط'));
    }
    cb(null, true);
  }
});

let sock = null;
let waStatus = 'disconnected';
let latestQR = null;
let pairingPhoneNumber = null;

async function resolveChannelByInvite() {
  if (!sock || waStatus !== 'connected') return;
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    if (cfg.channelJid) return;

    if (typeof sock.newsletterMetadata === 'function') {
      const meta = await sock.newsletterMetadata('invite', INVITE_CODE);
      if (meta && meta.id) {
        cfg.channelJid = meta.id;
        fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
        console.log('Auto-linked Channel JID:', meta.id);
      }
    }
  } catch (e) {
    console.log('Auto-resolve channel note:', e.message);
  }
}

async function connectWhatsApp() {
  try {
    const { state, saveCreds } = await useMultiFileAuthState(path.join(__dirname, 'auth_info'));
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({
      version,
      logger: pino({ level: 'silent' }),
      auth: state,
      printQRInTerminal: false,
      browser: Browsers.ubuntu('Chrome'),
      syncFullHistory: false,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 0,
      keepAliveIntervalMs: 10000
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr && !pairingPhoneNumber) {
        latestQR = qr;
        waStatus = 'qr_ready';
      }
      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
        waStatus = 'disconnected';
        if (shouldReconnect && !pairingPhoneNumber) {
          setTimeout(connectWhatsApp, 4000);
        }
      } else if (connection === 'open') {
        waStatus = 'connected';
        latestQR = null;
        pairingPhoneNumber = null;
        console.log('WhatsApp Connected!');
        await resolveChannelByInvite();
      }
    });
  } catch (err) {
    console.error('WA Init Error:', err);
  }
}

connectWhatsApp();

process.on('uncaughtException', (err) => console.error('Uncaught:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled:', err));

app.post('/api/pair-phone', async (req, res) => {
  const { password, phone } = req.body;
  if (!checkAdminPassword(password, res)) return;
  if (!phone) return res.status(400).json({ error: 'يرجى إدخال رقم الهاتف مع رمز الدولة' });

  const cleanPhone = phone.replace(/[^0-9]/g, '');
  pairingPhoneNumber = cleanPhone;

  try {
    if (sock) {
      try { sock.end(); } catch (e) {}
      sock = null;
    }
    fs.rmSync(path.join(__dirname, 'auth_info'), { recursive: true, force: true });
    fs.mkdirSync(path.join(__dirname, 'auth_info'), { recursive: true });
    latestQR = null;
    waStatus = 'pairing';

    const { state, saveCreds } = await useMultiFileAuthState(path.join(__dirname, 'auth_info'));
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({
      version,
      logger: pino({ level: 'silent' }),
      auth: state,
      printQRInTerminal: false,
      browser: Browsers.ubuntu('Chrome'),
      syncFullHistory: false
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect } = update;
      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        if (statusCode !== DisconnectReason.loggedOut) {
          setTimeout(connectWhatsApp, 3000);
        }
      } else if (connection === 'open') {
        waStatus = 'connected';
        pairingPhoneNumber = null;
        await resolveChannelByInvite();
      }
    });

    await new Promise(resolve => setTimeout(resolve, 3000));
    const code = await sock.requestPairingCode(cleanPhone);
    const formattedCode = code?.match(/.{1,4}/g)?.join('-') || code;

    res.json({ success: true, code: formattedCode });
  } catch (err) {
    pairingPhoneNumber = null;
    res.status(500).json({ error: 'خطأ من خادم واتساب: ' + (err.message || 'حاولي مرة أخرى') });
  }
});

app.get('/api/config', (req, res) => {
  const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  res.json({
    channelLink: cfg.channelLink || DEFAULT_CHANNEL_LINK,
    channelJid: cfg.channelJid
  });
});

app.post('/api/config', (req, res) => {
  const { password, channelJid, channelLink } = req.body;
  if (!checkAdminPassword(password, res)) return;

  const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  if (channelJid !== undefined) cfg.channelJid = channelJid;
  if (channelLink !== undefined) cfg.channelLink = channelLink || DEFAULT_CHANNEL_LINK;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
  res.json({ success: true, config: cfg });
});

app.get('/api/wa-info', async (req, res) => {
  if (sock && waStatus === 'connected') {
    await resolveChannelByInvite();
  }
  let channels = [];
  if (sock && waStatus === 'connected') {
    try {
      if (typeof sock.newsletterSubscribed === 'function') {
        const subs = await sock.newsletterSubscribed();
        channels = Object.values(subs || {}).map(c => ({ id: c.id, name: c.name }));
      }
    } catch (e) {}
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  res.json({
    status: waStatus,
    qr: latestQR,
    savedChannelJid: cfg.channelJid,
    savedChannelLink: cfg.channelLink || DEFAULT_CHANNEL_LINK,
    channels
  });
});

app.post('/api/wa-reset', async (req, res) => {
  const { password } = req.body;
  if (!checkAdminPassword(password, res)) return;
  pairingPhoneNumber = null;
  try { if (sock) sock.end(); } catch (e) {}
  fs.rmSync(path.join(__dirname, 'auth_info'), { recursive: true, force: true });
  fs.mkdirSync(path.join(__dirname, 'auth_info'), { recursive: true });
  waStatus = 'disconnected';
  latestQR = null;
  connectWhatsApp();
  res.json({ success: true });
});

app.get('/api/stickers', (req, res) => {
  try {
    const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    const valid = data.filter(item => fs.existsSync(path.join(__dirname, 'public', item.stickerUrl)));
    res.json(valid);
  } catch (e) {
    res.json([]);
  }
});

app.post('/api/like/:id', (req, res) => {
  try {
    const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    const item = data.find(s => s.id === req.params.id);
    if (item) {
      item.likes = (item.likes || 0) + 1;
      fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
      return res.json({ likes: item.likes });
    }
    res.status(404).json({ error: 'غير موجود' });
  } catch (e) {
    res.status(500).json({ error: 'خطأ' });
  }
});

app.post('/api/fetch-url', async (req, res) => {
  const { url, password } = req.body;
  if (!checkAdminPassword(password, res)) return;
  if (!url) return res.status(400).json({ error: 'يرجى إدخال الرابط' });
  let safeUrl;
  try { safeUrl = validateSocialUrl(url); }
  catch (e) { return res.status(400).json({ error: e.message }); }

  const tempId = 'preview_' + Date.now();
  const publicPreview = path.join(__dirname, 'public', 'stickers', `${tempId}.mp4`);

  try {
    await downloadSocialVideo(safeUrl, publicPreview);

    if (!fs.existsSync(publicPreview)) {
      return res.status(500).json({ error: 'تعذر تحميل الفيديو من هذا الرابط' });
    }

    res.json({
      success: true,
      previewUrl: `/stickers/${tempId}.mp4`,
      tempFileName: `${tempId}.mp4`
    });
  } catch (error) {
    console.error('yt-dlp fetch error:', error);
    res.status(500).json({ error: 'فشل جلب الفيديو. تأكدي أن الرابط عام (تيك توك، إنستغرام، يوتيوب).' });
  }
});

app.post('/api/publish', upload.single('video'), async (req, res) => {
  const {
    title,
    category,
    password,
    publishToChannel,
    tempFileName,
    socialUrl,
    startTime = '0',
    endTime = '7',
    speed = '1',
    cropX = '0',
    cropY = '0',
    cropW = '1',
    cropH = '1',
    overlayText = '',
    textColor = 'white',
    textX = '0.5',
    textY = '0.8'
  } = req.body;

  if (!checkAdminPassword(password, res)) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    return;
  }

  const outputId = Date.now().toString();
  let inputVideoPath = null;
  const stickerPath = path.join(__dirname, 'public', 'stickers', `${outputId}.webp`);
  const gifStickerPath = path.join(__dirname, 'uploads', `${outputId}_gif.mp4`);
  const webAudioPath = path.join(__dirname, 'public', 'audio', `${outputId}.mp3`);

  try {
    if (req.file) {
      inputVideoPath = req.file.path;
    } else if (tempFileName) {
      if (!/^preview_\d+\.mp4$/.test(tempFileName)) {
        return res.status(400).json({ error: 'ملف المعاينة غير صالح' });
      }
      inputVideoPath = path.join(__dirname, 'public', 'stickers', tempFileName);
    } else if (socialUrl && socialUrl.trim() !== '') {
      const safeUrl = validateSocialUrl(socialUrl);
      inputVideoPath = path.join(__dirname, 'uploads', `dl_${outputId}.mp4`);
      await downloadSocialVideo(safeUrl, inputVideoPath);
    } else {
      return res.status(400).json({ error: 'يرجى اختيار فيديو أو جلب الرابط أولاً' });
    }

    if (!fs.existsSync(inputVideoPath)) {
      return res.status(500).json({ error: 'تعذر قراءة ملف الفيديو' });
    }

    const startSec = Math.max(0, parseFloat(startTime) || 0);
    const endSec = Math.max(startSec + 0.5, parseFloat(endTime) || (startSec + 7));
    const spd = Math.max(0.5, Math.min(2.0, parseFloat(speed) || 1));

    const rawDuration = endSec - startSec;
    const stickerOutputDur = Math.min(8, rawDuration / spd);
    const clipOutputDur = Math.min(15, rawDuration / spd);

    const cx = Math.max(0, Math.min(0.95, parseFloat(cropX) || 0));
    const cy = Math.max(0, Math.min(0.95, parseFloat(cropY) || 0));
    const cw = Math.max(0.05, Math.min(1 - cx, parseFloat(cropW) || 1));
    const ch = Math.max(0.05, Math.min(1 - cy, parseFloat(cropH) || 1));

    let textFilter = '';
    if (overlayText && overlayText.trim() !== '') {
      const safeText = overlayText.trim()
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/:/g, '\\:')
        .replace(/,/g, '\\,')
        .replace(/;/g, '\\;')
        .replace(/%/g, '\\%')
        .replace(/\[/g, '\\[')
        .replace(/\]/g, '\\]');
      const colorMap = {
        white: 'white',
        yellow: '#FACC15',
        red: '#EF4444',
        green: '#10B981'
      };
      const fontColor = colorMap[textColor] || 'white';
      const tx = Math.max(0.05, Math.min(0.95, parseFloat(textX) || 0.5));
      const ty = Math.max(0.05, Math.min(0.95, parseFloat(textY) || 0.8));

      textFilter = `,drawtext=text='${safeText}':fontcolor=${fontColor}:fontsize=34:borderw=3:bordercolor=black:x=(w*${tx.toFixed(3)})-(text_w/2):y=(h*${ty.toFixed(3)})-(text_h/2)`;
    }

    // 1. ملف MP4 مربع (512x512) مدمج بالصوت لإرساله للقناة بنمط GIF المتحرك التلقائي
    const vfGifMp4 = `setpts=PTS/${spd},crop=iw*${cw.toFixed(4)}:ih*${ch.toFixed(4)}:iw*${cx.toFixed(4)}:ih*${cy.toFixed(4)},scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=white${textFilter},fps=15,format=yuv420p`;
    const gifMp4Args = [
      '-y', '-ss', startSec.toFixed(3), '-i', inputVideoPath,
      '-t', clipOutputDur.toFixed(2), '-vf', vfGifMp4,
      '-filter:a', `atempo=${spd}`,
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '26',
      '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart',
      gifStickerPath
    ];

    // 2. نسخة WebP شفافة لمعرض الموقع
    const vfWebp = `setpts=PTS/${spd},crop=iw*${cw.toFixed(4)}:ih*${ch.toFixed(4)}:iw*${cx.toFixed(4)}:ih*${cy.toFixed(4)},scale=512:512:force_original_aspect_ratio=decrease,format=rgba,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000${textFilter},fps=12`;
    const stickerArgs = [
      '-y', '-ss', startSec.toFixed(3), '-i', inputVideoPath,
      '-t', Math.min(6, stickerOutputDur).toFixed(2), '-vf', vfWebp,
      '-vcodec', 'libwebp', '-lossless', '0', '-compression_level', '6',
      '-q:v', '35', '-loop', '0', '-preset', 'default', '-an', '-vsync', '0',
      stickerPath
    ];

    // 3. نسخة MP3 لمعرض الموقع
    const mp3Args = [
      '-y', '-ss', startSec.toFixed(3), '-i', inputVideoPath,
      '-t', clipOutputDur.toFixed(2), '-vn', '-map', '0:a:0',
      '-filter:a', `atempo=${spd}`,
      '-c:a', 'libmp3lame', '-q:a', '2', '-f', 'mp3', webAudioPath
    ];

    await Promise.all([
      execFilePromise('ffmpeg', gifMp4Args, { timeout: 120000, maxBuffer: 2 * 1024 * 1024 }),
      execFilePromise('ffmpeg', stickerArgs, { timeout: 120000, maxBuffer: 2 * 1024 * 1024 }),
      execFilePromise('ffmpeg', mp3Args, { timeout: 120000, maxBuffer: 2 * 1024 * 1024 })
    ]);

    const { transcodeToWhatsAppOpus, buildWhatsAppStickerMeta, injectWhatsAppExif } =
      await import('wa-sound-sticker');
    const soundDuration = Math.min(6, stickerOutputDur);
    const soundAudio = transcodeToWhatsAppOpus(inputVideoPath, {
      startSec,
      durationSec: soundDuration,
      maxDurationSec: 10
    });
    const soundMeta = buildWhatsAppStickerMeta({
      packName: 'LAYLA WORLD',
      publisher: 'LAYLA WORLD',
      emojis: ['🔊'],
      soundSha256: soundAudio.soundSha256
    });
    const soundWebp = injectWhatsAppExif(fs.readFileSync(stickerPath), soundMeta);
    fs.writeFileSync(stickerPath, soundWebp);

    if (!fs.existsSync(gifStickerPath) || !fs.existsSync(stickerPath)) {
      throw new Error('فشل ffmpeg في إنشاء ملفات الستيكر');
    }

    if (sock && waStatus === 'connected') {
      await resolveChannelByInvite();
    }

    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    let channelSent = false;
    let channelNote = '';
    let channelMode = null;

    if (publishToChannel === 'true') {
      if (sock && waStatus === 'connected' && cfg.channelJid) {
        try {
          const { sendSoundSticker } = await import('wa-sound-sticker');
          await sendSoundSticker(sock, cfg.channelJid, {
            webpBuffer: soundWebp,
            audioBuffer: soundAudio.oggBuffer,
            audioSeconds: soundAudio.seconds,
            audioMimetype: 'audio/ogg; codecs=opus',
            isAnimated: true,
            emojis: ['🔊']
          });
          channelSent = true;
          channelMode = 'native';
        } catch (nativeError) {
          console.error('Native sound sticker send failed; using video fallback:', nativeError);
          await sock.sendMessage(cfg.channelJid, {
            sticker: soundWebp,
            isAnimated: true
          });
          await sock.sendMessage(cfg.channelJid, {
            audio: soundAudio.oggBuffer,
            mimetype: 'audio/ogg; codecs=opus',
            ptt: true
          });
          channelSent = true;
          channelMode = 'separate_audio_fallback';
          channelNote = ' تعذّر إرسال الملصق الصوتي الأصلي؛ أُرسل الملصق والصوت في رسالتين منفصلتين كبديل.';
        }
      } else {
        channelNote = ' (تم الحفظ في الموقع، اربطي الواتساب من تبويب ربط القناة للإرسال للقناة)';
      }
    }

    if (fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);
    if (fs.existsSync(gifStickerPath)) fs.unlinkSync(gifStickerPath);

    const newEntry = {
      id: outputId,
      title: (title && title.trim()) ? title.trim() : 'ستيكر صوتي',
      category: category || 'منوعات',
      stickerUrl: `/stickers/${outputId}.webp`,
      audioUrl: `/audio/${outputId}.mp3`,
      likes: 0,
      createdAt: new Date().toISOString()
    };

    const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    data.unshift(newEntry);
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));

    res.json({ success: true, channelSent, channelMode, channelNote, item: newEntry });
  } catch (error) {
    console.error('Publish Error:', error);
    if (inputVideoPath && fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);
    if (fs.existsSync(gifStickerPath)) fs.unlinkSync(gifStickerPath);
    res.status(500).json({ error: 'فشل التحويل: تأكدي من وجود صوت في الفيديو.' });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`LAYLA WORLD Server running on port ${PORT}`);
});
