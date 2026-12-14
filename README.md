<div align="center">

# ⚔️ NTH Guild Bot — Bot Discord Bang Hội Nghịch Thủy Hàn

**Hệ thống Bot Discord toàn diện cho Bang hội Nghịch Thủy Hàn (Justice Online / Sword of Justice):**  
Điểm danh & Xếp đội hình Bang Chiến / Scrim • Logo Lưu Phái Tùy Chỉnh • Chấm công Voice & Tích Điểm • Đồng bộ Excel Online (Google Sheets) Thời Gian Thực • Voice TTS Tiếng Việt • AI Chat Bang Hội • Sẵn sàng nối Web Dashboard

<p>
  <img src="https://github.com/zienk01/nth-guild-bot/actions/workflows/ci.yml/badge.svg" alt="CI" />
  <img src="https://img.shields.io/badge/Status-In%20Development-f59e0b?style=for-the-badge" alt="Status" />
  <img src="https://img.shields.io/badge/Progress-Phase%201%20Complete%20%7C%20Phase%202%20Next-10b981?style=for-the-badge" alt="Progress" />
  <img src="https://img.shields.io/badge/Node.js-24%20LTS-339933?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js" />
  <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/discord.js-v14.28-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="discord.js" />
</p>

<p>
  <img src="https://img.shields.io/badge/Voice-DAVE%20E2EE%20Ready-10b981?style=flat-square&logo=discord&logoColor=white" alt="DAVE E2EE" />
  <img src="https://img.shields.io/badge/Database-PostgreSQL%20%2B%20Drizzle%20ORM-4169E1?style=flat-square&logo=postgresql&logoColor=white" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Excel%20Online-Google%20Sheets%20API%20v4-34A853?style=flat-square&logo=googlesheets&logoColor=white" alt="Google Sheets" />
  <img src="https://img.shields.io/badge/AI-Gemini%202.5%20Flash%20%2B%20Workers%20AI-8E75B2?style=flat-square&logo=googlegemini&logoColor=white" alt="Gemini AI" />
  <img src="https://img.shields.io/badge/TTS-Edge%20Neural%20vi--VN-0078D4?style=flat-square" alt="Edge TTS" />
  <img src="https://img.shields.io/badge/Web%20Cloud-Cloudflare%20Pages-F38020?style=flat-square&logo=cloudflare&logoColor=white" alt="Cloudflare" />
</p>

</div>

---

## Mời Bổng Ngoo vào máy chủ

1. Quản trị viên mở [link mời Bổng Ngoo](https://discord.com/oauth2/authorize?client_id=1581619544613458023&scope=bot%20applications.commands&permissions=274878024704&integration_type=0), chọn máy chủ và ủy quyền. Nếu trước đây chỉ cài lệnh slash, hãy dùng lại link này để Discord thêm bot và role của bot.
2. Gõ `boo`, `boo ơi`, `boo help` hoặc `boohelp`. Prefix mặc định là `boo` kể cả khi chưa chạy `/setup init`. Nếu đã đổi sang `x`, dùng `x help` hoặc `xhelp`. Bang Chủ có thể đổi lại bằng `x prefix boo`.
3. Nếu chỉ slash hoạt động, chạy `/help` ngay tại kênh đó để xem prefix đã lưu và cảnh báo thiếu quyền. Kiểm tra role Bổng Ngoo có quyền xem kênh, gửi tin nhắn, đọc lịch sử và nhúng liên kết. Trong luồng cần thêm quyền gửi tin nhắn trong luồng.

## 📊 Theo Dõi Tiến Độ Phát Triển (Development Tracker)

| Giai đoạn | Hạng mục | Trạng thái | Tài liệu / Plan |
| :---: | :--- | :---: | :--- |
| **Phase 0** | Nghiên cứu kiến trúc 2026, chốt Design Spec, khởi tạo Repo & Plan | ![Done](https://img.shields.io/badge/Done-100%25-10b981?style=flat-square) | [Design Spec](./docs/superpowers/specs/2026-12-12-nth-discord-bot-design.md) |
| **Phase 1** | Nền móng Monorepo, Logging/Debug, DB 12 bảng, Logo Lưu Phái, Điểm Danh & Xếp Team Bang Chiến, Chấm công Voice, Tích Điểm, Google Sheets Realtime & `.xlsx`, Thống kê Leader & Bang Chủ | ![Done](https://img.shields.io/badge/Done-100%25-10b981?style=flat-square) | [Phase 1 Plan](./docs/superpowers/plans/2026-12-12-phase1-core-bang-chien.md) |
| **Phase 2** | Voice Text-to-Speech Tiếng Việt (DAVE E2EE, Per-Guild Queue, Từ điển Nghịch Thủy Hàn, `!auto` / `!leave`) | ![Next Up](https://img.shields.io/badge/Next%20Up-0%25-f59e0b?style=flat-square) | [Phase 2 Plan](./docs/superpowers/plans/2026-12-12-phase2-vietnamese-tts.md) |
| **Phase 3** | AI Chat Bang Hội (Chào member mới, `@tag` theo chuỗi reply + ngữ cảnh bang, Gemini 2.5 Flash + fallback Workers AI) | ![Planned](https://img.shields.io/badge/Planned-0%25-64748b?style=flat-square) | [Phase 3 Plan](./docs/superpowers/plans/2026-12-12-phase3-ai-guild-chat.md) |
| **Phase 4** | Web Dashboard trên Cloudflare Pages (Next.js + Discord OAuth2 + Kéo-thả 60 người + Biểu đồ Bang Chủ) | ![Backlog](https://img.shields.io/badge/Backlog-0%25-94a3b8?style=flat-square) | *Lập plan sau Phase 1–3* |

### Checklist Tính Năng Chi Tiết

- **Phase 0 — Khởi tạo & Đặc tả**
  - [x] Nghiên cứu kiến trúc bot production & kiểm chứng breaking changes 2026 (DAVE `4017`, Edge TTS V2, `discord.js` 14.28, `@google/genai`, Google Sheets 60 RPM)
  - [x] Chốt Design Spec (11 bảng PostgreSQL, kiến trúc Cloud 0đ, Observability & Debug Harness)
  - [x] Khởi tạo Git repo, `.gitignore`, `.env.example`, `README.md`, GitHub Actions CI (`.github/workflows/ci.yml`) & chia tách 3 Implementation Plans
- **Phase 1 — Lõi Bang Chiến, Logo Phái, Tích Điểm & Excel Online**
  - [x] Monorepo `npm workspaces` + Structured Logging (`pino` NDJSON + `correlationId`) + Local Debug Server (`127.0.0.1:3099`)
  - [x] Database PostgreSQL 12 bảng (`Drizzle ORM` + `prepare: false` cho Supabase Pooler) + Seed 10 Lưu phái Nghịch Thủy Hàn
  - [x] Tạo bộ 10 Logo Lưu phái mặc định + Đồng bộ **Discord Application Emojis** + lệnh `/class set-logo`
  - [x] Hồ sơ nhân vật `/profile` + Tạo lịch Bang Chiến / Scrim `/event create` + Bảng điểm danh 5 nút (`Tham gia`, `Đổi phái`, `Dự bị`, `Vào trễ`, `Xin vắng`)
  - [x] Thuật toán chia tổ đội 6 người `/team auto-balance` (ưu tiên Healer/Tank + snake-draft Công lực + xử lý overflow > 60) & chỉnh tay `/team move`
  - [x] Chấm công tự động quét nhiều phòng Voice `/event checkin-voice` + Sổ cái tích điểm bất biến `/points` (tách Điểm chuyên cần & Số dư đổi quà)
  - [x] Đồng bộ **Google Sheets Online thời gian thực** (debounced 4s `batchUpdate` 4 tab) + Xuất `.xlsx` offline (`exceljs`)
  - [x] Thống kê Leader `/stats leader`, Tổng quan sức khỏe bang cho Bang Chủ `/overview` & Cron nhắc lịch tự động
  - [x] Sổ tay lệnh `/help [nhom]` & hệ thống lệnh nhanh theo prefix từng server (mặc định `boo`, đổi bằng `/setup prefix` hoặc `boo prefix`)
  - [x] Đã test chạy thật trên Discord (`Bổng Ngoo#7106`) kết nối Supabase PostgreSQL live (12 bảng, 10 Discord Application Emojis, 11 global slash commands)
- **Phase 2 — Voice TTS Tiếng Việt (kiểu TTSVoice)**
  - [ ] Kết nối Voice chuẩn 2026 (`@discordjs/voice` 0.19 + `@snazzah/davey` DAVE E2EE + `libsodium-wrappers` AEAD + `ffmpeg-static`)
  - [ ] `TTSProvider` (`msedge-tts` giọng `vi-VN-HoaiMyNeural` / `vi-VN-NamMinhNeural` + fallback Google TTS)
  - [ ] Per-Guild FIFO Queue, làm sạch text, từ điển viết tắt game (`bc`, `tv`, `ty`, `hh`, `tm`...), `!auto` / `!leave` / `/tts` & tự rời phòng khi trống
- **Phase 3 — AI Chat Bang Hội**
  - [ ] `AIProvider` (`@google/genai` `gemini-2.5-flash` + fallback Cloudflare Workers AI)
  - [ ] Tự chào thành viên mới (`guildMemberAdd`) + trả lời khi `@tag` / reply theo chuỗi hội thoại & ngữ cảnh bang (chặn ping `@everyone`)
- **Phase 4 — Web Dashboard (Cloudflare Pages)**
  - [ ] Next.js + Discord OAuth2 (phân quyền 3 cấp) + Kéo-thả đội hình 60 người (`@dnd-kit`) + Biểu đồ Bang chủ (`recharts`) + đồng bộ ngược về Discord

---

## 🏮 10 Lưu Phái Nghịch Thủy Hàn Hỗ Trợ Mặc Định (Cấu Hình Động & Logo Tùy Chỉnh)

| Mã | Lưu Phái | Nhóm Vai Trò | Màu nhận diện | Thay Logo Tùy Chỉnh |
| :--- | :--- | :---: | :---: | :---: |
| `thiet_y` | **Thiết Y** | `TANK` | `#C89B3C` | `/class set-logo` |
| `huyet_ha` | **Huyết Hà** | `MELEE_DPS` | `#B91C1C` | `/class set-logo` |
| `than_tuong` | **Thần Tương** | `RANGED_DPS` | `#2563EB` | `/class set-logo` |
| `cuu_linh` | **Cửu Linh** | `RANGED_DPS` | `#7C3AED` | `/class set-logo` |
| `toai_mong` | **Toái Mộng** | `ASSASSIN` | `#0F766E` | `/class set-logo` |
| `to_van` | **Tố Vấn** | `HEALER` | `#EC4899` | `/class set-logo` |
| `long_ngam` | **Long Ngâm** | `MELEE_DPS` | `#0284C7` | `/class set-logo` |
| `huyen_co` | **Huyền Cơ** | `RANGED_DPS` | `#D97706` | `/class set-logo` |
| `thuong_lan` | **Thương Lan** | `TANK` | `#0891B2` | `/class set-logo` |
| `trieu_quang` | **Triều Quang** | `FLEX` | `#F59E0B` | `/class set-logo` |

> Sử dụng **Discord Application Emojis API** (tối đa 2.000 icon gắn trực tiếp vào Bot App) — không tốn slot emoji của server bang hội, hỗ trợ upload ảnh PNG/WebP tự resize `128×128` qua `/class set-logo` và thêm phái mới qua `/class add`.

---

## 🏗️ Kiến Trúc Tổng Thể (0đ Multi-Cloud)

```mermaid
flowchart TB
    subgraph Discord["Discord Platform"]
        dgw["Gateway WebSocket"]
        dvoice["Voice UDP (DAVE E2EE + AEAD)"]
        drest["REST API & Application Emojis"]
    end

    subgraph BotHost["Bot Host 24/7 (Oracle Cloud Free / Local / Docker)"]
        bot["NTH Bot (Node 24 + discord.js 14.28 + ffmpeg-static)"]
        debug["Local Debug HTTP (127.0.0.1:3099)"]
        sheets["Debounced Sheets Queue (4s batchUpdate)"]
    end

    subgraph Cloud["External Free Services"]
        pg["PostgreSQL (Supabase Free / Docker PG)"]
        gsheets["Google Sheets API v4 (Excel Online)"]
        gemini["Gemini 2.5 Flash (Free Tier)"]
        tts["Edge Neural TTS vi-VN (Fallback Google TTS)"]
    end

    subgraph Cloudflare["Cloudflare Free"]
        web["Web Dashboard (Phase 4: Next.js + OAuth2)"]
        cfai["Workers AI (Fallback LLM)"]
    end

    dgw <--> bot
    dvoice <--> bot
    bot <--> drest
    bot <--> pg
    bot --> tts
    bot --> gemini
    bot -.-> cfai
    bot --> sheets --> gsheets
    bot --- debug
    web <--> pg
    web <--> drest
```

---

## 🛡️ Chốt Chặn Công Nghệ 2026 (Chống Lỗi Bot Cũ)

1. **Discord Voice DAVE E2EE (`4017`):** Dùng `@discordjs/voice@^0.19.2` + `@snazzah/davey@^0.2.1` + `libsodium-wrappers@^0.8.4` (AEAD) + `opusscript` + `ffmpeg-static` — chạy mượt trên cả Windows lẫn Linux không cần C++ build tools.
2. **Discord.js v14.28 chuẩn mới:** Dùng `flags: MessageFlags.Ephemeral`, `Events.ClientReady`, tách riêng `deploy-commands.ts`, bắt buộc `deferReply`/`deferUpdate` dưới 3 giây.
3. **Edge TTS V2 (`403` guard):** `msedge-tts@^2.1.1` bọc sau `TTSProvider` kèm tự động fallback Google TTS khi Microsoft đổi token `Sec-MS-GEC`.
4. **Google Sheets Quota Guard (60 RPM):** Gom mọi thay đổi điểm danh/xếp team trong 4 giây thành **1 lần `values.batchUpdate`** + exponential backoff jitter.
5. **Supabase Pooler Safety:** Drizzle `postgres` driver ép `{ prepare: false }` tương thích cả Transaction Pooler (`6543`) và Session Pooler IPv4 (`5432`), đồng bộ `web_sync_jobs` bằng polling 5s.
6. **Observability & Debug Trực Tiếp:** Log cấu trúc `pino` NDJSON (`logs/bot.ndjson`, `logs/error.ndjson`) gắn `correlationId`, endpoint localhost `GET /health`, `/debug/status`, `/debug/logs`, lệnh `/debug health`, bộ unit test `Vitest` và các smoke script độc lập (`smoke:db`, `smoke:sheets`, `smoke:tts`, `smoke:ai`).

---

## 📁 Cấu Trúc Thư Mục (Planned)

```text
nth-guild-bot/
├── docs/superpowers/
│   ├── specs/                    # Tài liệu đặc tả kiến trúc đã chốt
│   └── plans/                    # Kế hoạch triển khai TDD chia theo Phase 1, 2, 3
├── assets/class-icons/           # 10 logo lưu phái mặc định
├── packages/
│   ├── db/                       # Drizzle ORM schema (12 bảng), migrations, seed
│   └── shared/                   # Types, thuật toán chia team, tính điểm, formatters
└── apps/
    ├── bot/                      # Discord Bot 24/7 (Slash Commands, Voice TTS, AI, Sheets)
    └── web/                      # (Phase 4) Next.js Web Dashboard trên Cloudflare Pages
```

---

## 🚀 Hướng Dẫn Khởi Chạy (Phase 1 Ready)

```bash
# 1. Cài đặt dependencies
npm install

# 2. Tạo file môi trường và điền DISCORD_TOKEN, DATABASE_URL, Google Service Account
cp .env.example .env

# 3. Đẩy schema DB & seed 10 lưu phái Nghịch Thủy Hàn
npm run db:push
npm run db:seed

# 4. Đăng ký Slash Commands vào server test
npm run bot:deploy-commands

# 5. Chạy bộ test & smoke test kiểm tra từng dịch vụ
npm test
npm run smoke:db
npm run smoke:sheets

# 6. Khởi chạy Bot kèm Debug Endpoint (http://127.0.0.1:3099/debug/status)
npm run dev:bot
```

---

## 👤 Tác Giả

- **zienk01** (`vienkcomback@gmail.com`) — [github.com/zienk01](https://github.com/zienk01)
- Giấy phép: MIT
