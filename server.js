process.on('uncaughtException', e => console.error(e.message));
process.on('unhandledRejection', e => console.error(e));
const express = require('express'), cors = require('cors'), { exec } = require('child_process'), ffmpeg = require('fluent-ffmpeg'), fs = require('fs'), path = require('path');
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

async function resolveChannel() {
  if (!sock) return;
  try {
    const code = (readCfg().link || '').split('/channel/')[1]?.split(/[/?]/)[0];
    if (code && sock.newsletterMetadata) {
      const m = await sock.newsletterMetadata('invite', code);
      if (m?.id) { CHANNEL_JID = m.id; writeCfg({ jid: m.id }); waStatus = '✅ متصل: ' + (m.name || 'Layla world'); return; }
    }
    if (sock.newsletterFetchAllParticipating) {
      const all = Object.values(await sock.newsletterFetchAllParticipating() || {});
      if (all[0]?.id) { CHANNEL_JID = all[0].id; writeCfg({ jid: all[0].id }); waStatus = '✅ متصل: ' + (all[0].name || 'Layla world'); }
    }
  } catch {}
}

async function startWA(reset) {
  if (busy) return; busy = true;
  if (reset) try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch {}
  try {
    const b = await import('@whiskeysockets/baileys'), makeSock = b.default?.default || b.default || b.makeWASocket;
    const { state, saveCreds } = await b.useMultiFileAuthState('session_layla');
    let version = [2, 3000, 1020608496];
    try { const l = await b.fetchLatestBaileysVersion(); if (l?.version) version = l.version; } catch {}
    sock = makeSock({ version, auth: state, browser: ['Mac OS', 'Safari', '17.0'], printQRInTerminal: false });
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async u => {
      if (u.qr) qrData = u.qr;
      if (u.connection === 'open') { busy = false; qrData = ''; waStatus = '✅ متصل بواتساب'; await resolveChannel(); }
      if (u.connection === 'close') {
        busy = false;
        const c = u.lastDisconnect?.error?.output?.statusCode;
        waStatus = 'بانتظار الربط (' + (c || '...') + ')';
        if (c === 401 || c === 405) { try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch {} setTimeout(() => startWA(false), 3000); }
        else if (c === 515) setTimeout(() => startWA(false), 1500);
      }
    });
  } catch { busy = false; waStatus = 'جاهز للربط'; }
}

app.get('/', (_, res) => {
  const p = path.join(__dirname, 'public', 'index.html');
  res.sendFile(fs.existsSync(p) ? p : path.join(__dirname, 'index.html'));
});
app.get('/status', async (_, res) => { if (sock && waStatus.includes('✅') && !CHANNEL_JID) await resolveChannel(); res.json({ status: waStatus, qr: qrData, connected: waStatus.includes('✅'), link: readCfg().link }); });
app.get('/reset-wa', (_, res) => { busy = false; qrData = ''; startWA(true); res.json({ ok: true }); });
app.get('/pair', async (req, res) => {
  const ph = (req.query.phone || '').replace(/\D/g, '');
  if (!ph) return res.status(400).json({ error: 'أدخلي الرقم' });
  try { if (!sock) await startWA(true); await new Promise(r => setTimeout(r, 1500)); res.json({ code: await sock.requestPairingCode(ph) }); } catch { res.status(500).json({ error: 'اضغطي تحديث جلسة الربط' }); }
});
app.post('/api/update-channel-link', async (req, res) => {
  const link = req.body.link;
  if (!link || !link.startsWith('http')) return res.status(400).json({ success: false, error: 'رابط غير صحيح' });
  CHANNEL_JID = ''; writeCfg({ link: link.trim(), jid: '' }); await resolveChannel(); res.json({ success: true, link: link.trim() });
});

app.post('/api/publish-sticker', async (req, res) => {
  const { url, videoBase64, overlayText } = req.body, id = 'LW_' + Date.now();
  const raw = path.join(DIR, id + '_raw.mp4'), webpOut = path.join(DIR, id + '.webp'), oggOut = path.join(DIR, id + '.ogg');
  try {
    if (videoBase64) fs.writeFileSync(raw, videoBase64.replace(/^data:video\/\w+;base64,/, ''), 'base64');
    else await new Promise((r, j) => exec('yt-dlp -f "best[ext=mp4]/best" --no-playlist -o "' + raw + '" "' + url + '"', e => e ? j(e) : r()));

    const t = (overlayText || '').replace(/[:']/g, '');
    const flt = ["fps=12", "scale=512:512:force_original_aspect_ratio=decrease", "pad=512:512:(ow-iw)/2:(oh-ih)/2:black", "drawtext=text='@Layla_world':fontcolor=white@0.85:fontsize=16:x=w-tw-14:y=h-th-14"];
    if (t) flt.push("drawtext=text='" + t + "':fontcolor=white:fontsize=22:box=1:boxcolor=black@0.6:boxborderw=8:x=(w-text_w)/2:y=32");

    await new Promise((r, j) => ffmpeg(raw).setDuration(6).videoFilters(flt).outputOptions(['-vcodec libwebp', '-lossless 0', '-compression_level 4', '-q:v 50', '-loop 0', '-an', '-vsync 0']).save(webpOut).on('end', r).on('error', j));
    let hasAudio = false;
    try {
      await new Promise((r, j) => ffmpeg(raw).setDuration(6).noVideo().audioCodec('libopus').audioBitrate('48k').audioChannels(1).audioFrequency(48000).save(oggOut).on('end', r).on('error', j));
      hasAudio = fs.existsSync(oggOut) && fs.statSync(oggOut).size > 200;
    } catch {}
    if (fs.existsSync(raw)) fs.unlinkSync(raw);

    if (!CHANNEL_JID && sock) await resolveChannel();
    if (!sock || !CHANNEL_JID) return res.status(400).json({ success: false, error: 'واتساب أو القناة غير متصلين، أعيدي الربط' });

    const b = await import('@whiskeysockets/baileys');
    const newsletterUpload = (filePath, opts) => sock.waUploadToServer(filePath, { ...opts, newsletter: true });

    const upSticker = await b.prepareWAMessageMedia({ sticker: { url: webpOut } }, { upload: newsletterUpload, mediaTypeOverride: 'sticker' });
    const stickerMsg = upSticker.stickerMessage;
    stickerMsg.isAnimated = true;
    delete stickerMsg.mediaKey;

    if (hasAudio) {
      const upAudio = await b.prepareWAMessageMedia({ audio: { url: oggOut }, mimetype: 'audio/ogg; codecs=opus' }, { upload: newsletterUpload, mediaTypeOverride: 'audio' });
      if (upAudio.audioMessage) {
        delete upAudio.audioMessage.mediaKey;
        stickerMsg.audio = upAudio.audioMessage;
        stickerMsg.hasAudio = true;
      }
    }

    const msg = b.generateWAMessageFromContent(CHANNEL_JID, { stickerMessage: stickerMsg }, { userJid: sock.user.id });
    await sock.relayMessage(CHANNEL_JID, msg.message, { messageId: msg.key.id });

    res.json({ success: true, published: true, stickerUrl: req.protocol + '://' + req.get('host') + '/output/' + id + '.webp' });
  } catch (e) { res.status(500).json({ success: false, error: 'فشل النشر في القناة: ' + e.message }); }
});

app.listen(process.env.PORT || 8080, '0.0.0.0', () => setTimeout(() => startWA(false), 2000));
