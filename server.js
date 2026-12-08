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
const readCfg = () => { try { return JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch { return { link: 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C', jid: '' }; } };
const writeCfg = d => fs.writeFileSync(CFG, JSON.stringify({ ...readCfg(), ...d }));

let sock = null, CHANNEL_JID = readCfg().jid || '', waStatus = 'جاهز للربط', qrData = '', busy = false;

async function resolveChannel() {
  if (!sock) return;
  try {
    const code = (readCfg().link || '').split('/channel/')[1]?.split(/[/?]/)[0];
    if (code && sock.newsletterMetadata) {
      const m = await sock.newsletterMetadata('invite', code);
      if (m?.id) { CHANNEL_JID = m.id; writeCfg({ jid: m.id }); waStatus = `✅ متصل وجاهز للنشر في: ${m.name || 'Layla world'}`; return; }
    }
    if (sock.newsletterFetchAllParticipating) {
      const all = Object.values(await sock.newsletterFetchAllParticipating() || {});
      if (all[0]?.id) { CHANNEL_JID = all[0].id; writeCfg({ jid: all[0].id }); waStatus = `✅ متصل وجاهز للنشر في: ${all[0].name \vert{}\vert{} 'Layla world'}`; } } } catch {} }  async function startWA(reset = false) { if (busy) return; busy = true; if (reset) try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch {} try { const b = await import('@whiskeysockets/baileys'); const makeSock = b.default?.default \vert{}\vert{} b.default \vert{}\vert{} b.makeWASocket; const { state, saveCreds } = await b.useMultiFileAuthState('session_layla'); let version = [2, 3000, 1020608496]; try { const l = await b.fetchLatestBaileysVersion(); if (l?.version) version = l.version; } catch {} sock = makeSock({ version, auth: state, browser: ['Mac OS', 'Safari', '17.0'], printQRInTerminal: false, syncFullHistory: false }); sock.ev.on('creds.update', saveCreds); sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => { if (qr) qrData = qr; if (connection === 'open') { busy = false; qrData = ''; waStatus = '✅ متصل بواتساب بنجاح!'; await resolveChannel(); } if (connection === 'close') { busy = false; const c = lastDisconnect?.error?.output?.statusCode; waStatus = `بانتظار الربط (${c || '...'})`;
        if (c === 401 || c === 405) { try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch {} setTimeout(() => startWA(false), 3000); }
        else if (c === 515) setTimeout(() => startWA(false), 1500);
      }
    });
  } catch { busy = false; waStatus = 'جاهز للربط'; }
}

app.get('/status', async (_, res) => {
  if (sock && waStatus.includes('✅') && !CHANNEL_JID) await resolveChannel();
  res.json({ status: waStatus, qr: qrData, connected: waStatus.includes('✅') });
});
app.get('/reset-wa', (_, res) => { busy = false; qrData = ''; startWA(true); res.json({ ok: true }); });
app.get('/pair', async (req, res) => {
  const ph = (req.query.phone || '').replace(/\D/g, '');
  if (!ph) return res.status(400).json({ error: 'أدخلي الرقم مع مفتاح الدولة' });
  try { if (!sock) await startWA(true); await new Promise(r => setTimeout(r, 1500)); res.json({ code: await sock.requestPairingCode(ph) }); }
  catch { res.status(500).json({ error: 'اضغطي تحديث جلسة الربط' }); }
});
app.post('/api/update-channel-link', async (req, res) => {
  const { link } = req.body;
  if (!link || !link.startsWith('http')) return res.status(400).json({ success: false, error: 'رابط غير صحيح' });
  CHANNEL_JID = ''; writeCfg({ link: link.trim(), jid: '' }); await resolveChannel();
  res.json({ success: true, link: link.trim() });
});

app.get('/', (_, res) => res.send(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Layla world</title><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@600;800&display=swap" rel="stylesheet"><style>*{box-sizing:border-box;font-family:Cairo,sans-serif}body{margin:0;background:#0b0b0f;color:#fff;display:flex;flex-direction:column;align-items:center}nav{width:100%;max-width:480px;display:flex;gap:10px;padding:16px}.tb{flex:1;padding:12px;border-radius:14px;border:none;background:#15151e;color:#94a3b8;font-weight:800}.tb.a{background:linear-gradient(135deg,#ec4899,#8b5cf6);color:#fff}.box{width:100%;max-width:480px;padding:14px}.pg{display:none}.pg.a{display:block}.card{background:#15151e;border-radius:24px;padding:24px 18px;text-align:center}.logo{width:95px;height:95px;margin:0 auto 14px;border-radius:50%;background:linear-gradient(135deg,#ec4899,#8b5cf6);display:flex;align-items:center;justify-content:center;font-size:40px;animation:f 3
