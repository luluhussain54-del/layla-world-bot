process.on('uncaughtException', e => console.error(e.message));
process.on('unhandledRejection', e => console.error(e));
const express = require('express');
const cors = require('cors');
const { exec } = require('child_process');
const ffmpeg = require('fluent-ffmpeg');
const fs = require('fs');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));
const DIR = path.join(__dirname, 'output');
if (!fs.existsSync(DIR)) fs.mkdirSync(DIR);
app.use('/output', express.static(DIR));

const CFG = path.join(__dirname, 'channel_config.json');
const DB = path.join(__dirname, 'stickers_db.json');
const FONT = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
const fontOpt = fs.existsSync(FONT) ? `fontfile=${FONT}:` : '';

const readCfg = () => { try { return JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch { return { link: 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C', jid: '' }; } };
const writeCfg = d => fs.writeFileSync(CFG, JSON.stringify({ ...readCfg(), ...d }));
const readDB = () => { try { return JSON.parse(fs.readFileSync(DB, 'utf8')); } catch { return []; } };
const writeDB = l => fs.writeFileSync(DB, JSON.stringify(l.slice(0, 200)));

let sock = null, CHANNEL_JID = readCfg().jid || '', waStatus = 'جاهز للربط', qrData = '', busy = false;

async function resolveChannel() {
  if (!sock) return;
  try {
    const code = (readCfg().link || '').split('/channel/')[1]?.split(/[/?]/)[0];
    if (code && sock.newsletterMetadata) {
      const m = await sock.newsletterMetadata('invite', code);
      if (m?.id) { CHANNEL_JID = m.id; writeCfg({ jid: m.id }); waStatus = '✅ متصل بالقناة: ' + (m.name || 'Layla world'); return; }
    }
    if (sock.newsletterFetchAllParticipating) {
      const all = Object.values(await sock.newsletterFetchAllParticipating() || {});
      if (all[0]?.id) { CHANNEL_JID = all[0].id; writeCfg({ jid: all[0].id }); waStatus = '✅ متصل بالقناة: ' + (all[0].name || 'Layla world'); }
    }
  } catch {}
}

async function startWA(reset) {
  if (busy) return; busy = true;
  if (reset) try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch {}
  try {
    const b = await import('@whiskeysockets/baileys');
    const makeSock = b.default?.default || b.default || b.makeWASocket;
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

app.get(['/', '/admin'], (_, res) => res.sendFile(path.join(__dirname, 'ui.html')));
app.get('/api/stickers', (_, res) => res.json(readDB().filter(s => fs.existsSync(path.join(DIR, s.file)))));
app.post('/api/stickers/:id/like', (req, res) => { const l = readDB(), i = l.find(s => s.id === req.params.id); if (!i) return res.status(404).end(); i.likes = (i.likes || 0) + 1; writeDB(l); res.json({ likes: i.likes }); });
app.post('/api/stickers/:id/view', (req, res) => { const l = readDB(), i = l.find(s => s.id === req.params.id); if (!i) return res.status(404).end(); i.views = (i.views || 0) + 1; writeDB(l); res.json({ views: i.views }); });
app.delete('/api/stickers/:id', (req, res) => { const l = readDB(), idx = l.findIndex(s => s.id === req.params.id); if (idx === -1) return res.status(404).end(); const [r] = l.splice(idx, 1); try { fs.unlinkSync(path.join(DIR, r.file)); } catch {} writeDB(l); res.json({ success: true }); });
app.post('/api/clear-all', async (_, res) => { const l = readDB(); for (const s of l) { try { fs.unlinkSync(path.join(DIR, s.file)); } catch {} if (sock && CHANNEL_JID && s.msgKey) try { await sock.sendMessage(CHANNEL_JID, { delete: s.msgKey }); } catch {} } writeDB([]); res.json({ success: true, msg: '✅ تم مسح جميع الستيكرات السابقة.' }); });
app.get('/download/:file', (req, res) => { const f = path.join(DIR, path.basename(req.params.file)); if (!fs.existsSync(f)) return res.status(404).end(); res.download(f, 'Layla_world_sticker.mp4'); });
app.get('/status', async (_, res) => { if (sock && waStatus.includes('✅') && !CHANNEL_JID) await resolveChannel(); res.json({ status: waStatus, qr: qrData, connected: waStatus.includes('✅'), link: readCfg().link }); });
app.get('/reset-wa', (_, res) => { busy = false; qrData = ''; startWA(true); res.json({ ok: true }); });
app.get('/pair', async (req, res) => { const ph = (req.query.phone || '').replace(/\D/g, ''); if (!ph) return res.status(400).json({ error: 'أدخلي الرقم' }); try { if (!sock) await startWA(true); await new Promise(r => setTimeout(r, 1500)); res.json({ code: await sock.requestPairingCode(ph) }); } catch { res.status(500).json({ error: 'اضغطي تحديث الجلسة' }); } });
app.post('/api/update-channel-link', async (req, res) => { const link = req.body.link; if (!link || !link.startsWith('http')) return res.status(400).json({ success: false, error: 'رابط غير صحيح' }); CHANNEL_JID = ''; writeCfg({ link: link.trim(), jid: '' }); await resolveChannel(); res.json({ success: true, link: link.trim() }); });

app.post('/api/publish-sticker', async (req, res) => {
  const { url, videoBase64, overlayText, category, autoPostChannel, duration } = req.body;
  const id = 'LW_' + Date.now(), raw = path.join(DIR, id + '_raw.mp4'), fileName = id + '.mp4', out = path.join(DIR, fileName), webpOut = path.join(DIR, id + '.webp'), audioOut = path.join(DIR, id + '.m4a');
  const sec = Math.min(30, Math.max(5, parseInt(duration) || 30));
  const rawClipSec = 8; // يأخذ أول 8 ثوانٍ من الكلام ويسرّعها إلى 5.8 ثوانٍ ليكتمل الكلام في واتساب
  try {
    if (videoBase64) fs.writeFileSync(raw, videoBase64.replace(/^data:video\/\w+;base64,/, ''), 'base64');
    else await new Promise((r, j) => exec('yt-dlp -f "bv*+ba/b" --merge-output-format mp4 --no-playlist -o "' + raw + '" "' + url + '"', e => e ? j(e) : r()));
    const t = (overlayText || '').replace(/[:']/g, '');

    // 1. فيديو المعرض والتحميل السريع للستيكر الصوتي (مضغوط إلى 5.8 ثوانٍ ليكتمل الكلام في واتساب)
    const mp4Flt = [
      "setpts=0.725*PTS",
      "scale='min(720,iw)':-2",
      `drawtext=${fontOpt}text='@Layla_world':fontcolor=white@0.92:fontsize=17:shadowcolor=black@0.8:shadowx=1:shadowy=1:x=w-tw-14:y=h-th-14`
    ];
    if (t) mp4Flt.push(`drawtext=${fontOpt}text='${t}':fontcolor=white:fontsize=24:box=1:boxcolor=black@0.6:boxborderw=8:x=(w-text_w)/2:y=32`);
    await new Promise((r, j) => ffmpeg(raw).setDuration(rawClipSec).videoFilters(mp4Flt).audioFilters(['atempo=1.38']).outputOptions(['-c:v libx264', '-profile:v baseline', '-level 3.0', '-pix_fmt yuv420p', '-crf 23', '-c:a aac', '-b:a 128k', '-ar 44100', '-ac 2', '-movflags +faststart']).save(out).on('end', r).on('error', () => {
      // في حال كان الفيديو صامتاً بدون صوت
      ffmpeg(raw).setDuration(rawClipSec).videoFilters(mp4Flt).outputOptions(['-c:v libx264', '-profile:v baseline', '-level 3.0', '-pix_fmt yuv420p', '-crf 23', '-an', '-movflags +faststart']).save(out).on('end', r).on('error', j);
    }));

    // 2. الستيكر المتحرك الشفاف (مضغوط إلى 5.8 ثوانٍ ليتطابق مع الصوت + حقوق @Layla_world)
    const stkFlt = [
      "setpts=0.725*PTS",
      "scale=512:512:force_original_aspect_ratio=decrease",
      `drawtext=${fontOpt}text='@Layla_world':fontcolor=white@0.92:fontsize=16:shadowcolor=black@0.8:shadowx=1:shadowy=1:x=w-tw-12:y=h-th-12`
    ];
    if (t) stkFlt.push(`drawtext=${fontOpt}text='${t}':fontcolor=white:fontsize=20:box=1:boxcolor=black@0.6:boxborderw=6:x=(w-text_w)/2:y=24`);
    stkFlt.push("format=yuva420p", "pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0", "fps=10");
    await new Promise((r, j) => ffmpeg(raw).setDuration(rawClipSec).videoFilters(stkFlt).outputOptions(['-vcodec libwebp', '-lossless 0', '-compression_level 6', '-q:v 40', '-loop 0', '-an', '-vsync 0']).save(webpOut).on('end', r).on('error', j));

    // 3. الصوتية المرفقة بنفس السرعة والمدة (5.8 ثوانٍ)
    let hasAudio = false;
    try {
      await new Promise((r, j) => ffmpeg(raw).setDuration(rawClipSec).noVideo().audioFilters(['atempo=1.38']).outputOptions(['-c:a aac', '-b:a 128k', '-ar 44100', '-ac 2']).save(audioOut).on('end', r).on('error', j));
      hasAudio = fs.existsSync(audioOut) && fs.statSync(audioOut).size > 1000;
    } catch { hasAudio = false; }

    if (fs.existsSync(raw)) fs.unlinkSync(raw);
    let msgKey = null, chNote = '';
    if (autoPostChannel) {
      if (!CHANNEL_JID && sock) await resolveChannel();
      if (sock && CHANNEL_JID) {
        const sentStk = await sock.sendMessage(CHANNEL_JID, { sticker: fs.readFileSync(webpOut) });
        if (hasAudio) {
          await sock.sendMessage(CHANNEL_JID, { audio: fs.readFileSync(audioOut), mimetype: 'audio/mp4', ptt: false });
        }
        msgKey = sentStk?.key || null;
        chNote = ' ✅';
      } else chNote = ' ⚠️ (أعيدي الربط)';
    }
    try { fs.unlinkSync(webpOut); } catch {}
    try { fs.unlinkSync(audioOut); } catch {}
    const item = { id, file: fileName, title: (t || 'ستيكر صوتي مميز') + chNote, category: category || 'ضحك وكوميديا', views: Math.floor(Math.random() * 30) + 10, likes: Math.floor(Math.random() * 10) + 2, date: new Date().toLocaleDateString('ar-BH'), msgKey };
    writeDB([item, ...readDB()]);
    res.json({ success: true, stickerUrl: req.protocol + '://' + req.get('host') + '/output/' + fileName, file: fileName });
  } catch (e) { res.status(500).json({ success: false, error: 'فشل المعالجة: ' + e.message }); }
});

app.listen(process.env.PORT || 8080, '0.0.0.0', () => {
  console.log('SERVER_STARTED_ON_8080');
  setTimeout(() => startWA(false), 2000);
});
