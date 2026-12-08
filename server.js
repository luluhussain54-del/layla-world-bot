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
function readCfg() {
  try { return JSON.parse(fs.readFileSync(CFG, 'utf8')); }
  catch (e) { return { link: 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C', jid: '' }; }
}
function writeCfg(d) {
  fs.writeFileSync(CFG, JSON.stringify(Object.assign({}, readCfg(), d)));
}

let sock = null, CHANNEL_JID = readCfg().jid || '', waStatus = 'جاهز للربط', qrData = '', busy = false;

async function resolveChannel() {
  if (!sock) return;
  try {
    const code = (readCfg().link || '').split('/channel/')[1]?.split(/[/?]/)[0];
    if (code && sock.newsletterMetadata) {
      const m = await sock.newsletterMetadata('invite', code);
      if (m && m.id) {
        CHANNEL_JID = m.id;
        writeCfg({ jid: m.id });
        waStatus = '✅ متصل: ' + (m.name || 'Layla world');
        return;
      }
    }
    if (sock.newsletterFetchAllParticipating) {
      const all = Object.values(await sock.newsletterFetchAllParticipating() || {});
      if (all[0] && all[0].id) {
        CHANNEL_JID = all[0].id;
        writeCfg({ jid: all[0].id });
        waStatus = '✅ متصل: ' + (all[0].name || 'Layla world');
      }
    }
  } catch (e) {}
}

async function startWA(reset) {
  if (busy) return;
  busy = true;
  if (reset) try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch (e) {}
  try {
    const b = await import('@whiskeysockets/baileys');
    const makeSock = b.default?.default || b.default || b.makeWASocket;
    const { state, saveCreds } = await b.useMultiFileAuthState('session_layla');
    let version = [2, 3000, 1020608496];
    try { const l = await b.fetchLatestBaileysVersion(); if (l && l.version) version = l.version; } catch (e) {}
    sock = makeSock({ version: version, auth: state, browser: ['Mac OS', 'Safari', '17.0'], printQRInTerminal: false });
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async (u) => {
      if (u.qr) qrData = u.qr;
      if (u.connection === 'open') { busy = false; qrData = ''; waStatus = '✅ متصل بواتساب'; await resolveChannel(); }
      if (u.connection === 'close') {
        busy = false;
        const c = u.lastDisconnect?.error?.output?.statusCode;
        waStatus = 'بانتظار الربط (' + (c || '...') + ')';
        if (c === 401 || c === 405) {
          try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch (e) {}
          setTimeout(() => startWA(false), 3000);
        } else if (c === 515) setTimeout(() => startWA(false), 1500);
      }
    });
  } catch (e) { busy = false; waStatus = 'جاهز للربط'; }
}

app.get('/status', async (req, res) => {
  if (sock && waStatus.includes('✅') && !CHANNEL_JID) await resolveChannel();
  res.json({ status: waStatus, qr: qrData, connected: waStatus.includes('✅') });
});

app.get('/reset-wa', (req, res) => { busy = false; qrData = ''; startWA(true); res.json({ ok: true }); });

app.get('/pair', async (req, res) => {
  const ph = (req.query.phone || '').replace(/\D/g, '');
  if (!ph) return res.status(400).json({ error: 'أدخلي الرقم' });
  try {
    if (!sock) await startWA(true);
    await new Promise(r => setTimeout(r, 1500));
    res.json({ code: await sock.requestPairingCode(ph) });
  } catch (e) { res.status(500).json({ error: 'اضغطي تحديث جلسة الربط' }); }
});

app.post('/api/update-channel-link', async (req, res) => {
  const link = req.body.link;
  if (!link || !link.startsWith('http')) return res.status(400).json({ success: false, error: 'رابط غير صحيح' });
  CHANNEL_JID = '';
  writeCfg({ link: link.trim(), jid: '' });
  await resolveChannel();
  res.json({ success: true, link: link.trim() });
});

app.get('/', (req, res) => {
  const link = readCfg().link;
  res.send([
    '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Layla world</title>',
    '<style>*{box-sizing:border-box;font-family:sans-serif}body{margin:0;background:#0b0b0f;color:#fff;display:flex;flex-direction:column;align-items:center}nav{width:100%;max-width:480px;display:flex;gap:10px;padding:16px}.tb{flex:1;padding:12px;border-radius:14px;border:none;background:#15151e;color:#94a3b8;font-weight:700}.tb.a{background:linear-gradient(135deg,#ec4899,#8b5cf6);color:#fff}.box{width:100%;max-width:480px;padding:14px}.pg{display:none}.pg.a{display:block}.card{background:#15151e;border-radius:24px;padding:22px 16px;text-align:center}.logo{width:90px;height:90px;margin:0 auto 12px;border-radius:50%;background:linear-gradient(135deg,#ec4899,#8b5cf6);display:flex;align-items:center;justify-content:center;font-size:38px}.wa{display:block;padding:14px;background:#25D366;color:#052e16;text-decoration:none;font-weight:700;border-radius:14px;margin-top:16px}input{width:100%;padding:12px;border-radius:12px;border:1px solid #ffffff20;background:#0b0b0f;color:#fff;margin:8px 0}.btn{width:100%;padding:14px;border:none;border-radius:14px;background:linear-gradient(135deg,#ec4899,#8b5cf6);color:#fff;font-weight:700;margin-top:8px}.pill{display:inline-block;padding:6px 14px;border-radius:99px;background:#25d36620;color:#4ade80;font-size:13px;margin-bottom:10px}video{max-width:240px;max-height:280px;border-radius:16px;margin-top:12px}</style></head><body>',
    '<nav><button class="tb a" onclick="tab(\'h\',this)">الرئيسية</button><button class="tb" onclick="tab(\'c\',this)">إنشاء ستيكر</button></nav>',
    '<div class="box"><div id="h" class="pg a"><div class="card"><div class="logo">✨</div><h1>Layla world</h1><p style="color:#94a3b8">منصة الستيكرات الصوتية المتحركة</p><a id="lnk" class="wa" href="' + link + '" target="_blank">انضمي إلى قناة Layla world</a><button onclick="document.getElementById(\'eb\').style.display=\'block\'" style="margin-top:14px;background:none;border:none;color:#94a3b8;text-decoration:underline">تغيير رابط القناة</button><div id="eb" style="display:none;margin-top:10px"><input id="nu" value="' + link + '"><button class="btn" onclick="sv()">حفظ الرابط</button><p id="sm" style="color:#4ade80;font-size:13px"></p></div></div></div>',
    '<div id="c" class="pg"><div class="card" style="text-align:right"><div style="text-align:center"><span id="bdg" class="pill">جاري الفحص...</span></div><div id="pa" style="display:none;margin-bottom:12px;background:#0b0b0f;padding:12px;border-radius:16px"><div id="qrBox" style="text-align:center;margin-bottom:10px;display:none"><img id="qrImg" style="width:170px;height:170px;border-radius:12px;background:#fff;padding:6px"></div><input id="ph" placeholder="الرقم مع مفتاح الدولة (973...)"><button class="btn" style="background:#22c55e" onclick="pr()">طلب كود الربط</button><p id="pc" style="text-align:center;font-size:22px;font-weight:700;color:#4ade80;letter-spacing:3px;margin:6px 0"></p><button onclick="rst()" style="width:100%;background:none;border:none;color:#94a3b8;font-size:12px;text-decoration:underline">تحديث جلسة الربط</button></div><label>رابط فيديو (إنستغرام / يوتيوب):</label><input id="u" placeholder="https://..."><label>أو ارفعي فيديو من جهازكِ:</label><input type="file" id="f" accept="video/*"><label>نص على الستيكر (اختياري):</label><input id="tx" placeholder="اكتبي عبارة..."><button id="pb" class="btn" onclick="go()">إنشاء ونشر كستيكر صوتي 🚀</button><div id="rs" style="display:none;text-align:center;margin-top:12px"><p id="ms"></p><video id="vd" controls playsinline></video></div></div></div></div>',
