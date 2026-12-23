/**
 * ==============================================================================
 * SERVER-SIDE NOTIFICATION PROXY  (Vercel Serverless Function)
 * POST /api/notify/broadcast
 * ==============================================================================
 *
 * ทำไมต้องมีไฟล์นี้ (สาเหตุที่ LINE ไม่แจ้งเตือน แต่ Telegram แจ้งได้ปกติ):
 *   - Telegram Bot API (api.telegram.org) ส่ง CORS header กลับมา เบราว์เซอร์จึงยิงตรงได้
 *   - LINE Messaging API (api.line.me) **ไม่ส่ง** Access-Control-Allow-Origin
 *     เบราว์เซอร์จะบล็อกตั้งแต่ preflight -> ข้อความไม่เคยถูกส่งออกไปเลย
 *     (ยืนยันแล้วว่า Token ใช้ได้: GET api.line.me/v2/bot/info -> 200, bot = microlabtuh)
 *   => การ push LINE ต้องเรียกจากฝั่งเซิร์ฟเวอร์เท่านั้น
 *
 * โปรเจกต์นี้มี netlify/functions/notify.js อยู่แล้วสำหรับ Netlify
 * ไฟล์นี้คือตัวเดียวกันสำหรับ Vercel (ซึ่งไม่อ่านโฟลเดอร์ netlify/functions)
 * frontend/js/notify.js เรียก '/api/notify/broadcast' เป็นอันดับแรกอยู่แล้ว
 *
 * ข้อมูลลับทั้งหมดมาจาก Environment Variables เท่านั้น ไม่มีค่าสำรองในโค้ด
 * repo นี้เป็นสาธารณะ การฝังค่าไว้เท่ากับเผยแพร่ และประวัติ git ลบทีหลังได้ยาก
 * ถ้าตั้งไม่ครบ ช่องทางนั้นจะข้ามไปพร้อมบอกเหตุผล ดีกว่าเงียบแล้วหาสาเหตุไม่เจอ
 *
 * ------------------------------------------------------------------------------
 * ช่องทางไหนได้แจ้งเตือนเหตุการณ์ไหน
 * ------------------------------------------------------------------------------
 *   เหตุการณ์      LINE (กลุ่ม 14 คน)   Telegram
 *   booking        ส่ง                  ส่ง
 *   submission     ไม่ส่ง               ส่ง
 *   result         ไม่ส่ง               ส่ง
 *
 * LINE จำกัดเฉพาะการจองคิว เพราะแผนฟรีมี 300 ข้อความ/เดือน และ push เข้ากลุ่ม
 * หักตามจำนวนสมาชิก กลุ่มนี้มี 14 คน = หัก 14 ต่อการแจ้ง 1 ครั้ง
 * ถ้าแจ้งทุกเหตุการณ์จะหมดโควตาภายในไม่กี่วัน
 *
 * ⚠️ LINE ที่ใช้แจ้งเตือนเป็นคนละบัญชีกับที่ใช้ทำ LIFF/Rich Menu/webhook
 *      LINE_NOTIFY_TOKEN + LINE_NOTIFY_GROUP_ID  -> @518oehqa (microlabtuh)
 *        บัญชีเดิมที่อยู่ในกลุ่มแจ้งเตือน 14 คนอยู่แล้ว ใช้เฉพาะแจ้งการจอง
 *      LINE_CHANNEL_ACCESS_TOKEN                 -> @569knxox
 *        บัญชีใหม่ ใช้กับ webhook, Rich Menu และการตอบแชท ไม่ใช้แจ้งเตือน
 *    สองตัวนี้สลับกันไม่ได้ ถ้าใช้ผิดบัญชีจะได้ 403 เพราะบอทไม่ได้อยู่ในกลุ่มนั้น
 */

/** เหตุการณ์ไหนส่งเข้า LINE บ้าง — ที่เหลือไป Telegram อย่างเดียว */
const LINE_EVENTS = ['booking'];


const { UUID, getStaff, readRow, publicBaseUrl } = require('../_lib/supabase.js');
const { SERVICES } = require('../line/services.js');
const { reportVerdict, openRows, headerDisagrees } = require('../../frontend/js/culture-result.js');

/** แจ้งได้เฉพาะรายการที่เพิ่งบันทึก กันการยิงซ้ำด้วยเลขรายการเก่า */
const FRESH_MS = 15 * 60 * 1000;
/** กันส่งซ้ำจากการกดซ้ำ (จำได้เท่าที่ instance นี้ยังอยู่) */
const sentRecently = new Map();
const OPEN_STATUSES = ['draft', 'pending', 'waiting_for_testing', 'in_progress', 'received', 'submitted'];

const esc = (v) => String(v == null || v === '' ? '-' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').slice(0, 300);

/** 2026-12-23 -> 23 ธ.ค. 2569 */
function thaiDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  const M = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  return m ? `${Number(m[3])} ${M[m[2] - 1]} ${Number(m[1]) + 543}` : '-';
}

/** สร้างข้อความจากแถวจริงในฐานข้อมูล ผู้เรียกกำหนดข้อความเองไม่ได้ */
function buildMessage(event, row) {
  const svc = SERVICES.find(s => s.code === row.service_code) || {};
  const service = `${svc.icon || '🔬'} ${svc.label || row.service_code || ''} ${svc.name || row.service_name || ''}`.trim();
  const base = publicBaseUrl();
  let head, title, rows, link, linkLabel;

  if (event === 'booking') {
    head = '📅 มีการจองคิวส่งตรวจใหม่'; title = service;
    rows = [['วันที่นัดหมาย', thaiDate(row.booking_date)], ['หน่วยงาน', row.department], ['ผู้จอง', row.sender_name],
      ['ผ่าน LINE', row.line_display_name], ['เบอร์ติดต่อ', row.contact_number],
      ['จำนวนตัวอย่าง', `${row.sample_count || 1} ตัวอย่าง`], ['หมายเหตุ', row.notes]];
    link = '/workflow'; linkLabel = 'เปิดระบบส่งตรวจ';
  } else if (event === 'submission') {
    head = '📥 รับสิ่งส่งตรวจเข้าระบบแล้ว'; title = row.submission_no;
    rows = [['บริการ', service], ['หน่วยงาน', row.department], ['จุดเก็บตัวอย่าง', row.ward_room],
      ['วันที่เก็บ', thaiDate(row.sampling_date)], ['จำนวนรายการ', `${(row.report_items || []).length} รายการ`],
      ['สถานะ', '⏳ รอตรวจ'], ['ผู้ส่งผ่าน LINE', row.line_display_name]];
    link = '/liff/admin'; linkLabel = 'ลงผลตรวจ (เจ้าหน้าที่)';
  } else {
    const fail = reportVerdict(row) === 'fail';
    head = fail ? '⚠️ ผลตรวจออกแล้ว — พบเชื้อ / ตกเกณฑ์' : '✅ ผลตรวจออกแล้ว — ผ่านเกณฑ์'; title = row.submission_no;
    rows = [['บริการ', service], ['หน่วยงาน', row.department], ['สถานที่', row.ward_room],
      ['วันที่ออกผล', thaiDate(row.reported_date)], ['รายการที่ตรวจ', `${(row.report_items || []).length} รายการ`],
      ['ผู้รายงานผล', row.reporter_name]];   // หมายเหตุเป็นข้อความอิสระ ให้อ่านในใบรายงาน
    link = '/report_view?id=' + encodeURIComponent(row.submission_no || row.id); linkLabel = 'เปิดใบรายงานผล';
  }

  const url = base ? base + link : '';
  const text = [`🏥 <b>${head}</b>`, `<b>${esc(title)}</b>`, '━━━━━━━━━━━━━━',
    ...rows.map(([k, v]) => `<b>${k}:</b> ${esc(v)}`), ...(url ? ['━━━━━━━━━━━━━━', `${linkLabel}: ${esc(url)}`] : [])].join('\n');

  const cell = (t, extra) => ({ type: 'text', text: String(t == null || t === '' ? '-' : t).slice(0, 300), size: 'sm', ...extra });
  const bubble = {
    type: 'bubble',
    header: { type: 'box', layout: 'vertical', backgroundColor: '#6c5070',
      contents: [cell(head, { color: '#ffffff', weight: 'bold', wrap: true })] },
    body: { type: 'box', layout: 'vertical', spacing: 'sm',
      contents: [cell(title, { weight: 'bold', size: 'md', wrap: true }), { type: 'separator', margin: 'md' },
        ...rows.map(([k, v]) => ({ type: 'box', layout: 'baseline', spacing: 'sm',
          contents: [cell(k, { color: '#9aa0a6', flex: 4 }), cell(v, { color: '#333333', flex: 7, wrap: true })] }))] }
  };
  if (url) bubble.footer = { type: 'box', layout: 'vertical',
    contents: [{ type: 'button', style: 'primary', height: 'sm', color: '#6c5070', action: { type: 'uri', label: linkLabel, uri: url } }] };
  return { text, flex: { type: 'flex', altText: `${head} ${title}`.slice(0, 400), contents: bubble } };
}

async function pushTelegram(text, token, chatId) {
  if (!token || !chatId) {
    return { channel: 'Telegram', ok: false, skipped: true, error: 'ยังไม่ได้ตั้งค่า Telegram Token / Chat ID' };
  }
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML' })
    });
    const body = await res.json().catch(() => ({}));
    return { channel: 'Telegram', ok: res.ok && body.ok !== false, status: res.status, error: body.description || null };
  } catch (err) {
    return { channel: 'Telegram', ok: false, error: err.message };
  }
}

async function pushLine(token, groupId, flex) {
  if (!token || !groupId) {
    return { channel: 'LINE', ok: false, skipped: true, error: 'ยังไม่ได้ตั้งค่า LINE Token / Group ID' };
  }
  try {
    const res = await fetch('https://api.line.me/v2/bot/message/push', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ to: groupId, messages: [flex] })
    });

    // LINE ตอบ 200 พร้อม body ว่างเมื่อสำเร็จ / ตอบ JSON ที่มี message เมื่อผิดพลาด
    const raw = await res.text();
    let detail = null;
    if (raw) {
      try { detail = JSON.parse(raw).message || null; } catch (_) { detail = raw.slice(0, 300); }
    }
    return { channel: 'LINE', ok: res.ok, status: res.status, error: res.ok ? null : detail };
  } catch (err) {
    return { channel: 'LINE', ok: false, error: err.message };
  }
}

module.exports = async function handler(req, res) {
  // ไม่เปิด CORS โดยตั้งใจ — ผู้เรียกมีแต่หน้าเว็บบนโดเมนเดียวกัน

  // GET = health check ใช้ตรวจว่า proxy ออนไลน์หรือยัง (ไม่ส่งข้อความจริง)
  if (req.method === 'GET') {
    return res.status(200).json({ ok: true, service: 'tuh-notify-proxy' });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ success: false, error: 'Method Not Allowed' });
  }

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch (_) { body = {}; }
  }
  body = body || {};

  // รับแค่ "เหตุการณ์อะไร ของรายการไหน" ไม่รับข้อความ
  // endpoint นี้เปิดสาธารณะ ถ้ารับข้อความ ใครก็ส่งอะไรเข้ากลุ่มห้องแล็บในนามระบบได้
  const event = String(body.event || '').toLowerCase();
  const id = String(body.id || '');
  if (!['booking', 'submission', 'result'].includes(event) || !UUID.test(id)) {
    return res.status(400).json({ success: false, error: 'ต้องระบุ event (booking/submission/result) และ id ของรายการ' });
  }
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) {
    return res.status(503).json({ success: false, error: 'ยังไม่ได้ตั้งค่า SUPABASE_URL / SUPABASE_ANON_KEY' });
  }

  let row;
  try {
    // จองคิวและส่งตรวจทำได้โดยไม่ล็อกอิน (ผ่าน LINE) ส่วนผลตรวจต้องเป็นเจ้าหน้าที่เท่านั้น
    const staff = event === 'result' ? await getStaff(req) : null;
    if (event === 'result' && !staff) {
      return res.status(401).json({ success: false, error: 'ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อนแจ้งผล' });
    }
    row = event === 'booking'
      ? await readRow('bookings', 'id', id, 'id,created_at,booking_date,service_code,service_name,department,sender_name,contact_number,sample_count,notes,status,line_display_name')
      : await readRow('reports', 'id', id, 'id,created_at,updated_at,submission_no,service_code,service_name,department,ward_room,sampling_date,reported_date,reporter_name,overall_result,status,remarks,line_display_name,report_items(item_result,bacteria_count,fungus_count)', staff && staff.token);
  } catch (err) {
    console.error('[broadcast]', err);
    return res.status(502).json({ success: false, error: 'อ่านข้อมูลรายการไม่สำเร็จ' });
  }
  if (!row) return res.status(404).json({ success: false, error: 'ไม่พบรายการนี้' });

  const status = String(row.status || '').toLowerCase();
  const fresh = Math.abs(Date.now() - Date.parse(row.created_at)) < FRESH_MS;
  const allowed = event === 'result' ? ['completed', 'tested'].includes(status)
    : fresh && (event === 'booking' ? status !== 'cancelled' : OPEN_STATUSES.includes(status));
  if (!allowed) return res.status(409).json({ success: false, error: 'รายการนี้ไม่อยู่ในสถานะที่ต้องแจ้งเตือน' });

  // ผลไม่ครบต้องไม่แจ้งออกไป ไม่ว่าจะเป็นผ่านหรือไม่ผ่าน
  if (event === 'result' && (!['pass', 'fail'].includes(reportVerdict(row)) || openRows(row).length || headerDisagrees(row))) {
    return res.status(409).json({ success: false, error: 'ผลในใบนี้ยังไม่ครบหรือไม่ตรงกัน จึงยังไม่แจ้งผล' });
  }

  const key = event + ':' + id;
  for (const [k, at] of sentRecently) if (Date.now() - at > FRESH_MS) sentRecently.delete(k);
  if (event !== 'result' && sentRecently.has(key)) {
    return res.status(409).json({ success: false, error: 'รายการนี้แจ้งเตือนไปแล้ว' });
  }

  const { text, flex } = buildMessage(event, row);

  // ปลายทางมาจาก Environment Variables เท่านั้น
  // เดิมรับ token จาก request body ได้ด้วย แต่ไม่มีผู้เรียกรายไหนส่งมา
  // และ endpoint นี้เปิดสาธารณะ การรับข้อมูลลับจาก body จึงเป็นช่องทางที่ไม่ควรมี
  const tgToken = process.env.TELEGRAM_BOT_TOKEN;
  const tgChat = process.env.TELEGRAM_CHAT_ID;
  const lineToken = process.env.LINE_NOTIFY_TOKEN;
  const lineGroup = process.env.LINE_NOTIFY_GROUP_ID;

  // เซิร์ฟเวอร์เป็นผู้ตัดสินว่าเหตุการณ์ไหนเข้า LINE
  const jobs = [
    pushTelegram(text, tgToken, tgChat),
    LINE_EVENTS.includes(event) ? pushLine(lineToken, lineGroup, flex)
      : Promise.resolve({ channel: 'LINE', ok: false, skipped: true,
          error: 'ข้ามตามนโยบาย — LINE แจ้งเตือนเฉพาะการจองคิว (event=' + event + ')' })
  ];

  const results = await Promise.all(jobs);
  if (results.some(r => r.ok)) sentRecently.set(key, Date.now());

  return res.status(200).json({
    success: results.some(r => r.ok),
    event,
    results
  });
};
