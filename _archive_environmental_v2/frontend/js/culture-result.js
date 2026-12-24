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
  // ต้องเป็นตัวเลขที่ถูกรูปแบบ "1..2" หรือ "12,00" ถือว่าอ่านไม่ออก
  // ตัวเลขล้วนหรือมีหน่วย เช่น 0 · 25 CFU/mL · < 10^2 CFU/g
  // หลังตัวเลขมีได้แค่หน่วยกับระยะเวลาบ่ม ถ้ามีข้อความต่อ เช่น "<= 1 CFU/mL; E. coli" ต้องนับเป็นพบเชื้อ
  const UNIT = '(cfu(\\s*\\/\\s*(\\d+\\s*)?(ml|l|g|m3|m³|m\\^3|cm2|cm²|cu\\.?\\s?m\\.?|ลบ\\.?\\s?ม\\.?|plate|swab|จาน))?)';
  const COUNT = new RegExp('^(<=|>=|[<>≤≥]?)\\s*(\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)' +
    '(\\s*[x×]\\s*10)?(\\s*\\^\\s*\\d+)?\\s*(' + UNIT + DURATION + '\\s*\\.?)?$', 'i');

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
    if (m[1] === '<') return 'none';
    // "ไม่เกิน" นับเป็นไม่พบเชื้อเฉพาะ ≤ 1 ตามที่ห้องแล็บยืนยัน ค่าอย่าง ≤ 50 ยังเป็นจำนวน
    if (m[1] === '≤' || m[1] === '<=') return countValue(t) <= 1 ? 'none' : 'count';
    // "> 0" แปลว่าพบเชื้อ ไม่ใช่ศูนย์
    return !m[1] && Number(m[2].replace(/,/g, '')) === 0 ? 'none' : 'count';
  }

  /**
   * เกณฑ์ที่พิมพ์ในใบรายงานและอีเมลของทุกบริการนอกจาก AIR-01 คือ "ไม่พบเชื้อ"
   * ลงผลเป็นจำนวนแล้วเลือกผ่านจึงขัดกัน ถ้าห้องแล็บเปลี่ยนเป็นเกณฑ์เชิงปริมาณ ต้องแก้ที่นี่และข้อความเกณฑ์พร้อมกัน
   */
  const NAME_ONLY = ['DRG_07', 'WTS_03', 'WTO_04', 'WTM_05'];
  // ข้อความที่เป็นปริมาณแม้ COUNT อ่านไม่ได้ เช่น 1e3 · TNTC ส่วน "1. ชื่อเชื้อ" ไม่นับ
  const AMOUNT = /cfu|tntc|too numerous|นับไม่ได้|^\s*(<=|>=|[<>≤≥])?\s*\d[\d.,]*(\s*[x×]\s*10)?(\s*\^\s*\d+|e\+?\d+)?\s*$/i;

  /**
   * คืนข้อความอธิบายเมื่อผลขัดกัน หรือ '' เมื่อไม่ขัดกัน
   * AIR-01 รายงานเป็นจำนวนโคโลนี ตรวจแค่ว่าอ่านเป็นจำนวนได้ ส่วนการเกินเกณฑ์ใช้ overLimit
   */
  function cultureConflict(item, serviceCode, failed) {
    const code = String(serviceCode || '').toUpperCase();
    const values = [item.bacteria_count, item.fungus_count];
    const findings = values.map(cultureFinding);

    if (code === 'AIR_01') {
      // แถวไม่ผ่านพิมพ์ชื่อเชื้อได้ แต่ถ้าเป็นตัวเลข หน่วยต้องถูกเหมือนกัน
      const bad = values.find((v, i) => findings[i] !== 'blank' && !readableAir(v) && (!failed || /^\s*[<>≤≥]?\s*\d/.test(v)));
      return bad === undefined ? '' : `ค่า "${String(bad).trim()}" อ่านเป็นจำนวน CFU/m³ ไม่ได้`;
    }

    if (findings.every(f => f === 'blank')) return 'ยังไม่ได้ลงผลเพาะเชื้อ';
    // งานเหล่านี้รายงานเป็นชื่อเชื้อหรือ No growth ไม่รายงานปริมาณ
    const amount = NAME_ONLY.includes(code)
      ? values.find((v, i) => findings[i] === 'count' || (findings[i] === 'found' && AMOUNT.test(v))) : undefined;
    if (amount !== undefined) return `ลงเป็นปริมาณ "${String(amount).trim()}" ให้ลงชื่อเชื้อหรือ No growth`;
    const at = findings.findIndex(f => f === 'found' || (f === 'count' && !failed));
    if (at !== -1 && !failed) return `ลงผลว่า "${String(values[at]).trim()}" แต่เลือก "ผ่าน"`;
    if (failed && at === -1 && !findings.includes('count')) return 'ลงผลว่าไม่พบเชื้อ แต่เลือก "ตกเกณฑ์"';
    return '';
  }

  /**
   * จำนวนโคโลนีเป็นตัวเลข ใช้เทียบเกณฑ์ เช่น "1,200" -> 1200 · "2 x 10^3" -> 2000
   * TNTC (มากจนนับไม่ได้) -> Infinity · ว่างหรืออ่านไม่ออก -> NaN
   * ไม่รวมเครื่องหมาย < > จะเทียบเกณฑ์ให้ใช้ reachesLimit
   */
  function countValue(value) {
    const t = String(value == null ? '' : value).trim();
    if (/^(tntc|too numerous|นับไม่ได้)/i.test(t)) return Infinity;
    const m = t.match(COUNT);
    if (!m) return NaN;
    const base = Number(m[2].replace(/,/g, ''));
    const power = m[4] ? Number(m[4].replace(/\D/g, '')) : (m[3] ? 1 : null);
    return power === null ? base : (m[3] ? base * Math.pow(10, power) : Math.pow(base, power));
  }

  /** ค่า AIR-01 ที่เทียบเกณฑ์ได้: ไม่มีหน่วย หรือหน่วย CFU, CFU/m³ เท่านั้น เช่น "450 CFU/L" ห้ามเทียบกับ 500 */
  function readableAir(value) {
    const t = String(value).trim();
    if (NONE.test(t)) return true;
    const unit = (t.match(/cfu.*$/i) || [''])[0].replace(/\s/g, '');
    return !Number.isNaN(countValue(t)) && /^(cfu(\/(m3|m³|m\^3|cu\.?m\.?|ลบ\.?ม\.?))?)?$/i.test(unit);
  }

  /**
   * ค่าจริงมีโอกาสถึงเกณฑ์หรือไม่ (เกณฑ์คือ "น้อยกว่า max")
   * "< 500" ไม่ถึง 500 แน่นอน · "< 501" กับ "> 499" ยังบอกไม่ได้ จึงถือว่าอาจถึง
   */
  function reachesLimit(value, max) {
    const n = countValue(value);
    if (Number.isNaN(n)) return cultureFinding(value) !== 'none';
    const sign = (String(value).trim().match(/^(<=|>=|[<>≤≥])/) || [''])[0];
    if (['>', '≥', '>='].includes(sign)) return true;
    return sign === '<' ? n > max : n >= max;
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
   * แถวที่เลือก "ผ่าน" ทั้งที่ค่าถึงหรืออาจถึงเกณฑ์
   * ใช้ถามยืนยันเท่านั้น ไม่เปลี่ยนคำตัดสิน เพราะเป็นดุลพินิจของนักเทคนิคการแพทย์
   */
  function overLimit(items, serviceCode) {
    const limits = LIMITS[String(serviceCode || '').toUpperCase()] || {};
    const hits = [];
    items.filter(it => it.item_result === 'pass').forEach(it => Object.keys(limits).forEach(k => {
      if (reachesLimit(it[k], limits[k].max)) {
        hits.push(`แถวที่ ${it.item_no}: ${limits[k].label} = ${it[k]} ${limits[k].unit} (เกณฑ์ < ${limits[k].max})`);
      }
    }));
    return hits;
  }

  /**
   * ผ่าน/ตกเกณฑ์ของหนึ่งแถว ตัดสินจากผลที่ลง (หน้าลงผลไม่มีช่องให้เลือกเอง)
   * ช่องที่ต้องมียังว่างคืน '' · AIR-01 เทียบ LIMITS · บริการอื่นพบเชื้อหรือมีจำนวนคือตกเกณฑ์
   * ค่าที่อ่านไม่ได้หรือผิดหน่วย ให้ cultureConflict กันตอนบันทึก
   */
  function autoVerdict(item, serviceCode) {
    if (lacksValue(item, serviceCode)) return '';
    const limits = LIMITS[String(serviceCode || '').toUpperCase()];
    const failed = ['bacteria_count', 'fungus_count'].some(k => {
      const finding = cultureFinding(item[k]);
      if (finding === 'blank' || finding === 'none') return false;
      return limits ? reachesLimit(item[k], limits[k].max) : true;
    });
    return failed ? 'fail' : 'pass';
  }

  /** ผลของหนึ่งแถว: 'pass' · 'fail' · 'pending' — ค่าว่างหรือค่าที่ไม่รู้จักไม่นับว่าผ่าน */
  function itemVerdict(item) {
    const v = String((item && item.item_result) || '').trim().toLowerCase();
    if (['pass', 'normal', 'no_growth', 'nogrowth', 'ผ่าน', 'ไม่พบเชื้อ'].includes(v)) return 'pass';
    if (['fail', 'growth', 'contaminated', 'positive', 'ไม่ผ่าน', 'พบเชื้อ'].includes(v)) return 'fail';
    return 'pending';
  }

  // เฉพาะสถานะเหล่านี้คือใบที่ออกผลแล้ว สถานะอื่นห้ามสรุปว่าผ่านหรือไม่ผ่าน
  const RELEASED = ['completed', 'tested', 'approved', 'reported', 'ตรวจแล้ว'];
  const VOID = ['cancelled', 'rejected'];

  const KNOWN = ['AIR_01', 'STR_02', 'WTS_03', 'WTO_04', 'WTM_05', 'FOD_06', 'DRG_07', 'DRG_08'];

  /**
   * รหัสบริการที่ใช้ทั้งเลือกแบบฟอร์มและตรวจผล ห้ามให้สองอย่างนี้ใช้คนละตัว
   * มีรหัสให้เชื่อรหัสเสมอ หน่วยงานไหนก็ส่งตรวจบริการไหนก็ได้ จึงใช้ชื่อหน่วยงานตัดสินไม่ได้
   * เดาจากชื่อเฉพาะใบเก่าที่ไม่มีรหัส · เดาไม่ได้คืน ''
   */
  function serviceKind(rep) {
    const code = String(rep.service_code || '').toUpperCase();
    if (KNOWN.includes(code)) return code;
    const n = String(rep.service_name || ''), d = String(rep.department || '');
    // ชื่อบริการมาก่อนชื่อหน่วยงาน
    const rules = [
      ['FOD_06', ['Food', 'อาหาร', 'โภชนาการ'], ['โภชนาการ']],
      ['DRG_07', ['ปนเปื้อน'], []],
      ['DRG_08', ['Drug', 'ยา', 'Compounding'], ['ผลิตยา', 'เภสัช']],
      ['WTS_03', ['Water', 'Surface', 'น้ำ', 'พื้นผิว'], ['ควบคุมโรคติดเชื้อ', 'IC']],
      ['AIR_01', ['Air Sampling', 'อากาศ'], ['อาชีวอนามัย']],
      ['STR_02', ['Sterility'], ['ธนาคารเลือด']]
    ];
    const hit = rules.find(r => r[1].some(w => n.includes(w))) || rules.find(r => r[2].some(w => d.includes(w)));
    return hit ? hit[0] : '';
  }
  // บริการที่ต้องมีผลครบทั้งสองช่องจึงจะสรุปได้
  const TWO_FIELDS = ['AIR_01', 'FOD_06'];

  /**
   * ผลของหนึ่งแถวหลังตรวจข้อมูลจริง: เพิ่ม 'check' เมื่อเลือกผ่านแต่ผลขาดช่องหรือขัดกัน
   * ป้ายรายแถวกับผลสรุปทั้งใบต้องใช้ตัวนี้ทั้งคู่ ไม่งั้นใบไม่ครบแต่แถวยังขึ้นว่าผ่าน
   */
  function rowVerdict(item, serviceCode) {
    const v = itemVerdict(item);
    if (v !== 'pass') return v;
    return lacksValue(item, serviceCode) || cultureConflict(item, serviceCode, false) ? 'check' : 'pass';
  }

  /** ช่องผลที่บริการนี้ต้องมียังว่างอยู่หรือไม่ */
  function lacksValue(item, serviceCode) {
    const required = TWO_FIELDS.includes(String(serviceCode || '').toUpperCase())
      ? [item.bacteria_count, item.fungus_count] : [item.bacteria_count];
    return required.some(x => cultureFinding(x) === 'blank');
  }

  /**
   * ผลสรุปของทั้งใบ: 'cancelled' ยกเลิกหรือไม่รับตรวจ · 'waiting' ยังไม่ออกผล · 'fail' · 'incomplete' ออกผลแล้วแต่ข้อมูลไม่ครบ · 'pass'
   * สถานะ completed แปลว่า "ตรวจเสร็จ" ไม่ได้แปลว่า "ผ่าน" จึงต้องดูผลรายตัวอย่างด้วยเสมอ
   */
  function reportVerdict(rep) {
    const overall = String(rep.overall_result || '').trim().toLowerCase();
    const status = String(rep.status || '').trim().toLowerCase();
    if (VOID.includes(status)) return 'cancelled';
    if (!RELEASED.includes(status) || overall === 'pending') return 'waiting';
    const items = Array.isArray(rep.report_items) ? rep.report_items : (rep.items || []);
    if (itemVerdict({ item_result: overall }) === 'fail' || items.some(i => itemVerdict(i) === 'fail')) return 'fail';
    // ผลรวมที่ไม่รู้จัก ห้ามเดาว่าผ่าน
    if (overall && itemVerdict({ item_result: overall }) !== 'pass') return 'incomplete';
    return items.length > 0 && !openRows(rep).length ? 'pass' : 'incomplete';
  }

  /** ลำดับแถวที่ยังสรุปผลไม่ได้หรือผลไม่ครบช่อง ใบที่มีแถวแบบนี้ห้ามแจ้งผลออกไป แม้มีแถวอื่นไม่ผ่านแล้ว */
  function openRows(rep) {
    const items = Array.isArray(rep.report_items) ? rep.report_items : (rep.items || []);
    const kind = serviceKind(rep);
    return items.map((it, i) => [it.item_no || i + 1, it])
      .filter(([, it]) => ['pending', 'check'].includes(rowVerdict(it, kind)) || lacksValue(it, kind)
        || cultureConflict(it, kind, itemVerdict(it) === 'fail')).map(([no]) => no);
  }

  /** หัวใบบันทึกว่าไม่ผ่านแต่ไม่มีแถวใดไม่ผ่าน เดาแทนไม่ได้ว่าฝั่งไหนถูก จึงห้ามแจ้งผล */
  function headerDisagrees(rep) {
    const items = Array.isArray(rep.report_items) ? rep.report_items : (rep.items || []);
    return reportVerdict(rep) === 'fail' && !items.some(it => itemVerdict(it) === 'fail');
  }

  /** หัวใบถูกแก้หลังจากเปิด: สถานะเปลี่ยน หรือหมายเหตุไม่ตรงทั้งกับตอนเปิดและที่กำลังบันทึก */
  function headChanged(now, opened, saving) {
    const t = (v) => String(v == null ? '' : v).trim();
    return now.status !== opened.status
      || (t(now.remarks) !== t(opened.remarks) && t(now.remarks) !== t(saving.remarks));
  }

  /** ใบที่ยกเลิกหรือไม่รับตรวจ ลงผลไม่ได้ */
  const canRelease = (status) => !VOID.includes(String(status || '').trim().toLowerCase());

  /**
   * แถวที่คนอื่นแก้ผลไปแล้วหลังจากเปิดใบ คืนเลขแถว
   * ค่าในฐานข้อมูลที่ตรงกับค่าที่กำลังจะบันทึกไม่นับ เพื่อให้กดบันทึกซ้ำหลังเน็ตหลุดกลางทางได้
   */
  function changedRows(dbRows, opened, saving) {
    const norm = (v) => { const t = String(v == null ? '' : v).trim(); return t === '-' || t === 'pending' ? '' : t; };
    const byId = (list, id) => (list || []).find(x => String(x.id) === String(id));
    return dbRows.filter(row => {
      const was = byId(opened, row.id), next = byId(saving, row.id);
      // หน้าลงผลหลักเรียกหมายเหตุว่า notes แต่คอลัมน์จริงชื่อ remarks
      const get = (o, k) => norm(k === 'remarks' && o.remarks === undefined ? o.notes : o[k]);
      return was && next && ['bacteria_count', 'fungus_count', 'item_result', 'location_name', 'sample_description', 'remarks']
        .some(k => get(row, k) !== get(was, k) && get(row, k) !== get(next, k));
    }).map(row => row.item_no);
  }

  /** ข้อความผลเพาะเชื้อตามที่ลงไว้จริง ช่องว่างคือ '-' ห้ามเติมว่าไม่พบเชื้อแทน */
  function cultureText(value) {
    const f = cultureFinding(value);
    const t = String(value == null ? '' : value).trim();
    if (f === 'blank') return '-';
    return f === 'none' && /^(0+$|≤|<=)/.test(t) ? 'No growth' : t;
  }

  /**
   * ส่วนลงนามของใบรายงาน — ไม่มีข้อมูลให้เว้นว่าง ห้ามใส่ชื่อหรือวันที่แทน
   * ลายเซ็นแสดงเมื่อออกผลแล้ว และชื่อในใบตรงกับเจ้าของลายเซ็นเท่านั้น
   */
  function reportSignoff(rep) {
    const released = !['waiting', 'cancelled', 'incomplete'].includes(reportVerdict(rep));
    const clean = (v) => {
      const t = String(v == null ? '' : v).trim();
      return !released || t === '-' || t === 'รอห้องปฏิบัติการลงผล' ? '' : t;
    };
    const signed = (name, owner) => name.replace(/\(Admin\)$/i, '').replace(/\s/g, '') === owner;
    const reporter = clean(rep.reporter_name), approver = clean(rep.approver_name);
    return { reportedDate: clean(rep.reported_date), reporter, approver,
      reporterSignature: signed(reporter, 'ทนพ.มานพนันตาบุตร'),
      approverSignature: signed(approver, 'ทนพญ.ปราญชลีหรั่งอ่อน') };
  }

  const api = { reportSignoff, cultureFinding, cultureConflict, countValue, cultureOptions, missingResult, autoVerdict,
    reachesLimit, overLimit, itemVerdict, rowVerdict, reportVerdict, serviceKind, openRows, changedRows, headChanged, headerDisagrees, canRelease, cultureText };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof window !== 'undefined' ? window : globalThis);
