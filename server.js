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
        sock.ev
