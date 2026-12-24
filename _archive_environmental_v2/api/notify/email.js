/**
 * ==============================================================================
 * ส่งใบรายงานผลตรวจทางอีเมล  (Vercel Serverless Function)
 * POST /api/notify/email     body: { "reportId": "<uuid>" }
 *                        หรือ { "submissionNo": "AIR-2026-08-26-01" }
 * ==============================================================================
 *
 * ทำไมผู้รับต้องมาจากฐานข้อมูล ไม่ใช่จาก request
 * ------------------------------------------------------------------------------
 * ถ้ารับที่อยู่ผู้รับจาก body ตรง ๆ ฟังก์ชันนี้จะกลายเป็น open relay ทันที
 * ใครก็ตามที่รู้ URL ยิง POST เข้ามาก็ส่งเมลในนามโรงพยาบาลได้ทุกฉบับ
 * จึงรับมาแค่ "ใบไหน" แล้วไปอ่าน recipient_email ของใบนั้นจากฐานข้อมูลเอง
 * ถ้าจะเปลี่ยนผู้รับ ต้องแก้ที่ใบผ่านหน้าเว็บซึ่งมีการล็อกอินและ RLS คุมอยู่
 *
 * ข้อมูลลับทั้งหมดมาจาก Environment Variables เท่านั้น ไม่มีค่าสำรองในโค้ด
 * repo นี้เป็นสาธารณะ การฝังค่าไว้เท่ากับเผยแพร่
 *
 * ------------------------------------------------------------------------------
 * ตัวแปรที่ต้องตั้งบน Vercel (Settings -> Environment Variables -> Production)
 * ------------------------------------------------------------------------------
 *   SUPABASE_URL        https://xxxx.supabase.co
 *   SUPABASE_ANON_KEY   anon key (ตัวเดียวกับที่หน้าเว็บใช้ ไม่ใช่ service role)
 *   MAIL_FROM           ผู้ส่ง เช่น  TUH Microbiology <lab@ธนาคารโดเมนที่ยืนยันแล้ว>
 *   แล้วเลือกผู้ให้บริการอย่างใดอย่างหนึ่ง
 *   RESEND_API_KEY      ถ้าใช้ Resend
 *   SENDGRID_API_KEY    ถ้าใช้ SendGrid
 *   MAIL_SCRIPT_URL     ถ้าส่งผ่าน Gmail ด้วย Google Apps Script (google_apps_script/mail.gs)
 *   MAIL_SCRIPT_SECRET  รหัสที่สคริปต์ตรวจ ต้องตั้งคู่กับ MAIL_SCRIPT_URL (ทางนี้ไม่บังคับ MAIL_FROM)
 *   MAIL_PROVIDER       "resend" "sendgrid" หรือ "gmail" — บังคับเมื่อตั้งไว้มากกว่าหนึ่งเจ้า
 *                       ตั้งไว้แล้วสลับผู้ให้บริการได้โดยแก้ค่าเดียว
 *
 *   MAIL_REPLY_TO       (ไม่บังคับ) อีเมลห้องแล็บให้ผู้รับตอบกลับ
 *   PUBLIC_BASE_URL     (ไม่บังคับ) ปกติเดาจาก header ของคำขอได้เอง
 *
 * ถ้าตั้งไม่ครบ จะตอบกลับพร้อมบอกชื่อตัวแปรที่ขาด ไม่เงียบให้ไปหาสาเหตุเอง
 * ==============================================================================
 */

const { UUID, getStaff, readRow, publicBaseUrl } = require('../_lib/supabase.js');
const { cultureFinding, cultureConflict, itemVerdict, rowVerdict, reportVerdict, openRows, serviceKind, headerDisagrees } = require('../../frontend/js/culture-result.js');


/**
 * เกณฑ์มาตรฐานประจำแต่ละบริการ
 * ------------------------------------------------------------------------------
 * ยกมาจาก report_view.html ให้ตรงกันคำต่อคำ เพราะเป็นเอกสารคุณภาพชุดเดียวกัน
 * ถ้าสองที่เขียนไม่ตรงกัน คนอ่านจะไม่รู้ว่าจะเชื่อฉบับไหน
 *
 * รายการย่อยส่วนใหญ่ในฐานข้อมูลไม่ได้เก็บ standard_criteria ไว้ ช่องนี้จึงขึ้น "-"
 * ทั้งที่บริการนั้นมีเกณฑ์ชัดเจนอยู่ ใช้ค่าประจำบริการเป็นตัวสำรองแทน
 */
const SERVICE_STANDARD = {
  AIR_01: { unit: 'CFU/m³', std: 'Total Bacteria < 500 CFU/m³, Fungi < 100 CFU/m³',
            perItem: 'แบคทีเรีย < 500 · เชื้อรา < 100 CFU/m³' },
  STR_02: { unit: 'Growth / No growth', std: 'ไม่พบเชื้อจุลชีพ (Sterile / No Growth)',
            perItem: 'ไม่พบเชื้อจุลชีพ' },
  WTS_03: { unit: 'Growth / No growth', std: 'ไม่พบเชื้อจุลชีพก่อโรค (No Growth after 3 days)',
            perItem: 'ไม่พบเชื้อจุลชีพก่อโรค' },
  WTO_04: { unit: 'Growth / No growth', std: 'ไม่พบเชื้อจุลชีพก่อโรค (No Growth after 3 days)',
            perItem: 'ไม่พบเชื้อจุลชีพก่อโรค' },
  WTM_05: { unit: 'Growth / No growth', std: 'ไม่พบเชื้อจุลชีพก่อโรค (No Growth after 3 days)',
            perItem: 'ไม่พบเชื้อจุลชีพก่อโรค' },
  FOD_06: { unit: 'Growth / No growth', std: 'ไม่พบเชื้อ E.coli และ P.aeruginosa (NEGATIVE / NO GROWTH)',
            perItem: 'ไม่พบ E.coli / P.aeruginosa' },
  DRG_07: { unit: 'Growth / No growth', std: 'ไม่พบเชื้อจุลินทรีย์ปนเปื้อน (No growth at 72 hrs)',
            perItem: 'ไม่พบเชื้อปนเปื้อน' },
  DRG_08: { unit: 'Growth / No growth', std: 'ไม่พบเชื้อจุลชีพ (No growth at 72 hrs)',
            perItem: 'ไม่พบเชื้อจุลชีพ' }
};

const stdOf = (rep) => SERVICE_STANDARD[String(rep.service_code || '').toUpperCase()] || null;

/**
 * หน่วยงานที่เข้าไปเก็บสิ่งส่งตรวจ
 * ไม่ใช่หน่วยงานผู้ส่งตรวจ — AIR-01 กับ WTS-03 งานอาชีวอนามัย/IC เป็นผู้ส่ง
 * แต่ไปเก็บตัวอย่างที่หอผู้ป่วยอื่น ค่าที่ถูกต้องจึงอยู่ที่ระดับรายการย่อยก่อน
 * ใช้ลำดับเดียวกับ report_view.html
 */
const itemWard = (it, rep) => it.ward_name || (it.raw_data && it.raw_data.ward_name) || rep.ward_room || rep.department || '-';

const esc = (v) => String(v == null ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** กลับจาก HTML เป็นข้อความล้วน ไม่งั้นผู้รับเห็น "&lt; 10^2" แทน "< 10^2" */
const plainText = (h) => h.replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

const dash = (v) => {
  const s = String(v == null ? '' : v).trim();
  return s === '' ? '-' : s;
};

/** รูปแบบวันที่ไทย พ.ศ. — ค่าที่ไม่ใช่วันที่ส่งคืนเดิม ไม่เดาแทน */
function thaiDate(v) {
  const s = String(v || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return dash(v);
  const M = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
             'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const [y, m, d] = s.split('-').map(Number);
  return `${d} ${M[m - 1]} ${y + 543}`;
}

/**
 * วันเวลาที่ส่ง ตามเขตเวลาไทย
 * ฟังก์ชันบน Vercel รันด้วยเขตเวลา UTC จึงต้องบวก 7 ชั่วโมงเอง
 * ห้ามใช้ toLocaleString('th-TH') เพราะ runtime อาจไม่มีข้อมูล locale ไทยติดมา
 */
function thaiNow() {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  const M = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
             'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${M[d.getUTCMonth()]} ${d.getUTCFullYear() + 543} ` +
         `เวลา ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} น.`;
}

/** เวลาสั้นสำหรับต่อท้ายหัวเรื่อง เช่น "27 ส.ค. 13:20:45 น." */
function thaiStamp() {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  const M = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.',
             'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCDate()} ${M[d.getUTCMonth()]} ` +
         `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} น.`;
}

/** ชื่อช่องผลของแต่ละบริการ ใช้เมื่อสองช่องได้ผลไม่เหมือนกัน */
const FIELD_LABELS = { FOD_06: ['E.coli', 'P.aeruginosa'] };

/** ค่าหนึ่งช่องตามที่ลงผลไว้จริง คืน '' เมื่อยังไม่ลง */
function shownValue(v) {
  const t = String(v == null ? '' : v).trim();
  const finding = cultureFinding(t);
  if (finding === 'blank') return '';
  if (finding === 'none' && /^(0+$|≤|<=)/.test(t)) return 'No growth';
  if (finding === 'found' && !isNotOrganismName(t)) return 'Growth — ' + t;
  return t;
}

/**
 * ผลของรายการย่อยหนึ่งแถว
 * ------------------------------------------------------------------------------
 * AIR-01 รายงานเป็น "จำนวนโคโลนี" ของแบคทีเรียและเชื้อรา (หน่วย CFU/m³)
 * บริการที่เหลือรายงานเป็น Growth / No growth ตามหน่วยวัดของแต่ละงาน
 *
 * ข้อมูลจริงในฐานข้อมูลเก็บไว้คนละแบบในคอลัมน์เดียวกัน จึงต้องแปลงเอง:
 *   WTS-03  bacteria_count เก็บ "ชื่อเชื้อที่พบ" หรือ "No growth"
 *   FOD-06  bacteria_count เก็บ "พบเชื้อ" / "ไม่พบเชื้อ"
 *   DRG-08  bacteria_count เก็บ "< 10^2 CFU/g"
 *   STR-02  bacteria_count เก็บ "0"
 * ใช้ item_result เป็นตัวชี้ขาดก่อน เพราะเป็นคอลัมน์เดียวที่ทุกบริการกรอกตรงกัน
 * แล้วค่อยหยิบชื่อเชื้อมาต่อท้ายเมื่อพบเชื้อ ซึ่งเป็นข้อมูลที่ห้ามตกหล่น
 */

/** ข้อความนี้แปลว่า "ไม่พบเชื้อ" หรือเป็นแค่ตัวเลข ไม่ใช่ชื่อเชื้อ */
function isNotOrganismName(v) {
  const t = String(v == null ? '' : v).trim().toLowerCase();
  if (t === '' || t === '-' || t === '0') return true;
  if (/^[\d.,<>=\s]+$/.test(t)) return true;                 // ตัวเลขหรือค่าจำกัด เช่น "< 10^2"
  if (/cfu|ml|\bg\b|m³|m3/.test(t)) return true;             // มีหน่วยวัดติดมา
  // คำที่บอก "ผลเป็นอย่างไร" ไม่ใช่ "เชื้ออะไร" — ต่อท้ายไปก็ซ้ำซ้อน
  // เช่น FOD-06 เก็บว่า "พบเชื้อ" จะได้ "Growth — พบเชื้อ" ซึ่งอ่านแล้วงง
  return ['no growth', 'nogrowth', 'ไม่พบเชื้อ', 'ไม่พบ', 'ไม่พบเชื้อก่อโรค',
          'negative', 'sterile', 'ปกติ',
          'พบเชื้อ', 'growth', 'positive', 'ไม่ผ่าน', 'fail', 'ผ่าน',
          'contaminated', 'รอตรวจ', 'pending'].some(w => t.includes(w));
}

/** แถวนี้ถูกสรุปว่าพบเชื้อ/ตกเกณฑ์หรือไม่ */
function isFailed(it) {
  return itemVerdict(it) === 'fail';
}

/** แถวที่ออกผลแล้วแต่ข้อความผลกับช่องผ่าน/ตกเกณฑ์ขัดกัน */
function findConflicts(items, rep) {
  return items
    .filter(it => !['', 'pending'].includes(String(it.item_result || '').trim().toLowerCase()))
    .map((it, i) => ({ no: it.item_no || i + 1, why: cultureConflict(it, rep.service_code, isFailed(it)) }))
    .filter(c => c.why);
}

function itemResult(it, rep) {
  const code = String(rep && rep.service_code || '').toUpperCase();
  const res = String(it.item_result || '').trim().toLowerCase();

  // ---------- AIR-01: รายงานจำนวนโคโลนี ----------
  if (code === 'AIR_01') {
    const parts = [];
    if (it.bacteria_count != null && String(it.bacteria_count).trim() !== '') {
      parts.push(`แบคทีเรีย ${esc(it.bacteria_count)}`);
    }
    if (it.fungus_count != null && String(it.fungus_count).trim() !== '') {
      parts.push(`เชื้อรา ${esc(it.fungus_count)}`);
    }
    if (parts.length) return parts.join(' · ');
    if (!res) return 'รอตรวจ';
    return '-';
  }

  // ---------- บริการอื่น: Growth / No growth ----------
  if (!res || res === 'pending') return 'รอตรวจ';

  const values = [it.bacteria_count, it.fungus_count].map(shownValue);
  const labels = FIELD_LABELS[code];

  // สองช่องเป็นเชื้อคนละชนิด หรือค่าไม่เท่ากัน ต้องบอกว่าค่าไหนของช่องไหน
  if (labels || (values[0] && values[1] && values[0] !== values[1])) {
    const names = labels || ['แบคทีเรีย', 'เชื้อรา'];
    return names.map((n, i) => `${n}: ${values[i] ? esc(values[i]) : 'ยังไม่มีผล'}`).join(' · ');
  }

  const value = values[0] || values[1];
  // น้ำและพื้นผิว ใบรายงานแสดงชื่อเชื้อตรง ๆ ไม่มีคำว่า Growth นำหน้า
  if (value && ['WTS_03', 'WTO_04', 'WTM_05'].includes(code)) return esc(value.replace(/^Growth — /, ''));
  if (!isFailed(it)) return value ? esc(value) : 'No growth';

  // พบเชื้อ — ถ้าช่องผลบอกแค่ว่าพบเชื้อ ให้ต่อชื่อเชื้อที่นำเข้าไว้เดิม ห้ามตัดทิ้ง
  const known = String(it.microorganism_found == null ? '' : it.microorganism_found).trim();
  if (cultureFinding(value) === 'count' || value.startsWith('Growth — ')) return esc(value);
  return known && !isNotOrganismName(known) ? `Growth — ${esc(known)}` : 'Growth';
}

/**
 * จำนวนโคโลนีหนึ่งช่องของ AIR-01
 * ค่าว่างแปลว่ายังไม่ลงผล ไม่ใช่ศูนย์ ห้ามเติม 0 แทนเด็ดขาด
 */
function airCount(v, hasResult) {
  const t = String(v == null ? '' : v).trim();
  if (t === '') return hasResult ? '-' : 'รอตรวจ';
  return esc(t);
}

/** สถานะของแต่ละแถวตรงกับใบรายงานบนเว็บ: บอกว่าตรวจแล้วหรือยัง ไม่สรุปผ่าน/ไม่ผ่าน */
function itemBadge(it, rep) {
  const r = rowVerdict(it, rep.service_code);
  if (reportVerdict(rep) === 'waiting' || r === 'pending') return '<span style="color:#92400e;font-weight:700;">รอตรวจ</span>';
  if (r === 'check') return '<span style="color:#92400e;font-weight:700;">ต้องตรวจสอบ</span>';
  return '<span style="color:#15803d;font-weight:700;">ตรวจแล้ว</span>';
}

/** หมายเหตุรายแถว ตรงกับคอลัมน์หมายเหตุของใบรายงาน */
const itemNote = it => String(it.notes || it.remarks || '').trim();

function buildHtml(rep, items, reportUrl) {
  const verdict = reportVerdict(rep);
  const waiting = verdict === 'waiting';

  const row = (label, value) => `
    <tr>
      <td style="padding:6px 12px 6px 0;color:#78687e;font-size:13px;white-space:nowrap;">${esc(label)}</td>
      <td style="padding:6px 0;color:#342838;font-size:13px;font-weight:600;">${esc(value)}</td>
    </tr>`;

  const S = stdOf(rep);
  const hasNotes = items.some(itemNote);

  // AIR-01 รายงานเป็นจำนวนโคโลนี จึงแยก Bacteria กับ Fungus เป็นคนละคอลัมน์
  // เหมือนใบรายงานบนเว็บ อ่านเทียบกับเกณฑ์ทีละชนิดได้ทันทีโดยไม่ต้องแยกในหัว
  // บริการอื่นรายงานเป็น Growth / No growth ค่าเดียว จึงใช้คอลัมน์เดียวพอ
  const isAir = String(rep.service_code || '').toUpperCase() === 'AIR_01';

  const TD = 'padding:8px 6px;border-bottom:1px solid #eee;font-size:12px;';
  const TH = 'padding:8px 6px;color:#6c5070;font-size:12px;';

  const itemRows = items.map((it, i) => {
    const hasResult = String(it.item_result || '').trim() !== '';
    const resultCells = isAir
      ? `<td style="${TD}text-align:center;color:#342838;font-family:monospace;font-weight:700;">${airCount(it.bacteria_count, hasResult)}</td>
         <td style="${TD}text-align:center;color:#342838;font-family:monospace;font-weight:700;">${airCount(it.fungus_count, hasResult)}</td>`
      : `<td style="${TD}color:#342838;">${itemResult(it, rep)}</td>`;
    return `
    <tr>
      <td style="${TD}text-align:center;color:#78687e;">${it.item_no || i + 1}</td>
      <td style="${TD}color:#342838;font-weight:600;">${esc(itemWard(it, rep))}</td>
      <td style="${TD}color:#342838;">${esc(dash(it.location_name || it.sample_description))}</td>
      ${resultCells}
      <td style="${TD}color:#78687e;">${esc(dash(it.standard_criteria || it.standard_limit || (S && S.perItem)))}</td>
      ${hasNotes ? `<td style="${TD}color:#78687e;">${esc(dash(itemNote(it)))}</td>` : ''}
      <td style="${TD}text-align:center;">${itemBadge(it, rep)}</td>
    </tr>`;
  }).join('');

  const resultHeads = isAir
    ? `<th style="${TH}text-align:center;width:104px;">Bacteria (CFU)</th>
       <th style="${TH}text-align:center;width:96px;">Fungus (CFU)</th>`
    : `<th style="${TH}text-align:left;">ผลการตรวจ</th>`;

  const itemsTable = items.length ? `
    <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="border-collapse:collapse;margin-top:8px;">
      <tr style="background:#f7f2f8;">
        <th style="${TH}text-align:center;width:36px;">ลำดับ</th>
        <th style="${TH}text-align:left;">หน่วยงาน</th>
        <th style="${TH}text-align:left;">ตำแหน่งที่เก็บ</th>
        ${resultHeads}
        <th style="${TH}text-align:left;">เกณฑ์มาตรฐาน</th>
        ${hasNotes ? `<th style="${TH}text-align:left;">หมายเหตุ</th>` : ''}
        <th style="${TH}text-align:center;width:56px;">สถานะ</th>
      </tr>
      ${itemRows}
    </table>`
    : '<p style="color:#78687e;font-size:13px;margin:8px 0 0;">ยังไม่มีรายการผลการตรวจในใบนี้</p>';

  return `<!doctype html>
<html lang="th"><body style="margin:0;padding:24px 12px;background:#faf7fb;font-family:'Segoe UI',Tahoma,sans-serif;">
  <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:680px;margin:0 auto;background:#ffffff;border:1px solid #e6d9ea;border-radius:16px;overflow:hidden;">
    <tr><td style="background:#6c5070;padding:20px 24px;">
      <div style="color:#ffffff;font-size:17px;font-weight:700;">ใบรายงานผลการตรวจวิเคราะห์สิ่งแวดล้อม</div>
      <div style="color:#e8dcea;font-size:12px;margin-top:4px;">งานจุลชีววิทยา โรงพยาบาลธรรมศาสตร์เฉลิมพระเกียรติ</div>
    </td></tr>
    <tr><td style="height:4px;background:#f9d56e;"></td></tr>

    <tr><td style="padding:24px;">
      ${waiting
        ? '<div style="background:#fffbeb;border:1px solid #fde68a;color:#92400e;border-radius:12px;padding:10px 14px;font-size:13px;margin-bottom:16px;">ใบนี้ยัง<strong>อยู่ระหว่างรอผลการตรวจ</strong> ข้อมูลด้านล่างจึงยังไม่ใช่ผลฉบับสมบูรณ์</div>'
        : '<div style="background:#f7f2f8;border:1px solid #e6d9ea;color:#6c5070;border-radius:12px;padding:10px 14px;font-size:13px;margin-bottom:16px;">ห้องปฏิบัติการออกผลการตรวจแล้ว</div>'}

      <table role="presentation" cellpadding="0" cellspacing="0" width="100%">
        ${row('เลขที่เอกสาร', dash(rep.submission_no))}
        ${row('บริการ', dash(rep.service_name))}
        ${row('หน่วยงานส่งตรวจ', dash(rep.department))}
        ${row('สถานที่ / จุดเก็บตัวอย่าง', dash(rep.ward_room))}
        ${row('วันที่เก็บตัวอย่าง', thaiDate(rep.sampling_date))}
        ${row('วันที่รายงานผล', thaiDate(rep.reported_date))}
        ${row('ผู้รายงานผล', dash(rep.reporter_name))}
      </table>

      <div style="margin-top:22px;color:#6c5070;font-size:14px;font-weight:700;">ผลการตรวจวิเคราะห์</div>
      ${S ? `<div style="color:#78687e;font-size:11px;margin-top:3px;">
        <strong>หน่วยวัด:</strong> ${esc(S.unit)} &nbsp;|&nbsp; <strong>เกณฑ์มาตรฐาน:</strong> ${esc(S.std)}
      </div>` : ''}
      ${itemsTable}

      ${rep.remarks ? `<div style="margin-top:18px;padding:12px 14px;background:#faf7fb;border:1px solid #e6d9ea;border-radius:12px;">
        <div style="color:#78687e;font-size:12px;margin-bottom:4px;">ความเห็นทางเทคนิค</div>
        <div style="color:#342838;font-size:13px;line-height:1.6;">${esc(rep.remarks)}</div>
      </div>` : ''}

      ${reportUrl ? `<div style="margin-top:24px;text-align:center;">
        <a href="${esc(reportUrl)}" style="display:inline-block;background:#6c5070;color:#ffffff;text-decoration:none;font-size:13px;font-weight:700;padding:12px 26px;border-radius:12px;">เปิดระบบส่งตรวจสิ่งแวดล้อม</a>
        <div style="color:#94a3b8;font-size:11px;margin-top:8px;">ต้องเข้าสู่ระบบด้วยบัญชีหน่วยงานจึงจะใช้งานได้</div>
      </div>` : ''}
    </td></tr>

    <tr><td style="padding:16px 24px;background:#faf7fb;border-top:1px solid #e6d9ea;color:#78687e;font-size:11px;line-height:1.7;">
      อีเมลฉบับนี้ส่งอัตโนมัติจากระบบส่งตรวจและรายงานผลสิ่งแวดล้อม · ส่งเมื่อ ${esc(thaiNow())}<br>
      ห้องปฏิบัติการจุลชีววิทยา ชั้น 3 ตึกกิติวัฒนา · โทร. 0-2926-9460
    </td></tr>
  </table>
</body></html>`;
}

/** ข้อความล้วนสำหรับโปรแกรมเมลที่ไม่แสดง HTML */
function buildText(rep, items, reportUrl) {
  const lines = [
    'ใบรายงานผลการตรวจวิเคราะห์สิ่งแวดล้อม',
    'งานจุลชีววิทยา โรงพยาบาลธรรมศาสตร์เฉลิมพระเกียรติ',
    '',
    `เลขที่เอกสาร      : ${dash(rep.submission_no)}`,
    `บริการ            : ${dash(rep.service_name)}`,
    `หน่วยงานส่งตรวจ   : ${dash(rep.department)}`,
    `สถานที่เก็บตัวอย่าง : ${dash(rep.ward_room)}`,
    `วันที่เก็บตัวอย่าง  : ${thaiDate(rep.sampling_date)}`,
    `วันที่รายงานผล     : ${thaiDate(rep.reported_date)}`,
    reportVerdict(rep) === 'waiting' ? 'อยู่ระหว่างรอผลการตรวจ' : 'ห้องปฏิบัติการออกผลการตรวจแล้ว',
    '',
    'ผลการตรวจวิเคราะห์'
  ];
  const S = stdOf(rep);
  if (S) lines.push(`หน่วยวัด: ${S.unit} | เกณฑ์มาตรฐาน: ${S.std}`);
  const isAirTxt = String(rep.service_code || '').toUpperCase() === 'AIR_01';
  items.forEach((it, i) => {
    const std = it.standard_criteria || it.standard_limit || (S && S.perItem) || '-';
    const hasResult = String(it.item_result || '').trim() !== '';
    lines.push(`  ${it.item_no || i + 1}. [${itemWard(it, rep)}] ${dash(it.location_name || it.sample_description)}`);
    if (isAirTxt) {
      lines.push(`      Bacteria (CFU): ${airCount(it.bacteria_count, hasResult)}` +
                 `  |  Fungus (CFU): ${airCount(it.fungus_count, hasResult)}  |  เกณฑ์: ${std}`);
    } else {
      lines.push(`      ผล: ${plainText(itemResult(it, rep))}  |  เกณฑ์: ${std}`);
    }
    if (itemNote(it)) lines.push(`      หมายเหตุ: ${itemNote(it)}`);
  });
  if (!items.length) lines.push('  (ยังไม่มีรายการผลการตรวจในใบนี้)');
  if (rep.remarks) lines.push('', `ความเห็นทางเทคนิค: ${rep.remarks}`);
  if (reportUrl) lines.push('', `ระบบส่งตรวจสิ่งแวดล้อม: ${reportUrl}`);
  lines.push('', `ส่งเมื่อ ${thaiNow()}`);
  return lines.join('\n');
}

// ปลายทางต้องเป็น Web App ของ Google เท่านั้น พิมพ์ผิดแล้วผลตรวจต้องไม่ถูกส่งไปที่อื่น
const SCRIPT_URL = /^https:\/\/script\.google\.com\/[\w.\/-]+\/exec$/;

const configured = () => ({
  resend: !!process.env.RESEND_API_KEY,
  sendgrid: !!process.env.SENDGRID_API_KEY,
  gmail: !!(process.env.MAIL_SCRIPT_URL && process.env.MAIL_SCRIPT_SECRET)
});
const preferred = () => String(process.env.MAIL_PROVIDER || '').trim().toLowerCase();

/** ส่งด้วยบัญชี Gmail ผ่าน Web App ของ Apps Script — ถือว่าสำเร็จเมื่อสคริปต์ตอบ ok:true เท่านั้น */
async function sendViaScript({ to, subject, html, text, from, replyTo }) {
  const url = String(process.env.MAIL_SCRIPT_URL).trim();
  if (!SCRIPT_URL.test(url)) {
    throw new Error('MAIL_SCRIPT_URL ต้องเป็นลิงก์ https://script.google.com/.../exec');
  }
  const m = String(from || '').match(/^\s*(.*?)\s*<.+>\s*$/);
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      secret: process.env.MAIL_SCRIPT_SECRET, to, subject, html, text,
      name: (m && m[1]) || 'TUH Microbiology', replyTo: replyTo || undefined
    }),
    signal: AbortSignal.timeout(30000)
  });
  const d = await r.json().catch(() => null);
  if (!d) {
    const e = new Error('สคริปต์ส่งเมลไม่ได้ตอบกลับตามรูปแบบ (' + r.status + ')');
    e.hint = 'ตรวจว่า Deploy เป็น Web app โดย Execute as = Me และ Who has access = Anyone ' +
             'ตรวจกล่อง "ส่งแล้ว" ของบัญชีผู้ส่งก่อนกดส่งซ้ำ';
    throw e;
  }
  if (d.ok !== true) {
    const e = new Error('สคริปต์ส่งเมลปฏิเสธ: ' + String(d.error || 'ไม่ทราบสาเหตุ').slice(0, 200));
    if (d.error === 'unauthorized') e.hint = 'ค่า MAIL_SCRIPT_SECRET ไม่ตรงกับ MAIL_SECRET ใน Script Properties';
    throw e;
  }
  return { provider: 'Gmail', id: null };
}

/**
 * ส่งผ่านผู้ให้บริการที่ตั้งค่าไว้ — ไม่มี dependency ใช้ fetch ล้วน
 * ------------------------------------------------------------------------------
 * X-Entity-Ref-ID: Gmail จะจับเมลที่หัวเรื่องและเนื้อหาคล้ายกันมัดรวมเป็นเธรดเดียว
 * แล้วยุบส่วนที่ซ้ำให้เหลือปุ่ม "..." ผู้รับต้องกดขยายเองถึงจะเห็นตารางผล
 * เกิดจริงเมื่อส่งใบเดิมซ้ำ หรือส่งหลายใบที่หน้าตาเหมือนกันไปหาคนเดียวกัน
 * ใส่ค่าไม่ซ้ำในหัวจดหมายนี้ Gmail จะถือเป็นคนละฉบับ ไม่ยุบเนื้อหา
 */
async function sendMail({ to, subject, html, text, from, replyTo, refId }) {
  const resend = process.env.RESEND_API_KEY;
  const sendgrid = process.env.SENDGRID_API_KEY;

  // เลือกผู้ให้บริการ
  // ------------------------------------------------------------------------------
  // เดิมเช็ค Resend ก่อนแบบตายตัว ถ้าเพิ่มคีย์ SendGrid เข้ามาโดยไม่ลบคีย์ Resend
  // ระบบจะยังส่งผ่าน Resend อยู่เงียบ ๆ แล้วงงว่าทำไมตั้งค่าแล้วไม่เปลี่ยน
  // จึงให้ MAIL_PROVIDER เป็นตัวชี้ขาด สลับผู้ให้บริการได้โดยแก้ค่าเดียว
  // ถ้ามีคีย์ทั้งสองแต่ไม่ได้ระบุ MAIL_PROVIDER จะไม่เดาให้ แต่บอกให้ระบุ
  const pref = preferred();
  const have = configured();
  const ready = Object.keys(have).filter(k => have[k]);
  if (pref && !(pref in have)) {
    throw new Error(`MAIL_PROVIDER ต้องเป็น "resend" "sendgrid" หรือ "gmail" เท่านั้น (ตอนนี้ตั้งไว้ว่า "${pref}")`);
  }
  if (!pref && ready.length > 1) {
    const e = new Error('ตั้งค่าผู้ให้บริการส่งเมลไว้มากกว่าหนึ่งเจ้า ระบบเลือกให้ไม่ได้');
    e.hint = 'เพิ่มตัวแปร MAIL_PROVIDER แล้วใส่ค่าว่า gmail, sendgrid หรือ resend';
    throw e;
  }
  // ระบุผู้ให้บริการไว้แต่ตั้งค่าไม่ครบ ห้ามส่งผลตรวจผ่านอีกรายแทน
  if (pref && !have[pref]) {
    throw new Error(`ตั้ง MAIL_PROVIDER เป็น "${pref}" แต่ยังตั้งค่าของผู้ให้บริการรายนี้ไม่ครบ`);
  }
  const use = pref || ready[0];
  const useSendgrid = use === 'sendgrid';
  const useResend   = use === 'resend';
  if (use === 'gmail') return sendViaScript({ to, subject, html, text, from, replyTo });

  if (useResend) {
    const body = { from, to: [to], subject, html, text, headers: { 'X-Entity-Ref-ID': refId } };
    if (replyTo) body.reply_to = replyTo;
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + resend, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      const msg = String((d && d.message) || '');

      // โหมดทดสอบของ Resend: ยังไม่ได้ยืนยันโดเมน จึงส่งได้เฉพาะอีเมลเจ้าของบัญชี
      // ข้อความดิบที่ Resend ส่งกลับเป็นภาษาอังกฤษล้วน เจ้าหน้าที่อ่านแล้วไม่รู้ต้องทำอะไร
      if (r.status === 403 && /testing emails|verify a domain/i.test(msg)) {
        const e = new Error('ยังส่งอีเมลหาผู้รับรายนี้ไม่ได้ — ระบบส่งเมลอยู่ในโหมดทดสอบ');
        e.hint = 'ตอนนี้ผู้ส่งเป็นที่อยู่ทดสอบของ Resend จึงส่งได้เฉพาะอีเมลเจ้าของบัญชี Resend เท่านั้น ' +
                 'ต้องยืนยันโดเมนของโรงพยาบาลที่ resend.com/domains แล้วเปลี่ยนค่า MAIL_FROM ' +
                 'เป็นอีเมลของโดเมนนั้น จึงจะส่งหาทุกหน่วยงานได้';
        throw e;
      }

      // โดเมนใน MAIL_FROM ยังไม่ได้ยืนยัน
      if (r.status === 403 && /domain is not verified|not verified/i.test(msg)) {
        const e = new Error('โดเมนของผู้ส่งยังไม่ได้ยืนยันกับ Resend');
        e.hint = 'เข้า resend.com/domains แล้วทำตามขั้นตอนเพิ่ม DNS record ให้ครบ ' +
                 'จนสถานะขึ้น Verified แล้วจึงส่งได้';
        throw e;
      }

      throw new Error('Resend ตอบกลับ ' + r.status + ': ' + JSON.stringify(d).slice(0, 300));
    }
    return { provider: 'Resend', id: d.id || null };
  }

  if (useSendgrid) {
    const m = String(from).match(/^\s*(.*?)\s*<(.+)>\s*$/);
    const body = {
      personalizations: [{ to: [{ email: to }] }],
      from: m ? { name: m[1], email: m[2] } : { email: String(from).trim() },
      subject,
      content: [{ type: 'text/plain', value: text }, { type: 'text/html', value: html }],
      headers: { 'X-Entity-Ref-ID': refId }
    };
    if (replyTo) body.reply_to = { email: replyTo };
    const r = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + sendgrid, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!(r.status === 202 || r.ok)) {
      const t = await r.text().catch(() => '');

      // อีเมลผู้ส่งใน MAIL_FROM ไม่ตรงกับ Sender ที่ยืนยันไว้ใน SendGrid
      // เป็นกรณีที่เจอบ่อยที่สุดตอนตั้งค่าครั้งแรก และข้อความดิบยาวมาก
      if (r.status === 403 && /verified Sender Identity/i.test(t)) {
        const e = new Error('อีเมลผู้ส่งไม่ตรงกับที่ยืนยันไว้กับ SendGrid');
        e.hint = 'ค่า MAIL_FROM ต้องเป็นอีเมลเดียวกับที่ยืนยันไว้ใน SendGrid ' +
                 '(Settings → Sender Authentication → Single Sender Verification) ' +
                 'ตัวสะกดต้องตรงกันทุกตัวอักษร';
        throw e;
      }

      // ข้อความจริงจาก SendGrid — ต้องแนบไปด้วยเสมอ
      // 401 ของ SendGrid มีได้หลายสาเหตุที่หน้าตาเหมือนกัน ถ้าแปลเป็นข้อความเดียว
      // จะซ่อนสาเหตุจริงจนแก้ผิดจุด (เคยเกิดแล้ว: trial หมดอายุแต่ขึ้นว่าคีย์ผิด)
      let raw = '';
      try { raw = (JSON.parse(t).errors || []).map(x => x.message).join(' · '); } catch (e) { raw = t; }
      raw = String(raw || '').slice(0, 240);

      // เครดิตหมด — มักเกิดเมื่อ Free Trial 60 วันสิ้นสุดแล้วยังไม่ได้เลือกแพ็กเกจ
      if (r.status === 401 && /credits? exceeded|maximum credits/i.test(raw)) {
        const e = new Error('บัญชี SendGrid หมดเครดิตส่งเมล');
        e.hint = 'มักเกิดเมื่อ Free Trial ของ SendGrid ครบกำหนด ' +
                 'เข้า SendGrid → Settings → Plan & Billing แล้วเลือกแพ็กเกจ Free (100 ฉบับ/วัน) ' +
                 '— ข้อความจาก SendGrid: ' + raw;
        throw e;
      }

      if (r.status === 401) {
        const e = new Error('SendGrid ปฏิเสธคีย์ที่ใช้');
        e.hint = 'ตรวจว่า SENDGRID_API_KEY ถูกต้องและยังไม่ถูกลบ ' +
                 'คีย์ต้องมีสิทธิ์ Mail Send เป็นอย่างน้อย' +
                 (raw ? ' — ข้อความจาก SendGrid: ' + raw : '');
        throw e;
      }

      throw new Error('SendGrid ตอบกลับ ' + r.status + ': ' + t.slice(0, 300));
    }
    return { provider: 'SendGrid', id: r.headers.get('x-message-id') || null };
  }

  throw new Error('ยังไม่ได้ตั้งค่าผู้ให้บริการส่งเมล');
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'ใช้ได้เฉพาะ POST' });
  }

  // ---------- ตรวจการตั้งค่าก่อน จะได้บอกได้ว่าขาดอะไร ----------
  const SB_URL = process.env.SUPABASE_URL;
  const SB_KEY = process.env.SUPABASE_ANON_KEY;
  const FROM = process.env.MAIL_FROM;
  const missing = [];
  if (!SB_URL) missing.push('SUPABASE_URL');
  if (!SB_KEY) missing.push('SUPABASE_ANON_KEY');
  // ทาง Gmail ส่งในชื่อบัญชีที่ deploy สคริปต์ MAIL_FROM ใช้เป็นแค่ชื่อที่แสดง จึงไม่บังคับ
  const have = configured();
  const pref = preferred();
  const gmail = pref === 'gmail' || (!pref && have.gmail && !have.resend && !have.sendgrid);
  if (!FROM && !gmail) missing.push('MAIL_FROM');
  if (!publicBaseUrl()) missing.push('PUBLIC_BASE_URL (ต้องขึ้นต้นด้วย https://)');
  if (gmail || process.env.MAIL_SCRIPT_URL || process.env.MAIL_SCRIPT_SECRET) {
    if (!process.env.MAIL_SCRIPT_URL && (gmail || process.env.MAIL_SCRIPT_SECRET)) missing.push('MAIL_SCRIPT_URL');
    if (!process.env.MAIL_SCRIPT_SECRET) missing.push('MAIL_SCRIPT_SECRET');
  } else if (!have.resend && !have.sendgrid) {
    missing.push('RESEND_API_KEY, SENDGRID_API_KEY หรือ MAIL_SCRIPT_URL');
  }
  if (missing.length) {
    return res.status(503).json({
      ok: false,
      error: 'ระบบส่งอีเมลยังตั้งค่าไม่ครบ',
      missing,
      hint: 'ตั้งค่าที่ Cloudflare -> Workers -> tuh-microbiology -> Settings -> Variables and Secrets'
    });
  }

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch (e) { body = {}; } }
  body = body || {};

  const reportId = String(body.reportId || '').trim();
  const submissionNo = String(body.submissionNo || '').trim();
  if (!reportId && !submissionNo) {
    return res.status(400).json({ ok: false, error: 'ต้องระบุ reportId หรือ submissionNo' });
  }

  try {
    // ---------- เฉพาะเจ้าหน้าที่ที่ล็อกอิน ----------
    const staff = await getStaff(req);
    if (!staff) {
      return res.status(401).json({ ok: false, error: 'ต้องเข้าสู่ระบบเจ้าหน้าที่ก่อนส่งอีเมล',
        hint: 'ออกจากระบบแล้วเข้าใหม่ จากนั้นกดส่งอีกครั้ง' });
    }

    // ---------- อ่านใบรายงานจากฐานข้อมูล ----------
    const isUuid = UUID.test(reportId);
    const col = isUuid ? 'id' : 'submission_no';
    const key = isUuid ? reportId : (submissionNo || reportId);

    const rep = await readRow('reports', col, key, '*,report_items(*)', staff.token);
    if (!rep) return res.status(404).json({ ok: false, error: 'ไม่พบใบรายงานนี้' });
    // ใบเก่าที่ไม่มีรหัส ให้เกณฑ์และรูปแบบตารางใช้รหัสเดียวกับตัวตัดสินผล
    rep.service_code = serviceKind(rep) || rep.service_code;

    // ---------- ผู้รับมาจากใบเท่านั้น ----------
    const to = String(rep.recipient_email || '').trim();
    if (!to) {
      return res.status(422).json({
        ok: false,
        error: 'ใบนี้ยังไม่มีอีเมลผู้รับผล',
        hint: 'กรอกอีเมลในช่อง "อีเมลรับผลตรวจ" ของใบนี้ก่อน แล้วกดส่งอีกครั้ง'
      });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      return res.status(422).json({ ok: false, error: 'รูปแบบอีเมลผู้รับในใบนี้ไม่ถูกต้อง' });
    }

    const items = (rep.report_items || []).slice()
      .sort((a, b) => (a.item_no || 0) - (b.item_no || 0));

    const verdict = reportVerdict(rep);
    if (verdict === 'cancelled') {
      return res.status(422).json({ ok: false, error: 'ส่งอีเมลไม่ได้ — ใบนี้ถูกยกเลิกหรือไม่รับตรวจ' });
    }
    const waiting = verdict === 'waiting';

    // ---------- ผลขัดกัน = ไม่ส่ง ----------
    // เมลเป็นเอกสารที่เรียกคืนไม่ได้ ให้คนแก้ใบก่อน ดีกว่าเดาว่าช่องไหนถูก
    const conflicts = waiting ? [] : findConflicts(items, rep);
    if (conflicts.length) {
      return res.status(422).json({
        ok: false,
        error: 'ยังส่งอีเมลไม่ได้ — ผลตรวจในใบนี้ขัดกันเอง',
        hint: conflicts.map(c => `แถวที่ ${c.no}: ${c.why}`).join(' · ') +
              ' — แก้ที่หน้าลงผลตรวจ บันทึก แล้วกดส่งอีกครั้ง'
      });
    }

    // ---------- ผลไม่ครบ = ไม่ส่งเป็นใบออกผล ----------
    const incomplete = openRows({ ...rep, report_items: items });
    if (verdict === 'incomplete' || (verdict === 'fail' && incomplete.length)) {
      return res.status(422).json({
        ok: false,
        error: 'ยังส่งอีเมลไม่ได้ — ผลตรวจในใบนี้ยังไม่ครบ',
        hint: (incomplete.length ? `แถวที่ผลยังไม่ครบ: ${incomplete.join(', ')}` : 'ยังไม่มีรายการตัวอย่าง หรือมีช่องผลที่ว่างอยู่') +
              ' — ลงผลให้ครบ บันทึก แล้วกดส่งอีกครั้ง'
      });
    }

    // หัวใบบอกว่าไม่ผ่านแต่ทุกแถวผ่าน เดาแทนไม่ได้ว่าฝั่งไหนถูก
    if (headerDisagrees({ ...rep, report_items: items })) {
      return res.status(422).json({
        ok: false,
        error: 'ยังส่งอีเมลไม่ได้ — ผลสรุปของใบไม่ตรงกับผลรายตัวอย่าง',
        hint: 'หัวใบบันทึกว่าไม่ผ่าน แต่ไม่มีแถวใดไม่ผ่าน — เปิดใบที่หน้าลงผลตรวจ ตรวจผลแล้วบันทึกใหม่'
      });
    }

    const base = publicBaseUrl();
    // ปลายทางของปุ่มตามที่ผู้ดูแลระบบกำหนด: หน้าส่งตรวจของบริการนั้น
    //
    // ⚠️ ใช้โดเมนหลัก (tuh-microbiology.vercel.app) ไม่ใช่ URL ของ deployment ใดเฉพาะ
    //    URL แบบ tuh-microbiology-<hash>-...vercel.app ผูกกับ deployment ตัวนั้นตลอดไป
    //    deploy ครั้งถัดไปจะไม่อัปเดตตาม อีเมลเป็นเอกสารถาวร ลิงก์ที่ฝังไปจึงต้องเป็น
    //    โดเมนที่ชี้ไปยังเวอร์ชันล่าสุดเสมอ
    const svc = encodeURIComponent(String(rep.service_code || '').toUpperCase());
    const reportUrl = base ? `${base}/workflow?tab=submission&service=${svc}` : '';

    // หัวเรื่องใช้ "หน่วยงานที่เข้าไปเก็บสิ่งส่งตรวจ" ไม่ใช่หน่วยงานผู้ส่งตรวจ
    // AIR-01 และ WTS-03 งานอาชีวอนามัย/IC เป็นผู้ส่งทุกใบ ถ้าใช้ department
    // หัวเรื่องของทุกใบจะเหมือนกันหมด แยกไม่ออกว่าเป็นผลของหอผู้ป่วยไหน
    const subjWard = String(rep.ward_room || rep.department || '').trim();

    // ต่อท้ายด้วยเวลาที่ส่ง (ถึงระดับวินาที) ให้หัวเรื่องไม่ซ้ำกันเลยสักฉบับ
    // Gmail จับเมลหัวเรื่องเดียวกันมัดเป็นเธรดแล้วยุบเนื้อหาที่ซ้ำเหลือปุ่ม "..."
    // หัวจดหมาย X-Entity-Ref-ID อย่างเดียวยังเอาไม่อยู่ในทางปฏิบัติ
    // ผลพลอยได้: ผู้รับแยกออกทันทีว่าฉบับไหนส่งทีหลัง เวลาส่งใบเดิมซ้ำ
    const subject = `[${rep.submission_no}] ` +
      `${waiting ? 'แจ้งรับตัวอย่าง — อยู่ระหว่างรอผล' : 'ผลการตรวจวิเคราะห์สิ่งแวดล้อม'}` +
      `${subjWard ? ' · ' + subjWard : ''} · ${thaiStamp()}`;

    // ค่าไม่ซ้ำต่อการส่งหนึ่งครั้ง ใช้กับ X-Entity-Ref-ID
    const refId = `${rep.submission_no || rep.id}-${Date.now().toString(36)}`;

    // ใบที่ยังไม่ออกผล ห้ามแสดงค่าหรือป้ายที่คีย์ค้างไว้
    const shown = waiting
      ? items.map(it => ({ ...it, bacteria_count: null, fungus_count: null, item_result: '' })) : items;
    // หมายเหตุอาจมีผลเบื้องต้น จึงไม่ใส่ในอีเมลแจ้งรับตัวอย่าง
    const head = waiting ? { ...rep, remarks: null } : rep;

    const sent = await sendMail({
      to,
      refId,
      subject,
      html: buildHtml(head, shown, reportUrl),
      text: buildText(head, shown, reportUrl),
      from: FROM,
      replyTo: process.env.MAIL_REPLY_TO || null
    });

    return res.status(200).json({
      ok: true,
      // ไม่คืนอีเมลเต็ม หน้าเว็บรู้อยู่แล้วว่าส่งถึงใคร
      to: to.replace(/^(.).*(@.*)$/, '$1***$2'),
      submission_no: rep.submission_no,
      items: items.length,
      waiting,
      provider: sent.provider,
      messageId: sent.id
    });

  } catch (err) {
    return res.status(502).json({
      ok: false,
      error: String((err && err.message) || err),
      hint: (err && err.hint) || undefined
    });
  }
};
