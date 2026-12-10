const fs = require('fs');
const {
  proto,
  prepareWAMessageMedia,
  generateWAMessageFromContent,
  jidNormalizedUser
} = require('@whiskeysockets/baileys');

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

async function sendNativeSoundSticker(sock, targetJid, webpPath, oggPath, isAnimated = true) {
  const cleanTarget = jidNormalizedUser(targetJid);
  const myCleanJid = jidNormalizedUser(sock.user.id);

  // 1. رفع ملف الملصق وملف الصوت إلى خوادم واتساب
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

  // 2. ترميز AudioMessage وحقنه في الحقل 26 (Field 26 = Tag 0xD2 0x01)
  const audioBytes = proto.Message.AudioMessage.encode(audioMedia.audioMessage).finish();
  const field26Tag = Buffer.from([0xd2, 0x01]);
  const field26Length = encodeVarint(audioBytes.length);
  const field26Payload = Buffer.concat([field26Tag, field26Length, Buffer.from(audioBytes)]);

  const stickerBytes = proto.Message.StickerMessage.encode(stickerMedia.stickerMessage).finish();
  const mergedStickerBytes = Buffer.concat([Buffer.from(stickerBytes), field26Payload]);
  const patchedStickerMsg = proto.Message.StickerMessage.decode(mergedStickerBytes);

  // 3. بناء الرسالة وتمريرها عبر relayMessage بدون additionalAttributes مخالفة
  const waMessage = generateWAMessageFromContent(
    cleanTarget,
    { stickerMessage: patchedStickerMsg },
    { userJid: myCleanJid }
  );

  await sock.relayMessage(cleanTarget, waMessage.message, {
    messageId: waMessage.key.id
  });

  return waMessage;
}

module.exports = { sendNativeSoundSticker };
