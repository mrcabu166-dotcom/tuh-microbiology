/**
 * ==============================================================================
 * NOTIFICATION MODULE (notify.js) — แจ้งเตือนเข้า Telegram และ LINE
 * ==============================================================================
 * หน้าเว็บส่งแค่ "เหตุการณ์อะไร ของรายการไหน" ไปที่ /api/notify/broadcast
 * เซิร์ฟเวอร์อ่านข้อมูลจริงจากฐานข้อมูลแล้วสร้างข้อความเอง
 * ฝั่งเบราว์เซอร์จึงกำหนดข้อความเองไม่ได้ และไม่มี token ใด ๆ อยู่ที่นี่
 */
const NotifyService = {
  /**
   * @param {'booking'|'submission'|'result'} event
   * @param {string} id  id จริงในฐานข้อมูล (uuid)
   * @returns {Promise<{success:boolean, results:Array}>} ไม่ throw
   */
  async notify(event, id) {
    if (window.NOTIFY_CONFIG && window.NOTIFY_CONFIG.enabled === false) return { success: false, results: [] };
    try {
      const headers = { 'Content-Type': 'application/json' };
      // ผลตรวจแจ้งได้เฉพาะเจ้าหน้าที่ เซิร์ฟเวอร์ตรวจ token นี้กับ Supabase
      const auth = window.supabaseClient ? await window.supabaseClient.auth.getSession() : null;
      const token = auth && auth.data && auth.data.session && auth.data.session.access_token;
      if (token) headers.Authorization = 'Bearer ' + token;

      const res = await fetch('/api/notify/broadcast', {
        method: 'POST', headers, body: JSON.stringify({ event, id }), signal: AbortSignal.timeout(20000)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) console.warn('แจ้งเตือนไม่สำเร็จ:', data);
      return { success: res.ok && data.success === true, results: data.results || [] };
    } catch (err) {
      console.warn('แจ้งเตือนไม่สำเร็จ:', err);
      return { success: false, results: [] };
    }
  }
};

window.NotifyService = NotifyService;
