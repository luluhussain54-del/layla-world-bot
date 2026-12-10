const fs = require('fs');
const { proto, prepareWAMessageMedia, generateWAMessageFromContent } = require('@whiskeysockets/baileys');

// ترميز طول Varint لبروتوكول Protobuf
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

/**
 * يبني ويرسل ملصقاً صوتياً أصلياً (Sound Sticker) بدمج AudioMessage في الحقل 26 من StickerMessage
 */
async function sendNativeSoundSticker(sock, jid, webpPath, oggPath, isAnimated = true) {
  // 1. رفع ملف الملصق WebP وملف الصوت OGG إلى خوادم وسائط واتساب
  const [stickerMedia, audioMedia] = await Promise.all([
    prepareWAMessageMedia(
      { sticker: fs.readFileSync(webpPath), isAnimated },
      { upload: sock.waUploadToServer }
    ),
    prepareWAMessageMedia(
      { audio: fs.readFileSync(oggPath), mimetype: 'audio/ogg; codecs=opus', ptt: false },
      { upload: sock.waUploadToServer }
    )
  ]);

  // 2. ترميز كائن AudioMessage ثنائياً
  const audioBytes = proto.Message.AudioMessage.encode(audioMedia.audioMessage).finish();

  // 3. بناء ترويسة الحقل 26 في Protobuf: (26 << 3) | 2 = 210 (0xD2, 0x01)
  const field26Tag = Buffer.from([0xd2, 0x01]);
  const field26Length = encodeVarint(audioBytes.length);
  const field26Payload = Buffer.concat([field26Tag, field26Length, Buffer.from(audioBytes)]);

  // 4. ترميز StickerMessage الأساسي وإلحاق الحقل 26 به
  const stickerBytes = proto.Message.StickerMessage.encode(stickerMedia.stickerMessage).finish();
  const mergedStickerBytes = Buffer.concat([Buffer.from(stickerBytes), field26Payload]);

  // 5. إعادة فك الترميز لبناء رسالة واتساب صالحة للإرسال عبر relayMessage
  const patchedStickerMsg = proto.Message.StickerMessage.decode(mergedStickerBytes);

  const waMessage = generateWAMessageFromContent(
    jid,
    { stickerMessage: patchedStickerMsg },
    { userJid: sock.user.id }
  );

  await sock.relayMessage(jid, waMessage.message, { messageId: waMessage.key.id });
  return waMessage;
}

module.exports = { sendNativeSoundSticker };
