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

  // 1. التحقق من وجود الرقم على واتساب والحصول على الـ JID الرسمي المعتمد
  let verifiedJid = cleanTarget;
  try {
    const [result] = await sock.onWhatsApp(cleanTarget.split('@')[0]);
    if (result?.exists && result?.jid) {
      verifiedJid = result.jid;
    }
  } catch {}

  // 2. رفع الملصق والصوت لخوادم واتساب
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

  // 3. تجهيز بايتات AudioMessage
  const audioBytes = Buffer.from(proto.Message.AudioMessage.encode(audioMedia.audioMessage).finish());

  // 4. إنشاء كائن StickerMessage وحقن الحقل 26 مباشرة في unknownFields بدون .decode()
  const stickerMsg = proto.Message.StickerMessage.create(stickerMedia.stickerMessage);
  
  // في protobufjs، الحقول غير المعرفة تُحفظ في _unknownFields أو unknownFields
  const field26Header = Buffer.concat([Buffer.from([0xd2, 0x01]), encodeVarint(audioBytes.length)]);
  const fullField26 = Buffer.concat([field26Header, audioBytes]);

  // دمج البايتات وإعادة بنائها عبر دالة fromObject/decode مع الحفاظ على unknownFields
  const baseStickerBytes = Buffer.from(proto.Message.StickerMessage.encode(stickerMsg).finish());
  const finalStickerBytes = Buffer.concat([baseStickerBytes, fullField26]);
  
  // التحقق من طريقة تخزين unknownFields في إصدار protobufjs المثبت
  const decoded = proto.Message.StickerMessage.decode(finalStickerBytes);
  if (!decoded.unknownFields && !decoded._unknownFields) {
    // إذا تجاهلها decode، نضيفها يدوياً لـ _unknownFields
    decoded._unknownFields = { 26: [fullField26] };
  }

  const waMessage = generateWAMessageFromContent(
    verifiedJid,
    { stickerMessage: decoded },
    { userJid: myCleanJid }
  );

  await sock.relayMessage(verifiedJid, waMessage.message, {
    messageId: waMessage.key.id
  });

  return waMessage;
}

module.exports = { sendNativeSoundSticker };
