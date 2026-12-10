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
  Browsers,
  proto,
  prepareWAMessageMedia,
  generateWAMessageFromContent,
  jidNormalizedUser
} = require('@whiskeysockets/baileys');
const pino = require('pino');

const execFileAsync = promisify(execFile);
const app = express();
const PORT = process.env.PORT || 3000;
const DEFAULT_TARGET_PHONE = '97339822029';

const DATA_DIR = process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const STICKERS_DIR = path.join(DATA_DIR, 'stickers');
const AUDIO_DIR = path.join(DATA_DIR, 'audio');
const AUTH_DIR = path.join(DATA_DIR, 'wa_auth');
const DB_FILE = path.join(DATA_DIR, 'stickers.json');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const TEMPLATE_FILE = path.join(DATA_DIR, 'sound_sticker_template.bin');

[DATA_DIR, UPLOADS_DIR, STICKERS_DIR, AUDIO_DIR, AUTH_DIR].forEach((dir) => {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
});

if (!fs.existsSync(DB_FILE)) fs.writeFileSync(DB_FILE, JSON.stringify([], null, 2));
if (!fs.existsSync(CONFIG_FILE)) {
  fs.writeFileSync(
    CONFIG_FILE,
    JSON.stringify({
      channelLink: 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C',
      channelJid: ''
    }, null, 2)
  );
}

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/stickers', express.static(STICKERS_DIR));
app.use('/audio', express.static(AUDIO_DIR));
app.use('/temp', express.static(UPLOADS_DIR));

const upload = multer({
  dest: UPLOADS_DIR,
  limits: { fileSize: 60 * 1024 * 1024 }
});

let sock = null;
let waStatus = 'disconnected';
let currentQR = null;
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

function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch {
    return {
      channelLink: 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C',
      channelJid: ''
    };
  }
}

function writeConfig(data) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(data, null, 2));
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

async function sendCapturedSoundSticker(sockInstance, targetJid, webpPath, oggPath) {
  const cleanTarget = jidNormalizedUser(targetJid);
  const myCleanJid = jidNormalizedUser(sockInstance.user.id);

  let verifiedJid = cleanTarget;
  try {
    if (!cleanTarget.endsWith('@lid')) {
      const [result] = await sockInstance.onWhatsApp(cleanTarget.split('@')[0]);
      if (result?.exists && result?.jid) {
        verifiedJid = result.jid;
      }
    }
  } catch {}

  if (!fs.existsSync(TEMPLATE_FILE)) {
    throw new Error('لم يتم التقاط قالب ملصق صوتي بعد! أرسلي أي ملصق صوتي جاهز للبوت أولاً.');
  }

  const [stickerMedia, audioMedia] = await Promise.all([
    prepareWAMessageMedia(
      { sticker: fs.readFileSync(webpPath), isAnimated: true },
      { upload: sockInstance.waUploadToServer }
    ),
    prepareWAMessageMedia(
      { audio: fs.readFileSync(oggPath), mimetype: 'audio/ogg; codecs=opus', ptt: false },
      { upload: sockInstance.waUploadToServer }
    )
  ]);

  const rawTemplateBytes = fs.readFileSync(TEMPLATE_FILE);
  const templateMsg = proto.Message.decode(rawTemplateBytes);
  const stickerObj = templateMsg.stickerMessage;

  if (!stickerObj) {
    throw new Error('القالب المحفوظ غير صالح، أرسلي ملصقاً صوتياً آخر.');
  }

  stickerObj.url = stickerMedia.stickerMessage.url;
  stickerObj.directPath = stickerMedia.stickerMessage.directPath;
  stickerObj.mediaKey = stickerMedia.stickerMessage.mediaKey;
  stickerObj.fileSha256 = stickerMedia.stickerMessage.fileSha256;
  stickerObj.fileEncSha256 = stickerMedia.stickerMessage.fileEncSha256;
  stickerObj.fileLength = stickerMedia.stickerMessage.fileLength;
  stickerObj.mediaKeyTimestamp = stickerMedia.stickerMessage.mediaKeyTimestamp;
  stickerObj.isAnimated = true;

  const waMessage = generateWAMessageFromContent(
    verifiedJid,
    { stickerMessage: stickerObj },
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

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      console.log('UPSERT EVENT:', type, 'count:', messages.length);
      for (const msg of messages) {
        if (!msg.message) continue;
        const rawFrom = msg.key.remoteJid;
        const replyJid = msg.key.remoteJidAlt || rawFrom;

        console.log(
          'MSG FROM:',
          rawFrom,
          'ALT:',
          msg.key.remoteJidAlt,
          'FROM_ME:',
          msg.key.fromMe,
          'KEYS:',
          Object.keys(msg.message)
        );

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

        const incomingSticker = innerMsg?.stickerMessage;

        if (incomingSticker) {
          if (msg.key.fromMe && fs.existsSync(TEMPLATE_FILE)) continue;
          try {
            const encodedMsg = proto.Message.encode({ stickerMessage: incomingSticker }).finish();
            fs.writeFileSync(TEMPLATE_FILE, Buffer.from(encodedMsg));
            const keysInfo = Object.keys(incomingSticker).join(', ');
            await sock.sendMessage(
              replyJid,
              {
                text: `✅ تم التقاط قالب الملصق وحفظه بنجاح!\nالحقول المكتشفة: ${keysInfo}\n\nالآن أرسلي كلمة "آخر" لاختبار إرسال ملصقكِ بنفس القالب.`
              },
              { quoted: msg }
            );
          } catch (capErr) {
            console.error('Capture error:', capErr);
          }
          continue;
        }

        const text = (
          innerMsg?.conversation ||
          innerMsg?.extendedTextMessage?.text ||
          ''
        ).trim();

        if (
          msg.key.fromMe &&
          (text.startsWith('✅') ||
            text.startsWith('ℹ️') ||
            text.startsWith('⚠️') ||
            text.startsWith('لا توجد'))
        ) {
          continue;
        }

        if (!text) {
          const msgTypes = Object.keys(innerMsg || {}).filter((k) => k !== 'messageContextInfo');
          if (msgTypes.length > 0 && !msg.key.fromMe) {
            await sock.sendMessage(
              replyJid,
              {
                text: `ℹ️ وصلت رسالة من نوع: (${msgTypes.join(', ')})\nملاحظة: هذا العنصر ليس ملصق واتساب (stickerMessage)، أرسلي ملصقاً من قائمة الملصقات بالأسفل.`
              },
              { quoted: msg }
            );
          }
          continue;
        }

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
              await sendCapturedSoundSticker(sock, replyJid, sPath, oPath);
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
      }
    });
  } catch (err) {
    console.error('WA Init Error:', err);
    waStatus = 'disconnected';
  }
}

connectToWhatsApp();

app.get('/api/config', (req, res) => {
  res.json(readConfig());
});

app.post('/api/config', (req, res) => {
  const { password, channelJid, channelLink } = req.body;
  if (password !== ADMIN_PASSWORD) return res.status(401).json({ error: 'كلمة المرور غير صحيحة' });
  const cfg = readConfig();
  if (channelJid !== undefined) cfg.channelJid = channelJid;
  if (channelLink !== undefined) cfg.channelLink = channelLink;
  writeConfig(cfg);
  res.json({ success: true });
});

app.get('/api/wa-info', async (req, res) => {
  const cfg = readConfig();
  res.json({
    status: waStatus,
    qr: currentQR,
    phone: connectedPhone,
    savedChannelJid: cfg.channelJid || '',
    savedChannelLink: cfg.channelLink || 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C',
    channels: []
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
    await execFileAsync('yt-dlp', [
      '-f', 'best[ext=mp4][height<=720]/best[ext=mp4]',
      '-o', outPath,
      url.trim()
    ]);
    res.json({ success: true, tempFileName, previewUrl: `/temp/${tempFileName}` });
  } catch (err) {
    res.status(500).json({ error: 'تعذر جلب الفيديو من الرابط' });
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

app.post('/api/publish', upload.single('video'), async (req, res) => {
  try {
    const {
      password, title, category, publishToChannel,
      startTime, endTime, speed,
      cropX, cropY, cropW, cropH,
      overlayText, textColor, textX, textY,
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
      await execFileAsync('yt-dlp', [
        '-f', 'best[ext=mp4][height<=720]/best[ext=mp4]',
        '-o', inputVideoPath,
        socialUrl.trim()
      ]);
    } else {
      return res.status(400).json({ error: 'يرجى اختيار فيديو أو إدخال رابط' });
    }

    const start = Math.max(0, parseFloat(startTime) || 0);
    const end = Math.max(start + 0.5, parseFloat(endTime) || 7);
    const spd = Math.min(Math.max(parseFloat(speed) || 1, 0.5), 2.5);
    const rawDuration = end - start;
    const finalDuration = Math.min(rawDuration / spd, 8);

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

    let vf = `crop=iw*${cw}:ih*${ch}:iw*${cx}:ih*${cy},setpts=${(1 / spd).toFixed(4)}*PTS,scale=512:512:force_original_aspect_ratio=decrease,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000,fps=15`;

    if (overlayText && overlayText.trim()) {
      const colorMap = { white: 'white', yellow: '#FACC15', red: '#EF4444', green: '#10B981' };
      const fontColor = colorMap[textColor] || 'white';
      const tx = Math.max(0.05, Math.min(0.95, parseFloat(textX) || 0.5));
      const ty = Math.max(0.05, Math.min(0.95, parseFloat(textY) || 0.82));
      const safeText = overlayText.trim().replace(/[:'\\]/g, ' ');
      vf += `,drawtext=text='${safeText}':fontcolor=${fontColor}:fontsize=32:borderw=2:bordercolor=black:x=(w*${tx})-(text_w/2):y=(h*${ty})-(text_h/2)`;
    }

    await execFileAsync('ffmpeg', [
      '-y', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath,
      '-t', String(finalDuration), '-vf', vf, '-vcodec', 'libwebp', '-lossless', '0',
      '-compression_level', '4', '-q:v', '65', '-loop', '0', '-preset', 'default', '-an', stickerPath
    ]);

    await addStickerExif(stickerPath);

    await execFileAsync('ffmpeg', [
      '-y', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath,
      '-t', String(finalDuration), '-vn', '-af', `atempo=${spd}`, '-c:a', 'libopus',
      '-b:a', '48k', '-ar', '48000', oggPath
    ]);

    await execFileAsync('ffmpeg', [
      '-y', '-ss', String(start), '-t', String(rawDuration), '-i', inputVideoPath,
      '-t', String(finalDuration), '-vn', '-af', `atempo=${spd}`, '-c:a', 'aac',
      '-b:a', '96k', m4aPath
    ]);

    if (fs.existsSync(inputVideoPath)) fs.unlinkSync(inputVideoPath);

    const item = {
      id,
      title: (title || 'ستيكر صوتي').trim(),
      category: (category || 'منوعات').trim(),
      stickerUrl: `/stickers/${stickerFilename}`,
      audioUrl: `/audio/${m4aFilename}`,
      likes: 0,
      createdAt: new Date().toISOString()
    };

    const db = readDB();
    db.push(item);
    writeDB(db);

    let channelSent = false;
    let channelNote = '';

    if (publishToChannel === 'true') {
      if (sock && waStatus === 'connected' && sock.user?.id) {
        const targetPhone = (process.env.TARGET_PHONE || DEFAULT_TARGET_PHONE).replace(/[^0-9]/g, '');
        const receiverJid = `${targetPhone}@s.whatsapp.net`;
        try {
          await sendCapturedSoundSticker(sock, receiverJid, stickerPath, oggPath);
          channelSent = true;
          channelNote = `\nتم إرسال الملصق الصوتي مباشرة إلى ${targetPhone}!`;
        } catch (sendErr) {
          channelNote = `\n${sendErr.message}`;
        }
      } else {
        channelNote = '\n(تم الحفظ في المعرض — اربطي الواتساب أولاً للإرسال التلقائي)';
      }
    }

    res.json({ success: true, item, channelSent, channelNote });
  } catch (err) {
    res.status(500).json({ error: 'حدث خطأ أثناء المعالجة: ' + err.message });
  }
});

app.listen(PORT, () => {
  console.log(`LAYLA WORLD server running on port ${PORT}`);
});
