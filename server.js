process.on('uncaughtException', (err) => console.error('Error:', err.message));
process.on('unhandledRejection', (err) => console.error('Rejection:', err));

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

const CONFIG_FILE = path.join(__dirname, 'channel_config.json');
function getChannelLink() {
    try {
        if (fs.existsSync(CONFIG_FILE)) {
            const data = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
            if (data.link) return data.link;
        }
    } catch (e) {}
    return 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C';
}

let sock = null;
let CHANNEL_JID = '';
let waStatus = 'جاهز للربط مع واتساب';
let isConnecting = false;

async function startWhatsApp() {
    if (isConnecting) return;
    isConnecting = true;
    try {
        const baileys = await import('@whiskeysockets/baileys');
        const makeWASocket = baileys.default?.default || baileys.default || baileys.makeWASocket;
        const { useMultiFileAuthState, fetchLatestBaileysVersion, Browsers } = baileys;

        const { state, saveCreds } = await useMultiFileAuthState('session_layla');
        let version = [2, 3000, 1020608496];
        try {
            const latest = await fetchLatestBaileysVersion();
            if (latest && latest.version) version = latest.version;
        } catch (e) {}

        sock = makeWASocket({
            version,
            auth: state,
            browser: Browsers.ubuntu('Chrome'),
            printQRInTerminal: false,
            syncFullHistory: false
        });

        sock.ev.on('creds.update', saveCreds);

        sock.ev.on('connection.update', async ({ connection, lastDisconnect }) => {
            if (connection === 'open') {
                isConnecting = false;
                waStatus = '✅ متصل بواتساب بنجاح!';
                try {
                    const newsletters = await sock.newsletterFetchAllParticipating();
                    const myChannel = Object.values(newsletters)[0];
                    if (myChannel) {
                        CHANNEL_JID = myChannel.id;
                        waStatus = `✅ متصل وجاهز للنشر في قناة: ${myChannel.name}`; } } catch (e) {} } if (connection === 'close') { isConnecting = false; const code = lastDisconnect?.error?.output?.statusCode; waStatus = `بانتظار الربط (${code || 'غير متصل'})`;
                if (code === 401 || code === 405) {
                    try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch (e) {}
                }
                setTimeout(startWhatsApp, 6000);
            }
        });
    } catch (err) {
        isConnecting = false;
        waStatus = 'وضع التجهيز المباشر';
        console.error('WA Init skipped:', err.message);
    }
}

app.get('/status', (req, res) => {
    res.json({ status: waStatus, connected: Boolean(CHANNEL_JID || waStatus.includes('✅')) });
});

app.get('/pair', async (req, res) => {
    const phone = (req.query.phone || '').replace(/\D/g, '');
    if (!phone) return res.status(400).json({ error: 'أدخلي الرقم مع مفتاح الدولة' });
    if (!sock) return res.status(503).json({ error: 'السيرفر يجهّز الاتصال، انتظري 5 ثوانٍ' });
    try {
        const code = await sock.requestPairingCode(phone);
        res.json({ code });
    } catch (e) {
        res.status(500).json({ error: 'حاولي مرة أخرى بعد 5 ثوانٍ' });
    }
});

app.post('/api/update-channel-link', (req, res) => {
    const { link } = req.body;
    if (!link || !link.startsWith('http')) {
        return res.status(400).json({ success: false, error: 'أدخلي رابط قناة صحيح يبدأ بـ https://' });
    }
    try {
        fs.writeFileSync(CONFIG_FILE, JSON.stringify({ link: link.trim() }));
        res.json({ success: true, link: link.trim() });
    } catch (e) {
        res.status(500).json({ success: false, error: 'تعذر حفظ الرابط' });
    }
});

app.get('/', (req, res) => {
    const currentLink = getChannelLink();
    res.send(`<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Layla world | منصة الستيكرات الصوتية</title>
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;800&display=swap" rel="stylesheet">
  <style>
    :root { --bg:#0b0b0f; --card:#15151e; --accent:#ec4899; --accent2:#8b5cf6; --whatsapp:#25D366; --text:#f8fafc; --muted:#94a3b8; }
    * { box-sizing:border-box; font-family:'Cairo',sans-serif; }
    body { margin:0; background:radial-gradient(circle at top,#1e142d 0%,var(--bg) 65%); color:var(--text); min-height:100vh; display:flex; flex-direction:column; align-items:center; }
    nav { width:100%; max-width:520px; display:flex; gap:10px; padding:18px 20px 10px; }
    .tab-btn { flex:1; padding:12px; border-radius:14px; border:1px solid rgba(255,255,255,0.08); background:var(--card); color:var(--muted); font-size:16px; font-weight:700; cursor:pointer; transition:0.25s; }
    .tab-btn.active { background:linear-gradient(135deg,var(--accent),var(--accent2)); color:#fff; border-color:transparent; box-shadow:0 8px 24px rgba(236,72,153,0.3); }
    .container { width:100%; max-width:520px; padding:20px; flex:1; display:flex; flex-direction:column; justify-content:center; }
    .page { display:none; animation:fadeIn 0.35s ease; }
    .page.active { display:block; }
    @keyframes fadeIn { from{opacity:0;transform:translateY(8px)} to{opacity:1;transform:translateY(0)} }
    .hero-card { background:rgba(21,21,30,0.85); border:1px solid rgba(255,255,255,0.08); border-radius:28px; padding:45px 25px 30px; text-align:center; backdrop-filter:blur(12px); box-shadow:0 20px 50px rgba(0,0,0,0.4); }
    .logo-ring { width:115px; height:115px; margin:0 auto 22px; border-radius:50%; background:linear-gradient(135deg,var(--accent),var(--accent2)); display:flex; align-items:center; justify-content:center; font-size:46px; box-shadow:0 0 35px rgba(236,72,153,0.45); animation:float 3s ease-in-out infinite; }
    @keyframes float { 0%,100%{transform:translateY(0) scale(1)} 50%{transform:translateY(-8px) scale(1.04)} }
    h1 { margin:0 0 10px; font-size:32px; font-weight:800; background:linear-gradient(to right,#fff,#f472b6); -webkit-background-clip:text; -webkit-text-fill-color:transparent; }
    .subtitle { color:var(--muted); font-size:15px; margin-bottom:30px; }
    .wa-btn { display:inline-flex; align-items:center; justify-content:center; gap:10px; width:100%; padding:15px 24px; background:var(--whatsapp); color:#062814; text-decoration:none; font-weight:800; font-size:17px; border-radius:16px; box-shadow:0 10px 25px rgba(37,211,102,0.25); }
    .edit-link-toggle { margin-top:18px; background:transparent; border:none; color:var(--muted); font-size:13px; cursor:pointer; text-decoration:underline; }
    .edit-link-box { display:none; margin-top:14px; background:#0d0d14; padding:14px; border-radius:16px; border:1px solid rgba(255,255,255,0.08); }
    .save-link-btn { width:100%; padding:10px; border:none; border-radius:12px; background:var(--accent2); color:#fff; font-weight:700; cursor:pointer; }
    .studio-card { background:var(--card); border:1px solid rgba(255,255,255,0.08); border-radius:24px; padding:24px; }
    .status-pill { display:inline-block; padding:6px 14px; border-radius:99px; background:rgba(37,211,102,0.12); color:#4ade80; font-size:13px; font-weight:700; margin-bottom:14px; }
    .pair-box { background:#0d0d14; padding:12px; border-radius:14px; margin
