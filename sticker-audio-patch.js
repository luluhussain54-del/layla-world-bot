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
  const stickerBuffer = fs.readFileSync(webpPath);

  // 1. قنوات واتساب (@newsletter) تتطلب بروتوكول الرفع غير المشفر الخاص بالقنوات
  if (jid.endsWith('@newsletter')) {
    return await sock.sendMessage(jid, {
      sticker: stickerBuffer,
      isAnimated
    });
  }

  // 2. المحادثات الفردية والمجموعات تدعم حقن الصوت في الحقل 26
  const [stickerMedia, audioMedia] = await Promise.all([
    prepareWAMessageMedia(
      { sticker: stickerBuffer, isAnimated },
      { upload: sock.waUploadToServer }
    ),
    prepareWAMessageMedia(
      { audio: fs.readFileSync(oggPath), mimetype: 'audio/ogg; codecs=opus', ptt: false },
      { upload: sock.waUploadToServer }
    )
  ]);

  const audioBytes = proto.Message.AudioMessage.encode(audioMedia.audioMessage).finish();
  const field26Tag = Buffer.from([0xd2, 0x01]);
  const field26Length = encodeVarint(audioBytes.length);
  const field26Payload = Buffer.concat([field26Tag, field26Length, Buffer.from(audioBytes)]);

  const stickerBytes = proto.Message.StickerMessage.encode(stickerMedia.stickerMessage).finish();
  const mergedStickerBytes = Buffer.concat([Buffer.from(stickerBytes), field26Payload]);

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
