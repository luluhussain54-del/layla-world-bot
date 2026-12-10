const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { promisify } = require('util');
const WebP = require('node-webpmux');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const QRCode = require('qrcode');
const { sendNativeSoundSticker } = require('./sticker-audio-patch');

const execFileAsync = promisify(execFile);
const app = express();
const PORT = process.env.PORT || 3000;

// مجلدات التخزين المستمر
const DATA_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const STICKERS_DIR = path.join(DATA_DIR, 'stickers');
const AUDIO_DIR = path.join(DATA_DIR, 'audio');
const AUTH_DIR = path.join(DATA_DIR, 'wa_auth');
const DB_FILE = path.join(DATA_DIR, 'stickers.json');

[DATA_DIR, UPLOADS_DIR, STICKERS_DIR, AUDIO_DIR, AUTH_DIR].forEach((dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

if (!fs.existsSync(DB_FILE)) {
  fs.writeFileSync(DB_FILE, JSON.stringify([], null, 2));
}

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/stickers', express.static(STICKERS_DIR));
app.use('/audio', express.static(AUDIO_DIR));

const upload = multer({
  dest: UPLOADS_DIR,
  limits: { fileSize: 50 * 1024 * 1024 }
});

// حالة اتصال واتساب
let sock = null;
let waStatus = 'disconnected';
let currentQR = null;
let pairingCode = null;
let connectedPhone = null;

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

// إضافة بيانات EXIF الرسمية للستيكر باسم LAYLA WORLD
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

// تهيئة اتصال واتساب عبر Baileys
async function connectToWhatsApp(phoneForPairing = null) {
  try {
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

    if (phoneForPairing && !sock.authState.creds.registered) {
      setTimeout(async () => {
        try {
          const cleanPhone = phoneForPairing.replace(/[^0-9]/g, '');
          pairingCode = await sock.requestPairingCode(cleanPhone);
          waStatus = 'pairing';
        } catch (err) {
          console.error('Pairing error:', err.message);
        }
      }, 3000);
    }

    sock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        currentQR = await QRCode.toDataURL(qr);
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
        pairingCode = null;
        connectedPhone = sock.user?.id?.split(':')[0] || null;
        console.log('WhatsApp Connected:', connectedPhone);
      }
    });
  } catch (err) {
    console.error('WA Init Error:', err);
    waStatus = 'disconnected';
  }
}

connectToWhatsApp();

// مسارات حالة واتساب ولوحة الإدارة
app.get('/api/wa/status', (req, res) => {
  res.json({
    status: waStatus,
    qr: currentQR,
    pairingCode,
    phone: connectedPhone
  });
});

app.post('/api/wa/pair', async (req, res) => {
  const { password, phone } = req.body;
  if (password !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  }
  if (!phone) {
    return res.status(400).json({ error: 'أدخلي رقم الهاتف مع رمز الدولة' });
  }
  await connectToWhatsApp(phone);
  setTimeout(() => {
    res.json({ status: waStatus, pairingCode });
  }, 4000);
});

app.post('/api/wa/logout', async (req, res) => {
  const { password } = req.body;
  if (password !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  }
  try {
    if (sock) await sock.logout();
  } catch {}
  fs.rmSync(AUTH_DIR, { recursive: true, force: true });
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  waStatus = 'disconnected';
  connectedPhone = null;
  connectToWhatsApp();
  res.json({ success: true });
});

// جلب الملصقات للمعرض
app.get('/api/stickers', (req, res) => {
  const list = readDB();
  res.json(list.reverse());
});

// مسار إنشاء ونشر الستيكر الصوتي
app.post('/api/create', upload.single('media'), async (req, res) => {
  try {
    const { password, title, category, youtubeUrl, startTime, duration, publishToChannel } = req.body;

    if (password !== ADMIN_PASSWORD) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(401).json({ error: 'كلمة مرور الإدارة غير صحيحة' });
    }

    const id = Date.now().toString();
    let inputVideoPath = null;

    if (req.file) {
      inputVideoPath = req.file.path;
    } else if (youtubeUrl) {
      inputVideoPath = path.join(UPLOADS_DIR, `${id}_yt.mp4`);
      await execFileAsync('yt-dlp', [
        '-f', 'best[ext=mp4][height<=720]/best[ext=mp4]',
        '-o', inputVideoPath,
        youtubeUrl.trim()
      ]);
    } else {
      return res.status(400).json({ error: 'يرجى رفع فيديو أو إدخال رابط' });
    }

    const start = parseFloat(startTime) || 0;
    const dur = Math.min(Math.max(parseFloat(duration) || 5, 1), 8);

    const stickerFilename = `${id}.webp`;
    const oggFilename = `${id}.ogg`;
    const m4aFilename = `${id}.m4a`;

    const stickerPath = path.join(STICKERS_DIR, stickerFilename);
    const oggPath = path.join(AUDIO_DIR, oggFilename);
    const m4aPath = path.join(AUDIO_DIR, m4aFilename);

    // 1. تحويل الفيديو إلى ملصق متحرك WebP (512x512)
    await execFileAsync('ffmpeg', [
      '-y',
      '-ss', String(start),
      '-t', String(dur),
      '-i', inputVideoPath,
      '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,fps=15',
      '-vcodec', 'libwebp',
      '-lossless', '0',
      '-compression_level', '4',
      '-q:v', '65',
      '-loop', '0',
      '-preset', 'default',
      '-an',
      stickerPath
    ]);

    await addStickerExif(stickerPath);

    // 2. استخراج الصوت بصيغة OGG Opus للحقن داخل واتساب
    await execFileAsync('ffmpeg', [
      '-y',
      '-ss', String(start),
      '-t', String(dur),
      '-i', inputVideoPath,
      '-vn',
      '-c:a', 'libopus',
      '-b:a', '48k',
      '-ar', '48000',
      oggPath
    ]);

    // 3. استخراج الصوت بصيغة M4A (AAC) للتنزيل السهل على أندرويد وسامسونج
    await execFileAsync('ffmpeg', [
      '-y',
      '-ss', String(start),
      '-t', String(dur),
      '-i', inputVideoPath,
      '-vn',
      '-c:a', 'aac',
      '-b:a', '96k',
      m4aPath
    ]);

    // تنظيف الملف المؤقت
    if (fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);

    const item = {
      id,
      title: (title || 'ستيكر صوتي').trim(),
      category: (category || 'منوعات').trim(),
      stickerUrl: `/stickers/${stickerFilename}`,
      audioUrl: `/audio/${m4aFilename}`,
      oggUrl: `/audio/${oggFilename}`,
      createdAt: new Date().toISOString()
    };

    const db = readDB();
    db.push(item);
    writeDB(db);

    let channelSent = false;
    let channelNote = '';

    // إرسال الملصق الصوتي المدمج لحسابك الخاص لتعملي له Forward للقناة بضغطة واحدة
    if (publishToChannel === 'true') {
      if (sock && waStatus === 'connected' && sock.user?.id) {
        const myPersonalJid = sock.user.id.split(':')[0] + '@s.whatsapp.net';
        await sendNativeSoundSticker(sock, myPersonalJid, stickerPath, oggPath, true);
        channelSent = true;
        channelNote = ' — وصل الملصق الصوتي لحسابك الخاص على واتساب، اعملي له Forward لقناتك';
      } else {
        channelNote = ' — تم الحفظ في المعرض (اربطي الواتساب أولاً للإرسال التلقائي)';
      }
    }

    res.json({
      success: true,
      item,
      channelSent,
      message: `تم إنشاء الملصق الصوتي بنجاح${channelNote}`
    });
  } catch (err) {
    console.error('Create Error:', err);
    res.status(500).json({ error: 'حدث خطأ أثناء معالجة المقطع: ' + err.message });
  }
});

// حذف ملصق من المعرض
app.delete('/api/stickers/:id', (req, res) => {
  const { password } = req.body;
  if (password !== ADMIN_PASSWORD) {
    return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  }
  const db = readDB();
  const idx = db.findIndex((x) => x.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'غير موجود' });

  const [removed] = db.splice(idx, 1);
  writeDB(db);

  [
    path.join(STICKERS_DIR, `${removed.id}.webp`),
    path.join(AUDIO_DIR, `${removed.id}.ogg`),
    path.join(AUDIO_DIR, `${removed.id}.m4a`)
  ].forEach((f) => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });

  res.json({ success: true });
});

app.listen(PORT, () => {
  console.log(`LAYLA WORLD server running on port ${PORT}`);
});
