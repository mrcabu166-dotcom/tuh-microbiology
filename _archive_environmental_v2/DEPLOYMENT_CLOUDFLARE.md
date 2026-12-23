# ย้ายระบบจาก Vercel ไป Cloudflare Workers

ข้อมูลทั้งหมดอยู่ใน Supabase เหมือนเดิม ย้ายเฉพาะหน้าเว็บ (`frontend/`) และ API (`api/`)

| ไฟล์ | หน้าที่ |
|---|---|
| `wrangler.jsonc` | ตั้งค่า Cloudflare (แทน `vercel.json`) |
| `worker/index.mjs` | ให้ฟังก์ชันใน `api/` ทำงานบน Cloudflare โดยไม่ต้องแยกโค้ดเป็นสองชุด |
| `frontend/_headers` | security header ของหน้าเว็บ |
| `frontend/.assetsignore` | ไฟล์ที่ห้ามเผยแพร่ |

## 1. เชื่อม GitHub กับ Cloudflare

ใช้บัญชี Cloudflare ของหน่วยงาน และมีผู้ดูแลอย่างน้อย 2 คน

Dashboard → Workers & Pages → Create → Import a repository → เลือก `mrcabu166-dotcom/tuh-microbiology`

| ช่อง | ค่า |
|---|---|
| Project name | `tuh-microbiology` (ต้องตรงกับ `name` ใน `wrangler.jsonc`) |
| Production branch | `feat/cloudflare-workers` |
| Root directory | `_archive_environmental_v2` |
| Build command | เว้นว่าง |
| Deploy command | `npx wrangler@4.177.0 deploy` |

ถ้าจะ deploy จากเครื่องตัวเองแทน ต้องใช้ Node.js 22.19 ขึ้นไป

## 2. ใส่ค่าลับ

Worker → Settings → Variables and Secrets (ค่าลับให้เลือกชนิด **Secret**)

| ชื่อ | ใช้ทำอะไร | ชนิด |
|---|---|---|
| `LINE_CHANNEL_ACCESS_TOKEN` | ตอบแชท (@569knxox) | Secret |
| `LINE_CHANNEL_SECRET` | ตรวจลายเซ็นของ LINE **ต้องตั้งเสมอ** ถ้าไม่ตั้ง webhook จะปฏิเสธทุกคำขอ | Secret |
| `LINE_NOTIFY_TOKEN` | แจ้งการจองเข้ากลุ่ม (@518oehqa คนละบัญชีกับข้างบน) | Secret |
| `LINE_NOTIFY_GROUP_ID` | กลุ่มปลายทาง | Secret |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | แจ้งเตือน Telegram | Secret |
| `SENDGRID_API_KEY` หรือ `RESEND_API_KEY` | ส่งอีเมล (ถ้าตั้งทั้งคู่ต้องตั้ง `MAIL_PROVIDER`) | Secret |
| `MAIL_FROM` | ผู้ส่ง ต้องตรงกับที่ยืนยันไว้ | Text |
| `MAIL_REPLY_TO` | อีเมลตอบกลับ (ไม่บังคับ) | Text |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | ตรวจบัญชีเจ้าหน้าที่ อ่านใบรายงานและการจอง **ต้องตั้งเสมอ** (ห้ามใช้ service_role) | Text |
| `PUBLIC_BASE_URL` | โดเมนหลักที่ใส่ในอีเมลและ LINE เช่น `https://lab.example` **ต้องตั้งเสมอ** ขึ้นต้น https ไม่มี path ถ้าไม่ตั้ง ระบบจะไม่ส่งข้อความใด ๆ | Text |

ออก token ใหม่ของ LINE แล้ว ของเดิมบน Vercel อาจใช้ไม่ได้ทันที ให้ทำตอนพร้อมสลับระบบ

## 3. ทดสอบก่อนสลับ

- [ ] `/api/line/webhook` และ `/api/notify/broadcast` ขึ้น `"ok":true`
- [ ] เข้าสู่ระบบ และเปิดใบ WTS-2026-10-27-23 เทียบกับผลที่ลงไว้
- [ ] `/workflow`, `/liff`, `/liff/admin`, `/report_view` เปิดได้
- [ ] ส่งอีเมลใบทดสอบหาตัวเอง แล้วดู Observability ว่าไม่มี `Exceeded CPU` (แพ็กเกจฟรี 10 ms ต่อครั้ง)

## 4. สลับมาใช้ระบบใหม่

1. LINE Developers → Messaging API → Webhook URL → `https://<โดเมนใหม่>/api/line/webhook` → Verify
2. LINE Developers → LIFF → Endpoint URL → `https://<โดเมนใหม่>/liff`
3. ถ้า Rich Menu มีปุ่มชี้ `tuh-microbiology.vercel.app` ต้องสร้างใหม่ (ปุ่มที่ชี้ `liff.line.me` ไม่ต้องแก้)
4. พิมพ์ QR ของหน้าเว็บใหม่ (`frontend/assets/qr_webapp.png` ชี้ที่ใดให้สแกนตรวจก่อน)
5. ทดสอบจองคิวผ่าน LINE หนึ่งรายการ แล้วแจ้งลิงก์ใหม่ให้หน่วยงาน

ถ้าพบปัญหา ให้เปลี่ยนสองค่าใน LINE Developers กลับไปที่ Vercel (ใช้ได้ตราบที่ token เดิมยังไม่ถูกยกเลิก)
