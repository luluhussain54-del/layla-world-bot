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

// إعدادات القناة وكلمة مرور لوحة التحكم
const CHANNEL_JID = process.env.CHANNEL_JID || '120363000000000000@newsletter';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'layla2026';

// إنشاء المجلدات الضرورية تلقائياً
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
if (!fs.existsSync(DB_FILE)) {
  fs.writeFileSync(DB_FILE, JSON.stringify([], null, 2));
}

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const upload = multer({ dest: path.join(__dirname, 'uploads') });

let sock = null;
let waStatus = 'disconnected';
let latestQR = null;

// الاتصال بواتساب عبر Baileys مع منع إغلاق السيرفر عند انقطاع الاتصال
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
        console.log('QR Code جاهز للمسح');
      }
      if (connection === 'close') {
        const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
        waStatus = 'disconnected';
        console.log('انقطع اتصال واتساب، جاري إعادة المحاولة:', shouldReconnect);
        if (shouldReconnect) {
          setTimeout(connectWhatsApp, 5000);
        }
      } else if (connection === 'open') {
        waStatus = 'connected';
        latestQR = null;
        console.log('تم الاتصال بواتساب بنجاح!');
      }
    });
  } catch (err) {
    console.error('خطأ في تهيئة واتساب (السيرفر مستمر في العمل):', err);
  }
}

connectWhatsApp();

// منع توقف السيرفر بسبب أي خطأ غير متوقع
process.on('uncaughtException', (err) => console.error('Uncaught Exception:', err));
process.on('unhandledRejection', (err) => console.error('Unhandled Rejection:', err));

// جلب قائمة الستيكرات للموقع
app.get('/api/stickers', (req, res) => {
  try {
    const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    res.json(data);
  } catch (e) {
    res.json([]);
  }
});

// حالة الاتصال بالواتساب
app.get('/api/status', (req, res) => {
  res.json({ status: waStatus, qr: latestQR });
});

// زيادة عداد الإعجاب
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

// معالجة الفيديو ونشره (ستيكر متحرك + ملاحظة صوتية في القناة + MP3 في الموقع)
app.post('/api/publish', upload.single('video'), async (req, res) => {
  const { title, category, password, publishToChannel } = req.body;

  if (password !== ADMIN_PASSWORD) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  }

  if (!req.file) {
    return res.status(400).json({ error: 'يرجى اختيار ملف فيديو أولاً' });
  }

  const outputId = Date.now().toString();
  const inputVideoPath = req.file.path;
  const stickerPath = path.join(__dirname, 'public', 'stickers', `${outputId}.webp`);
  const voiceNotePath = path.join(__dirname, 'uploads', `${outputId}.ogg`);
  const webAudioPath = path.join(__dirname, 'public', 'audio', `${outputId}.mp3`);

  try {
    // 1. تحويل الفيديو إلى ستيكر متحرك WebP (مقاس 512x512 صامت)
    const stickerCmd = `ffmpeg -y -i "${inputVideoPath}" -t 7 -vf "scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:-1:-1:color=white@0.0" -vcodec libwebp -lossless 0 -compression_level 6 -q:v 50 -loop 0 -preset default -an -vsync 0 "${stickerPath}"`;

    // 2. استخراج الصوت بصيغة OGG Opus لإرساله كملاحظة صوتية في القناة
    const voiceCmd = `ffmpeg -y -i "${inputVideoPath}" -vn -c:a libopus -b:a 64k "${voiceNotePath}"`;

    // 3. استخراج الصوت بصيغة MP3 ليعمل في الموقع وقابل للتحميل على كل الأجهزة
    const mp3Cmd = `ffmpeg -y -i "${inputVideoPath}" -vn -c:a libmp3lame -q:a 2 "${webAudioPath}"`;

    await Promise.all([
      execPromise(stickerCmd),
      execPromise(voiceCmd),
      execPromise(mp3Cmd)
    ]);

    // 4. النشر في قناة الواتساب إذا كان الخيار مفعلاً والاتصال مفتوحاً
    let channelSent = false;
    if (publishToChannel === 'true' && sock && waStatus === 'connected') {
      // إرسال الستيكر المتحرك أولاً
      await sock.sendMessage(CHANNEL_JID, {
        sticker: fs.readFileSync(stickerPath)
      });

      // انتظار 1.5 ثانية لضمان الترتيب
      await new Promise(resolve => setTimeout(resolve, 1500));

      // إرسال الملاحظة الصوتية أسفل الستيكر مباشرة
      await sock.sendMessage(CHANNEL_JID, {
        audio: fs.readFileSync(voiceNotePath),
        mimetype: 'audio/ogg; codecs=opus',
        ptt: true
      });
      channelSent = true;
    }

    // حذف الملفات المؤقتة
    if (fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);
    if (fs.existsSync(voiceNotePath)) fs.unlinkSync(voiceNotePath);

    // حفظ البيانات في قاعدة بيانات الموقع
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

    res.json({
      success: true,
      channelSent,
      item: newEntry
    });

  } catch (error) {
    console.error('خطأ أثناء المعالجة:', error);
    if (fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);
    if (fs.existsSync(voiceNotePath)) fs.unlinkSync(voiceNotePath);
    res.status(500).json({ error: 'حدث خطأ أثناء معالجة الفيديو، تأكد من تثبيت ffmpeg على السيرفر' });
  }
});

// تشغيل سيرفر الويب على المنفذ المطلوب في Railway
app.listen(PORT, '0.0.0.0', () => {
  console.log(`LAYLA WORLD Server running on port ${PORT}`);
});
