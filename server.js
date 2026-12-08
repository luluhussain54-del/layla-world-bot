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
app.use(express.static(path.join(__dirname, 'public')));

let sock;
let CHANNEL_JID = '';
let latestQR = '';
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

        sock.ev.on('connection.update', async ({ connection, qr, lastDisconnect }) => {
            if (qr) {
                latestQR = qr;
                waStatus = 'بانتظار الربط من واتساب';
            }
            if (connection === 'open') {
                isConnecting = false;
                latestQR = '';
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

app.post('/api/fetch-video', (req, res) => {
    const { url } = req.body;
    if (!url) return res.status(400).json({ error: 'الرابط مطلوب' });

    const id = 'RAW_' + Date.now();
    const out = path.join(DIR, `${id}.mp4`);

    exec(`yt-dlp -f "best[ext=mp4]/best" --no-playlist -o "${out}" "${url}"`, (err) => {
        if (err || !fs.existsSync(out)) {
            return res.status(500).json({ error: 'فشل سحب الفيديو' });
        }
        res.json({
            success: true,
            videoUrl: `${req.protocol}://${req.get('host')}/output/${id}.mp4`
        });
    });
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
            video
