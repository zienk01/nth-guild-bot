# Design Specification — Bot Discord Bang Hội Nghịch Thủy Hàn (NTH Guild Bot)

**Trạng thái:** Bản thiết kế hoàn chỉnh (chờ phê duyệt trước khi sang `writing-plans`)  
**Ngày lập:** 2026-12-12  
**Thư mục dự án dự kiến:** `C:\Users\ziend\.gemini\antigravity\scratch\nth-guild-bot`  

---

## 1. Mục Đích & Lý Do Xây Dựng (Intent & Why)

Các bang hội chơi **Nghịch Thủy Hàn (Justice Online / Sword of Justice)** hiện phải dùng ghép nhiều bot rời rạc (Raid Organizer cho điểm danh tổng quát không hiểu lưu phái/tổ đội 6 người, TTSVoice riêng cho đọc voice tiếng Việt, bot AI riêng không hiểu ngữ cảnh bang, và phải tự copy tay danh sách ra Excel để tính điểm Bang Chiến).

Dự án này xây dựng **một bot Discord thống nhất** thiết kế riêng cho **Bang hội Nghịch Thủy Hàn**, giải quyết trọn vẹn 5 nhu cầu:
1. Điểm danh & xếp đội hình Bang Chiến / Scrim theo đúng hệ thống **Lưu phái (Class)** và **Tổ đội 6 người**, có **logo/icon từng phái tùy chỉnh**.
2. Chấm công thực tế (quét kênh Voice), **tích điểm Bang Chiến minh bạch**, **đồng bộ trực tuyến thời gian thực lên Google Sheets (Excel online)** kèm xuất `.xlsx` offline, và thống kê tổng quan cho Leader & Bang chủ.
3. **Text-to-Voice tiếng Việt** (kiểu TTSVoice) đọc tự động tin nhắn chat vào kênh thoại.
4. **AI Chat bang hội**: tự chào thành viên mới vào server và trả lời tự nhiên khi bị `@tag` / reply.
5. **Tách sạch dữ liệu & API** để nối trực tiếp **Web Dashboard** (kéo-thả xếp 60 người, biểu đồ Bang chủ) ngay trên tài khoản **Cloudflare** sẵn có.

**Lý do phải kiểm chứng chặt công nghệ 2026:** Người dùng từng thử nhờ agent xây bot Discord nhưng thất bại do code dùng API cũ. Do đó, toàn bộ thiết kế này khóa chặt các phiên bản thư viện hiện hành (đã kiểm chứng trên npm registry tháng 12/2026) và xử lý triệt để các thay đổi breaking changes của Discord Voice (DAVE E2EE), Edge TTS, Gemini SDK và Google Sheets rate limit.

---

## 2. Mục Tiêu, Phi Mục Tiêu & Phản Mục Tiêu

### Goals (Phải đạt)
- **Phạm vi triển khai đợt này (`v1`):** Hoàn thiện trọn vẹn **Giai đoạn 1–3 (Full Discord Bot + Shared DB + Google Sheets Realtime + Logo Lưu Phái + TTS Tiếng Việt + AI Chat)**, chuẩn bị sẵn `packages/db`, `packages/shared` và cơ chế `web_sync_jobs` để **Giai đoạn 4 (`apps/web` Web Dashboard trên Cloudflare Pages)** cắm vào làm ngay ở đợt kế tiếp mà không phải sửa lại kiến trúc. `[Quyết định kỹ sư theo ý "sau này nối web"]`
- Chạy ổn định 24/7 ở chi phí **0đ** (tận dụng Cloudflare Free + Supabase Free + Oracle Cloud Always Free / tự host).
- Điểm danh 1 chạm mượt cho **60 thành viên bấm cùng lúc** không lỗi 3 giây, không đè slot, không dính `429` của Google Sheets.
- Logo lưu phái hiển thị đẹp dưới dạng custom emoji ngay trong nút bấm, menu chọn phái và bảng đội hình; Officer có thể thay logo phái tùy chỉnh mà không cần sửa code.
- Voice TTS tiếng Việt kết nối ổn định với chuẩn mã hóa **DAVE E2EE + AEAD** của Discord 2026, không đè âm thanh, không yêu cầu cài thủ công C++ build tools trên Windows.
- Kiến trúc Monorepo dùng chung DB schema và domain logic để mở Web Dashboard ở Giai đoạn 4 không phải viết lại backend.

### Non-Goals (Chưa làm trong phiên bản đầu)
- Không làm bot công cộng phục vụ > 2.500 server (chưa triển khai Sharding/Redis cluster ở v1, nhưng giữ DB/state sạch để mở rộng được).
- Không đọc dữ liệu trực tiếp từ client/memory của game Nghịch Thủy Hàn (vi phạm điều khoản game); mọi dữ liệu nhân vật (IGN, phái, công lực) do thành viên/Officer khai báo trên Discord/Web.
- Không tự huấn luyện mô hình giọng nói (voice cloning) hay chạy LLM local trên máy chủ bot (tốn GPU/RAM).
- Không đồng bộ 2 chiều từ chỉnh sửa tự do trên Google Sheets ngược về DB ở v1 (Google Sheets là **Excel Online đồng bộ 1 chiều thời gian thực từ Bot/DB -> Sheet** để Leader xem/lọc/chia thưởng, đảm bảo PostgreSQL luôn là nguồn chân lý duy nhất — *Single Source of Truth*, tránh hỏng dữ liệu khi ai đó gõ sai ô trên Sheet). `[Đề xuất kỹ sư]`

### Anti-Goals (Tuyệt đối tránh)
- Không dùng API đã bị khai tử/lỗi thời (`{ ephemeral: true }`, `@google/generative-ai`, `gemini-1.5-flash`, `@discordjs/voice` không có `@snazzah/davey`, `tweetnacl` thay cho `libsodium-wrappers`).
- Không ghi từng ô lẻ tẻ lên Google Sheets cho mỗi cú click điểm danh (sẽ chết ngay vì vượt 60 writes/phút).
- Không cho phép AI output ping `@everyone` / `@here` / `@role` (`allowedMentions: { parse: [] }`).
- Không đồng bộ Slash Commands mỗi lần bot khởi động (`deploy-commands.ts` chạy tách biệt).

---

## 3. Ràng Buộc Kỹ Thuật & 7 Chốt Chặn Chống Lỗi Công Nghệ 2026

Các chốt chặn bắt buộc builder phải tuân thủ (đã kiểm chứng trên npm & môi trường máy cục bộ Windows `Node v24.21.0`, `npm 11.19.0`, không có `docker`/`ffmpeg` global):

| # | Rủi ro làm bot cũ bị sập | Giải pháp bắt buộc trong thiết kế 2026 |
| :- | :--- | :--- |
| 1 | **Discord Voice ngắt kết nối lỗi `4017` (DAVE E2EE bắt buộc)** | Dùng `discord.js@^14.28.1` + `@discordjs/voice@^0.19.2` + `@snazzah/davey@^0.2.1` (bắt buộc cho DAVE E2EE). |
| 2 | **Discord Voice bỏ mã hóa `xsalsa20` cũ (`tweetnacl` lỗi) & lỗi build C++ trên Windows** | Dùng `libsodium-wrappers@^0.8.4` (WASM, hỗ trợ đầy đủ AEAD `aead_xchacha20_poly1305_rtpsize` / `aead_aes256_gcm_rtpsize`) + `opusscript@^0.1.1` + `ffmpeg-static@^5.3.0` (tự có binary `ffmpeg` cho cả Windows lẫn Linux Docker, fallback sang `ffmpeg` hệ thống nếu có). |
| 3 | **Edge TTS lỗi `403 Forbidden` do Microsoft ép `Sec-MS-GEC` V2** | Bọc sau interface `TTSProvider`: mặc định dùng `msedge-tts@^2.1.1` (giọng `vi-VN-HoaiMyNeural`, `vi-VN-NamMinhNeural`), tự fallback sang `@andresaya/edge-tts@^1.9.1` hoặc Google Translate TTS nếu gặp 403/timeout. Có integration test kiểm tra tạo audio thực tế (> 0 bytes). |
| 4 | **`discord.js` v14.28 deprecation & luật 3 giây** | Luôn dùng `flags: MessageFlags.Ephemeral` (không dùng `ephemeral: true`), sự kiện `Events.ClientReady` (không dùng `'ready'`). Mọi thao tác chạm DB/Sheets/AI đều `deferReply()` / `deferUpdate()` ngay lập tức. Modal phải là phản hồi đầu tiên (không `defer` trước `showModal`). |
| 5 | **Gemini SDK cũ bị khai tử** | Dùng SDK chính thức mới `@google/genai@^3.9.0` với model `gemini-2.5-flash` (Free Tier) + fallback **Cloudflare Workers AI** (`@cf/meta/llama-3.1-8b-instruct` hoặc Qwen) qua `AIProvider`. |
| 6 | **Google Sheets API lỗi `429 Quota Exceeded` (60 req/phút/Service Account)** | Dùng `googleapis@^191.0.0` xác thực qua **Google Service Account** (0đ, không hết hạn OAuth). Mọi thay đổi điểm danh/đội hình/điểm số chỉ ghi DB rồi gọi `sheetsSync.schedule(guildId, scope)` — gom nhóm (**debounce 4 giây**) thành **1 request `spreadsheets.values.batchUpdate` duy nhất** kèm **exponential backoff + jitter**. |
| 7 | **Supabase Connection Pooler lỗi `prepared statement already exists` & không hỗ trợ `LISTEN/NOTIFY`** | Dùng `drizzle-orm@^0.45.4` + driver `postgres@^4.3.0` bắt buộc cấu hình `{ prepare: false }` khi kết nối Supavisor Transaction Pooler (port `6543`). Đồng bộ Web -> Bot (`web_sync_jobs`) dùng **polling nhẹ 5 giây** (không dùng PostgreSQL `LISTEN/NOTIFY`) để chạy ổn định trên cả Supabase Pooler lẫn Docker PG. |
| 8 | **Cloudflare Pages Free (10ms CPU) không chạy được `sharp` native & dễ timeout khi mở TCP Postgres trực tiếp** | Cho Phase 4 (`apps/web`): Web giao tiếp DB qua **Supabase HTTPS REST API** (thay vì mở TCP TLS mỗi request) và resize ảnh logo phái phía trình duyệt (`Canvas API` 128×128) rồi đẩy job vào `web_sync_jobs` để Bot Worker xử lý upload Discord Application Emoji. `[Quyết định kỹ sư]` |

---

## 4. Phương Án Kiến Trúc Đã Cân Nhắc & Lựa Chọn Chốt

### A. Ngôn ngữ & Cấu trúc dự án
- **Phương án 1 — TypeScript Monorepo (`npm workspaces` + `discord.js` v14 + `Drizzle ORM` + `Next.js`):** *(ĐÃ CHỌN)*
  - *Lý do:* Chung 1 ngôn ngữ cho Bot 24/7, gói DB schema, thuật toán chia team và Web Dashboard trên Cloudflare; `npm workspaces` chạy trực tiếp trên `Node v24.21.0` sẵn có trên máy người dùng mà không cần cài thêm package manager ngoài.
- **Phương án 2 — Python (`discord.py` + `edge-tts`) + Next.js riêng:** *(LOẠI)*
  - *Lý do:* Nhẹ RAM hơn một chút (~80MB vs ~150MB) nhưng tách đôi ngôn ngữ khi xây Web Dashboard & chia sẻ logic xếp team/điểm số.
- **Phương án 3 — Chạy 100% trên Cloudflare Workers Free:** *(LOẠI)*
  - *Lý do:* Cloudflare Workers không hỗ trợ raw UDP socket cho Discord Voice TTS và gói Free (10ms CPU) không giữ Gateway WebSocket 24/7 cho `guildMemberAdd` / `@tag`.

### B. Cơ sở dữ liệu & Excel Online thời gian thực
- **Chọn: PostgreSQL (Supabase Free 500MB, hoặc PostgreSQL 16 Docker trên VPS Oracle) + Đồng bộ 1 chiều thời gian thực sang Google Sheets API v4 + Xuất `.xlsx` (`exceljs@^4.4.0`) dự phòng.**
  - *Lý do:* PostgreSQL đảm bảo transaction ACID khi 60 người bấm điểm danh đồng thời và hỗ trợ `LISTEN/NOTIFY` hoặc outbox `web_sync_jobs` để Web Dashboard nối thẳng vào; Google Sheets cung cấp trải nghiệm "Excel Online thời gian thực" miễn phí 100% cho Leader/Bang chủ xem trên điện thoại/máy tính mọi lúc mà không phải tải file liên tục.

### C. Logo / Icon Lưu Phái Tùy Chỉnh
- **Chọn: Discord Application Emojis API (`client.application.emojis.create()`) + Bộ 10 icon mặc định dựng sẵn (tự tạo bằng `image-generator` theo phong cách ấn triện kiếm hiệp Nghịch Thủy Hàn, lưu trong `assets/class-icons/*.png`) + Lệnh `/class set-logo`.**
  - *Lý do:* Discord Application Emojis cho phép bot sở hữu tối đa **2.000 custom emoji** gắn thẳng vào Bot App — hiển thị sắc nét trong mọi Embed, Button và Select Menu trên **mọi server** mà không tốn 1 slot emoji nào của server bang hội. Khi chạy `/setup` lần đầu, bot tự upload 10 icon mặc định lên Application Emojis (nếu chưa có). Sau này Bang chủ/Officer chỉ cần gửi ảnh PNG/WebP mới qua `/class set-logo <phái> <file_ảnh>` (bot dùng `sharp@^0.35.6` tự resize về 128×128, tối ưu < 256 KB rồi thay thế emoji ngay lập tức).

---

## 5. Đặc Tả Chi Tiết 6 Module Tính Năng & Quyền Hạn

### Phân quyền 3 cấp (cấu hình trong `/setup`)
- **Thành viên (`Member`):** `/profile`, bấm điểm danh, `/stats me`, dùng TTS/AI trong kênh được phép.
- **Leader / Officer (`Officer` hoặc có quyền `ManageGuild`):** tạo/sửa/khóa sự kiện (`/event`), xếp team (`/team`), chấm công Voice (`/event checkin-voice`), cộng/trừ điểm (`/points adjust`), xem thống kê tác chiến (`/stats leader`), xuất Excel/đồng bộ Sheet (`/export`), quản lý lưu phái/logo (`/class`), cấu hình TTS (`/tts`).
- **Bang chủ (`Guild Master` hoặc `Administrator`):** mọi quyền của Officer + xem bảng điều khiển tổng quan sức khỏe bang (`/overview`), cấu hình khung điểm & kết nối Google Sheet (`/setup`), chỉnh prompt AI (`/ai config`), reset kỳ/mùa điểm.

### Module 1: Hồ Sơ & Lưu Phái Có Logo Tùy Chỉnh
- **10 Lưu phái seed mặc định cho Nghịch Thủy Hàn** *(có thể thêm/sửa/ẩn bằng `/class`)*:
  1. `thiet_y` — **Thiết Y** (`TANK`, màu `#C89B3C`)
  2. `huyet_ha` — **Huyết Hà** (`MELEE_DPS`, màu `#B91C1C`)
  3. `than_tuong` — **Thần Tương** (`RANGED_DPS`, màu `#2563EB`)
  4. `cuu_linh` — **Cửu Linh** (`RANGED_DPS`, màu `#7C3AED`)
  5. `toai_mong` — **Toái Mộng** (`ASSASSIN`, màu `#0F766E`)
  6. `to_van` — **Tố Vấn** (`HEALER`, màu `#EC4899`)
  7. `long_ngam` — **Long Ngâm** (`MELEE_DPS`, màu `#0284C7`)
  8. `huyen_co` — **Huyền Cơ** (`RANGED_DPS`, màu `#D97706`)
  9. `thuong_lan` — **Thương Lan** (`TANK`, màu `#0891B2`)
  10. `trieu_quang` — **Triều Quang** (`FLEX`, màu `#F59E0B`)
- **`/profile`:** Mở Modal/Select Menu nhập `IGN` (tên nhân vật), chọn Lưu phái chính, Lưu phái phụ (tùy chọn), Công lực (số nguyên, tùy chọn).
- **`/class list | add | set-logo | toggle`:** Xem danh sách phái kèm icon hiện tại; thêm phái mới khi game update; upload ảnh PNG/WebP/JPG thay logo phái trực tiếp qua Discord Application Emojis.

### Module 2: Điểm Danh Bang Chiến / Scrim & Xếp Đội Hình (Kiểu Raid Organizer)
- **`/event create`:** Tạo sự kiện (`BANG_CHIEN_60`, `BANG_CHIEN_30`, `SCRIM`, `RAID_6`, `CUSTOM`), nhập tiêu đề, giờ đánh (hỗ trợ nhập `DD/MM HH:mm` theo giờ VN `UTC+7`), đối thủ (tùy chọn), giới hạn người, kích thước tổ đội (mặc định `6`), chọn **kênh Voice đánh trận hoặc cả Voice Category** (hỗ trợ cả mô hình 1 phòng Voice chung lẫn nhiều phòng Voice chia theo tuyến/phòng chờ dự bị), lịch lặp tuần (`recurrence_cron` tùy chọn), nhắc trước X phút (mặc định `60` và `15`), tùy chọn tạo Discord Scheduled Event.
- **Bảng điểm danh tương tác (Embed + 5 nút trên 1 ActionRow):**
  - Hiển thị đếm ngược `<t:unix:R>`, số lượng đã xác nhận / giới hạn (cho phép **soft over-signup**, ví dụ `72/60`, để không khóa mất người mạnh/đúng phái), thống kê nhanh theo từng logo lưu phái, danh sách Chính thức / Dự bị / Vào trễ / Xin vắng. `[Quyết định kỹ sư]`
  - 5 nút chuẩn (vừa khít giới hạn 5 buttons/ActionRow của Discord):
    - `Tham gia` (dùng phái mặc định trong `/profile`; nếu chưa có profile -> hiện Select Menu chọn phái nhanh để đăng ký ngay).
    - `Đổi phái` (chọn phái khác cho riêng trận này).
    - `Dự bị` (ghi trạng thái `BENCH` — sẵn sàng vào khi thiếu người; ngồi Voice chờ nhận `+5` điểm, không bị phạt No-Show).
    - `Vào trễ` (ghi trạng thái `TENTATIVE` — báo trước sẽ vào muộn để Officer sắp xếp, không bị phạt No-Show; có mặt trong Voice trận nhận điểm trận).
    - `Xin vắng` (mở Modal nhập lý do vắng để ghi vào cột Ghi chú & Sheet).
- **`/event list | lock | result | remind`:** Xem danh sách sự kiện sắp tới; khóa sổ điểm danh; ghi kết quả trận (`WIN`/`LOSS`/`DRAW`); gửi nhắc lịch thủ công hoặc để cron tự chạy (nhắc người đã đăng ký + tùy chọn liệt kê người có role bang nhưng chưa điểm danh).
- **Xếp tổ đội (`/team`):**
  - `/team init <event> [số_đội]`: Tạo sẵn N tổ đội (mặc định `ceil(max_players / party_size)`, ví dụ 10 đội × 6 người cho 60v60), gán tuyến (`Công`, `Thủ`, `Chọc Hậu`, `Đánh Trụ`, `Dự Bị`).
  - `/team auto-balance <event>`: Thuật toán phân bổ cân bằng thành viên `CONFIRMED` vào tối đa `max_players` vị trí chính thức (khi vượt `max_players`, ưu tiên đủ khung `HEALER`/`TANK` rồi chọn theo `combat_power` giảm dần, hòa thì theo thời gian bấm `signed_at` sớm hơn; người dư tự đẩy vào nhóm `Dự Bị`):
    1. Rải đều `HEALER` (`Tố Vấn` / `Triều Quang`) mỗi đội ít nhất 1 người.
    2. Rải đều `TANK` (`Thiết Y` / `Thương Lan`) & `MELEE_DPS` (`Huyết Hà` / `Long Ngâm`) làm khung frontline.
    3. Rải đều `RANGED_DPS` & `ASSASSIN` theo công lực giảm dần kiểu *snake draft* để cân bằng tổng công lực giữa các đội.
  - `/team move <event> <user> <squad> [is_leader]`: Officer kéo/đổi vị trí thủ công, chỉ định Đội trưởng tổ đội, kéo dự bị vào đội chính.
  - `/team publish <event>`: Đăng/cập nhật Embed bảng tổng đội hình có đầy đủ logo lưu phái từng người và đồng bộ ngay lên Google Sheets.

### Module 3: Chấm Công Voice, Sổ Cái Tích Điểm, Excel Online (Google Sheets) & Thống Kê
- **`/event checkin-voice <event>`:** Quét toàn bộ user đang ngồi trong **tất cả các kênh Voice đã gán cho trận** (`voice_channel_ids` hoặc toàn bộ kênh voice trong `voice_category_id`, bao gồm cả phòng chờ dự bị nếu có; mặc định là kênh Voice của người gọi lệnh nếu chưa cấu hình):
  - Ai đăng ký `CONFIRMED` + có mặt trong Voice -> `PRESENT`, tự cộng điểm (`+10` Bang Chiến / `+5` Scrim).
  - Ai đăng ký `BENCH` + có mặt trong Voice chờ -> `PRESENT`, tự cộng điểm Dự bị (`+5`).
  - Ai đăng ký `CONFIRMED` nhưng **không có trong Voice** -> đánh dấu `NO_SHOW` (có danh sách cho Officer xác nhận trước khi chốt trừ điểm `-5` để tránh oan người vào trễ 2 phút!). `[Đề xuất kỹ sư]`
  - Ai **không đăng ký trước** nhưng vẫn vào Voice đi đánh -> tự bổ sung vào danh sách `PRESENT` và cộng điểm!
- **`/points adjust | history | leaderboard | rules | new-season`:**
  - Mọi biến động điểm ghi vào bảng bất biến `guild_point_ledger` theo `guilds.active_season_key` (mặc định khởi tạo theo tháng `YYYY-MM`, và Bang chủ chủ động mở mùa mới bằng `/points new-season <tên_kỳ> [--reset-balance]`).
  - **Cơ chế 2 chỉ số rõ ràng từ cùng 1 sổ cái:** `[Quyết định kỹ sư]`
    - **Điểm chuyên cần (`earned_points`):** tổng `delta_points` của các giao dịch trong mùa trừ `REDEEM` & `CARRY_OVER` -> dùng để xếp hạng Top chuyên cần, **không bị tụt hạng khi thành viên đổi quà**.
    - **Số dư khả dụng (`spendable_points`):** tổng toàn bộ `delta_points` bao gồm cả `REDEEM` & `CARRY_OVER` -> dùng để đổi thưởng bang hội. Khi mở mùa mới, mặc định **cộng dồn số dư chưa tiêu** sang mùa mới bằng bút toán `CARRY_OVER` (có cờ `--reset-balance` nếu Bang chủ muốn reset về 0), còn Điểm chuyên cần của mùa mới luôn bắt đầu sạch từ `0`.
  - `/points adjust @user <+/-điểm> <lý_do>`: Thưởng MVP, phạt đi muộn, hoặc ghi nhận đổi quà (`REDEEM`).
- **Đồng bộ Google Sheets Thời Gian Thực (Excel Online) + Xuất `.xlsx`:**
  - Cấu hình 1 lần bằng `/setup sheet <google_sheet_url>` (chỉ cần share quyền Editor của file Google Sheet cho email Service Account của bot — bot tự khởi tạo các tab chuẩn nếu chưa có):
    1. **`Tong_Quan_Bang`** (cho Bang chủ): KPI tổng quân số active, tỷ lệ đi Bang Chiến 4 tuần, tỷ lệ thắng/thua, bảng đếm cơ cấu 10 lưu phái toàn bang, danh sách thành viên vắng liên tiếp >= 3 trận.
    2. **`Bang_Tich_Diem`** (cho Leader/Bang chủ): Bảng xếp hạng tích điểm theo kỳ/mùa (`STT | IGN | Discord | Lưu phái chính | Công lực | Số trận BC | Số trận Scrim | Số lần No-Show | Điểm chuyên cần | Thưởng/Phạt | Đã đổi quà | Số dư khả dụng | Tỷ lệ đi %`).
    3. **`Doi_Hinh_Chinh` + Tab riêng từng trận đang mở (`Tran_<DD-MM>_<mã>`):** Để tránh ghi đè khi mở song song nhiều trận (ví dụ Scrim Thứ 4 + Bang Chiến Thứ 7), tab cố định `Doi_Hinh_Chinh` luôn bám theo trận `BANG_CHIEN` gần nhất (hoặc trận được Officer ghim bằng `/event pin-sheet` để không làm gãy công thức của Leader), đồng thời mỗi trận đang mở có thêm 1 tab riêng tự cập nhật sau 4 giây (giữ tối đa 10 tab trận gần nhất). `[Quyết định kỹ sư]`
    4. **`Lich_Su_Giao_Dich`** (audit log): Sao kê chi tiết từng lần cộng/trừ điểm (`Thời gian | Mùa | Trận | IGN | Loại | Điểm +/- | Lý do | Người chấm`).
  - **`/export excel [event|season]`:** Xuất file `.xlsx` offline bằng `exceljs` gồm đầy đủ các sheet trên (kèm tô màu header, auto-width, freeze hàng đầu) gửi thẳng vào kênh Discord để lưu trữ/chia sẻ.
- **Thống kê trên Discord:**
  - **`/stats me`:** Thành viên xem điểm tích lũy, hạng chuyên cần, số trận đã đi trong mùa.
  - **`/stats leader [event]`:** Leader xem nhanh tình hình thiếu/thừa lưu phái của trận, danh sách chưa điểm danh, danh sách No-Show, công lực trung bình mỗi đội.
  - **`/overview` (Bang chủ):** Embed tổng quan "Sức khỏe Bang hội" — quân số active, thanh biểu đồ phân bố lưu phái (dùng Unicode progress bar + logo từng phái), cảnh báo phái đang thiếu hụt, Top 10 chuyên cần, Top thành viên ngủ đông, tỷ lệ thắng Bang Chiến/Scrim và link mở thẳng file Google Sheets Online.

### Module 4: Text-to-Voice Tiếng Việt (Kiểu TTSVoice)
- **Lệnh hỗ trợ cả Slash & Prefix ngắn quen thuộc:**
  - `/tts auto` hoặc `!auto`: Bot vào kênh Voice của người gọi và lắng nghe kênh text hiện tại để đọc tự động mọi tin nhắn hợp lệ.
  - `/tts leave` hoặc `!leave`: Bot dừng đọc, xóa hàng đợi và rời kênh Voice.
  - `/tts say <text>`, `/tts skip`, `/tts voice <HoaiMy|NamMinh>`, `/tts dict add <từ_tắt> <cách_đọc>`.
- **Pipeline xử lý âm thanh an toàn:**
  - **Per-Guild FIFO Queue** trong RAM (mỗi server 1 hàng đợi tối đa 20 câu, chống nghẽn).
  - **Bộ tiền xử lý văn bản:** thay thế từ điển viết tắt game (`bc` -> `bang chiến`, `tv` -> `tố vấn`, `ty` -> `thiết y`, `hh` -> `huyết hà`, `tm` -> `toái mộng`, `tt` -> `thần tương`, `cl` -> `cửu linh`, `ln` -> `long ngâm`, `hc` -> `huyền cơ`), đổi `<@userId>` thành tên hiển thị, loại URL/code block/custom emoji, cắt tối đa `250` ký tự, bỏ qua tin nhắn bắt đầu bằng tiền tố cấu hình (`!`, `/`, `.`).
  - **Streaming không tạo file rác:** stream buffer âm thanh từ `msedge-tts` qua `ffmpeg-static` -> `prism-media` -> `createAudioResource` -> `@discordjs/voice` (DAVE E2EE).
  - **Auto-disconnect:** tự rời phòng voice sau 5 phút nếu không còn người thật nào trong phòng (`voiceStateUpdate`).

### Module 5: AI Chat Bang Hội (Chào Thành Viên Mới & Rep Khi `@tag`)
- **Chào thành viên mới (`Events.GuildMemberAdd`):** Nếu bật `welcome_enabled`, bot gọi LLM (kèm fallback template nếu API bận) tạo lời chào ngắn gọn theo phong cách bang Nghịch Thủy Hàn, nhắc người mới gõ `/profile` để khai báo lưu phái.
- **Trả lời theo ngữ cảnh (`Events.MessageCreate`):**
  - Chỉ kích hoạt khi tin nhắn nằm trong danh sách kênh cho phép (hoặc mọi kênh nếu chưa giới hạn) AND có `@Bot` hoặc reply tin nhắn của bot (bỏ qua bot khác và bỏ qua `@everyone`).
  - Lần ngược `message.reference` tối đa 8 tin nhắn gần nhất (kèm cache LRU trong RAM) để giữ ngữ cảnh hội thoại mượt mà.
  - **Hiểu ngữ cảnh Bang hội trực tiếp (Lightweight Context Injection — không phụ thuộc tool-calling):** Trước khi gọi LLM, bot tự ghép nhanh 1 khối tóm tắt nhỏ (~250 tokens, cache 60 giây) gồm: lịch trận Bang Chiến/Scrim sắp tới (số người đã đăng ký, phái đang thiếu) và hồ sơ công khai của người hỏi (`IGN`, lưu phái chính, điểm mùa hiện tại) — tuyệt đối không chèn ghi chú nội bộ Officer. Cách này chạy đồng nhất trên cả `Gemini 2.5 Flash` lẫn fallback `Cloudflare Workers AI`. `[Quyết định kỹ sư]`
  - Cooldown 8 giây/user, `allowedMentions: { parse: [], repliedUser: true }` để LLM không bao giờ ping lậu cả server, tự cắt chunk < 1.900 ký tự nếu câu trả lời dài.
  - Dùng `Gemini 2.5 Flash` (`@google/genai`) làm chính, tự động chuyển sang `Cloudflare Workers AI` nếu gặp lỗi quota/429.

### Module 6: Web Dashboard (Giai Đoạn 4 — Nối Chung DB Ngay Từ Đầu)
- Next.js (App Router) deploy trên **Cloudflare Pages Free**, đăng nhập **Discord OAuth2**, phân quyền tự động theo 3 role đã cấu hình trong `guilds`.
- Màn hình chính:
  1. **Tổng quan Bang Chủ:** Biểu đồ `recharts` quân số, cơ cấu 10 lưu phái, xu hướng chuyên cần & thắng/thua, link Google Sheets + nút tải `.xlsx`.
  2. **Bảng Xếp Team Kéo-Thả (`@dnd-kit`):** Kéo 60 người vào 10 tổ đội 6 người trực quan, bấm "Đồng bộ lên Discord" -> ghi DB + tạo bản ghi `web_sync_jobs` -> Bot tự cập nhật Embed Discord và Google Sheets trong vài giây.
  3. **Quản trị Bang:** Sửa danh sách/logo lưu phái, khung điểm, từ điển TTS, prompt AI.

---

## 6. Thiết Kế Cơ Sở Dữ Liệu (11 Bảng PostgreSQL — Drizzle ORM)

```mermaid
erDiagram
    GUILDS ||--o{ GAME_CLASSES : configures
    GUILDS ||--o{ MEMBER_PROFILES : has
    GUILDS ||--o{ EVENTS : schedules
    GUILDS ||--o{ GUILD_POINT_LEDGER : tracks_points
    GUILDS ||--o| TTS_SETTINGS : configures
    GUILDS ||--o{ TTS_DICTIONARY : defines
    GUILDS ||--o| AI_SETTINGS : configures

    GAME_CLASSES ||--o{ MEMBER_PROFILES : primary_class
    GAME_CLASSES ||--o{ EVENT_SIGNUPS : signed_class

    EVENTS ||--o{ EVENT_SIGNUPS : receives
    EVENTS ||--o{ EVENT_SQUADS : divides_into
    EVENTS ||--o{ GUILD_POINT_LEDGER : awards_points
    EVENTS ||--o{ WEB_SYNC_JOBS : triggers

    EVENT_SQUADS ||--o{ SQUAD_ASSIGNMENTS : contains
    MEMBER_PROFILES ||--o{ EVENT_SIGNUPS : participates
    MEMBER_PROFILES ||--o{ SQUAD_ASSIGNMENTS : assigned_to
    MEMBER_PROFILES ||--o{ GUILD_POINT_LEDGER : earns_points

    GUILDS {
        text guild_id PK
        text name
        text timezone
        text active_season_key
        text guild_master_role_id
        text officer_role_id
        text member_role_id
        text default_event_channel_id
        text welcome_channel_id
        jsonb point_rules
        text google_sheet_id
        boolean sheet_sync_enabled
        timestamptz created_at
    }

    GAME_CLASSES {
        uuid id PK
        text guild_id FK
        text code
        text name_vi
        text role_group
        text app_emoji_id
        text emoji_markup
        text logo_url
        text color_hex
        int sort_order
        boolean is_active
    }

    MEMBER_PROFILES {
        uuid id PK
        text guild_id FK
        text discord_user_id
        text ign
        uuid primary_class_id FK
        uuid secondary_class_id FK
        int combat_power
        text preferred_tts_voice
        timestamptz updated_at
    }

    EVENTS {
        uuid id PK
        text guild_id FK
        text event_type
        text title
        text description
        text opponent_name
        text match_result
        timestamptz start_at
        int max_players
        int party_size
        text channel_id
        text message_id
        jsonb voice_channel_ids
        text voice_category_id
        boolean pinned_to_main_sheet
        text discord_scheduled_event_id
        text status
        text recurrence_cron
        int remind_before_mins
        boolean reminder_sent
        text created_by
        timestamptz created_at
    }

    EVENT_SIGNUPS {
        uuid id PK
        uuid event_id FK
        text discord_user_id
        uuid class_id FK
        text status
        text attendance_status
        text note
        int combat_power_snapshot
        timestamptz signed_at
        timestamptz updated_at
    }

    EVENT_SQUADS {
        uuid id PK
        uuid event_id FK
        int squad_index
        text name
        text lane_role
        int max_slots
    }

    SQUAD_ASSIGNMENTS {
        uuid id PK
        uuid event_id FK
        uuid squad_id FK
        text discord_user_id
        int slot_index
        boolean is_leader
        text assigned_by
        timestamptz assigned_at
    }

    GUILD_POINT_LEDGER {
        uuid id PK
        text guild_id FK
        text discord_user_id
        uuid event_id FK
        text season_key
        int delta_points
        text category
        text reason
        text granted_by
        timestamptz created_at
    }

    TTS_SETTINGS {
        text guild_id PK
        text auto_text_channel_id
        text default_voice
        text speech_rate
        int max_chars
        int idle_disconnect_secs
        boolean read_author_name
        jsonb ignored_prefixes
    }

    TTS_DICTIONARY {
        uuid id PK
        text guild_id FK
        text slang
        text spoken_text
    }

    AI_SETTINGS {
        text guild_id PK
        boolean welcome_enabled
        text welcome_prompt
        text chat_system_prompt
        jsonb allowed_channel_ids
        int cooldown_seconds
        int max_context_messages
    }

    WEB_SYNC_JOBS {
        uuid id PK
        text guild_id FK
        uuid event_id FK
        text action
        text status
        jsonb payload
        timestamptz created_at
        timestamptz processed_at
    }
```

### Ràng buộc Toàn vẹn & Indexes Bắt Buộc
- `game_classes`: `UNIQUE(guild_id, code)`. Lưu cả `app_emoji_id` (ID của Discord Application Emoji để xóa/thay thế sạch khi upload logo mới), `emoji_markup` (ví dụ `<:thiet_y:123456789>` hoặc fallback Unicode nếu chưa upload) và `logo_url` (CDN URL của emoji để Web Dashboard hiển thị logo phái đồng bộ).
- `member_profiles`: `UNIQUE(guild_id, discord_user_id)`.
- `event_signups`: `UNIQUE(event_id, discord_user_id)`. Tách bạch `status` (`CONFIRMED`, `TENTATIVE`, `BENCH`, `ABSENT`) với `attendance_status` (`PENDING`, `PRESENT`, `LATE`, `NO_SHOW`, `EXCUSED`).
- `event_squads`: `UNIQUE(event_id, squad_index)`.
- `squad_assignments`: `UNIQUE(event_id, discord_user_id)` (1 người không thể ở 2 đội trong cùng 1 trận) VÀ `UNIQUE(squad_id, slot_index)` (không đè ghế).
- `guild_point_ledger`: Index `(guild_id, season_key, discord_user_id)` và `(event_id, discord_user_id, category)` để chống chấm công cộng điểm trùng 2 lần cho cùng 1 trận!
- `tts_dictionary`: `UNIQUE(guild_id, slang)`.
- `events`: Index `(status, start_at)` phục vụ cron nhắc lịch mỗi phút.

---

## 7. Kiến Trúc Cloud & Triển Khai (0đ)

```mermaid
flowchart TB
    subgraph Discord["Discord Platform"]
        dgw["Discord Gateway WebSocket"]
        dvoice["Discord Voice UDP (DAVE E2EE + AEAD)"]
        drest["Discord REST API & Application Emojis"]
    end

    subgraph BotHost["Bot Host 24/7 (Oracle Cloud Free / May nha / Docker)"]
        bot["Bot Service (Node 24 LTS + discord.js 14.28 + ffmpeg-static)"]
        sheetsSync["Debounced Sheets Sync Queue (4s batchUpdate)"]
    end

    subgraph CloudServices["External Free Cloud Services"]
        pg["PostgreSQL (Supabase Free 500MB / Docker PG)"]
        gsheets["Google Sheets API v4 (Excel Online Realtime)"]
        gemini["Google Gemini API (gemini-2.5-flash Free)"]
        tts["Microsoft Edge Neural TTS (Fallback Google TTS)"]
    end

    subgraph Cloudflare["Cloudflare Free (Tai khoan san co)"]
        web["Web Dashboard (Phase 4: Next.js + Discord OAuth2)"]
        cfai["Cloudflare Workers AI (Fallback LLM 10k Neurons/ngay)"]
    end

    dgw <--> bot
    dvoice <--> bot
    bot <--> drest
    bot <--> pg
    bot --> tts
    bot --> gemini
    bot -.-> cfai
    bot --> sheetsSync
    sheetsSync --> gsheets
    web <--> pg
    web <--> drest
```

### Biến Môi Trường Cần Chuẩn Bị (`.env`)
- **Bắt buộc ở Giai đoạn 1:** `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DISCORD_GUILD_ID` (cho test guild commands tức thì), `DATABASE_URL` (Supabase/Postgres).
- **Cho Excel Online thời gian thực:** `GOOGLE_SERVICE_ACCOUNT_JSON` (hoặc `GOOGLE_SERVICE_ACCOUNT_EMAIL` + `GOOGLE_PRIVATE_KEY` từ Google Cloud Console — bật Google Sheets API, hoàn toàn miễn phí).
- **Cho AI Chat (Giai đoạn 3):** `GEMINI_API_KEY` (Google AI Studio Free) và tùy chọn `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` cho fallback Workers AI.

---

## 8. Kiến Trúc Logging, Debug Trực Tiếp & Continuous Testing

> [!IMPORTANT]
> **Yêu cầu cốt lõi từ người dùng:** Toàn bộ quá trình phát triển và vận hành phải có hệ thống log cấu trúc rõ ràng, endpoint debug trực tiếp và bộ test chạy liên tục để cả lập trình viên lẫn agent có thể truy vết và sửa lỗi ngay lập tức.

### A. Structured Logging & File Trace (`pino`)
- Mọi module (`roster`, `team-balancer`, `points`, `sheets-sync`, `excel-export`, `voice-tts`, `ai-chat`, `scheduler`, `web-sync`) dùng chung logger `pino` gắn ngữ cảnh chuẩn:
  - `correlationId` (`interaction.id`, `message.id` hoặc `jobId`), `guildId`, `userId`, `module`, `action`, `durationMs`, `err` (full stack + Discord/Google API code).
- **Ghi song song 2 đầu ra:**
  1. Console đọc dễ lúc dev (`pino-pretty` theo `LOG_LEVEL=debug`).
  2. File NDJSON xoay vòng trong `logs/bot.ndjson` và `logs/error.ndjson` (kèm ring-buffer giữ sẵn **100 log sự kiện/lỗi gần nhất trong RAM**) để agent có thể đọc/grep trực tiếp bằng lệnh mà không cần đoán lỗi.

### B. Live Diagnostics & Debug Trực Tiếp
1. **Local Debug HTTP Server (`http://127.0.0.1:3099`, chỉ bind loopback localhost để an toàn):**
   - `GET /health`: Trạng thái tổng (`ok`/`degraded`), uptime, Gateway ping, DB latency (`SELECT 1`), số guild kết nối.
   - `GET /debug/status`: Trạng thái realtime từng subsystem — Voice connections (trạng thái DAVE E2EE, chiều dài TTS Queue từng server), Google Sheets Sync Queue (pending guilds, `lastSyncAt`, `lastError`), AI provider (active provider, số lần fallback, rate-limit counter), Scheduler jobs sắp chạy.
   - `GET /debug/logs?level=error&limit=50`: Đọc nhanh 50 dòng log gần nhất ngay từ bộ nhớ đệm.
2. **Slash Command `/debug health` (chỉ Bang chủ / Admin, phản hồi `MessageFlags.Ephemeral`):**
   - Hiển thị ngay trong Discord bảng kiểm tra nhanh: Gateway ping, PostgreSQL status, số Application Emojis đã đồng bộ, trạng thái Google Sheets sync gần nhất, Voice DAVE ready & Gemini/Workers AI status.

### C. Continuous Testing & Verification Gate (Bắt Buộc Sau Mỗi Bước Code)
- **Unit & Integration Tests (`npm test` — `Vitest`):**
  - Chạy tự động trên từng module trước khi qua task kế tiếp: kiểm tra `team-balancer` (cân bằng Healer/Tank + snake-draft Công lực + overflow > 60), `points` (chống chấm công trùng, dual earned/spendable, carry-over), `tts` (bộ lọc text + từ điển Nghịch Thủy Hàn + FIFO queue), `sheets-sync` (debounce 4s gom nhiều click thành 1 `batchUpdate` + exponential backoff khi gặp `429`), phân quyền 3 cấp.
- **Live Integration Smoke Scripts (`npm run smoke:*`):**
  - `npm run smoke:db`: kiểm tra kết nối PostgreSQL/Supabase (`prepare: false`), migration và seed 10 lưu phái.
  - `npm run smoke:sheets`: kiểm tra xác thực Service Account & ghi thử tab kiểm thử.
  - `npm run smoke:tts`: gọi `msedge-tts` tổng hợp câu tiếng Việt thật, xác nhận buffer > 0 bytes và test fallback Google TTS.
  - `npm run smoke:ai`: gọi `gemini-2.5-flash` và kiểm tra cơ chế chặn `@everyone` + fallback Workers AI.
- **Typecheck & Build Gate (`npm run typecheck && npm run build`):** Bắt buộc 0 lỗi TypeScript ở cả `packages/*` và `apps/*` trước mọi mốc bàn giao.

---

## 9. Cấu Trúc Monorepo & Lộ Trình 4 Giai Đoạn

```text
C:\Users\ziend\.gemini\antigravity\scratch\nth-guild-bot\
├── package.json                  # npm workspaces root
├── tsconfig.base.json
├── .env.example
├── docker-compose.yml            # Production VPS (bot + postgres tùy chọn)
├── assets/
│   └── class-icons/              # 10 logo lưu phái mặc định (PNG 256x256 -> resize 128x128)
├── packages/
│   ├── db/                       # Drizzle ORM schema (11 bảng), migrations, seed 10 phái NTH
│   └── shared/                   # Types chung, thuật toán auto-balance team, tính điểm, formatters
└── apps/
    ├── bot/                      # Discord Bot 24/7 (Node 24 + TS + discord.js 14.28)
    │   ├── Dockerfile            # node:24-slim + ffmpeg
    │   └── src/
    │       ├── index.ts          # Client, minimal Intents, Graceful Shutdown
    │       ├── deploy-commands.ts
    │       ├── commands/         # setup, profile, class, event, team, points, export, stats, overview, tts, ai
    │       ├── interactions/     # button & select & modal handlers (phân quyền chặt từng action)
    │       ├── events/           # clientReady, guildMemberAdd, messageCreate, voiceStateUpdate, interactionCreate
    │       └── services/         # roster, team-balancer, points, sheets-sync, excel-export, analytics, scheduler, emoji-sync, tts, ai, web-sync
    └── web/                      # (Giai đoạn 4) Next.js Web Dashboard deploy lên Cloudflare Pages
```

### Lộ Trình Thực Thi Cuốn Chiếu (Mỗi Giai Đoạn Đều Chạy Thử & Xác Minh Thực Tế)
1. **Giai đoạn 1 — Nền tảng + Lõi Bang Chiến, Logo Phái, Tích Điểm, Google Sheets Realtime & Thống kê:**
   - Dựng Monorepo + Drizzle DB (11 bảng) + tạo bộ 10 logo lưu phái mặc định (`image-generator`) + tự upload Discord Application Emojis + `/class set-logo`.
   - Hoàn thiện `/setup`, `/profile`, `/event` (tạo lịch, bảng điểm danh 1 chạm, nhắc giờ, chấm công Voice), `/team` (tự chia đội + chỉnh tay), `/points` (sổ cái tích điểm), đồng bộ Google Sheets realtime (debounced `batchUpdate`) + `/export excel` (`.xlsx`), `/stats` & `/overview`.
   - *Tiêu chí xong Phase 1:* Unit test toàn bộ logic chia đội, chống trùng slot, tính điểm, debounce Sheets + test chạy thật trên Discord server thử nghiệm.
2. **Giai đoạn 2 — TTS Tiếng Việt (kiểu TTSVoice):**
   - Tích hợp `@discordjs/voice` + `@snazzah/davey` + `libsodium-wrappers` + `opusscript` + `ffmpeg-static` + `msedge-tts` (kèm fallback Google TTS), Per-Guild Queue, bộ lọc text + từ điển Nghịch Thủy Hàn, `!auto`/`!leave`/`/tts`, tự thoát khi phòng trống.
   - *Tiêu chí xong Phase 2:* Test tổng hợp audio tiếng Việt > 0 bytes + test nối kênh Voice thật không dính lỗi `4017`.
3. **Giai đoạn 3 — AI Chat Bang Hội:**
   - Tích hợp `@google/genai` (`gemini-2.5-flash`) + fallback Cloudflare Workers AI, chào thành viên mới (`guildMemberAdd`), reply theo chuỗi `message.reference` khi `@tag`, cooldown, chặn ping `@everyone`.
4. **Giai đoạn 4 — Web Dashboard trên Cloudflare Pages:**
   - Next.js + Discord OAuth2 (3 cấp quyền) + kéo-thả đội hình 60 người (`@dnd-kit`) + biểu đồ Bang Chủ (`recharts`) + đồng bộ ngược lên Discord qua `web_sync_jobs`.

---

## 10. Quyền Quyết Định Đã Chốt & Phần Để Lại Cho Builder

### Quyết định đã chốt từ người dùng
- Đồng bộ **Excel Online thời gian thực** (Google Sheets) để Leader & Bang chủ quản lý tích điểm, thống kê, tổng quan.
- Ưu tiên **chạy ngon lành, dùng công nghệ cập nhật mới nhất 2026**, không lỗi thời như các lần thử trước.
- Hỗ trợ **logo lưu phái tùy chỉnh**, có bộ logo/icon mặc định hợp lý do hệ thống tìm/tạo sẵn và cho phép thay đổi sau.
- Tích hợp **log cấu trúc, công cụ debug trực tiếp và test liên tục** xuyên suốt quá trình phát triển để dễ tracking & theo dõi.
- Chuẩn bị sẵn kiến trúc để **kết nối Web Dashboard** trên tài khoản Cloudflare sau này.

### Quyết định mặc định do Kỹ sư đề xuất (người dùng có thể chỉnh bất cứ lúc nào)
- **Stack & Phạm vi v1:** TypeScript Monorepo (`npm workspaces`) + **Supabase Free PostgreSQL** + triển khai trọn vẹn **Giai đoạn 1–3 (Full Discord Bot)** trước, đặt sẵn `packages/db`, `packages/shared` và `web_sync_jobs` (polling 5 giây tương thích Supavisor port `6543`) để **Giai đoạn 4 (Web Dashboard trên Cloudflare Pages)** cắm vào sau mà không sửa kiến trúc.
- **Excel Online:** Google Sheets đồng bộ **1 chiều từ DB -> Sheet** (PostgreSQL là nguồn chân lý duy nhất); giữ 1 tab cố định `Doi_Hinh_Chinh` cho trận `BANG_CHIEN` gần nhất/được ghim + tự tạo tab riêng cho từng trận đang mở để Scrim và Bang Chiến không ghi đè nhau.
- **Điểm danh & Chấm công:** Cho phép **soft over-signup** (> 60 người bấm `Tham gia`), tách 5 nút chuẩn (`Tham gia`, `Đổi phái`, `Dự bị`, `Vào trễ`, `Xin vắng`), hỗ trợ quét **nhiều phòng Voice hoặc cả Voice Category** khi chấm công, và xác nhận trước khi trừ `-5` No-Show.
- **Hệ thống Điểm:** Tách **2 chỉ số** từ sổ cái bất biến (`Điểm chuyên cần` để xếp hạng không tụt khi đổi quà + `Số dư khả dụng` để đổi quà); mở mùa mới bằng `/points new-season` mặc định cộng dồn số dư đổi quà (`CARRY_OVER`) và reset điểm xếp hạng mùa mới về `0`.
- **Logo Phái & AI:** Dùng **Discord Application Emojis** (tối đa 2.000 icon, không tốn slot server) + bộ 10 logo mặc định sinh sẵn; AI dùng **Lightweight Context Injection** (lịch trận sắp tới + hồ sơ công khai người hỏi) để chạy ổn định trên cả Gemini 2.5 Flash lẫn fallback Cloudflare Workers AI.

### Phần để lại cho Builder quyết định khi lập kế hoạch & code
- Thiết kế chi tiết bố cục Embed và cơ chế phân trang khi danh sách > 40–60 người (tránh vượt giới hạn 1.024 ký tự/field và 6.000 ký tự/embed của Discord).
- Chi tiết chiến lược mock Discord interaction & Google Sheets client trong Vitest.
- Chi tiết cấu hình `Dockerfile` và script healthcheck / rotation file log.
