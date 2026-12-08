const express = require('express');
const cors = require('cors');
const { exec } = require('child_process');
const ffmpeg = require('fluent-ffmpeg');
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion, Browsers, DisconnectReason } = require('@whiskeysockets/baileys');

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));

const DIR = path.join(__dirname, 'output');
if (!fs.existsSync(DIR)) fs.mkdirSync(DIR);
app.use('/output', express.static(DIR));

let sock;
let CHANNEL_JID = '';
let waStatus = 'جاري تجهيز الاتصال بواتساب...';
let isConnecting = false;

async function startWhatsApp() {
    if (isConnecting) return;
    isConnecting = true;
    try {
        const { state, saveCreds } = await useMultiFileAuthState('session_layla');
        const { version } = await fetchLatestBaileysVersion();

        sock = makeWASocket({
            version,
            logger: pino({ level: 'silent' }),
            auth: state,
            browser: Browsers.ubuntu('Chrome'),
            printQRInTerminal: false,
            syncFullHistory: false,
            markOnlineOnConnect: false,
            connectTimeoutMs: 60000,
            keepAliveIntervalMs: 25000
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
                        waStatus = `✅ متصل وجاهز للنشر في قناة: ${myChannel.name}`;
                    }
                } catch (e) {}
            }
            if (connection === 'close') {
                isConnecting = false;
                const code = lastDisconnect?.error?.output?.statusCode;
                waStatus = `إعادة الاتصال (رمز ${code || '...'})`;
                if (code === DisconnectReason.loggedOut || code === 401 || code === 405) {
                    fs.rmSync('session_layla', { recursive: true, force: true });
                }
                setTimeout(startWhatsApp, 3000);
            }
        });
    } catch (err) {
        isConnecting = false;
        waStatus = 'خطأ: ' + err.message;
        setTimeout(startWhatsApp, 5000);
    }
}

app.get('/status', (req, res) => {
    res.json({ status: waStatus, connected: Boolean(CHANNEL_JID || waStatus.includes('✅')) });
});

app.get('/pair', async (req, res) => {
    const phone = (req.query.phone || '').replace(/\D/g, '');
    if (!phone) return res.status(400).json({ error: 'أدخلي الرقم مع مفتاح الدولة' });
    try {
        const code = await sock.requestPairingCode(phone);
        res.json({ code });
    } catch (e) {
        res.status(500).json({ error: 'حاولي مرة أخرى بعد 5 ثوانٍ' });
    }
});

app.get('/', (req, res) => {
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
    .hero-card { background:rgba(21,21,30,0.85); border:1px solid rgba(255,255,255,0.08); border-radius:28px; padding:45px 25px; text-align:center; backdrop-filter:blur(12px); box-shadow:0 20px 50px rgba(0,0,0,0.4); }
    .logo-ring { width:115px; height:115px; margin:0 auto 22px; border-radius:50%; background:linear-gradient(135deg,var(--accent),var(--accent2)); display:flex; align-items:center; justify-content:center; font-size:46px; box-shadow:0 0 35px rgba(236,72,153,0.45); animation:float 3s ease-in-out infinite; }
    @keyframes float { 0%,100%{transform:translateY(0) scale(1)} 50%{transform:translateY(-8px) scale(1.04)} }
    h1 { margin:0 0 10px; font-size:32px; font-weight:800; background:linear-gradient(to right,#fff,#f472b6); -webkit-background-clip:text; -webkit-text-fill-color:transparent; }
    .subtitle { color:var(--muted); font-size:15px; margin-bottom:30px; }
    .wa-btn { display:inline-flex; align-items:center; justify-content:center; gap:10px; width:100%; padding:15px 24px; background:var(--whatsapp); color:#062814; text-decoration:none; font-weight:800; font-size:17px; border-radius:16px; box-shadow:0 10px 25px rgba(37,211,102,0.25); }
    .studio-card { background:var(--card); border:1px solid rgba(255,255,255,0.08); border-radius:24px; padding:24px; }
    .status-pill { display:inline-block; padding:6px 14px; border-radius:99px; background:rgba(37,211,102,0.12); color:#4ade80; font-size:13px; font-weight:700; margin-bottom:18px; }
    label { display:block; font-size:14px; font-weight:700; margin-bottom:8px; color:#e2e8f0; }
    input[type="text"], input[type="file"] { width:100%; padding:13px 15px; border-radius:14px; border:1px solid rgba(255,255,255,0.12); background:#0d0d14; color:#fff; font-size:14px; margin-bottom:16px; outline:none; }
    .publish-btn { width:100%; padding:15px; border:none; border-radius:16px; background:linear-gradient(135deg,var(--accent),var(--accent2)); color:#fff; font-size:17px; font-weight:800; cursor:pointer; }
    .publish-btn:disabled { opacity:0.6; }
    .result-box { margin-top:18px; text-align:center; display:none; }
    video { width:220px; height:220px; border-radius:20px; object-fit:cover; border:2px solid var(--accent); margin:12px auto; display:block; }
    .msg { font-size:14px; font-weight:700; margin-top:8px; }
  </style>
</head>
<body>
  <nav>
    <button class="tab-btn active" onclick="switchTab('home', this)">الرئيسية</button>
    <button class="tab-btn" onclick="switchTab('create', this)">إنشاء ستيكر</button>
  </nav>
  <div class="container">
    <div id="home" class="page active">
      <div class="hero-card">
        <div class="logo-ring">✨</div>
        <h1>Layla world</h1>
        <p class="subtitle">صناعة ونشر الستيكرات الصوتية المربعة مباشرة إلى قناتنا</p>
        <a class="wa-btn" href="https://whatsapp.com/channel/0029Vb9CDHDChq6NVBNyTE3S" target="_blank" rel="noopener">انضمي إلى قناة Layla world على واتساب</a>
      </div>
    </div>
    <div id="create" class="page">
      <div class="studio-card">
        <div id="waBadge" class="status-pill">${waStatus}</div>
        <label>رابط فيديو (إنستغرام أو يوتيوب):</label>
        <input type="text" id="videoUrl" placeholder="الصقي الرابط هنا..." />
        <label>أو ارفعي مقطع فيديو من جهازكِ:</label>
        <input type="file" id="videoFile" accept="video/*" />
        <label>نص على الستيكر (اختياري):</label>
        <input type="text" id="overlayText" placeholder="اكتبي عبارة قصيرة تظهر على الستيكر..." />
        <button id="pubBtn" class="publish-btn" onclick="createAndPublish()">إنشاء ونشر في قناة Layla world 🚀</button>
        <div id="resultBox" class="result-box">
          <p id="statusMsg" class="msg"></p>
          <video id="previewVideo" controls playsinline></video>
        </div>
      </div>
    </div>
  </div>
  <script>
    function switchTab(id, btn) {
      document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.getElementById(id).classList.add('active');
      btn.classList.add('active');
    }
    function fileToBase64(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
    }
    async function createAndPublish() {
      const url = document.getElementById('videoUrl').value.trim();
      const fileInput = document.getElementById('videoFile');
      const overlayText = document.getElementById('overlayText').value.trim();
      const btn = document.getElementById('pubBtn');
      const box = document.getElementById('resultBox');
      const msg = document.getElementById('statusMsg');
      const vid = document.getElementById('previewVideo');
      if (!url && !fileInput.files.length) { alert('ضعي رابط فيديو أو اختاري ملفاً أولاً'); return; }
      btn.disabled = true; btn.innerText = 'جاري القص والمعالجة والنشر... ⏳';
      box.style.display = 'block'; vid.style.display = 'none';
      msg.style.color = '#facc15'; msg.innerText = 'يتم الآن تجهيز الستيكر الصوتي بصيغة مربعة...';
      try {
        let videoBase64 = fileInput.files.length ? await fileToBase64(fileInput.files[0]) : '';
        const res = await fetch('/api/publish-sticker', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url, videoBase64, overlayText })
        });
        const data = await res.json();
        if (data.success) {
          msg.style.color = '#4ade80';
          msg.innerText = data.published ? '✅ تم إنشاء الستيكر الصوتي ونشره تلقائياً في قناة Layla world!' : '✅ تم تجهيز الستيكر الصوتي بنجاح!';
          vid.src = data.videoUrl; vid.style.display = 'block';
        } else {
          msg.style.color = '#f87171'; msg.innerText = '❌ ' + (data.error || 'حدث خطأ');
        }
      } catch (e) {
        msg.style.color = '#f87171'; msg.innerText = '❌ تعذر الاتصال بالسيرفر';
      } finally {
        btn.disabled = false; btn.innerText = 'إنشاء ونشر في قناة Layla world 🚀';
      }
    }
  </script>
</body>
</html>`);
});

app.post('/api/publish-sticker', async (req, res) => {
    const { url, videoBase64, overlayText } = req.body;
    const id = 'LW_' + Date.now();
    const rawFile = path.join(DIR, `${id}_raw.mp4`);
    const finalFile = path.join(DIR, `${id}.mp4`);

    try {
        if (videoBase64) {
            const base64Data = videoBase64.replace(/^data:video\/\w+;base64,/, '');
            fs.writeFileSync(rawFile, base64Data, 'base64');
        } else {
            await new Promise((resolve, reject) => {
                exec(`yt-dlp -f "best[ext=mp4]/best" --no-playlist -o "${rawFile}" "${url}"`, (err) =>
                    err ? reject(err) : resolve()
                );
            });
        }

        const safeText = (overlayText || '').replace(/[:']/g, '');
        const filters = [
            `crop='min(iw,ih)':'min(iw,ih)'`,
            `scale=512:512`,
            `drawtext=text='@Layla_world':fontcolor=white@0.8:fontsize=18:x=w-tw-15:y=h-th-15`
        ];
        if (safeText) {
            filters.push(`drawtext=text='${safeText}':fontcolor=white:fontsize=28:box=1:boxcolor=black@0.6:boxborderw=8:x=(w-text_w)/2:y=40`);
        }

        await new Promise((resolve, reject) => {
            ffmpeg(rawFile)
                .setDuration(15)
                .videoFilters(filters)
                .outputOptions(['-c:v libx264', '-preset fast', '-crf 28', '-c:a aac', '-movflags +faststart'])
                .save(finalFile)
                .on('end', resolve)
                .on('error', reject);
        });

        if (fs.existsSync(rawFile)) fs.unlinkSync(rawFile);

        if (sock && CHANNEL_JID) {
            await sock.sendMessage(CHANNEL_JID, {
                video: fs.readFileSync(finalFile),
                mimetype: 'video/mp4'
            });
        }

        res.json({
            success: true,
            published: Boolean(CHANNEL_JID),
            videoUrl: `${req.protocol}://${req.get('host')}/output/${id}.mp4`
        });
    } catch (e) {
        res.status(500).json({ success: false, error: 'فشل المعالجة أو النشر' });
    }
});

const PORT = process.env.PORT || 8080;
app.listen(PORT, '0.0.0.0', () => {
    console.log('🚀 سيرفر Layla world يعمل على المنفذ:', PORT);
    startWhatsApp();
});
