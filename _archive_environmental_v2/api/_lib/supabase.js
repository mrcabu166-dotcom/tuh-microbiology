/**
 * ตรวจตัวตนเจ้าหน้าที่ และอ่านข้อมูลจาก Supabase ฝั่งเซิร์ฟเวอร์
 * โฟลเดอร์ขึ้นต้นด้วย _ จึงไม่ถูกเปิดเป็น API
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const url = () => String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const anonKey = () => process.env.SUPABASE_ANON_KEY || '';

/**
 * คืน { token, email } เมื่อผู้เรียกล็อกอินด้วยบัญชีเจ้าหน้าที่จริง ไม่งั้นคืน null
 * ถาม Supabase ทุกครั้ง ไม่ถอด token เอง จึงรู้ทันทีเมื่อ token หมดอายุหรือถูกถอน
 *
 * ต้องเช็คโดเมนอีเมลด้วย: Supabase เปิดให้คนนอกสมัครบัญชีเองได้
 * การมี token อย่างเดียวจึงไม่ได้แปลว่าเป็นเจ้าหน้าที่
 */
async function getStaff(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(String((req.headers && req.headers.authorization) || ''));
  if (!m || m[1] === anonKey()) return null;

  const r = await fetch(url() + '/auth/v1/user', {
    headers: { apikey: anonKey(), Authorization: 'Bearer ' + m[1] },
    signal: AbortSignal.timeout(8000)
  });
  if (r.status >= 500) throw new Error('ตรวจสอบสิทธิ์กับ Supabase ไม่สำเร็จ ' + r.status);
  if (!r.ok) return null;
  const u = await r.json().catch(() => null);
  const confirmed = u && (u.email_confirmed_at || u.confirmed_at);
  return confirmed && /^[^@\s]+@tuh\.lab$/i.test(String(u.email || '')) ? { token: m[1], email: u.email } : null;
}

/** อ่านหนึ่งแถว ใช้ token ของเจ้าหน้าที่ถ้ามี เพื่อให้สิทธิ์ในฐานข้อมูล (RLS) คุมตามจริง */
async function readRow(table, column, value, select, token) {
  const r = await fetch(
    `${url()}/rest/v1/${table}?${column}=eq.${encodeURIComponent(value)}&select=${encodeURIComponent(select)}&limit=1`,
    { headers: { apikey: anonKey(), Authorization: 'Bearer ' + (token || anonKey()) }, signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error('อ่านฐานข้อมูลไม่สำเร็จ ' + r.status);
  const rows = await r.json();
  return (Array.isArray(rows) && rows[0]) || null;
}

/** โดเมนหลักของระบบ ใช้ใส่ลิงก์ในอีเมล/แชท — ห้ามเดาจาก Host ของคำขอ เพราะผู้เรียกปลอมได้ */
function publicBaseUrl() {
  try {
    const u = new URL(String(process.env.PUBLIC_BASE_URL || ''));
    return u.protocol === 'https:' ? u.origin : '';
  } catch (e) { return ''; }
}

module.exports = { UUID, getStaff, readRow, publicBaseUrl };
