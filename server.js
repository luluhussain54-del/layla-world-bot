app.post('/api/publish-sticker', async (req, res) => {
  const { url, videoBase64, overlayText } = req.body, id = 'LW_' + Date.now(), raw = path.join(DIR, id + '_raw.mp4'), out = path.join(DIR, id + '.webp');
  try {
    if (videoBase64) fs.writeFileSync(raw, videoBase64.replace(/^data:video\/\w+;base64,/, ''), 'base64');
    else await new Promise((r, j) => exec('yt-dlp -f "best[ext=mp4]/best" --no-playlist -o "' + raw + '" "' + url + '"', e => e ? j(e) : r()));
    const t = (overlayText || '').replace(/[:']/g, ''), flt = ["fps=15", "scale='min(512,iw)':'min(512,ih)':force_original_aspect_ratio=decrease", "pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000", "drawtext=text='@Layla_world':fontcolor=white@0.8:fontsize=16:x=w-tw-12:y=h-th-12"];
    if (t) flt.push("drawtext=text='" + t + "':fontcolor=white:fontsize=24:box=1:boxcolor=black@0.6:boxborderw=8:x=(w-text_w)/2:y=35");
    await new Promise((r, j) => ffmpeg(raw).setDuration(6).videoFilters(flt).outputOptions(['-vcodec libwebp', '-lossless 0', '-compression_level 4', '-q:v 60', '-loop 0', '-an', '-vsync 0']).save(out).on('end', r).on('error', j));
    if (fs.existsSync(raw)) fs.unlinkSync(raw);
    if (!CHANNEL_JID && sock) await resolveChannel();
    if (!sock || !CHANNEL_JID) return res.status(400).json({ success: false, error: 'واتساب أو القناة غير متصلين، أعيدي الربط' });
    const buf = fs.readFileSync(out);
    await sock.sendMessage(CHANNEL_JID, { sticker: buf, isAnimated: true });
    res.json({ success: true, published: true, stickerUrl: req.protocol + '://' + req.get('host') + '/output/' + id + '.webp' });
  } catch (e) { res.status(500).json({ success: false, error: 'فشل النشر في القناة: ' + e.message }); }
});

app.listen(process.env.PORT || 8080, '0.0.0.0', () => setTimeout(() => startWA(false), 2000));
