/**
 * ==============================================================================
 * ตรวจว่า "ผลเพาะเชื้อที่พิมพ์" กับ "ผ่าน/ตกเกณฑ์" ขัดกันหรือไม่
 * ==============================================================================
 * ใบรายงานบนเว็บแสดงผลจากข้อความที่พิมพ์ (bacteria_count)
 * แต่อีเมลตัดสินจากช่องผ่าน/ตกเกณฑ์ (item_result) ซึ่งตั้งต้นเป็น "ผ่าน"
 * ถ้าพิมพ์ชื่อเชื้อแล้วลืมเปลี่ยนช่องหลัง อีเมลจะแจ้งว่า No growth ทั้งที่พบเชื้อ
 *
 * ใช้ไฟล์เดียวกันทั้งหน้าลงผล (workflow, LIFF admin) และ api/notify/email.js
 * เพื่อไม่ให้แต่ละที่ตีความคนละแบบ
 */
(function (root) {
  const DURATION = '(\\s*\\(?\\s*(after|at|in|within|for)?\\s*\\d+\\s*(days?|d|hrs?|hours?|h|วัน|ชม\\.?|ชั่วโมง)\\s*\\)?)?';
  const NONE = new RegExp('^(no[\\s_-]*growth|not detected|negative|sterile|' +
    'ไม่พบ(เชื้อ)?(จุลชีพ|จุลินทรีย์|แบคทีเรีย)?(ก่อโรค)?|ปลอดเชื้อ)' + DURATION + '\\s*\\.?$', 'i');
  // ตัวเลขล้วนหรือมีหน่วย เช่น 0 · 25 CFU/mL · < 10^2 CFU/g
  const COUNT = /^([<>≤≥]?)\s*(\d[\d.,]*)(\s*[x×]\s*10)?(\s*\^\s*\d+)?\s*(cfu\b.*)?$/i;

  /**
   * 'blank' ยังไม่ลงผล · 'none' ไม่พบเชื้อ · 'count' เป็นจำนวน · 'found' พบเชื้อ
   * ข้อความที่ไม่รู้จักถือเป็น 'found' เสมอ พลาดไปทางให้คนตรวจซ้ำ ดีกว่าแจ้งว่าไม่พบเชื้อ
   */
  function cultureFinding(value) {
    const t = String(value == null ? '' : value).trim();
    if (!t || t === '-') return 'blank';
    if (NONE.test(t)) return 'none';
    const m = t.match(COUNT);
    if (!m) return 'found';
    return (m[1] === '<' || m[1] === '≤' || Number(m[2].replace(/,/g, '')) === 0) ? 'none' : 'count';
  }

  /**
   * คืนข้อความอธิบายเมื่อผลขัดกัน หรือ '' เมื่อไม่ขัดกัน
   * AIR-01 ไม่ตรวจที่นี่ เพราะรายงานเป็นจำนวนโคโลนีและมีเกณฑ์ตัวเลขของตัวเอง
   */
  function cultureConflict(item, serviceCode, failed) {
    if (String(serviceCode || '').toUpperCase() === 'AIR_01') return '';
    const values = [item.bacteria_count, item.fungus_count];
    const findings = values.map(cultureFinding);

    if (findings.every(f => f === 'blank')) return 'ยังไม่ได้ลงผลเพาะเชื้อ';
    const at = findings.indexOf('found');
    if (at !== -1 && !failed) return `ลงผลว่า "${String(values[at]).trim()}" แต่เลือก "ผ่าน"`;
    if (failed && at === -1 && !findings.includes('count')) return 'ลงผลว่าไม่พบเชื้อ แต่เลือก "ตกเกณฑ์"';
    return '';
  }

  /**
   * จำนวนโคโลนีเป็นตัวเลข ใช้เทียบเกณฑ์ เช่น "1,200" -> 1200 · "2 x 10^3" -> 2000
   * TNTC (มากจนนับไม่ได้) -> Infinity · ว่างหรืออ่านไม่ออก -> NaN
   */
  function countValue(value) {
    const t = String(value == null ? '' : value).trim();
    if (/^(tntc|too numerous|นับไม่ได้)/i.test(t)) return Infinity;
    const m = t.match(COUNT);
    if (!m) return NaN;
    const base = Number(m[2].replace(/,/g, ''));
    const power = m[4] ? Number(m[4].replace(/\D/g, '')) : (m[3] ? 1 : null);
    const n = power === null ? base : (m[3] ? base * Math.pow(10, power) : Math.pow(base, power));
    // "< 500" ยังไม่ถึง 500
    return m[1] === '<' ? n - Math.min(1, n) / 2 : n;
  }

  /**
   * ตัวเลือกของช่อง Growth / No growth
   * ค่าที่ยังว่างเริ่มที่ "ยังไม่ลงผล" ห้ามเดาว่าไม่พบเชื้อ
   * ค่าเดิมที่ไม่ตรงตัวเลือก (เช่น < 10^2 CFU/g) เก็บไว้เป็นตัวเลือกของตัวเอง เปิดใบซ้ำแล้วค่าไม่หาย
   */
  function cultureOptions(type, value) {
    const v = String(value == null ? '' : value).trim();
    const known = type === 'negative' ? ['ไม่พบเชื้อ', 'พบเชื้อ'] : ['No growth', 'Growth'];
    const current = v === '-' ? '' : (known.find(k => k.toLowerCase() === v.toLowerCase()) || v);
    const list = [['', '— ยังไม่ลงผล —'], [known[0], '✅ ' + known[0]], [known[1], '⚠️ ' + known[1]]];
    if (current && !known.includes(current)) list.push([current, current + ' (ค่าเดิม)']);
    return list.map(([val, label]) => ({ value: val, label, selected: val === current }));
  }

  /** ช่องที่ยังไม่ได้กรอกของหนึ่งแถว คืนข้อความ หรือ '' เมื่อครบ */
  function missingResult(item, fields) {
    const blank = fields.filter(f => cultureFinding(item[f.key]) === 'blank').map(f => f.label);
    if (blank.length) return 'ยังไม่ลงผลช่อง ' + blank.join(', ');
    return item.item_result === 'pass' || item.item_result === 'fail' ? '' : 'ยังไม่ได้เลือกผ่าน/ตกเกณฑ์';
  }

  /** เกณฑ์เชิงตัวเลขของบริการที่รายงานเป็นปริมาณ (ตรงกับ SERVICES_CONFIG.standard ใน db.js) */
  const LIMITS = {
    AIR_01: {
      bacteria_count: { max: 500, label: 'Bacteria', unit: 'CFU/m³' },
      fungus_count: { max: 100, label: 'Fungus', unit: 'CFU/m³' }
    }
  };

  /**
   * แถวที่เลือก "ผ่าน" ทั้งที่ค่าถึงเกณฑ์หรืออ่านเป็นตัวเลขไม่ออก
   * ใช้ถามยืนยันเท่านั้น ไม่เปลี่ยนคำตัดสิน เพราะเป็นดุลพินิจของนักเทคนิคการแพทย์
   */
  function overLimit(items, serviceCode) {
    const limits = LIMITS[String(serviceCode || '').toUpperCase()] || {};
    const hits = [];
    items.filter(it => it.item_result === 'pass').forEach(it => Object.keys(limits).forEach(k => {
      const n = countValue(it[k]);
      if (Number.isNaN(n) || n >= limits[k].max) {
        hits.push(`แถวที่ ${it.item_no}: ${limits[k].label} = ${it[k]} ${limits[k].unit} (เกณฑ์ < ${limits[k].max})`);
      }
    }));
    return hits;
  }

  /** ผลของหนึ่งแถว: 'pass' · 'fail' · 'pending' — ค่าว่างหรือค่าที่ไม่รู้จักไม่นับว่าผ่าน */
  function itemVerdict(item) {
    const v = String((item && item.item_result) || '').trim().toLowerCase();
    if (['pass', 'normal', 'no_growth', 'ผ่าน', 'ไม่พบเชื้อ'].includes(v)) return 'pass';
    if (['fail', 'growth', 'contaminated', 'ไม่ผ่าน', 'พบเชื้อ'].includes(v)) return 'fail';
    return 'pending';
  }

  const OPEN = ['draft', 'pending', 'waiting_for_testing', 'in_progress', 'received', 'submitted'];
  // บริการที่ต้องมีผลครบทั้งสองช่องจึงจะสรุปได้
  const TWO_FIELDS = ['AIR_01', 'FOD_06'];

  /**
   * ผลสรุปของทั้งใบ: 'waiting' ยังไม่ออกผล · 'fail' · 'incomplete' ออกผลแล้วแต่ข้อมูลไม่ครบ · 'pass'
   * สถานะ completed แปลว่า "ตรวจเสร็จ" ไม่ได้แปลว่า "ผ่าน" จึงต้องดูผลรายตัวอย่างด้วยเสมอ
   */
  function reportVerdict(rep) {
    const overall = String(rep.overall_result || '').trim().toLowerCase();
    if (OPEN.includes(String(rep.status || '').toLowerCase()) || overall === 'pending') return 'waiting';
    const items = Array.isArray(rep.report_items) ? rep.report_items : (rep.items || []);
    if (itemVerdict({ item_result: overall }) === 'fail' || items.some(i => itemVerdict(i) === 'fail')) return 'fail';
    const two = TWO_FIELDS.includes(String(rep.service_code || '').toUpperCase());
    const complete = items.length > 0 && items.every(i => itemVerdict(i) === 'pass'
      && !cultureConflict(i, rep.service_code, false)
      && (!two || (cultureFinding(i.bacteria_count) !== 'blank' && cultureFinding(i.fungus_count) !== 'blank')));
    return complete ? 'pass' : 'incomplete';
  }

  /** ข้อความผลเพาะเชื้อตามที่ลงไว้จริง ช่องว่างคือ '-' ห้ามเติมว่าไม่พบเชื้อแทน */
  function cultureText(value) {
    const f = cultureFinding(value);
    return f === 'blank' ? '-' : (/^0+$/.test(String(value).trim()) ? 'No growth' : String(value).trim());
  }

  const api = { cultureFinding, cultureConflict, countValue, cultureOptions, missingResult,
    overLimit, itemVerdict, reportVerdict, cultureText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
