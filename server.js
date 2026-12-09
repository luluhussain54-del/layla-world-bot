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
const DB = path.join(__dirname, 'stickers_db.json');
const INSPECT = path.join(__dirname, 'last_sticker_inspect.json');

const readCfg = () => { try { return JSON.parse(fs.readFileSync(CFG, 'utf8')); } catch { return { link: 'https://whatsapp.com/channel/0029VbEePbSHbFVCxcFCn00C', jid: '' }; } };
const writeCfg = d => fs.writeFileSync(CFG, JSON.stringify({ ...readCfg(), ...d }));
const readDB = () => { try { return JSON.parse(fs.readFileSync(DB, 'utf8')); } catch { return []; } };
const writeDB = l => fs.writeFileSync(DB, JSON.stringify(l.slice(0, 200)));

let sock = null, CHANNEL_JID = readCfg().jid || '', waStatus = 'جاهز للربط', qrData = '', busy = false;

async function resolveChannel() {
  if (!sock) return;
  try {
    const code = (readCfg().link || '').split('/channel/')[1]?.split(/[/?]/)[0];
    if (code && sock.newsletterMetadata) {
      const m = await sock.newsletterMetadata('invite', code);
      if (m?.id) { CHANNEL_JID = m.id; writeCfg({
