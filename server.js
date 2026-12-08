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
const writeCfg = (d) => fs.writeFileSync(CFG, JSON.stringify({ ...readCfg(), ...d }));

let sock = null, CHANNEL_JID = readCfg().jid || '', channelsList = [], waStatus = 'جاهز للربط', qrData = '', busy = false;

async function fetchChannels() {
  if (!sock) return;
  try {
    const res = await sock.newsletterFetchAllParticipating();
    channelsList = Object.values(res || {}).map(c => ({ id: c.id, name: c.name || c.thread_metadata?.name?.text || c.id }));
    if (channelsList.length && !CHANNEL_JID) {
      CHANNEL_JID = channelsList[0].id;
      writeCfg({ jid: CHANNEL_JID });
    }
    const active = channelsList.find(c => c.id === CHANNEL_JID);
    if (active) waStatus = `✅ متصل وجاهز للنشر في: ${active.name}`;
  } catch (e) { console.error('Fetch channels err:', e.message); }
}

async function startWA(reset = false) {
  if (busy) return; busy = true;
  if (reset) try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch {}
  try {
    const b = await import('@whiskeysockets/baileys');
    const makeSock = b.default?.default || b.default || b.makeWASocket;
    const { state, saveCreds } = await b.useMultiFileAuthState('session_layla');
    let version = [2, 3000, 1020608496];
    try { const l = await b.fetchLatestBaileysVersion(); if (l?.version) version = l.version; } catch {}
    sock = makeSock({ version, auth: state, browser: ['Mac OS', 'Safari', '17.0'], printQRInTerminal: false, syncFullHistory: false });
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
      if (qr) qrData = qr;
      if (connection === 'open') {
        busy = false; qrData = ''; waStatus = '✅ متصل بواتساب بنجاح!';
        await fetchChannels();
      }
      if (connection === 'close') {
        busy = false;
        const code = lastDisconnect?.error?.output?.statusCode;
        waStatus = `بانتظار الربط (${code || '...'})`;
        if (code === 401 || code === 405) { try { fs.rmSync('session_layla', { recursive: true, force: true }); } catch {} setTimeout(() => startWA(false), 3000); }
        else if (code === 515) setTimeout(() => startWA(false), 1500);
      }
    });
  } catch { busy = false; waStatus = 'جاهز للربط'; }
}

app.get('/status', async (_, res) => {
  if (sock && waStatus.includes('✅') && !channelsList.length) await fetchChannels();
  res.json({ status: waStatus, qr: qrData, connected: waStatus.includes('✅'), channels: channelsList, selectedJid: CHANNEL_JID });
});

app.post('/api/select-channel', (req, res) => {
  CHANNEL_JID = req.body.jid || '';
  writeCfg({ jid: CHANNEL_JID });
  const active = channelsList.find(c => c.id === CHANNEL_JID);
  if (active) waStatus = `✅ متصل وجاهز للنشر في: ${active.name}`;
  res.json({ success: true });
});

app.get('/reset-wa', (_, res) => { busy = false; qrData = ''; startWA(true); res.json({ ok: true }); });
app.get('/pair', async (req, res) => {
  const ph = (req.query.phone || '').replace(/\D/g, '');
  if (!ph) return res.status(400).json({ error: 'أدخلي الرقم مع مفتاح الدولة' });
  try {
    if (!sock) await startWA(true);
    await new Promise(r => setTimeout(r, 1500));
    res.json({ code: await sock.requestPairingCode(ph) });
  } catch { res.status(500).json({ error: 'اضغطي تحديث جلسة الربط ثم حاولي' }); }
});

app.post('/api/update-channel-link', (req, res) => {
  const { link } = req.body;
  if (!link || !link.startsWith('http')) return res.status(400).json({ success: false, error: 'رابط غير صحيح' });
  writeCfg({ link: link.trim() });
  res.json({ success: true, link: link.trim() });
});

app.get('/', (_, res) => {
  const link = readCfg().link;
  res.send(`<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Layla world</title><link href="https://fonts.googleapis.com/css2?family=Cairo:wght@600;800&display=swap" rel="stylesheet"><style>*{box-sizing:border-box;font-family:Cairo,sans-serif}body{margin:0;background:#0b0b0f;color:#fff;display:flex;flex-direction:column;align-items:center}nav{width:100%;max-width:480px;display:flex;gap:10px;padding:16px}.tb{flex:1;padding:12px;border-radius:14px;border:none;background:#15151e;color:#94a3b8;font-weight:800}.tb.a{background:linear-gradient(135deg,#ec4899,#8b5cf6);color:#fff}.box{width:100%;max-width:480px;padding:14px}.pg{display:none}.pg.a{display:block}.card{background:#15151e;border-radius:24px;padding:24px 18px;text-align:center}.logo{width:95px;height:95px;margin:0 auto 14px;border-radius:50%;background:linear-gradient(135deg,#ec4899,#8b5cf6);display:flex;align-items:center;justify-content:center;font-size:40px;animation:f 3s infinite}@keyframes f{50%{transform:translateY(-8px)}}.wa{display:block;padding:14px;background:#25D366;color:#052e16;text-decoration:none;font-weight:800;border-radius:14px;margin-top:18px}input,select{width:100%;padding:12px;border-radius:12px;border:1px solid #ffffff20;background:#0b0b0f;color:#fff;margin:8px 0}.btn{width:100%;padding:14px;border:none;border-radius:14px;background:linear-gradient(135deg,#ec4899,#8b5cf6);color:#fff;font-weight:800;margin-top:8px}.pill{display:inline-block;padding:6px 14px;border-radius:99px;background:#25d36620;color:#4ade80;font-size:13px;margin-bottom:10px}video{width:200px;height:200px;border-radius:18px;object-fit:cover;margin-top:12px}</style></head><body><nav><button class="tb a" onclick="tab('h',this)">الرئيسية</button><button class="tb" onclick="tab('c',this)">إنشاء ستيكر</button></nav><div class="box"><div id="h" class="pg a"><div class="card"><div class="logo">✨</div><h1>Layla world</h1><p style="color:#94a3b8">منصة الستيكرات الصوتية المربعة</p><a id="lnk" class="wa" href="${link}" target="_blank">انضمي إلى قناة Layla world</a><button onclick="document.getElementById('eb').style.display='block'" style="margin-top:14px;background:none;border:none;color:#94a3b8;text-decoration:underline">تغيير رابط القناة</button><div id="eb" style="display:none;margin-top:10px"><input id="nu" value="${link}"><button class="btn" onclick="sv()">حفظ الرابط</button><p id="sm" style="color:#4ade80;font-size:13px"></p></div></div></div><div id="c" class="pg"><div class="card" style="text-align:right"><div style="text-align:center"><span id="bdg" class="pill">${waStatus}</span></div><div id="chBox" style="display:none;margin-bottom:10px"><label style="font-size:12px;color:#94a3b8">القناة المختارة للنشر التلقائي:</label><select id="chSel" onchange="selCh(this.value)"></select></div><div id="pa" style="display:none;margin-bottom:12px;background:#0b0b0f;padding:12px;border-radius:16px"><div id="qrBox" style="text-align:center;margin-bottom:10px;display:none"><p style="font-size:12px;color:#94a3b8">امسحي الرمز من واتساب:</p><img id="qrImg" style="width:170px;height:170px;border-radius:12px;background:#fff;padding:6px"></div><input id="ph" placeholder="أو الرقم مع مفتاح الدولة (973...)"><button class="btn" style="background:#22c55e" onclick="pr()">طلب كود الربط</button><p id="pc" style="text-align:center;font-size:22px;font-weight:800;color:#4ade80;letter-spacing:3px;margin:6px 0"></p><button onclick="rst()" style="width:100%;background:none;border:none;color:#94a3b8;font-size:12px;text-decoration:underline">تحديث جلسة الربط</button></div><label>رابط فيديو (إنستغرام / يوتيوب):</label><input id="u" placeholder="https://..."><label>أو ارفعي فيديو من جهازكِ:</label><input type="file" id="f" accept="video/*"><label>نص على الستيكر (اختياري):</label><input id="tx" placeholder="اكتبي عبارة..."><button id="pb" class="btn" onclick="go()">إنشاء ونشر في القناة 🚀</button><div id="rs" style="display:none;text-align:center;margin-top:12px"><p id="ms"></p><video id="vd" controls playsinline></video></div></div></div></div><script>function tab(i,b){document.querySelectorAll('.pg,.tb').forEach(e=>e.classList.remove('a'));document.getElementById(i).classList.add('a');b.classList.add('a')}async function sv(){const d=await(await fetch('/api/update-channel-link',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({link:document.getElementById('nu').value})})).json();if(d.success){document.getElementById('lnk').href=d.link;document.getElementById('sm').innerText='✅ تم التحديث'}}async function selCh(jid){await fetch('/api/select-channel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jid})});st()}async function rst(){document.getElementById('pc').innerText='جاري التحديث...';await fetch('/reset-wa');setTimeout(()=>{document.getElementById('pc').innerText='';st();},2500)}async function st(){try{const d=await(await fetch('/status')).json();document.getElementById('bdg').innerText=d.status;document.getElementById('pa').style.display=d.connected?'none':'block';if(d.channels&&d.channels.length){document.getElementById('chBox').style.display='block';const s=document.getElementById('chSel');if(s.options.length!==d.channels.length){s.innerHTML=d.channels.map(c=>'<option value="'+c.id+'" '+(c.id===d.selectedJid?'selected':'')+'>'+c.name+'</option>').join('')}}if(d.qr&&!d.connected){document.getElementById('qrBox').style.display='block';document.getElementById('qrImg').src='https://api.qrserver.com/v1/create-qr-code/?size=200x200&data='+encodeURIComponent(d.qr)}else document.getElementById('qrBox').style.display='none'}catch{}}st();setInterval(st,4000);async function pr(){const d=await(await fetch('/pair?phone='+document.getElementById('ph').value)).json();document.getElementById('pc').innerText=d.code||d.error}const b64=f=>new Promise(r=>{const rd=new FileReader();rd.onload=()=>r(rd.result);rd.readAsDataURL(f)});async function go(){const u=document.getElementById('u').value,fl=document.getElementById('f').files,tx=document.getElementById('tx').value,pb=document.getElementById('pb'),rs=document.getElementById('rs'),ms=document.getElementById('ms'),vd=document.getElementById('vd');if(!u&&!fl.length)return alert('ضعي رابطاً أو ملفاً');pb.disabled=true;pb.innerText='جاري المعالجة... ⏳';rs.style.display='block';vd.style.display='none';ms.innerText='يتم التجهيز...';try{const videoBase64=fl.length?await b64(fl[0]):'';const d=await(await fetch('/api/publish-sticker',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({url:u,videoBase64,overlayText:tx})})).json();if(d.success){ms.innerText=d.published?'✅ تم النشر في قناة Layla world!':'✅ تم التجهيز بنجاح!';vd.src=d.videoUrl;vd.style.display='block'}else ms.innerText='❌ '+d.error}catch{ms.innerText='❌ خطأ في الاتصال'}pb.disabled=false;pb.innerText='إنشاء ونشر في القناة 🚀'}</script></body></html>`);
});

app.post('/api/publish-sticker', async (req, res) => {
  const { url, videoBase64, overlayText } = req.body;
  const id = 'LW_' + Date.now(), raw = path.join(DIR, `${id}_raw.mp4`), out = path.join(DIR, `${id}.mp4`);
  try {
    if (videoBase64) fs.writeFileSync(raw, videoBase64.replace(/^data:video\/\w+;base64,/, ''), 'base64');
    else await new Promise((r, j) => exec(`yt-dlp -f "best[ext=mp4]/best" --no-playlist -o "${raw}" "${url}"`, e => e ? j(e) : r()));
    const t = (overlayText || '').replace(/[:']/g, '');
    const flt = [`crop='min(iw,ih)':'min(iw,ih)'`, `scale=512:512`, `drawtext=text='@Layla_world':fontcolor=white@0.8:fontsize=18:x=w-tw-15:y=h-th-15`];
    if (t) flt.push(`drawtext=text='${t}':fontcolor=white:fontsize=28:box=1:boxcolor=black@0.6:boxborderw=8:x=(w-text_w)/2:y=40`);
    await new Promise((r, j) => ffmpeg(raw).setDuration(15).videoFilters(flt).outputOptions(['-c:v libx264', '-preset fast', '-crf 28', '-c:a aac', '-movflags +faststart']).save(out).on('end', r).on('error', j));
    if (fs.existsSync(raw)) fs.unlinkSync(raw);
    let published = false;
    if (sock && CHANNEL_JID) {
      await sock.sendMessage(CHANNEL_JID, { video: fs.readFileSync(out), mimetype: 'video/mp4' });
      published = true;
    }
    res.json({ success: true, published, videoUrl: `${req.protocol}://${req.get('host')}/output/${id}.mp4` });
  } catch (e) { res.status(500).json({ success: false, error: 'فشل التجهيز أو النشر: ' + e.message }); }
});

app.listen(process.env.PORT || 8080, '0.0.0.0', () => setTimeout(() => startWA(false), 2000));
