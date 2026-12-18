# Architecture: GoFind AI Assistant

Cách chia module, hướng phụ thuộc và lý do. Luồng chạy, trạng thái và dữ liệu nằm ở [system-design.md](system-design.md). Khi lệch nhau thì `assignment.md` > `design.md` > `implementation-plan.md` > file này.

Trạng thái: bản vẽ trước khi viết code (2026-12-17). Số token trong file là ước tính, chưa đo.

## 1. Kiểu kiến trúc

Một ứng dụng Next.js, một container, một file SQLite. Bên trong chia module theo việc, gọi nhau bằng hàm (modular monolith). Lý do: một người làm, một người dùng thử trên máy chấm, và mọi luật an toàn phải kiểm được bằng test không cần mạng.

Ba nguyên tắc quyết định hình dạng của cả hệ thống:

1. **Model chỉ đổi câu nói thành thao tác.** Đọc tiền, đọc ngày, lọc, tính khoảng cách, xếp hạng, đặt lịch đều do code làm.
2. **Một cửa ghi cho việc cam kết.** Chỉ `confirm.ts` ghi lịch xem nhà và tin nhắn gửi đi.
3. **Một cửa đọc cho dữ liệu nhạy cảm.** Chỉ `listings.ts` đọc tin gốc còn số điện thoại; nơi khác nhận bản đã che.

## 2. Bối cảnh

```mermaid
flowchart LR
  T["Người tìm nhà"] -->|"chat, bấm nút, xác nhận"| APP["GoFind AI Assistant"]
  J["Người chấm"] -->|"nạp tin, cấu hình model, Reset, xuất nhật ký"| APP
  APP -->|"HTTPS: /chat/completions, chữ đã che"| LLM["Model tương thích OpenAI<br/>do người dùng tự cấu hình"]
  APP -.->|"không gửi gì ra ngoài"| SIM["Chủ nhà: giả lập trong DB"]
```

Không có model thì ứng dụng vẫn chạy ở chế độ mock: luật code hiểu các câu quen, câu còn lại được hỏi lại.

## 3. Các lớp module

```mermaid
flowchart TB
  UI["<b>Giao diện</b><br/>page.tsx, components, client.ts"]
  API["<b>Cửa HTTP</b><br/>src/app/api, http.ts"]
  ORCH["<b>Điều phối</b><br/>turn.ts, reply.ts, reset.ts"]
  UND["<b>Hiểu câu nói</b><br/>planner.ts, rules.ts, extract.ts"]
  PLAN["<b>Kế hoạch</b><br/>plan.ts, execute.ts, plan-state.ts"]
  DOM["<b>Nghiệp vụ</b><br/>brief.ts, rank.ts, listings.ts"]
  LLM["<b>Gọi model</b><br/>llm.ts, usage-log.ts"]
  CONFIRM["<b>Cửa cam kết</b><br/>confirm.ts"]
  BASE["<b>Nền</b><br/>text, money, dates, phone, db, runtime, settings"]

  UI -->|fetch| API
  API --> ORCH
  ORCH --> UND
  ORCH --> PLAN
  ORCH -->|bấm xác nhận| CONFIRM
  UND --> LLM
  PLAN --> DOM
  PLAN -->|chỉ tạo thẻ| CONFIRM
  LLM --> BASE
  DOM --> BASE
  CONFIRM --> BASE

  classDef gate fill:#FFFBEB,stroke:#92400E,color:#78350F
  classDef model fill:#F0F9FF,stroke:#0369A1,color:#0C4A6E
  class CONFIRM gate
  class LLM model
```

Ô vàng là cửa cam kết, ô xanh dương là nơi duy nhất gọi ra mạng. Sơ đồ chỉ vẽ hướng gọi chính; lớp trên còn gọi thẳng xuống nghiệp vụ và nền khi cần, ví dụ route đọc tin qua `listings.ts`. `confirm.ts` đọc tin từ `listings.ts` và cập nhật kế hoạch qua `plan-state.ts`.

## 4. Module sâu: giao diện nhỏ, giấu nhiều

| Module | Nơi khác thấy | Giấu bên trong |
|---|---|---|
| `confirm.ts` | `propose`, `edit`, `cancel`, `reissue`, `execute`, `invalidatePending`, `freeSlots`, `listPending` | Token và băm SHA-256, so token an toàn thời gian, tám lý do từ chối, kiểm lại tin và giờ, ghi + audit trong một transaction |
| `llm.ts` | `setModel`, `clearKey`, `modelStatus`, `testConnection`, `callModel`, `recoverPending` | Che lần hai, dò tham số token và JSON mode, ngân sách, ghi dòng `calls` trước khi gọi, thử lại, hủy khi Reset |
| `planner.ts` | `understand` | Chọn luật hay model, kiểm JSON và trích dẫn, dùng chung hạn S0 cho mọi lần gọi |
| `listings.ts` | `importDataset`, `listActive`, `getListing`, `getListingFor`, `snapshotHash` và vài hàm tra cứu | Kiểm từng tin, che số điện thoại, quyền xem số của chủ tin |
| `rank.ts` | `search`, `rank`, `distancesKm`, `relaxations` | Lọc, gộp trùng, công thức điểm, gợi ý nới tiêu chí |
| `execute.ts` | `startPlan`, `runPlan`, `resumePlan`, `reopenSlots`, `replanInactive`, `closePlan` | Thứ tự DAG, chạy song song, trạng thái từng bước |
| `brief.ts` | `applyOps`, `loadBrief`, `saveBrief`, `clearBrief`, `effectiveBudget` | Luật chuyển trạng thái của từng tiêu chí |

Phép thử: bỏ `confirm.ts` đi thì năm luật an toàn phải chép vào `execute.ts`, `turn.ts` và route xác nhận. Vì vậy nó đáng là một module.

## 5. Luật phụ thuộc

| Luật | Cách giữ hoặc lý do |
|---|---|
| Chỉ `confirm.ts` ghi `bookings` và `sent_messages` | Test quét `INSERT INTO` trong `src/` và test hành vi, cả hai ở Task 7 |
| Chỉ `listings.ts` đọc tin gốc | Nơi khác nhận kiểu đã che |
| Chỉ `llm.ts` gọi mạng; người gọi là `planner.ts` và bước composer | Tìm `fetch(` trong `src/lib` khi review: chỉ được thấy ở `llm.ts` và `client.ts` |
| Chỉ `settings.ts` đọc giờ hiện tại | Giờ giả lập đổi được từ màn hình và trong test |
| `plan-state.ts` không gọi `execute.ts`; chỉ lấy kiểu từ `confirm.ts` | `confirm.ts` cập nhật kế hoạch trong cùng transaction mà không tạo vòng gọi với executor |
| Component không import module máy chủ | Đi qua `src/lib/client.ts` và HTTP |

Một vòng phụ thuộc được chấp nhận: `settings.ts` và `listings.ts` gọi `confirm.invalidatePending` khi đổi vai, đổi giờ, mở phiên mới hoặc nạp tin, còn `confirm.ts` đọc lại hai module đó. Vòng này an toàn khi các lời gọi chỉ nằm trong thân hàm, không chạy lúc nạp module.

## 6. Chỗ thay được (seam)

| Seam | Adapter đang có | Ghi chú |
|---|---|---|
| HTTP tới model | Model thật của người dùng; máy chủ OpenAI giả trong test | Hai adapter, nên là seam thật |
| Giờ hiện tại | Đồng hồ máy; giờ đặt tay | Hai adapter, seam thật |
| Nguồn tin | Dữ liệu mẫu; JSON người chấm nạp | Cùng một hàm `importDataset`, hai chế độ thêm và thay |
| Nơi lưu | Chỉ SQLite | Không thêm lớp repository. Chỉ có một adapter thì lớp đó là thừa |

## 7. Triển khai

```mermaid
flowchart LR
  BR["Trình duyệt<br/>127.0.0.1:3000"] --> C
  subgraph HOST["Máy người dùng, Docker Compose"]
    subgraph C["Container app, user node"]
      N["Next.js standalone<br/>Node 22"]
      RAM["RAM: key model, epoch,<br/>lượt đang chạy"]
      N --- RAM
    end
    V[("Volume /data<br/>SQLite")]
    OL["Ollama trên máy (tùy chọn)"]
  end
  N --> V
  N -.->|host.docker.internal:11434| OL
  N -.->|HTTPS| CL["Nhà cung cấp model"]
```

- Cổng chỉ mở ở `127.0.0.1`. Healthcheck gọi `/api/health`.
- Key model chỉ ở RAM, nên khởi động lại container là mất key. Đây là chủ ý.
- Chỉ chạy một bản: khóa lượt, epoch và key đều nằm trong RAM của tiến trình.

## 8. Quyết định kiến trúc

| # | Quyết định | Phương án khác | Vì sao chọn | Cái giá |
|---|---|---|---|---|
| A1 | Một ứng dụng Next.js cho cả giao diện và API | FastAPI + React; tách service | Một lệnh chạy, một ngôn ngữ, dùng chung kiểu dữ liệu | Muốn tách API phải cắt lại |
| A2 | `node:sqlite` | PostgreSQL; ORM | Không cần container thứ hai, transaction đủ chặt | Một người ghi tại một thời điểm |
| A3 | Code điều phối, model chỉ hiểu câu | Agent tự chọn công cụ theo vòng lặp | Kết quả lặp lại được, ít token, model không tự cam kết được | Loại yêu cầu mới phải viết thêm bước |
| A4 | Kế hoạch DAG do code dựng từ danh mục bước | Model viết cả kế hoạch | Kiểm được trước khi chạy, tiết kiệm khoảng 1.500 token mỗi nhiệm vụ | Ít linh hoạt hơn |
| A5 | Không dùng LangChain hay RAG | Framework agent; kho vector | Tin là dữ liệu có cấu trúc, lọc bằng code chính xác hơn | Không tìm được theo ý nghĩa mô tả tự do |
| A6 | Token xác nhận dùng một lần, DB chỉ lưu bản băm | Hỏi "đồng ý không" trong chat | Câu chat và nội dung tin đăng không thể kích hoạt việc cam kết | Tải lại trang phải cấp token mới |
| A7 | Một khóa lượt cho mọi thao tác ghi | Khóa theo từng bảng | Không có hai lượt sửa cùng một kế hoạch | Một người dùng tại một thời điểm |

## 9. Đường nâng cấp

Làm khi có nhu cầu thật, theo thứ tự:

1. **Nhiều người dùng:** đăng nhập thật thay cho ô chọn vai; khóa theo người dùng thay cho khóa chung.
2. **Nhiều bản chạy:** PostgreSQL thay SQLite; epoch và khóa chuyển vào DB; key vào kho bí mật.
3. **Bước chạy lâu** (gọi bản đồ, gửi tin thật): hàng đợi công việc. Danh mục bước và trạng thái kế hoạch giữ nguyên.
4. **Nhiều tin:** chỉ mục theo khu vực và giá trong DB, chỉ xếp hạng phần đã lọc.


Kế hoạch truyền một giới hạn số căn từ `extract.ts` tới `plan.ts`, `execute.ts` và các thẻ trong `turn.ts`. `rank.ts` có xếp giá tăng dần để S4 dùng khi lỗi chấm điểm. `listings.ts` dùng số liên hệ gốc để che mọi trường văn bản và cho phép lớp gửi model che lại các bản sao trong tin nhắn.
