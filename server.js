const express = require('express');
const cors = require('cors');
const { exec } = require('child_process');
const ffmpeg = require('fluent-ffmpeg');
const fs = require('fs');
const path = require('path');
const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion, Browsers, DisconnectReason } = require('@whiskeysockets/baileys');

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

let sock;
let CHANNEL_JID = '';
let waStatus = 'جاري تجهيز الاتصال بواتساب...';
let isConnecting = false;

async function startWhatsApp() {
    if (isConnecting) return;
    isConnecting = true;
    try {
        const { state, saveCreds } = await useMultiFileAuthState('session_layla');
        let version = [2, 3000, 1020608496];
        try {
            const latest = await Promise.race([
                fetchLatestBaileysVersion(),
                new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 4000))
            ]);
            if (latest && latest.version) version = latest.version;
        } catch (e) {}

        sock = makeWASocket({
            version,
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

app.post('/api/update-channel-link', (req, res) => {
    const { link } = req.body;
    if (!link || !link.startsWith('http')) {
        return res.status(400).json({ success: false, error: 'أدخلي رابط قناة صحيح يبدأ بـ https://' });
    }
    try {
        fs.writeFileSync(CONFIG_FILE, JSON.stringify({ link: link.trim() }));
        res.json({ success: true, link: link.trim() });
    }
