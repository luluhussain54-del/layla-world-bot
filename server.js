const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { exec } = require('child_process');
const util = require('util');
const pino = require('pino');
const webp = require('node-webpmux');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers
} = require('@whiskeysockets/baileys');
const { sendNativeSoundSticker } = require('./sticker-audio-patch');

const execPromise = util.promisify(exec);
const app = express();
const PORT = process.env.PORT || 8080;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'layla2026';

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

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({ dest: path.join(__dirname, 'uploads') });

async function addWhatsAppExif(webpPath, packName = 'LAYLA WORLD', authorName = '@Layla_world') {
  const img = new webp.Image();
  await img.load(webpPath);

  const json = {
    'sticker-pack-id': crypto.randomBytes(16).toString('hex'),
    'sticker-pack-name': packName,
    'sticker-pack-publisher': authorName,
    'emojis': ['🎧', '✨']
  };

  const exifAttr = Buffer.from([
    0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00,
    0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x16, 0x00, 0x00, 0x00
  ]);
  const jsonBuff = Buffer.from(JSON.stringify(json), 'utf-8');
  const exif = Buffer.concat([exifAttr, jsonBuff]);
  exif.writeUIntLE(jsonBuff.length, 14, 4);

  img.exif = exif;
  await img.save(webpPath);
}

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
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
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
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });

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
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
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
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  if (!url) return res.status(400).json({ error: 'يرجى إدخال الرابط' });

  const tempId = 'preview_' + Date.now();
  const publicPreview = path.join(__dirname, 'public', 'stickers', `${tempId}.mp4`);

  try {
    const cmd = `yt-dlp -f "best[ext=mp4]/best" --no-playlist -o "${publicPreview}" "${url.trim()}"`;
    await execPromise(cmd);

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
    endTime = '6',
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

  if (password !== ADMIN_PASSWORD) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  }

  const outputId = Date.now().toString();
  let inputVideoPath = null;

  try {
    if (req.file) {
      inputVideoPath = req.file.path;
    } else if (tempFileName) {
      inputVideoPath = path.join(__dirname, 'public', 'stickers', path.basename(tempFileName));
    } else if (socialUrl && socialUrl.trim() !== '') {
      inputVideoPath = path.join(__dirname, 'uploads', `dl_${outputId}.mp4`);
      await execPromise(`yt-dlp -f "best[ext=mp4]/best" --no-playlist -o "${inputVideoPath}" "${socialUrl.trim()}"`);
    } else {
      return res.status(400).json({ error: 'يرجى اختيار فيديو أو جلب الرابط أولاً' });
    }

    if (!fs.existsSync(inputVideoPath)) {
      return res.status(500).json({ error: 'تعذر قراءة ملف الفيديو' });
    }

    const stickerPath = path.join(__dirname, 'public', 'stickers', `${outputId}.webp`);
    const voiceNotePath = path.join(__dirname, 'uploads', `${outputId}.ogg`);
    const webAudioPath = path.join(__dirname, 'public', 'audio', `${outputId}.mp3`);

    const startSec = Math.max(0, parseFloat(startTime) || 0);
    const endSec = Math.max(startSec + 0.5, parseFloat(endTime) || (startSec + 6));
    const spd = Math.max(0.5, Math.min(2.0, parseFloat(speed) || 1));

    const rawDuration = endSec - startSec;
    const stickerOutputDur = Math.min(6, rawDuration / spd);
    const audioOutputDur = Math.min(30, rawDuration / spd);

    const cx = Math.max(0, Math.min(0.95, parseFloat(cropX) || 0));
    const cy = Math.max(0, Math.min(0.95, parseFloat(cropY) || 0));
    const cw = Math.max(0.05, Math.min(1 - cx, parseFloat(cropW) || 1));
    const ch = Math.max(0.05, Math.min(1 - cy, parseFloat(cropH) || 1));

    let textFilterStr = '';
    if (overlayText && overlayText.trim() !== '') {
      const safeText = overlayText.trim()
        .replace(/\\/g, '\\\\')
        .replace(/'/g, "\\'")
        .replace(/:/g, '\\:');
      const colorMap = {
        white: 'white',
        yellow: '#FACC15',
        red: '#EF4444',
        green: '#10B981'
      };
      const fontColor = colorMap[textColor] || 'white';
      const tx = Math.max(0.05, Math.min(0.95, parseFloat(textX) || 0.5));
      const ty = Math.max(0.05, Math.min(0.95, parseFloat(textY) || 0.8));

      textFilterStr = `,drawtext=text='${safeText}':fontcolor=${fontColor}:fontsize=34:borderw=3:bordercolor=black:x=(w*${tx.toFixed(3)})-(text_w/2):y=(h*${ty.toFixed(3)})-(text_h/2)`;
    }

    const buildStickerFilter = (fpsVal) => {
      return [
        `setpts=PTS/${spd}`,
        `crop=iw*${cw.toFixed(4)}:ih*${ch.toFixed(4)}:iw*${cx.toFixed(4)}:ih*${cy.toFixed(4)}`,
        `scale=512:512:force_original_aspect_ratio=decrease`,
        `format=rgba`,
        `pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
        `fps=${fpsVal}`
      ].join(',') + textFilterStr;
    };

    const stickerCmd = `ffmpeg -y -ss ${startSec} -i "${inputVideoPath}" -t ${stickerOutputDur.toFixed(2)} -vf "${buildStickerFilter(12)}" -vcodec libwebp -lossless 0 -compression_level 6 -q:v 35 -loop 0 -preset default -an -vsync 0 "${stickerPath}"`;
    const voiceCmd = `ffmpeg -y -ss ${startSec} -i "${inputVideoPath}" -t ${stickerOutputDur.toFixed(2)} -vn -filter:a "atempo=${spd}" -ac 1 -avoid_negative_ts make_zero -c:a libopus -b:a 64k "${voiceNotePath}"`;
    const mp3Cmd = `ffmpeg -y -ss ${startSec} -i "${inputVideoPath}" -t ${audioOutputDur.toFixed(2)} -vn -filter:a "atempo=${spd}" -c:a libmp3lame -q:a 2 "${webAudioPath}"`;

    await Promise.all([
      execPromise(stickerCmd),
      execPromise(voiceCmd),
      execPromise(mp3Cmd)
    ]);

    if (!fs.existsSync(stickerPath) || !fs.existsSync(voiceNotePath) || !fs.existsSync(webAudioPath)) {
      throw new Error('فشل ffmpeg في إنشاء ملفات الستيكر أو الصوت');
    }

    // ضغط ذكي تحت 450KB لضمان قبول واتساب للحركة دائماً
    if (fs.statSync(stickerPath).size > 450 * 1024) {
      const compactCmd = `ffmpeg -y -ss ${startSec} -i "${inputVideoPath}" -t ${Math.min(4.5, stickerOutputDur).toFixed(2)} -vf "${buildStickerFilter(8)}" -vcodec libwebp -lossless 0 -compression_level 6 -q:v 22 -loop 0 -preset default -an -vsync 0 "${stickerPath}"`;
      await execPromise(compactCmd);
    }

    const packTitle = (title && title.trim()) ? title.trim() : 'LAYLA WORLD';
    await addWhatsAppExif(stickerPath, packTitle, '@Layla_world');

    if (sock && waStatus === 'connected') {
      await resolveChannelByInvite();
    }

    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    let channelSent = false;
    let channelNote = '';

    if (publishToChannel === 'true') {
      if (sock && waStatus === 'connected' && cfg.channelJid) {
        await sendNativeSoundSticker(sock, cfg.channelJid, stickerPath, voiceNotePath, true);
        channelSent = true;
      } else {
        channelNote = ' (تم الحفظ في الموقع، اربطي الواتساب من تبويب ربط القناة للإرسال للقناة)';
      }
    }

    if (inputVideoPath && fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);
    if (fs.existsSync(voiceNotePath)) fs.unlinkSync(voiceNotePath);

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

    res.json({ success: true, channelSent, channelNote, item: newEntry });
  } catch (error) {
    console.error('Publish Error:', error);
    if (inputVideoPath && fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);
    if (fs.existsSync(voiceNotePath)) fs.unlinkSync(voiceNotePath);
    res.status(500).json({ error: 'فشل التحويل: تأكدي من وجود صوت في الفيديو.' });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`LAYLA WORLD Server running on port ${PORT}`);
});
