/**
 * ส่งใบรายงานผลทาง Gmail แทนผู้ให้บริการส่งเมลภายนอก
 * ระบบบน Cloudflare เรียกผ่าน POST (api/notify/email.js) — วิธีติดตั้งอยู่ใน EMAIL_SETUP.md
 *
 * ห้ามใส่รหัสลงในไฟล์นี้ รหัสเก็บใน Script Properties เท่านั้น
 */

/** กดรันครั้งเดียวจากตัวแก้ไข: สร้างรหัส และขอสิทธิ์ส่งเมล */
function setup() {
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('MAIL_SECRET')) {
    props.setProperty('MAIL_SECRET', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  }
  console.log('โควตาส่งเมลที่เหลือวันนี้: ' + MailApp.getRemainingDailyQuota());
  console.log('เปิด Project Settings -> Script Properties แล้วคัดลอกค่า MAIL_SECRET');
}

function doPost(e) {
  try {
    var p = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('MAIL_SECRET');
    if (!secret || p.secret !== secret) return reply({ ok: false, error: 'unauthorized' });

    // ส่งได้ครั้งละหนึ่งผู้รับ
    if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(String(p.to || ''))) {
      return reply({ ok: false, error: 'อีเมลผู้รับไม่ถูกต้อง' });
    }
    if (MailApp.getRemainingDailyQuota() < 1) {
      return reply({ ok: false, error: 'โควตาส่งเมลของวันนี้หมดแล้ว' });
    }

    var mail = { to: p.to, subject: p.subject, body: p.text, htmlBody: p.html, name: p.name };
    if (p.replyTo) mail.replyTo = p.replyTo;
    MailApp.sendEmail(mail);
    return reply({ ok: true });
  } catch (err) {
    return reply({ ok: false, error: String((err && err.message) || err).slice(0, 200) });
  }
}

function reply(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
