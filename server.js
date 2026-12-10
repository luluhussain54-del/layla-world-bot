const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');
const util = require('util');
const pino = require('pino');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');

const execPromise = util.promisify(exec);
const app = express();
const PORT = process.env.PORT || 8080;

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'layla2026';

// إنشاء المجلدات الضرورية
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
    channelLink: 'https://whatsapp.com/channel/0029Va...'
  }, null, 2));
}

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({ dest: path.join(__dirname, 'uploads') });

let sock = null;
let waStatus = 'disconnected';
let latestQR = null;

async function connectWhatsApp() {
  try {
    const { state, saveCreds } = await useMultiFileAuthState(path.join(__dirname, 'auth_info'));
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({
      version,
      logger: pino({ level: 'silent' }),
      auth: state,
      printQRInTerminal: false,
      browser: ['LAYLA WORLD', 'Chrome', '1.0.0']
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        latestQR = qr;
        waStatus = 'qr_ready';
      }
      if (connection === 'close') {
        const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
        waStatus = 'disconnected';
        if (shouldReconnect) setTimeout(connectWhatsApp, 5000);
      } else if (connection === 'open') {
        waStatus = 'connected';
        latestQR = null;
        console.log('WhatsApp Connected!');
      }
    });
  } catch (err) {
    console.error('WA Init Error:', err);
  }
}

connectWhatsApp();

process.on('uncaughtException', (err) => console.error('Uncaught:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled:', err));

// جلب الإعدادات العامة (رابط القناة)
app.get('/api/config', (req, res) => {
  const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  res.json({ channelLink: cfg.channelLink, channelJid: cfg.channelJid });
});

// حفظ إعدادات القناة (الرابط ومعرّف القناة)
app.post('/api/config', (req, res) => {
  const { password, channelJid, channelLink } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });

  const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  if (channelJid !== undefined) cfg.channelJid = channelJid;
  if (channelLink !== undefined) cfg.channelLink = channelLink;
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(cfg, null, 2));
  res.json({ success: true, config: cfg });
});

// حالة الاتصال بواتساب + QR + جلب القنوات المتاحة
app.get('/api/wa-info', async (req, res) => {
  let channels = [];
  if (sock && waStatus === 'connected') {
    try {
      // محاولة جلب القنوات التي تديرها الحسابات المتصلة
      if (typeof sock.newsletterSubscribed === 'function') {
        const subs = await sock.newsletterSubscribed();
        channels = Object.values(subs || {}).map(c => ({ id: c.id, name: c.name }));
      }
    } catch (e) {
      console.log('تعذر جلب قائمة القنوات تلقائياً:', e.message);
    }
  }
  const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  res.json({
    status: waStatus,
    qr: latestQR,
    savedChannelJid: cfg.channelJid,
    savedChannelLink: cfg.channelLink,
    channels
  });
});

// إعادة توليد QR / تسجيل الخروج
app.post('/api/wa-reset', async (req, res) => {
  const { password } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  try {
    if (sock) await sock.logout();
  } catch (e) {}
  fs.rmSync(path.join(__dirname, 'auth_info'), { recursive: true, force: true });
  fs.mkdirSync(path.join(__dirname, 'auth_info'), { recursive: true });
  waStatus = 'disconnected';
  latestQR = null;
  connectWhatsApp();
  res.json({ success: true });
});

// جلب قائمة الستيكرات
app.get('/api/stickers', (req, res) => {
  try {
    res.json(JSON.parse(fs.readFileSync(DB_FILE, 'utf8')));
  } catch (e) {
    res.json([]);
  }
});

// زيادة الإعجاب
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
    res.status(500).json({ error: 'خطأ في السيرفر' });
  }
});

// تحميل فيديو من رابط سوشيال ميديا للمعاينة والتكبير/التصغير قبل النشر
app.post('/api/fetch-url', async (req, res) => {
  const { url, password } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  if (!url) return res.status(400).json({ error: 'يرجى إدخال الرابط' });

  const tempId = 'dl_' + Date.now();
  const outPath = path.join(__dirname, 'uploads', `${tempId}.mp4`);

  try {
    // تحميل الفيديو بأفضل جودة متوافقة بصيغة mp4 عبر yt-dlp
    const cmd = `yt-dlp -f "best[ext=mp4]/best" --no-playlist -o "${outPath}" "${url}"`;
    await execPromise(cmd);

    if (!fs.existsSync(outPath)) {
      return res.status(500).json({ error: 'تعذر تحميل الفيديو من هذا الرابط' });
    }

    // إتاحة الفيديو مؤقتاً للمعاينة في المتصفح
    const publicPreview = path.join(__dirname, 'public', 'stickers', `${tempId}.mp4`);
    fs.renameSync(outPath, publicPreview);

    res.json({
      success: true,
      previewUrl: `/stickers/${tempId}.mp4`,
      tempFileName: `${tempId}.mp4`
    });
  } catch (error) {
    console.error('yt-dlp error:', error);
    res.status(500).json({ error: 'فشل جلب الفيديو من الرابط. تأكد من أن الفيديو عام وليس خاصاً.' });
  }
});

// معالجة الفيديو (مع التكبير/التصغير والقص الزمني) والنشر
app.post('/api/publish', upload.single('video'), async (req, res) => {
  const {
    title,
    category,
    password,
    publishToChannel,
    tempFileName,
    zoom = '1',
    offsetX = '0',
    offsetY = '0',
    startTime = '0'
  } = req.body;

  if (password !== ADMIN_PASSWORD) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  }

  let inputVideoPath = null;
  let isPreviewFile = false;

  if (req.file) {
    inputVideoPath = req.file.path;
  } else if (tempFileName) {
    inputVideoPath = path.join(__dirname, 'public', 'stickers', path.basename(tempFileName));
    isPreviewFile = true;
  }

  if (!inputVideoPath || !fs.existsSync(inputVideoPath)) {
    return res.status(400).json({ error: 'يرجى اختيار فيديو أو جلب رابط أولاً' });
  }

  const outputId = Date.now().toString();
  const stickerPath = path.join(__dirname, 'public', 'stickers', `${outputId}.webp`);
  const voiceNotePath = path.join(__dirname, 'uploads', `${outputId}.ogg`);
  const webAudioPath = path.join(__dirname, 'public', 'audio', `${outputId}.mp3`);

  try {
    const z = Math.max(1, Math.min(3, parseFloat(zoom) || 1));
    const startSec = Math.max(0, parseFloat(startTime) || 0);
    // حساب القص والتكبير (Zoom & Crop) داخل مربع 512x512
    const scaledSize = Math.round(512 * z);
    const maxShift = Math.max(0, scaledSize - 512);
    const cropX = Math.min(maxShift, Math.max(0, Math.round((maxShift / 2) - (parseFloat(offsetX) || 0) * (maxShift / 2))));
    const cropY = Math.min(maxShift, Math.max(0, Math.round((maxShift / 2) - (parseFloat(offsetY) || 0) * (maxShift / 2))));

    const vfFilter = `scale=${scaledSize}:${scaledSize}:force_original_aspect_ratio=increase,crop=512:512:${cropX}:${cropY},fps=15`;

    // 1. تحويل الفيديو إلى ستيكر متحرك WebP مقصوص ومكبّر حسب اختيارك
    const stickerCmd = `ffmpeg -y -ss ${startSec} -i "${inputVideoPath}" -t 7 -vf "${vfFilter}" -vcodec libwebp -lossless 0 -compression_level 6 -q:v 50 -loop 0 -preset default -an -vsync 0 "${stickerPath}"`;

    // 2. استخراج الصوت بصيغة OGG Opus للقناة
    const voiceCmd = `ffmpeg -y -ss ${startSec} -i "${inputVideoPath}" -t 15 -vn -c:a libopus -b:a 64k "${voiceNotePath}"`;

    // 3. استخراج الصوت بصيغة MP3 للموقع والتحميل
    const mp3Cmd = `ffmpeg -y -ss ${startSec} -i "${inputVideoPath}" -t 15 -vn -c:a libmp3lame -q:a 2 "${webAudioPath}"`;

    await Promise.all([
      execPromise(stickerCmd),
      execPromise(voiceCmd),
      execPromise(mp3Cmd)
    ]);

    const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
    let channelSent = false;

    if (publishToChannel === 'true' && sock && waStatus === 'connected' && cfg.channelJid) {
      await sock.sendMessage(cfg.channelJid, {
        sticker: fs.readFileSync(stickerPath)
      });
      await new Promise(resolve => setTimeout(resolve, 1500));
      await sock.sendMessage(cfg.channelJid, {
        audio: fs.readFileSync(voiceNotePath),
        mimetype: 'audio/ogg; codecs=opus',
        ptt: true
      });
      channelSent = true;
    }

    if (fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);
    if (fs.existsSync(voiceNotePath)) fs.unlinkSync(voiceNotePath);

    const newEntry = {
      id: outputId,
      title: title || 'ستيكر صوتي',
      category: category || 'منوعات',
      stickerUrl: `/stickers/${outputId}.webp`,
      audioUrl: `/audio/${outputId}.mp3`,
      likes: 0,
      createdAt: new Date().toISOString()
    };

    const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    data.unshift(newEntry);
    fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));

    res.json({ success: true, channelSent, item: newEntry });
  } catch (error) {
    console.error('Publish Error:', error);
    if (fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);
    if (fs.existsSync(voiceNotePath)) fs.unlinkSync(voiceNotePath);
    res.status(500).json({ error: 'حدث خطأ أثناء معالجة الفيديو' });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`LAYLA WORLD Server running on port ${PORT}`);
});
