process.on('uncaughtException', e => console.error(e.message));
process.on('unhandledRejection', e => console.error(e));
const express = require('express'), cors = require('cors'), { exec } = require('child_process'), ffmpeg = require('fluent-ffmpeg'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
const DIR = path.join(__dirname, 'output');
if (!fs.existsSync(DIR)) fs.mkdirSync(DIR);
app.use('/output', express.static(DIR));

const CFG = path.join(__dirname, 'channel_config.json');
const readCfg = () => { try { return JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch { return { link: 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C', jid: '' }; } };
const writeCfg = d => fs.writeFileSync(CFG, JSON.stringify({ ...readCfg(), ...d }));

let sock = null, CHANNEL_JID = readCfg().jid || '', waStatus = 'جاهز للربط', qrData = '', busy = false;

// --- دوال ترميز Protobuf الثنائي الخام لحقن الصوت داخل StickerMessage ---
function encodeVarint(n) {
  const bytes = [];
  let v = BigInt(n);
  while (v > 0x7fn) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}
function pbTag(fieldNum, wireType) { return encodeVarint((fieldNum << 3) | wireType); }
function pbBytes(fieldNum, buf) {
  if (!buf || !buf.length) return Buffer.alloc(0);
  return Buffer.concat([pbTag(fieldNum, 2), encodeVarint(buf.length), buf]);
}
function pbStr(fieldNum, str) { return str ? pbBytes(fieldNum, Buffer.from(str, 'utf8')) : Buffer.alloc(0); }
function pbVar(fieldNum, val) { return (val !== undefined && val !== null) ? Buffer.concat([pbTag(fieldNum, 0), encodeVarint(val)]) : Buffer.alloc(0); }

function buildNewsletterAudioStickerMessage(stickerMeta, audioMeta) {
  // ترميز AudioMessage المرفق (حقول WAProto.Message.AudioMessage القياسية للقنوات)
  const audioProto = audioMeta ? Buffer.concat([
    pbStr(1, audioMeta.url),
    pbStr(2, 'audio/ogg; codecs=opus'),
    pbBytes(3, audioMeta.fileSha256),
    pbVar(4, audioMeta.fileLength),
    pbVar(5, audioMeta.seconds || 6),
    pbVar(6, 0), // ptt = false
    pbStr(9, audioMeta.directPath),
    pbVar(10, Math.floor(Date.now() / 1000))
  ]) : Buffer.alloc(0);

  // ترميز StickerMessage مع حقن حقول الصوت (حقل 26: audioMessage، حقل 27: hasAudio)
  const stickerProto = Buffer.concat([
    pbStr(1, stickerMeta.url),
    pbBytes(2, stickerMeta.fileSha256),
    pbVar(4, stickerMeta.fileLength),
    pbVar(5, 512), // height
    pbVar(6, 512), // width
    pbStr(7, stickerMeta.directPath),
    pbVar(8, Math.floor(Date.now() / 1000)),
    pbStr(9, 'image/webp'),
    pbVar(13, 1), // isAnimated = true
    audioMeta ? pbBytes(26, audioProto) : Buffer.alloc(0),
    audioMeta ? pbVar(27,
