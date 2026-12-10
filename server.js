async function processAndPublishSticker(sock, channelJid, inputVideoPath, outputId) {
  const stickerPath = path.join(__dirname, 'public', 'stickers', `${outputId}.webp`);
  const voiceNotePath = path.join(__dirname, 'public', 'temp', `${outputId}.ogg`);
  const webAudioPath = path.join(__dirname, 'public', 'audio', `${outputId}.mp3`);

  try {
    // 1. تحويل الفيديو إلى ستيكر متحرك WebP (مقاس 512x512 بدون صوت)
    const stickerCmd = `ffmpeg -y -i "${inputVideoPath}" -t 7 -vf "scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:-1:-1:color=white@0.0" -vcodec libwebp -lossless 0 -compression_level 6 -q:v 50 -loop 0 -preset default -an -vsync 0 "${stickerPath}"`;

    // 2. استخراج الصوت بصيغة OGG Opus لإرساله كملاحظة صوتية في القناة
    const voiceCmd = `ffmpeg -y -i "${inputVideoPath}" -vn -c:a libopus -b:a 64k "${voiceNotePath}"`;

    // 3. استخراج الصوت بصيغة MP3 ليعمل في الموقع ويكون قابلاً للتحميل على كل الأجهزة (بما فيها الآيفون)
    const mp3Cmd = `ffmpeg -y -i "${inputVideoPath}" -vn -c:a libmp3lame -q:a 2 "${webAudioPath}"`;

    // تنفيذ العمليات الثلاث بالتوازي لسرعة فائقة
    await Promise.all([
      execPromise(stickerCmd),
      execPromise(voiceCmd),
      execPromise(mp3Cmd)
    ]);

    // 4. إرسال الستيكر المتحرك أولاً إلى القناة
    await sock.sendMessage(channelJid, {
      sticker: fs.readFileSync(stickerPath)
    });

    // انتظار 1.5 ثانية لضمان الترتيب
    await new Promise(resolve => setTimeout(resolve, 1500));

    // 5. إرسال الملاحظة الصوتية أسفل الستيكر مباشرة في القناة
    await sock.sendMessage(channelJid, {
      audio: fs.readFileSync(voiceNotePath),
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true
    });

    // حذف الملف المؤقت بعد الإرسال لتوفير مساحة السيرفر
    if (fs.existsSync(voiceNotePath)) fs.unlinkSync(voiceNotePath);

    return {
      success: true,
      stickerUrl: `/stickers/${outputId}.webp`,
      audioUrl: `/audio/${outputId}.mp3`
    };

  } catch (error) {
    console.error('خطأ أثناء معالجة أو نشر الستيكر الصوتي:', error);
    throw error;
  }
}
