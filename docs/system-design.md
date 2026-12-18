# System Design: GoFind AI Assistant

Hệ thống chạy thế nào: một lượt chat, cửa xác nhận, trạng thái, dữ liệu, giới hạn và cách hỏng. Cách chia module ở [architecture.md](architecture.md). Khi lệch nhau thì `assignment.md` > `design.md` > `implementation-plan.md` > file này.

Trạng thái: bản vẽ trước khi viết code (2026-12-17). Số token là ước tính, sẽ thay bằng số đo ở Task 15.

## 1. Yêu cầu định hình hệ thống

| Yêu cầu | Con số hoặc luật | Phần đáp ứng |
|---|---|---|
| Không cam kết khi chưa bấm xác nhận | Mọi lịch và tin nhắn đi qua một thẻ dùng một lần | §3 |
| Không lộ số điện thoại, giấy tờ | Che trước khi lưu và che lại trước khi gửi model | §2, §6 |
| Không bịa tiêu chí | Mỗi thao tác kèm trích dẫn có trong câu của người dùng | §2, §4.3 |
| Tiết kiệm token | 2.500 token và tối đa 4 lần gọi cho mỗi nhiệm vụ | §6 |
| Hỏi ít | Tối đa một câu hỏi mỗi lượt | §2 |
| Xuất nhật ký đúng | Ghi dòng nhật ký trước khi gửi request | §6 |
| Reset sạch | Không dữ liệu cũ nào ghi được sau Reset | §7 |
| Tải | Một người dùng, một phiên tại một thời điểm | §7, §9 |

## 2. Một lượt chat

```mermaid
flowchart TD
  U[Tin nhắn] --> M[Che số điện thoại, giấy tờ, email]
  B[Nút bấm nhanh] --> P
  M --> R{Luật code hiểu trọn câu?}
  R -- có, 0 token --> P[Cập nhật Search Brief]
  R -- không --> L[Model: planner]
  L --> V[Code kiểm tra JSON, đối chiếu trích dẫn, đổi tiền và ngày]
  V --> P
  P --> K[Dựng kế hoạch DAG kèm ngân sách]
  K --> X[Chạy các bước; bước không phụ thuộc nhau chạy song song]
  X --> Q[Chọn tối đa một câu hỏi]
  Q --> A[Trả lời bằng mẫu câu, thẻ tin, nút bấm]
  X -- bước cam kết --> C[Thẻ xác nhận]
  C -- bấm xác nhận --> G[Module confirm: kiểm tra, ghi, audit]
```

Câu mẫu của đề chạy thành chín bước. Chỉ S0 dùng token.

```mermaid
flowchart LR
  S0["S0 planner<br/>tối đa 2.500 token"] --> S1["S1 cập nhật brief"]
  S1 --> S2["S2 lọc, gộp trùng"]
  S1 --> S3["S3 khoảng cách"]
  S2 --> S3
  S1 --> S4["S4 chấm điểm, top 3"]
  S2 --> S4
  S3 --> S4
  S4 --> S5["S5 khung giờ trống"]
  S1 --> S6["S6 nháp tin nhắn"]
  S4 --> S6
  S5 -->|chờ người dùng chọn giờ| S7["S7 thẻ đặt lịch"]
  S7 -->|chờ bấm xác nhận| S8["S8 ghi lịch xem"]
  classDef model fill:#F0F9FF,stroke:#0369A1,color:#0C4A6E
  classDef gate fill:#FFFBEB,stroke:#92400E,color:#78350F
  class S0 model
  class S7,S8 gate
```

Khi kế hoạch còn dở mà người dùng nhắn tiếp:

| Câu nhắn | Xử lý |
|---|---|
| Hỏi thông tin | Trả lời, giữ kế hoạch |
| Chỉ có ngày, giờ | Chạy tiếp từ bước đang chờ, hoặc mở lại S5 |
| Đổi tiêu chí | Kế hoạch mới, lý do `criteria_changed`, tối đa 2 lần |
| Mâu thuẫn với điều đã xác nhận | Giữ giá trị cũ, chỉ hỏi lại |
| Yêu cầu khác | Đóng kế hoạch, dựng kế hoạch mới |

## 3. Cửa xác nhận

```mermaid
sequenceDiagram
  actor U as Người dùng
  participant W as Trình duyệt
  participant E as execute.ts
  participant C as confirm.ts
  participant D as SQLite
  E->>C: propose(đặt lịch, tin, giờ)
  C->>D: lưu thẻ pending, băm token, ảnh chụp tin
  C-->>W: thẻ + token (chỉ trả một lần)
  U->>W: bấm Xác nhận
  W->>C: POST /api/confirm {id, token}
  C->>D: BEGIN IMMEDIATE
  C->>D: kiểm vai, token, trạng thái, chủ thẻ, tin, giờ
  alt mọi kiểm tra đạt
    C->>D: thẻ used, ghi booking, audit, S8 done
    C->>D: COMMIT
    C-->>W: ok + mã lịch
  else có lỗi
    C->>D: chỉ ghi audit từ chối
    C-->>W: lý do từ chối
  end
```

- Tham số lấy từ DB, không lấy từ trình duyệt. Muốn đổi giờ thì `edit` trước, thẻ nhận token mới.
- Gõ "ok đặt đi" trong chat không thay cho nút bấm.
- Hai tab cùng bấm: transaction sau thấy thẻ đã `used` và bị từ chối. `UNIQUE(listing_id, slot)` chặn lớp cuối.
- Lý do từ chối: `not_renter`, `bad_token`, `not_pending`, `wrong_owner`, `listing_changed`, `listing_inactive`, `slot_unavailable`, `invalid_params`.

Mức rủi ro của từng loại việc:

| Mức | Ví dụ | Cách chạy |
|---|---|---|
| Đọc | Lọc, xếp hạng, xem giờ trống | Tự chạy |
| Nháp | Soạn tin nhắn | Tự chạy, luôn có nhãn nháp |
| Cam kết | Đặt lịch, gửi tin | Chỉ qua thẻ xác nhận |
| Tài chính, pháp lý | Đặt cọc, ký hợp đồng | Không có trong danh mục bước, chỉ hướng dẫn |

## 4. Máy trạng thái

### 4.1 Bước trong kế hoạch

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> running: các bước trước đã xong
  running --> done
  running --> waiting_user: cần chọn giờ hoặc xác nhận
  running --> failed
  waiting_user --> done: người dùng trả lời
  pending --> skipped: bước trước hỏng hoặc đóng kế hoạch
  waiting_user --> skipped: đóng kế hoạch
  done --> pending: tin ngừng đăng, chạy lại từ S2
  done --> [*]
  failed --> [*]
  skipped --> [*]
```

### 4.2 Thẻ xác nhận

```mermaid
stateDiagram-v2
  [*] --> pending: propose
  pending --> pending: reissue, cùng thẻ, token mới
  pending --> used: execute đạt
  pending --> cancelled: người dùng hủy
  pending --> replaced: edit, sinh thẻ mới
  pending --> invalidated: đổi vai, đổi giờ, phiên mới, nạp tin
  used --> [*]
  cancelled --> [*]
  replaced --> [*]
  invalidated --> [*]
```

### 4.3 Một tiêu chí trong Search Brief

```mermaid
stateDiagram-v2
  [*] --> missing
  missing --> confirmed: nói rõ, trích dẫn khớp
  missing --> inferred: suy ra hoặc nói áng chừng
  inferred --> confirmed: bấm đồng ý, sửa tay, nói lại rõ
  confirmed --> confirmed: người dùng nói rõ là đổi
  confirmed --> conflict: giá trị khác, không có ý đổi
  conflict --> confirmed: người dùng chọn một giá trị
  confirmed --> stale: quá 30 ngày, tính lúc đọc
  stale --> confirmed: người dùng đồng ý lại
  confirmed --> missing: xóa
  inferred --> missing: xóa
```

`inferred` không bao giờ tự thành `confirmed` theo thời gian. Ở `conflict`, giá trị cũ vẫn được dùng để tìm cho tới khi người dùng chọn. Các bước và ngày của câu gây mâu thuẫn được giữ trong bảng `kv` theo phiên; khi không còn tiêu chí nào ở `conflict`, lựa chọn cuối cùng chạy tiếp các bước đó. Tin nhắn mới xóa phần đang giữ.

## 5. Dữ liệu

```mermaid
erDiagram
  listings ||--o{ bookings : "lịch"
  listings ||--o{ sent_messages : "nhận tin"
  listings ||--o{ known_listings : "đã có thẻ trong chat"
  confirmations ||--o| bookings : "cho phép"
  confirmations ||--o| sent_messages : "cho phép"
  plans ||--o{ confirmations : "sinh thẻ"
  plans ||--o{ calls : "tốn token"
  listings {
    text id PK
    text json
  }
  confirmations {
    text id PK
    text action
    text params_json
    text snapshot_hash
    text token_hash
    text user_id
    text plan_id
    text status
  }
  bookings {
    text id PK
    text listing_id UK
    text slot UK
    text user_id
    text confirmation_id
  }
  sent_messages {
    text id PK
    text listing_id
    text body
    text confirmation_id
  }
  plans {
    text id PK
    text task_id
    text user_id
    text plan_json
    text state_json
  }
  calls {
    text call_id PK
    text task_id
    text plan_id
    text subtask_id
    text agent
    text status
    int input_tokens
    int output_tokens
    text usage_source
    text retry_of
  }
  known_listings {
    text user_id
    text listing_id
  }
```

`bookings` có khóa duy nhất trên cặp `(listing_id, slot)`. Bảng đứng riêng: `kv` (cài đặt), `places`, `brief`, `last_shown`, `messages`, `audit`. Các đường nối là quan hệ theo nghĩa; schema không khai báo khóa ngoại, vì nạp thay thế tin không được xóa lịch sử.

| Lớp nhớ | Giữ gì | Tới khi nào |
|---|---|---|
| Lượt | Kết quả trung gian của các bước | Hết lượt |
| Phiên | Đoạn chat, câu hỏi đang chờ | Bấm Phiên mới |
| Người dùng | Brief, tin vừa xem, tin đã biết | Người dùng xóa hoặc Reset |
| Nhật ký | Audit, lần gọi model | Reset |

API:

| Route | Việc |
|---|---|
| `GET /api/state` | Mọi thứ màn hình cần khi tải trang |
| `POST /api/chat` | Một lượt: `{text}` hoặc `{choice}` → `Reply` |
| `POST`, `DELETE /api/brief` | Sửa, đồng ý, xóa tiêu chí |
| `POST /api/confirm` | `confirm`, `edit`, `cancel`, `reissue` |
| `GET /api/listings/[id]` | Một tin; số đầy đủ chỉ cho chủ tin |
| `POST /api/dataset` | Nạp tin, tối đa 5 MB |
| `POST /api/settings`, `POST /api/session` | Vai, giờ, mã nhiệm vụ; phiên mới |
| `PUT`, `DELETE /api/model`, `POST /api/model/test` | Cấu hình và thử model |
| `POST /api/reset`, `GET /api/log` | Xóa sạch kèm nhật ký; xuất nhật ký |
| `GET /api/health` | Healthcheck |

Mọi route đi qua `route()` trong `http.ts`: kiểm `Host` và `Origin`, đổi lỗi thành `{ error }`, không lộ stack.

## 6. Gọi model và ngân sách

```mermaid
sequenceDiagram
  participant P as planner.ts
  participant L as llm.ts
  participant D as bảng calls
  participant M as Model
  P->>L: callModel(prompt, ngân sách)
  alt hết ngân sách hoặc chưa có model
    L-->>P: lỗi, 0 request
  else còn
    L->>L: che lại toàn bộ chữ gửi đi
    L->>D: INSERT pending
    L->>M: POST /chat/completions, có timeout
    M-->>L: nội dung + usage
    L->>D: UPDATE ok, số token
    L-->>P: text, truncated
  end
  P->>P: kiểm JSON và trích dẫn trong hạn S0 dùng chung
  opt JSON hỏng
    P->>L: thử lại một lần, trần 300 → 600 token
  end
  opt vẫn hỏng
    P->>P: dùng luật code, hỏi lại phần chưa rõ
  end
```

- **Ngân sách một nhiệm vụ:** 1.600 token vào, 900 token ra, 4 lần gọi. Đã dùng quá 80% thì không gọi nữa.
- **Trạng thái dòng nhật ký:** `pending` → `ok`, `error`, `unknown` (khởi động lại giữa chừng) hoặc `aborted` (Reset). Thiếu usage thì ước lượng bằng số ký tự chia 3 và ghi `estimated`.
- **401, 403, 429:** không thử lại.
- **Nội dung tin đăng không bao giờ gửi model.** Đây là cách chống chèn chỉ dẫn chính.

## 7. Đồng thời và Reset

- `withTurnLock` xếp hàng chat, xác nhận và mọi route ghi khác, trừ `/api/model*` và Reset.
- Reset không chờ khóa, để người chấm không bị kẹt sau một model đang treo.

```mermaid
sequenceDiagram
  participant T as Lượt đang chạy
  participant R as Reset
  participant S as RAM và SQLite
  participant M as Model
  T->>M: đang chờ trả lời, epoch 7
  R->>S: tăng epoch lên 8
  R->>M: hủy request
  R->>S: chốt pending thành aborted
  R->>S: xuất nhật ký, xóa sạch, nạp tin mẫu
  R-->>R: trả nhật ký cho trình duyệt tải về
  M--xT: phản hồi muộn
  T->>S: assertEpoch(7) không khớp
  Note over T,S: StaleEpochError, không ghi gì
```

## 8. Khi có lỗi

| Hỏng ở đâu | Người dùng thấy | Dữ liệu |
|---|---|---|
| Chưa cấu hình model | Dải "Chế độ mock", câu quen vẫn chạy | Không đổi |
| Model chậm, 5xx, JSON hỏng | Trả lời theo luật code, hỏi lại phần chưa rõ | Dòng `calls` ghi lỗi |
| Key sai, hết hạn mức | Báo kiểm tra lại cấu hình | Không thử lại |
| Không có tin phù hợp | Gợi ý nới tiêu chí; trần ngân sách lấy từ giá thực tế tiếp theo của tin phù hợp | Không phải lỗi |
| Hết khung giờ | Mời chọn ngày khác | Không phải lỗi |
| Tin ngừng đăng giữa chừng | Tìm lại từ S2 trong cùng kế hoạch | Thẻ cũ không dùng được |
| Tin đổi nội dung sau khi có thẻ | `listing_changed`, mời tạo thẻ lại | Không ghi lịch |
| Tải lại trang | Thẻ đang chờ được cấp token mới | Giữ nguyên |
| Container khởi động lại | Phải nhập lại key | Brief, kế hoạch, lịch còn |

## 9. Điểm nghẽn

| Điểm nghẽn | Khi nào thấy | Cách mở rộng |
|---|---|---|
| Một khóa lượt | Người thứ hai phải chờ người thứ nhất | Khóa theo người dùng |
| SQLite một người ghi | Nhiều bản ứng dụng | PostgreSQL |
| Key, epoch, khóa trong RAM | Chạy từ hai bản trở lên | Chuyển vào DB và kho bí mật |
| Lọc toàn bộ tin trong bộ nhớ | File nạp gần trần 5 MB | Chỉ mục theo khu vực và giá |
| Độ trễ của model | Mỗi câu luật code không hiểu | Thêm luật cho câu hay gặp, đo lại ở Task 15 |


Khi trích dẫn không khớp, S0 có trạng thái `failed`. S1 được phép nhận phần thao tác đã kiểm chứng của S0; các giá trị bị loại chờ người dùng làm rõ. Trạng thái yêu cầu lưu thêm giới hạn số căn để giữ cùng danh sách khi tiếp tục kế hoạch. Kế hoạch cũ thiếu trường này dùng mặc định 3. Khi mở SQLite phiên bản 1, bản nâng cấp giữ các ID đã biết có bằng chứng từ danh sách thẻ gần nhất hoặc từ phản hồi có kế hoạch xác định người dùng. Các ID cũ thiếu bằng chứng có thể hiện lại.
