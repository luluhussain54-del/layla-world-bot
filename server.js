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
app.use(express.json({ limit: '60mb' }));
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

function injectStickerExif(webpBuffer, packName, publisher) {
  const json = JSON.stringify({
    'sticker-pack-id': 'com.laylaworld.stickers',
    'sticker-pack-name': packName,
    'sticker-pack-publisher': publisher,
    'emojis': ['✨', '👑']
  });
  const exifAttr = Buffer.from([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00]);
  const jsonBuf = Buffer.from(json, 'utf8');
  exifAttr.writeUInt32LE(jsonBuf.length, 14);
  const exifPayload = Buffer.concat([exifAttr, jsonBuf]);

  const riffHeader = webpBuffer.slice(0, 12);
  const body = webpBuffer.slice(12);
  const exifChunkHeader = Buffer.alloc(8);
  exifChunkHeader.write('EXIF', 0);
  exifChunkHeader.writeUInt32LE(exifPayload.length, 4);
  const pad = exifPayload.length % 2 === 1 ? Buffer.from([0x00]) : Buffer.alloc(0);

  const out = Buffer.concat([riffHeader, body, exifChunkHeader, exifPayload, pad]);
  out.writeUInt32LE(out.length - 8, 4);
  return out;
}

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

function buildSafeTempoFilter(speed) {
  const filters = [];
  let rem = speed;
  while (rem > 2.0) { filters.push('atempo=2.0'); rem /= 2.0; }
  while (rem < 0.5) { filters.push('atempo=0.5'); rem /= 0.5; }
  filters.push(`atempo=${rem.toFixed(4)}`);
  return filters.join(',');
}

app.get(['/', '/admin'], (_, res) => res.sendFile(path.join(__dirname, 'ui.html')));
app.get('/api/stickers', (_, res) => res.json(readDB().filter(s => fs.existsSync(path.join(DIR, s.file)))));
app.post('/api/stickers/:id/like', (req, res) => { const l = readDB(), i = l.find(s => s.id === req.params.id); if (!i) return res.status(404).end(); i.likes = (i.likes || 0) + 1; writeDB(l); res.json({ likes: i.likes }); });
app.post('/api/stickers/:id/view', (req, res) => { const l = readDB(), i = l.find(s => s.id === req.params.id); if (!i) return res.status(404).end(); i.views = (i.views || 0) + 1; writeDB(l); res.json({ views: i.views }); });
app.delete('/api/stickers/:id', (req, res) => { const l = readDB(), idx = l.findIndex(s => s.id === req.params.id); if (idx === -1) return res.status(404).end(); const [r] = l.splice(idx, 1); try { fs.unlinkSync(path.join(DIR, r.file)); } catch {} writeDB(l); res.json({ success: true }); });
app.post('/api/clear-all', async (_, res) => { const l = readDB(); for (const s of l) { try { fs.unlinkSync(path.join(DIR, s.file)); } catch {} if (sock && CHANNEL_JID && s.msgKey) try { await sock.sendMessage(CHANNEL_JID, { delete: s.msgKey }); } catch {} } writeDB([]); res.json({ success: true, msg: '✅ تم مسح كل الستيكرات السابقة.' }); });
app.get('/download/:file', (req, res) => { const f = path.join(DIR, path.basename(req.params.file)); if (!fs.existsSync(f)) return res.status(404).end(); res.download(f, 'Layla_world_sticker.mp4'); });
app.get('/status', async (_, res) => { if (sock && waStatus.includes('✅') && !CHANNEL_JID) await resolveChannel(); res.json({ status: waStatus, qr: qrData, connected: waStatus.includes('✅'), link: readCfg().link }); });
app.get('/reset-wa', (_, res) => { busy = false; qrData = ''; startWA(true); res.json({ ok: true }); });
app.get('/pair', async (req, res) => { const ph = (req.query.phone || '').replace(/\D/g, ''); if (!ph) return res.status(400).json({ error: 'حطي الرقم أول' }); try { if (!sock) await startWA(true); await new Promise(r => setTimeout(r, 1500)); res.json({ code: await sock.requestPairingCode(ph) }); } catch { res.status(500).json({ error: 'اضغطي تحديث الجلسة' }); } });
app.post('/api/update-channel-link', async (req, res) => { const link = req.body.link; if (!link || !link.startsWith('http')) return res.status(400).json({ success: false, error: 'الرابط مو صحيح' }); CHANNEL_JID = ''; writeCfg({ link: link.trim(), jid: '' }); await resolveChannel(); res.json({ success: true, link: link.trim() }); });

app.post('/api/fetch-preview', async (req, res) => {
  const { url } = req.body;
  if (!url || !url.startsWith('http')) return res.status(400).json({ success: false, error: 'الرابط مو صحيح' });
  const ts = Date.now();
  const dlPath = path.join(DIR, 'DL_' + ts + '.%(ext)s');
  const prevName = 'PREV_' + ts + '.mp4';
  const prevPath = path.join(DIR, prevName);

  try {
    await new Promise((r, j) => exec('yt-dlp -f "bv*+ba/b" --merge-output-format mp4 --no-playlist -o "' + dlPath + '" "' + url + '"', e => e ? j(e) : r()));
    const downloaded = fs.readdirSync(DIR).find(f => f.startsWith('DL_' + ts));
    if (!downloaded) throw new Error('لم يتم العثور على ملف الفيديو');
    const fullDlPath = path.join(DIR, downloaded);

    await new Promise((r, j) => {
      ffmpeg(fullDlPath)
        .videoFilters(["scale='min(720,iw)':-2"])
        .outputOptions(['-c:v libx264', '-profile:v baseline', '-level 3.0', '-pix_fmt yuv420p', '-crf 24', '-c:a aac', '-b:a 128k', '-ar 44100', '-ac 2', '-movflags +faststart'])
        .save(prevPath)
        .on('end', r)
        .on('error', () => {
          ffmpeg(fullDlPath)
            .videoFilters(["scale='min(720,iw)':-2"])
            .outputOptions(['-c:v libx264', '-profile:v baseline', '-level 3.0', '-pix_fmt yuv420p', '-crf 24', '-an', '-movflags +faststart'])
            .save(prevPath)
            .on('end', r)
            .on('error', j);
        });
    });

    try { fs.unlinkSync(fullDlPath); } catch {}
    setTimeout(() => { try { if (fs.existsSync(prevPath)) fs.unlinkSync(prevPath); } catch {} }, 15 * 60 * 1000);
    res.json({ success: true, previewFile: prevName, previewUrl: '/output/' + prevName });
  } catch (e) {
    res.status(500).json({ success: false, error: 'تعذر جلب الفيديو من الرابط: ' + e.message });
  }
});

app.post('/api/publish-sticker', async (req, res) => {
  const {
    url, previewFile, videoBase64, customAudioBase64, audioMode,
    title, overlayText, textColor, textPos,
    cropBox, startTime, endTime, speed,
    category, autoPostChannel
  } = req.body;

  const id = 'LW_' + Date.now();
  let raw = path.join(DIR, id + '_raw.mp4');
  let keepRaw = false;
  const rawAud = path.join(DIR, id + '_aud_in');
  const fileName = id + '.mp4';
  const out = path.join(DIR, fileName);
  const webpOut = path.join(DIR, id + '.webp');

  const st = Math.max(0, parseFloat(startTime) || 0);
  const en = Math.max(st + 1, parseFloat(endTime) || (st + 10));
  const rawDur = Math.min(30, en - st);

  let spd = 1;
  if (speed === 'auto') {
    spd = rawDur > 10 ? Math.min(2.0, rawDur / 10) : 1;
  } else {
    spd = [1, 1.25, 1.5, 1.75, 2].includes(parseFloat(speed)) ? parseFloat(speed) : 1;
  }
  const pts = (1 / spd).toFixed(4);
  const finalDur = Math.min(30, rawDur / spd);

  const cx = Math.min(0.9, Math.max(0, parseFloat(cropBox?.x) || 0));
  const cy = Math.min(0.9, Math.max(0, parseFloat(cropBox?.y) || 0));
  const cw = Math.min(1 - cx, Math.max(0.1, parseFloat(cropBox?.w) || 1));
  const ch = Math.min(1 - cy, Math.max(0.1, parseFloat(cropBox?.h) || 1));
  const cropFilter = `crop=trunc(iw*${cw}/2)*2:trunc(ih*${ch}/2)*2:trunc(iw*${cx}/2)*2:trunc(ih*${cy}/2)*2`;

  try {
    if (previewFile && fs.existsSync(path.join(DIR, path.basename(previewFile)))) {
      raw = path.join(DIR, path.basename(previewFile));
      keepRaw = true;
    } else if (videoBase64) {
      fs.writeFileSync(raw, videoBase64.replace(/^data:video\/\w+;base64,/, ''), 'base64');
    } else {
      await new Promise((r, j) => exec('yt-dlp -f "bv*+ba/b" --merge-output-format mp4 --no-playlist -o "' + raw + '" "' + url + '"', e => e ? j(e) : r()));
    }

    const hasCustomAudio = (audioMode === 'mic' || audioMode === 'upload') && customAudioBase64;
    if (hasCustomAudio) {
      fs.writeFileSync(rawAud, customAudioBase64.replace(/^data:[^;]+;base64,/, ''), 'base64');
    }

    const t = (overlayText || '').replace(/[:']/g, '');
    const colMap = { white: 'white', yellow: 'yellow', red: '#ff4d4d', green: '#4ade80' };
    const fCol = colMap[textColor] || 'white';
    const yPos = textPos === 'top' ? '26' : (textPos === 'bottom' ? 'h-th-38' : '(h-th)/2');

    // 1. مربع الستيكر الصوتي (512x512 مع الصوت)
    const mp4Flt = [
      `setpts=${pts}*PTS`,
      cropFilter,
      "scale=512:512:force_original_aspect_ratio=decrease",
      "pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black",
      `drawbox=x=8:y=8:w=155:h=24:color=black@0.55:t=fill`,
      `drawtext=${fontOpt}text='♛ Layla World':fontcolor=#FBBF24:fontsize=14:x=15:y=13`
    ];
    if (t) mp4Flt.push(`drawtext=${fontOpt}text='${t}':fontcolor=${fCol}:fontsize=22:box=1:boxcolor=black@0.65:boxborderw=7:x=(w-text_w)/2:y=${yPos}`);

    await new Promise((r, j) => {
      const cmd = ffmpeg(raw).setStartTime(st).setDuration(rawDur);
      if (hasCustomAudio) cmd.input(rawAud).setDuration(finalDur);
      cmd.videoFilters(mp4Flt);

      if (audioMode === 'mute') {
        cmd.outputOptions(['-c:v libx264', '-profile:v baseline', '-level 3.0', '-pix_fmt yuv420p', '-crf 23', '-an', '-movflags +faststart']);
      } else if (hasCustomAudio) {
        cmd.outputOptions(['-map 0:v:0', '-map 1:a:0', '-c:v libx264', '-profile:v baseline', '-level 3.0', '-pix_fmt yuv420p', '-crf 23', '-c:a aac', '-b:a 128k', '-ar 44100', '-ac 2', '-shortest', '-movflags +faststart']);
      } else {
        cmd.audioFilters([buildSafeTempoFilter(spd)]).outputOptions(['-map 0:v:0', '-map 0:a?', '-c:v libx264', '-profile:v baseline', '-level 3.0', '-pix_fmt yuv420p', '-crf 23', '-c:a aac', '-b:a 128k', '-ar 44100', '-ac 2', '-movflags +faststart']);
      }

      cmd.save(out).on('end', r).on('error', j);
    });

    // 2. الستيكر الشفاف WebP (للحالة الصامتة فقط)
    const stkFps = finalDur > 12 ? 7 : 10;
    const stkQual = finalDur > 15 ? 25 : 35;
    const stkFlt = [
      `setpts=${pts}*PTS`,
      cropFilter,
      "scale=512:512:force_original_aspect_ratio=decrease",
      `drawbox=x=6:y=6:w=145:h=22:color=black@0.55:t=fill`,
      `drawtext=${fontOpt}text='♛ Layla World':fontcolor=#FBBF24:fontsize=13:x=12:y=11`
    ];
    if (t) stkFlt.push(`drawtext=${fontOpt}text='${t}':fontcolor=${fCol}:fontsize=20:box=1:boxcolor=black@0.65:boxborderw=6:x=(w-text_w)/2:y=${textPos === 'top' ? '34' : (textPos === 'bottom' ? 'h-th-24' : '(h-th)/2')}`);
    stkFlt.push("format=yuva420p", "pad=512:512:(ow-iw)/2:(oh-ih)/2:color=black@0", `fps=${stkFps}`);

    await new Promise((r, j) => ffmpeg(raw).setStartTime(st).setDuration(rawDur).videoFilters(stkFlt)
      .outputOptions(['-vcodec libwebp', '-lossless 0', '-compression_level 6', `-q:v ${stkQual}`, '-loop 0', '-an', '-vsync 0'])
      .save(webpOut).on('end', r).on('error', j));

    if (!keepRaw) { try { if (fs.existsSync(raw)) fs.unlinkSync(raw); } catch {} }
    try { if (fs.existsSync(rawAud)) fs.unlinkSync(rawAud); } catch {}

    const hasAudio = audioMode !== 'mute';
    let msgKey = null, chNote = '';
    if (autoPostChannel) {
      if (!CHANNEL_JID && sock) await resolveChannel();
      if (sock && CHANNEL_JID) {
        let sentMsg;
        if (hasAudio) {
          // إرسال ستيكر صوتي متحرك (gifPlayback مع مسار الصوت وأيقونة الصوت في الزاوية)
          sentMsg = await sock.sendMessage(CHANNEL_JID, {
            video: fs.readFileSync(out),
            gifPlayback: true
          });
        } else {
          const brandedWebp = injectStickerExif(
            fs.readFileSync(webpOut),
            '♛ Layla World • @Layla_world',
            'قناة ستيكرات Layla World'
          );
          sentMsg = await sock.sendMessage(CHANNEL_JID, { sticker: brandedWebp });
        }
        msgKey = sentMsg?.key || null;
        chNote = ' ✅';
      } else chNote = ' ⚠️ (أعيدي الربط)';
    }
    try { fs.unlinkSync(webpOut); } catch {}

    const item = {
      id, file: fileName,
      title: (title || t || 'ستيكر من Layla World') + chNote,
      category: category || 'ديني',
      hasAudio,
      views: Math.floor(Math.random() * 30) + 10,
      likes: Math.floor(Math.random() * 10) + 2,
      date: new Date().toLocaleDateString('ar-BH'),
      msgKey
    };
    writeDB([item, ...readDB()]);
    res.json({ success: true, stickerUrl: req.protocol + '://' + req.get('host') + '/output/' + fileName, file: fileName });
  } catch (e) {
    res.status(500).json({ success: false, error: 'صار خطأ بالمعالجة: ' + e.message });
  }
});

app.listen(process.env.PORT || 8080, '0.0.0.0', () => {
  console.log('SERVER_STARTED_ON_8080');
  setTimeout(() => startWA(false), 2000);
});
