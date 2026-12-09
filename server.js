app.post('/api/publish-sticker', async (req, res) => {
  const { url, videoBase64, overlayText, category, autoPostChannel, duration } = req.body, id = 'LW_' + Date.now(), raw = path.join(DIR, id + '_raw.mp4'), fileName = id + '.mp4', out = path.join(DIR, fileName), stkOut = path.join(DIR, id + '.webp'), sec = Math.min(30, Math.max(5, parseInt(duration) || 16));
  try {
    if (videoBase64) fs.writeFileSync(raw, videoBase64.replace(/^data:video\/\w+;base64,/, ''), 'base64');
    else await new Promise((r, j) => exec('yt-dlp -f "best[ext=mp4]/best" --no-playlist -o "' + raw + '" "' + url + '"', e => e ? j(e) : r()));
    const t = (overlayText || '').replace(/[:']/g, ''), flt = ["scale=512:512:force_original_aspect_ratio=decrease", "pad=512:512:(ow-iw)/2:(oh-ih)/2:black", "drawtext=text='@Layla_world':fontcolor=white@0.85:fontsize=16:x=w-tw-14:y=h-th-14"];
    if (t) flt.push("drawtext=text='" + t + "':fontcolor=white:fontsize=22:box=1:boxcolor=black@0.6:boxborderw=8:x=(w-text_w)/2:y=32");
    await new Promise((r, j) => ffmpeg(raw).setDuration(sec).videoFilters(flt).outputOptions(['-c:v libx264', '-profile:v baseline', '-level 3.0', '-pix_fmt yuv420p', '-crf 24', '-c:a aac', '-b:a 128k', '-ar 44100', '-ac 2', '-movflags +faststart']).save(out).on('end', r).on('error', j));
    await new Promise((r, j) => ffmpeg(raw).setDuration(6).videoFilters([...flt, "fps=12"]).outputOptions(['-vcodec libwebp', '-lossless 0', '-compression_level 6', '-q:v 50', '-loop 0', '-an', '-vsync 0']).save(stkOut).on('end', r).on('error', j));
    if (fs.existsSync(raw)) fs.unlinkSync(raw);
    const hostUrl = req.protocol + '://' + req.get('host');
    let msgKey = null;
    if (autoPostChannel) { if (!CHANNEL_JID && sock) await resolveChannel(); if (sock && CHANNEL_JID) { const sent = await sock.sendMessage(CHANNEL_JID, { sticker: fs.readFileSync(stkOut) }); msgKey = sent?.key || null; } }
    try { fs.unlinkSync(stkOut); } catch {}
    const item = { id, file: fileName, title: t || 'ستيكر مميز', category: category || 'ضحك وكوميديا', views: Math.floor(Math.random() * 30) + 10, likes: Math.floor(Math.random() * 10) + 2, date: new Date().toLocaleDateString('ar-BH'), msgKey };
    writeDB([item, ...readDB()]);
    res.json({ success: true, stickerUrl: hostUrl + '/output/' + fileName, file: fileName });
  } catch (e) { res.status(500).json({ success: false, error: 'فشل المعالجة: ' + e.message }); }
});
