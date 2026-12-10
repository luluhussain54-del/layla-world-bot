const fs = require('fs');
const { proto, prepareWAMessageMedia, generateWAMessageFromContent } = require('@whiskeysockets/baileys');

function encodeVarint(value) {
  const bytes = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

async function sendNativeSoundSticker(sock, jid, webpPath, oggPath, isAnimated = true) {
  const isNewsletter = jid.endsWith('@newsletter');
  const uploadOpts = {
    upload: sock.waUploadToServer,
    ...(isNewsletter ? { isNewsletter: true } : {})
  };

  // 1. رفع ملف الملصق WebP وملف الصوت OGG بمسار الرفع المناسب (قناة أو محادثة)
  const [stickerMedia, audioMedia] = await Promise.all([
    prepareWAMessageMedia(
      { sticker: fs.readFileSync(webpPath), isAnimated },
      uploadOpts
    ),
    prepareWAMessageMedia(
      { audio: fs.readFileSync(oggPath), mimetype: 'audio/ogg; codecs=opus', ptt: false },
      uploadOpts
    )
  ]);

  // 2. ترميز كائن AudioMessage ثنائياً
  const audioBytes = proto.Message.AudioMessage.encode(audioMedia.audioMessage).finish();

  // 3. بناء ترويسة الحقل 26 في Protobuf
  const field26Tag = Buffer.from([0xd2, 0x01]);
  const field26Length = encodeVarint(audioBytes.length);
  const field26Payload = Buffer.concat([field26Tag, field26Length, Buffer.from(audioBytes)]);

  // 4. دمج AudioMessage داخل StickerMessage
  const stickerBytes = proto.Message.StickerMessage.encode(stickerMedia.stickerMessage).finish();
  const mergedStickerBytes = Buffer.concat([Buffer.from(stickerBytes), field26Payload]);
  const patchedStickerMsg = proto.Message.StickerMessage.decode(mergedStickerBytes);

  // 5. إرسال الرسالة المدمجة كملصق صوتي واحد
  const waMessage = generateWAMessageFromContent(
    jid,
    { stickerMessage: patchedStickerMsg },
    { userJid: sock.user.id }
  );

  await sock.relayMessage(jid, waMessage.message, { messageId: waMessage.key.id });
  return waMessage;
}

module.exports = { sendNativeSoundSticker };
