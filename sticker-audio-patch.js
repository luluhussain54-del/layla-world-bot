const fs = require('fs');
const protobuf = require('protobufjs');
const {
  proto,
  prepareWAMessageMedia,
  generateWAMessageFromContent,
  jidNormalizedUser
} = require('@whiskeysockets/baileys');

// تسجيل الحقل 26 رسمياً في مخطط StickerMessage حتى لا يسقط عند التشفير
function registerAudioFieldInStickerSchema() {
  try {
    const StickerMessageType = proto.Message.StickerMessage;
    if (StickerMessageType && !StickerMessageType.fields.embeddedAudio) {
      const audioField = new protobuf.Field('embeddedAudio', 26, 'AudioMessage', 'optional');
      StickerMessageType.add(audioField);
      StickerMessageType.resolveAll();
    }
  } catch (err) {
    console.error('Schema patch warning:', err.message);
  }
}

registerAudioFieldInStickerSchema();

async function sendNativeSoundSticker(sock, targetJid, webpPath, oggPath, isAnimated = true) {
  registerAudioFieldInStickerSchema();

  const cleanTarget = jidNormalizedUser(targetJid);
  const myCleanJid = jidNormalizedUser(sock.user.id);

  let verifiedJid = cleanTarget;
  try {
    const [result] = await sock.onWhatsApp(cleanTarget.split('@')[0]);
    if (result?.exists && result?.jid) {
      verifiedJid = result.jid;
    }
  } catch {}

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

  // إسناد الصوت المرفوع مباشرة إلى الحقل 26 داخل رسالة الملصق
  stickerMedia.stickerMessage.embeddedAudio = audioMedia.audioMessage;

  const waMessage = generateWAMessageFromContent(
    verifiedJid,
    { stickerMessage: stickerMedia.stickerMessage },
    { userJid: myCleanJid }
  );

  await sock.relayMessage(verifiedJid, waMessage.message, {
    messageId: waMessage.key.id
  });

  return waMessage;
}

module.exports = { sendNativeSoundSticker };
