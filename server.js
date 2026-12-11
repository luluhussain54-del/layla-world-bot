// تنظيف روابط إنستغرام وتيك توك من معاملات التتبع
function cleanSocialUrl(rawUrl) {
  try {
    const u = new URL(rawUrl.trim());
    if (u.hostname.includes('instagram.com')) {
      return `${u.origin}${u.pathname}`;
    }
    return rawUrl.trim();
  } catch {
    return rawUrl.trim();
  }
}

// جلب رابط الفيديو المباشر عبر واجهة بديلة عند حظر إنستغرام للسيرفر (Error 429)
async function fetchViaFallbackApi(cleanedUrl, rawDownloadPath) {
  const endpoints = [
    'https://api.cobalt.tools/',
    'https://cobalt-api.kwiatekmiki.com/'
  ];

  for (const apiUrl of endpoints) {
    try {
      const response = await fetch(apiUrl, {
        method: 'POST',
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          url: cleanedUrl,
          videoQuality: '720'
        })
      });

      if (!response.ok) continue;
      const data = await response.json();
      const mediaUrl = data?.url || data?.picker?.[0]?.url;
      if (!mediaUrl) continue;

      const fileRes = await fetch(mediaUrl);
      if (!fileRes.ok) continue;
      const buffer = Buffer.from(await fileRes.arrayBuffer());
      fs.writeFileSync(rawDownloadPath, buffer);
      return true;
    } catch {}
  }
  return false;
}

// تنزيل الفيديو من الروابط بصيغة MP4 متوافقة 100% مع الآيفون والمتصفح
async function downloadCompatibleSocialVideo(url, outPath) {
  const cleanedUrl = cleanSocialUrl(url);
  const rawDownload = outPath + '.raw.mp4';
  let downloaded = false;

  try {
    await execFileAsync('yt-dlp', [
      '--no-playlist',
      '--user-agent', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      '-f', 'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b',
      '--merge-output-format', 'mp4',
      '-o', rawDownload,
      cleanedUrl
    ]);
    downloaded = fs.existsSync(rawDownload);
  } catch (ytErr) {
    // في حال حظر إنستغرام للسيرفر (429 Too Many Requests) نستخدم الواجهة البديلة تلقائياً
    downloaded = await fetchViaFallbackApi(cleanedUrl, rawDownload);
    if (!downloaded) {
      throw new Error('إنستغرام حظر جلب هذا الرابط مؤقتاً من السيرفر؛ يمكنكِ حفظ الفيديو في ألبوم الصور ورفعه مباشرة من "اختيار ملف".');
    }
  }

  // إعادة تغليف/تحويل سريع لترميز H.264 + AAC لضمان عمله في Safari على الآيفون
  await execFileAsync('ffmpeg', [
    '-y', '-i', rawDownload,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '26', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart',
    outPath
  ]);

  if (fs.existsSync(rawDownload)) fs.unlinkSync(rawDownload);
}
