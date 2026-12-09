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
const DB = path.join(__dirname, 'stickers_db.json');
const readCfg = () => { try { return JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch { return { link: 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C', jid: '' }; } };
const writeCfg = d => fs.writeFileSync(CFG, JSON.stringify({ ...readCfg(), ...d }));
const readDB = () => { try { return JSON.parse(fs.readFileSync(DB, 'utf8')); } catch { return []; } };
const writeDB = list => fs.writeFileSync(DB, JSON.stringify(list.slice(0, 200), null, 2));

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

const getHTML = () => {
  const p = path.join(__dirname, 'public', 'index.html');
  return fs.existsSync(p) ? p : path.join(__dirname, 'index.html');
};

app.get('/', (_, res) => res.sendFile(getHTML()));
app.get('/admin', (_, res) => res.sendFile(getHTML()));
app.get('/api/stickers', (_, res) => res.json(readDB().filter(s => fs.existsSync(path.join(DIR, s.file)))));

app.post('/api/stickers/:id/like', (req, res) => {
  const list = readDB();
  const item = list.find(s => s.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'غير موجود' });
  item.likes = (item.likes || 0) + 1;
  writeDB(list);
  res.json({ likes: item.likes });
});

app.post('/api/stickers/:id/view', (req, res) => {
  const list = readDB();
  const item = list.find(s => s.id === req.params.id);
  if (!item) return res.status(404).json({ error: 'غير موجود' });
  item.views = (item.views || 0) + 1;
  writeDB(list);
  res.json({ views: item.views });
});

app.delete('/api/stickers/:id', (req, res) => {
  const list = readDB();
  const idx = list.findIndex(s => s.id === req.params.id);
  if (idx === -1) return res.status(404).json({ error: 'غير موجود' });
  const [removed] = list.splice(idx, 1);
  try { fs.unlinkSync(path.join(DIR, removed.file)); } catch {}
  writeDB(list);
  res.json({ success: true });
});

app.get('/download/:file', (req, res) => {
  const f = path.join(DIR, path.basename(req.params.file));
  if (!fs.existsSync(f)) return res.status(404).send('غير موجود');
  res.download(f, 'Layla_world_sound_sticker.mp4');
});

app.get('/status', async (_, res) => { if (sock && waStatus.includes('✅') && !CHANNEL_JID) await resolveChannel(); res.json({ status: waStatus, qr: qrData, connected: waStatus.includes('✅'), link: readCfg().link }); });
app.get('/reset-wa', (_, res) => { busy = false; qrData = ''; startWA(true); res.json({ ok: true }); });
app.get('/pair', async (req, res) => {
  const ph = (req.query.phone || '').replace(/\D/g, '');
  if (!ph) return res.status(400).json({ error: 'أدخلي الرقم' });
  try {
