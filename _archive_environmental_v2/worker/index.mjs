/**
 * ==============================================================================
 * CLOUDFLARE WORKER — ตัวเชื่อมให้ฟังก์ชันใน api/ ทำงานบน Cloudflare
 * ==============================================================================
 *
 * ฟังก์ชันใน api/ เขียนตามรูปแบบ Vercel คือ (req, res) => ...
 * แต่ Cloudflare ส่ง Request มาตรฐานเว็บมา และต้องได้ Response กลับไป
 * ไฟล์นี้แปลงระหว่างสองแบบ จึงไม่ต้องแยกโค้ดเป็นสองชุด
 *
 * ค่าลับอ่านผ่าน process.env ได้เหมือนเดิม (nodejs_compat ใส่ให้อัตโนมัติ)
 */

// โหลดเมื่อถูกเรียก ไม่ใช่ตอนเริ่ม เพราะ api/line/services.js อ่าน PUBLIC_BASE_URL
// ตอนถูกโหลด ซึ่งต้องเกิดหลังจาก fetch() ด้านล่างตั้งค่านั้นแล้ว
const ROUTES = {
  '/api/line/webhook': () => import('../api/line/webhook.js'),
  '/api/notify/broadcast': () => import('../api/notify/broadcast.js'),
  '/api/notify/email': () => import('../api/notify/email.js')
};

const json = (status, data) => Response.json(data, { status });

/** res แบบ Vercel เฉพาะส่วนที่ api/ ใช้จริง: setHeader, status, json, end */
function createRes() {
  const headers = new Headers();
  let status = 200;
  let body = null;
  const res = {
    setHeader(name, value) { headers.set(name, value); return res; },
    status(code) { status = code; return res; },
    json(data) {
      headers.set('Content-Type', 'application/json; charset=utf-8');
      body = JSON.stringify(data);
      return res;
    },
    end() { return res; }
  };
  return { res, toResponse: () => new Response(body, { status, headers }) };
}

export default {
  async fetch(request) {
    const url = new URL(request.url);
    const load = Object.hasOwn(ROUTES, url.pathname) ? ROUTES[url.pathname] : null;
    if (!load) {
      return url.pathname.startsWith('/api/')
        ? json(404, { ok: false, error: 'ไม่พบ API นี้' })
        : new Response('Not Found', { status: 404 });
    }

    // ไม่ได้ตั้งโดเมนหลักไว้ -> ใช้โดเมนที่ถูกเรียกเข้ามา
    if (!process.env.PUBLIC_BASE_URL) process.env.PUBLIC_BASE_URL = url.origin;

    try {
      const mod = await load();
      const handler = mod.default;
      const req = {
        method: request.method,
        headers: Object.fromEntries(request.headers),
        // ส่งข้อความดิบโดยไม่ parse — ลายเซ็นของ LINE คำนวณจากข้อความดิบเท่านั้น
        // ทุก handler รับ body เป็น string ได้อยู่แล้ว
        body: await request.text()
      };
      const { res, toResponse } = createRes();
      await handler(req, res);
      return toResponse();
    } catch (err) {
      console.error('[worker]', url.pathname, (err && err.stack) || err);
      return json(500, { ok: false, error: 'เซิร์ฟเวอร์ขัดข้อง' });
    }
  }
};
