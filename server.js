process.on('uncaughtException', e => console.error(e.message));
process.on('unhandledRejection', e => console.error(e));
const express = require('express'), cors = require('cors'), { exec } = require('child_process'), ffmpeg = require('fluent-ffmpeg'), fs = require('fs'), path = require('path');
const app = express(); app.use(cors()); app.use(express.json({ limit: '50mb' }));
const DIR = path.join(__dirname, 'output'); if (!fs.existsSync(DIR)) fs.mkdirSync(DIR); app.use('/output', express.static(DIR));
const CFG = path.join(__dirname, 'channel_config.json'), DB = path.join(__dirname, 'stickers_db.json');
const readCfg = () => { try { return JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch { return { link: 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C', jid: '' }; } };
const writeCfg = d => fs.writeFileSync(CFG, JSON.stringify({ ...readCfg(), ...d }));
const readDB = () => { try { return JSON.parse(fs.readFileSync(DB, 'utf8')); } catch { return []; } };
const writeDB = l => fs.writeFileSync(DB, JSON.stringify(l.slice(0, 200)));
let sock = null, CHANNEL_JID = readCfg().jid || '', waStatus = 'جاهز للربط', qrData = '', busy = false;
async function resolveChannel() {
  if (!sock) return;
  try {
    const code = (readCfg().link || '').split('/channel/')[1]?.split(/[/?]/)[0];
    if (code && sock.newsletterMetadata) { const m = await sock.newsletterMetadata('invite', code); if (m?.id) { CHANNEL_JID = m.id; writeCfg({ jid: m.id }); waStatus = '✅ متصل: ' + (m.name || 'Layla world'); return; } }
    if (sock.newsletterFetchAllParticipating) { const all = Object.values(await sock.newsletterFetchAllParticipating() || {}); if (all[0]?.id) { CHANNEL_JID = all[0].id; writeCfg({ jid: all[0].id }); waStatus = '✅ متصل: ' + (all[0].name || 'Layla world'); } }
  } catch {}
}
async function startWA(reset) {
  if (busy) return; busy = true; if (reset) try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch {}
  try {
    const b = await import('@whiskeysockets/baileys'), makeSock = b.default?.default || b.default || b.makeWASocket, { state, saveCreds } = await b.useMultiFileAuthState('session_layla');
    let version = [2, 3000, 1020608496]; try { const l = await b.fetchLatestBaileysVersion(); if (l?.version) version = l.version; } catch {}
    sock = makeSock({ version, auth: state, browser: ['Mac OS', 'Safari', '17.0'], printQRInTerminal: false });
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async u => {
      if (u.qr) qrData = u.qr;
      if (u.connection === 'open') { busy = false; qrData = ''; waStatus = '✅ متصل بواتساب'; await resolveChannel(); }
      if (u.connection === 'close') { busy = false; const c = u.lastDisconnect?.error?.output?.statusCode; waStatus = 'بانتظار الربط (' + (c || '...') + ')'; if (c === 401 || c === 405) { try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch {} setTimeout(() => startWA(false), 3000); } else if (c === 515) setTimeout(() => startWA(false), 1500); }
    });
  } catch { busy = false; waStatus = 'جاهز للربط'; }
}
const getHTML = () => fs.existsSync(path.join(__dirname, 'public', 'index.html')) ? path.join(__dirname, 'public', 'index.html') : path.join(__dirname, 'index.html');
app.get(['/', '/admin'], (_, res) => res.sendFile(getHTML()));
app.get('/api/stickers', (_, res) => res.json(readDB().filter(s => fs.existsSync(path.join(DIR, s.file)))));
app.post('/api/stickers/:id/like', (req, res) => { const l = readDB(), i = l.find(s => s.id === req.params.id); if (!i) return res.status(404).end(); i.likes = (i.likes || 0) + 1; writeDB(l); res.json({ likes: i.likes }); });
app.post('/api/stickers/:id/view', (req, res) => { const l = readDB(), i = l.find(s => s.id === req.params.id); if (!i) return res.status(404).end(); i.views = (i.views || 0) + 1; writeDB(l); res.json({ views: i.views }); });
app.delete('/api/stickers/:id', (req, res) => { const l = readDB(), idx = l.findIndex(s => s.id === req.params.id); if (idx === -1) return res.status(404).end();
