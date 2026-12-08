const express = require('express');
const cors = require('cors');
const { exec } = require('child_process');
const ffmpeg = require('fluent-ffmpeg');
const fs = require('fs');
const path = require('path');
const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));

const DIR = path.join(__dirname, 'output');
if (!fs.existsSync(DIR)) fs.mkdirSync(DIR);
app.use('/output', express.static(DIR));

let sock;
let CHANNEL_JID = '';
let latestQR = '';
let waStatus = 'جاري تهيئة الاتصال بواتساب...';

async function startWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState('session_layla');
    const { version } = await fetchLatestBaileysVersion();

    sock = makeWASocket({
        version,
        auth: state,
        browser: ['Layla World', 'Chrome', '1.0.0']
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async ({ connection, qr }) => {
        if (qr) {
            latestQR = qr;
            waStatus = 'بانتظار مسح الكود من واتساب';
            console.log('📱 كود QR جاهز على رابط السيرفر');
        }
        if (connection === 'open') {
            latestQR = '';
            waStatus = '✅ متصل بواتساب بنجاح!';
            console.log('✅ تم الربط بواتساب بنجاح!');
            try {
                const newsletters = await sock.newsletterFetchAllParticipating();
                const myChannel = Object.values(newsletters)[0];
                if (myChannel) {
                    CHANNEL_JID = myChannel.id;
                    waStatus = `✅ متصل وجاهز للنشر في قناة: ${myChannel.name}`; console.log('📢 القناة الجاهزة للنشر:', myChannel.name, CHANNEL_JID); } } catch (e) { console.log('تنبيه جلب القنوات:', e.message); } } if (connection === 'close') { waStatus = 'إعادة محاولة الاتصال...'; setTimeout(startWhatsApp, 5000); } }); } startWhatsApp();  app.get('/', (req, res) => { if (latestQR) { const qrImg = `https://api.qrserver.com/v1/create-qr-code/?size=280x280&data=${encodeURIComponent(latestQR)}`;
        return res.send(`
            <html dir="rtl"><body style="font-family:sans-serif;text-align:center;padding:40px;background:#111;color:#fff">
                <h2>ربط بوت Layla world بواتساب</h2>
                <p>افتحي واتساب &larr; الإعدادات &larr; الأجهزة المرتبطة &larr; ربط جهاز، وامسحي الكود:</p>
                <div
