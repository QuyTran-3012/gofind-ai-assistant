# ARCHITECTURE

Kiến trúc của GoFind AI Assistant theo đúng code đang có trong `src/`. Chỗ nào chưa làm thì ghi rõ "chưa làm" hoặc "CHƯA CÓ".

## 0. Tổng quan

Một ứng dụng Next.js chạy trong một container, dữ liệu ở SQLite có sẵn của Node (`node:sqlite`). Ý tưởng chính: **model chỉ đổi câu nói thành thao tác trên tiêu chí và danh sách bước**. Lọc, gộp tin trùng, tính quãng đường, xếp hạng, lấy lịch trống, soạn nháp, tạo thẻ xác nhận và ghi cam kết đều do code làm.

Các ranh giới cứng, mỗi ranh giới nằm ở đúng một module:

| Ranh giới | Module duy nhất |
|---|---|
| Gửi request HTTP tới model | `src/lib/llm.ts` (`callModel`, `testConnection`) |
| Đọc dữ liệu tin đăng gốc (chưa che số) | `src/lib/listings.ts` |
| Tạo, sửa, hủy, thực thi hành động cam kết | `src/lib/confirm.ts` |
| Đọc đồng hồ (`new Date()`) | `src/lib/settings.ts` |
| Chuẩn hoá tiền / ngày | `src/lib/money.ts` / `src/lib/dates.ts` |
| Che số điện thoại, email, giấy tờ | `src/lib/phone.ts` (`maskText`, `maskDeep`) |
| Danh mục bước kế hoạch và ngân sách | `src/lib/plan.ts` |
| Chạy kế hoạch (chỉ gọi công cụ có tên cố định) | `src/lib/execute.ts` |

### Luồng một lượt chat

```mermaid
flowchart TD
  U[Tin nhắn] --> M[safeText: che khóa và số điện thoại]
  B[Nút bấm nhanh] --> O{Nút này đã được đưa ra trong phiên?}
  O -- không --> N[Từ chối]
  O -- có, 0 token --> P
  M --> I{Hỏi tin mới, hỏi thông tin, hoặc nói OK khi đang có thẻ?}
  I -- có, 0 token --> A
  I -- không --> R{Luật code hiểu trọn câu?}
  R -- có, 0 token --> P[Dựng kế hoạch DAG từ danh mục cố định]
  R -- không --> L[callModel: planner, bước S0]
  L --> V[Code kiểm JSON và trích dẫn, bỏ thao tác không khớp]
  L -- lỗi, hết ngân sách --> F[Dùng phần luật code đã hiểu]
  V --> P
  F --> P
  P --> X[Executor chạy các bước; S5 và S6 chạy song song]
  X --> Q[pickQuestion: tối đa một câu hỏi]
  Q --> A[Trả lời bằng mẫu câu, thẻ tin, giả định, nút bấm]
  X -- bước đề xuất cam kết --> C[confirm.propose: thẻ xác nhận và token]
  C -- người dùng bấm Xác nhận --> G[confirm.execute: kiểm tra, ghi lịch hoặc tin, audit trong một transaction]
  A -. "viết lại nháp theo ý riêng" .-> K[callModel: composer, trả mẫu có ô trống]
```

Chế độ mock (chưa nhập model): `callModel` trả `no_model` trước khi ghi nhật ký, lượt chạy hoàn toàn bằng luật code và mẫu câu, giao diện ghi rõ đang ở mock. Vì không có lần gọi model nào nên mock không sinh dòng token nào.

### Các lớp code

```mermaid
flowchart LR
  UI[Giao diện React: chat, brief, kế hoạch, nhật ký, cài đặt] --> API[Route API: chỉ nhận localhost, che khóa và số trong mọi phản hồi]
  API --> T[turn.ts: điều phối lượt]
  T --> PL[planner.ts + rules.ts + extract.ts]
  T --> PB[plan.ts: danh mục bước, ngân sách]
  T --> EX[execute.ts: chạy DAG]
  EX --> BR[brief.ts]
  EX --> LS[listings.ts + rank.ts]
  EX --> CF[confirm.ts]
  PL --> LLM[llm.ts: callModel]
  LLM --> LOG[usage-log.ts: bảng calls, xuất nhật ký]
  BR & LS & CF & LOG --> DB[(SQLite)]
  LLM --> RAM[(RAM: model, key, epoch)]
```

Mọi lệnh ghi đi qua một khóa lượt (`withTurnLock` trong `runtime.ts`), nên hai yêu cầu không chen nhau. Reset không chờ khóa: nó tăng `epoch` và hủy request đang chạy; kết quả về muộn bị chặn bởi `assertEpoch` và không ghi được gì.

## 1. Nhớ user

### 1.1 Các tầng bộ nhớ

| Tầng | Chứa gì | Tồn tại bao lâu | Lưu ở đâu | Ai ghi | Ai đọc |
|---|---|---|---|---|---|
| Cấu hình model | Base URL, tên model, API key, chế độ tương thích (tên tham số token, có JSON mode không) | Tới khi bấm Xóa khóa, Reset hoặc tắt tiến trình. Đổi base URL thì key cũ bị xóa | **Chỉ RAM** của tiến trình backend (`rt().model`) | Route `/api/model` qua `setModel` | Chỉ `callModel` khi gửi request; giao diện chỉ nhận `hasKey` |
| Lượt đang chạy | Epoch, request đang bay, khóa lượt, token của thẻ vừa phát | Một lượt; token thẻ giữ trong RAM tới khi thẻ đổi hoặc Reset | RAM (`runtime.ts`, `issued` trong `turn.ts`) | `turn.ts`, `reset.ts` | `turn.ts` |
| Phiên | Lịch sử chat đã che (không có token thẻ), danh sách căn đang hiện, kế hoạch và trạng thái từng bước, thẻ xác nhận đang chờ | Tới Phiên mới (mã phiên đổi, thẻ đang chờ bị vô hiệu) hoặc Reset | SQLite: `messages`, `last_shown` (kèm `session_id`), `plans`, `confirmations` | `turn.ts`, `execute.ts`, `confirm.ts` | `turn.ts`, giao diện. Model không đọc lịch sử chat |
| Người dùng, dài hạn | Search Brief; các tin đã cho người dùng xem | Qua nhiều phiên với renter và owner. Với guest: xóa khi bấm Phiên mới. Reset xóa hết | SQLite: `brief(user_id, key)`, `known_listings(user_id, listing_id)` | Bước `brief.apply` và panel cập nhật tiêu chí. `turn.ts` ghi ID có thẻ khi lưu phản hồi | Executor, `turn.ts`, panel Search Brief. Model chỉ nhận **tên** các tiêu chí đã có, không nhận giá trị |
| Dữ liệu hệ thống | Tin đăng, địa điểm, lịch đã đặt, tin đã gửi, audit, nhật ký token, cài đặt (vai, giờ, mã nhiệm vụ) | Tới Reset hoặc nạp đè dữ liệu | SQLite: `listings`, `places`, `bookings`, `sent_messages`, `audit`, `calls`, `kv` | `listings.ts` (nạp), `confirm.ts` (cam kết), `llm.ts` (calls), `settings.ts` | Tin gốc chỉ `listings.ts` đọc; mọi nơi khác nhận bản đã che |

Mã người dùng: renter là `renter`, guest là `guest:<mã phiên>`, owner là `owner:<owner_id>`. Prototype chưa có đăng nhập nên chỉ có một renter.

### 1.2 Search Brief

Bảy tiêu chí: `areas`, `budget_max`, `budget_min`, `bedrooms`, `pets`, `commute_to`, `min_size`. Mỗi tiêu chí lưu:

| Trường | Ý nghĩa |
|---|---|
| `value` | Giá trị đã chuẩn hoá bằng code (số đồng, `{op: eq|gte, n}` cho phòng ngủ, danh sách khu vực, địa điểm) |
| `status` | `confirmed`, `inferred`, `missing`, `stale` |
| `source` | `kind` (chat hoặc manual), `session`, `turn`, `quote` (chữ gốc trong tin nhắn) |
| `updated_at`, `confirmed_at` | Thời điểm đổi gần nhất và thời điểm chốt |
| `conflict` | Giá trị mới đang mâu thuẫn với giá trị đã chốt, kèm chữ gốc; `null` nếu không có |

Bảng chuyển trạng thái (`applyOps` trong `brief.ts`):

| Đang có | Thao tác tới | Kết quả |
|---|---|---|
| bất kỳ | `clear` | `missing` |
| `missing` / `inferred` | `set` hoặc `replace`, có trích dẫn khớp tin nhắn | `confirmed`, ghi `confirmed_at` |
| `missing` / `inferred` | nói áng chừng với trích dẫn khớp | `inferred` |
| bất kỳ | thao tác thiếu trích dẫn hoặc trích dẫn không khớp | bỏ thao tác và hỏi làm rõ |
| `confirmed` | `set` giá trị khác (nói khác mà không nói là đổi) | Giữ giá trị cũ, ghi `conflict` |
| `confirmed` | `replace` (có chữ đổi, thay) | Giá trị mới |
| `confirmed` / `stale` | thao tác `inferred` cùng giá trị | Không đổi gì, không gia hạn ngày chốt |
| bất kỳ | sửa tay trên panel hoặc bấm nút tiêu chí | `confirmed`, xóa `conflict` |

`stale` không lưu xuống DB: khi đọc, tiêu chí `confirmed` chốt cách đây hơn 30 ngày được tính là `stale`. Tiêu chí `stale` vẫn được dùng để tìm, và câu trả lời ghi rõ "Đang dùng thông tin cũ ... ghi nhận ngày ...".

### 1.3 Câu ngắn dựa vào state nào

| Câu | State dùng | Xử lý |
|---|---|---|
| "Có căn nào mới không?" | `brief` và `known_listings` của người dùng | Luật code nhận ra (0 token), tìm theo brief đã lưu và chỉ hiện căn chưa từng có thẻ trong chat. Tin chỉ khớp bộ lọc, kể cả ID gộp, chưa được đánh dấu đã hiện. Không hỏi lại tiêu chí |
| "Căn thứ 2 đi" | `last_shown` của người dùng, kèm `session_id` | Luật code đọc số thứ tự, lấy căn thứ 2 của danh sách đang hiện. Danh sách thuộc phiên trước hoặc số vượt danh sách thì hỏi lại kèm nút chọn căn |
| "Tìm ở Gò Vấp, đặt căn thứ 2" | Kết quả xếp hạng mới của chính câu đó | Số thứ tự trong câu có tìm kiếm chỉ trỏ vào danh sách mới, không trỏ vào lịch sử |
| "OK", "đồng ý" khi đang có thẻ | Thẻ đang chờ của kế hoạch | Không cam kết; nhắc bấm nút Xác nhận trên thẻ |
| Chọn giờ "9h" khi đang chờ giờ | Các lựa chọn giờ đang chờ của kế hoạch | Khớp đúng một lựa chọn thì đi tiếp, không thì mở lại danh sách giờ |

### 1.4 Mâu thuẫn và inferred

- Thông tin mới khác giá trị đã chốt mà người dùng không nói rõ là đổi: giữ giá trị cũ, lưu giá trị mới vào `conflict`, hỏi một câu nêu cả hai giá trị, kèm hai nút chọn. Với ngân sách, kết quả tạm tìm theo mức thấp hơn và báo mức cao hơn có thêm bao nhiêu căn.
- `budget_min` lớn hơn `budget_max` cũng ghi thành mâu thuẫn trên `budget_min`.
- **Inferred không bao giờ tự thành confirmed.** Chỉ ba cách chốt: người dùng nói rõ giá trị (trích dẫn có trong tin nhắn), bấm nút tiêu chí, hoặc sửa tay trên panel. Nhắc lại một giá trị áng chừng không chốt và không gia hạn ngày chốt.

### 1.5 Dữ liệu cá nhân

- Không bao giờ vào bộ nhớ: API key (chỉ ở RAM, bị cắt khỏi mọi phản hồi API và nhật ký), số điện thoại đầy đủ và email trong tin nhắn của người dùng (che trước khi lưu `messages`), token thẻ xác nhận (DB chỉ lưu SHA-256).
- Không bao giờ gửi cho model: toàn bộ dữ liệu tin đăng (planner chỉ nhận tin nhắn đã che, tên tiêu chí đã có, loại câu hỏi đang chờ và số căn đang hiện; composer chỉ nhận yêu cầu viết của người dùng), lịch sử chat, số điện thoại.
- Số đầy đủ chỉ ra khỏi `listings.ts` trong một trường hợp: vai owner xem đúng tin của chính mình.
- Người dùng xem, sửa, xóa điều AI nhớ: panel Search Brief hiện từng tiêu chí kèm trạng thái, nguồn và thời điểm; có nút sửa, xóa từng tiêu chí và Xóa hết. Phiên mới xóa bộ nhớ của guest. Reset xóa mọi state. Giới hạn hiện tại: danh sách tin đã cho xem và lịch sử chat của renter chỉ xóa được bằng Reset.

Trường `contact.phone` luôn được che với người xem khác chủ tin. Dịch vụ dùng số đã biết để tìm cả dạng viết liền, cách, chấm và đầu +84 trong từng trường văn bản. Số nhận diện được giữ ba chữ số đầu và cuối khi còn phần ở giữa cần che. Số ngắn được che toàn bộ. Cùng quy tắc được dùng khi tin nhắn hoặc dữ liệu model lặp lại số liên hệ đã nạp.

## 2. Làm trước một bước

### 2.1 Việc tự làm mỗi lượt

Trước khi hỏi, executor chạy hết các bước an toàn mà yêu cầu cần: cập nhật brief, lọc và gộp tin trùng, tính quãng đường, chấm điểm và chọn số căn được yêu cầu (mặc định 3, giới hạn 1–10), lấy giờ trống của căn hạng 1, soạn nháp theo mẫu. Chỉ sau đó mới chọn tối đa một câu hỏi. Ví dụ thiếu khu vực: vẫn tìm theo phần đã có, báo "Đây là kết quả tạm", và hỏi khu vực kèm nút lấy từ các khu đang có kết quả.

### 2.2 Tầng rủi ro

| Tầng | Hành động | Cách chạy | Ở đâu trong code |
|---|---|---|---|
| Đọc | Tìm, lọc, xếp hạng, quãng đường, giờ trống, chi tiết căn | Tự làm | Công cụ `listings.*`, `rank.score`, `geo.distance` của executor |
| Nháp | Soạn tin nhắn theo mẫu, viết lại nháp theo ý người dùng | Tự làm, chỉ hiện trên màn hình | `message.renderTemplate`, composer |
| Cam kết với bên thứ ba | Đặt lịch xem, gửi tin cho chủ nhà | Bắt buộc thẻ xác nhận, người dùng bấm | `confirm.ts` |
| Tài chính, pháp lý | Đặt cọc, ký hợp đồng | Không làm. Chỉ trả hướng dẫn kiểm tra | Không có công cụ nào trong danh mục |

**Cổng chặn nằm ở `src/lib/confirm.ts`.** Executor không có công cụ `confirm.execute`: bước có `needs_confirmation: true` chỉ chuyển sang trạng thái chờ, không bao giờ được chạy. Đặt lịch hay gửi tin chỉ xảy ra khi route `/api/confirm` gọi `confirm.execute(id, token)`, và hàm này kiểm theo thứ tự:

1. Vai đang dùng là renter (`not_renter`).
2. Thẻ còn `pending` (`not_pending`), đúng phiên và đúng người (`wrong_owner`).
3. Token khớp SHA-256 đã lưu, so sánh thời gian hằng (`bad_token`).
4. Tham số đọc lại từ chính dòng trong DB, không lấy từ trình duyệt (`invalid_params`).
5. Tin còn hoạt động (`listing_inactive`), giá, địa chỉ, chủ không đổi so với lúc tạo thẻ (`listing_changed`).
6. Giờ còn trống (`slot_unavailable`).

Đạt hết thì đánh dấu thẻ `used`, ghi `bookings` hoặc `sent_messages` và `audit` trong cùng một transaction. Sửa tham số trên thẻ tạo thẻ mới với token mới, thẻ cũ thành `replaced`. Đổi vai, đổi đồng hồ, Phiên mới hoặc nạp dữ liệu làm mọi thẻ đang chờ thành `invalidated`. Mọi lần tạo, sửa, hủy, từ chối, thực thi đều ghi audit (đã che số, không ghi token).

### 2.3 Bước chuẩn bị mặc định theo giai đoạn

| Giai đoạn | Tự làm sẵn | Cần xác nhận | Prototype đã có |
|---|---|---|---|
| Khám phá | Cập nhật brief, lọc, gộp tin trùng, xếp số căn được yêu cầu, nêu giả định, gợi ý nới tiêu chí kèm số căn khi không có kết quả | Không | Có |
| Shortlist | So sánh các căn đã chọn kèm lý do, quãng đường ước tính, nhãn giá cũ, chi tiết từng căn, báo căn mới so với lần trước | Không | Có so sánh và tin mới; chưa có danh sách yêu thích lưu riêng |
| Liên hệ và xem nhà | Lấy giờ trống của căn hạng 1, soạn nháp tin nhắn, chỉ còn một giờ hợp lệ thì đưa thẳng thẻ | Đặt lịch xem, gửi tin cho chủ nhà | Có |
| Thương lượng | Tính giá tham chiếu từ các căn tương tự, soạn nháp đề nghị giá | Gửi đề nghị giá | Chưa làm (chỉ thiết kế, mục 2.4) |
| Đặt cọc | Hiện danh sách việc cần kiểm tra | Không có hành động nào; trợ lý không chuyển tiền | Chỉ có câu hướng dẫn (bước `deposit_guide`) |

### 2.4 Thiết kế thương lượng và đặt cọc (chưa làm)

**Thương lượng**, tầng cam kết:

- Bước code `market.compare` lấy các căn cùng khu, cùng số phòng, diện tích lệch không quá 15%, giá còn mới. Trả trung vị, khoảng giá và số căn so sánh. Dưới 3 căn thì nói rõ không đủ dữ liệu so sánh.
- Mức giá người dùng muốn đề nghị đọc bằng `money.ts`, không để model tính. Code không tự đề xuất mức thấp hơn mức người dùng đã nêu.
- Nháp đề nghị dùng mẫu câu có ô `{{gia_de_nghi}}`. Gửi đi là hành động mới `send_offer` trong `confirm.ts`, tham số `listing_id`, `offer_vnd`, `body`. Thẻ hiện cả giá đăng và giá đề nghị; sửa giá thì phải xác nhận lại.
- Replan khi chủ nhà đổi giá (snapshot đổi thì thẻ bị từ chối `listing_changed`).

**Đặt cọc**, tầng tài chính, pháp lý:

- Trợ lý không bao giờ nhận, giữ hay chuyển tiền, không điền số tài khoản. Không có công cụ thanh toán nào trong danh mục, nên kế hoạch không thể chứa bước đó.
- Việc tự làm: danh sách kiểm tra (xác minh chủ nhà, giấy tờ nhà, điều khoản hoàn cọc, biên nhận), đối chiếu giá và địa chỉ trên hợp đồng với tin đăng, nhắc nếu giá trên tin đã cũ hơn 30 ngày.
- Nếu sau này nối với cổng thanh toán: cần đăng nhập thật, người dùng tự gõ lại số tiền trên thẻ, xác nhận hai bước, và việc thanh toán diễn ra trên trang của nhà cung cấp, không qua model.

## 3. Hỏi đúng chỗ chưa rõ

### 3.1 Năm loại chưa rõ

| Loại | Phát hiện ở đâu | Ví dụ |
|---|---|---|
| Thiếu tiêu chí bắt buộc (`missing`) | `turn.ts` sau khi áp thao tác: `areas` hoặc `budget_max` còn `missing`; bước đặt lịch thiếu giờ | "Tìm căn 2 phòng ngủ" |
| Tham chiếu không rõ (`reference`) | `extract.readRef` và `turn.ts`: số thứ tự vượt danh sách, danh sách thuộc phiên trước | "Căn thứ 5" khi chỉ có 3 căn |
| Giá trị mơ hồ (`vague_value`) | `money.ts`, `dates.ts`, `extract.readValue`: đọc được nhưng ngoài khoảng hợp lý hoặc không đọc được; model báo tên tiêu chí chưa rõ | "1 tỏi 2" (1,2 tỷ, ngoài khoảng giá thuê) |
| Ý định mơ hồ (`intent`) | `rules.ts`: còn phần câu chưa hiểu, phủ định không chắc; khu vực không có trong dữ liệu; model trả `"intent"` | "Không phải Gò Vấp mà..." |
| Mâu thuẫn (`conflict`) | `brief.ts`: `set` khác giá trị đã chốt; `budget_min` > `budget_max` | Đã chốt 12 triệu, sau nói 10 triệu |

### 3.2 Chọn câu hỏi nào trước

`pickQuestion` trong `reply.ts` chọn đúng một câu theo thứ tự:

1. Chi tiết đang chặn một cam kết (giờ xem, ngày xem, xác nhận): người dùng đã muốn làm việc đó, thiếu chi tiết thì không làm được.
2. Mâu thuẫn: kết quả đang chạy theo giá trị tạm, hỏi để không tìm sai.
3. Tham chiếu: không biết căn nào thì không được đặt lịch hay gửi tin.
4. Thiếu tiêu chí bắt buộc: vẫn có kết quả tạm, nên đứng sau.
5. Còn lại (giá trị mơ hồ, ý định).

Các chỗ chưa rõ không được hỏi vẫn hiện thành dòng giả định ("Đang giữ 12 triệu; đề xuất 10 triệu còn chờ làm rõ"), mỗi dòng gắn với tiêu chí để sửa được trên panel.

Nút bấm nhanh luôn lấy từ dữ liệu thật:

| Câu hỏi | Nguồn nút |
|---|---|
| Giờ xem | Giờ trống thật của căn (`viewing_slots` trừ lịch đã đặt, sau thời điểm hiện tại); hết giờ thì đưa ngày khác của căn 1 hoặc cùng ngày ở căn 2, 3 |
| Mâu thuẫn | Hai giá trị: đã chốt và vừa nêu |
| Thiếu khu vực | 3 khu có nhiều căn khớp nhất trong kết quả tạm |
| Thiếu ngân sách | 3 mức giá thấp nhất trong kết quả tạm |
| Tham chiếu | Các căn trong danh sách đang hiện |
| Không có kết quả | Từng cách nới tiêu chí, kèm số căn sẽ có; mức ngân sách lấy từ giá có thật của các căn phù hợp gần nhất |

Server chỉ nhận lại nút đã từng đưa ra trong phiên, nên trình duyệt không tự chế được lựa chọn.

### 3.3 Ma trận rủi ro × độ chắc

| | Chắc chắn | Có giả định (inferred, stale, thiếu tiêu chí phụ, ngày không đọc được) | Không rõ đối tượng (thiếu khu vực/ngân sách, tham chiếu mơ hồ, mâu thuẫn) |
|---|---|---|---|
| Đọc, nháp | Làm luôn | Làm luôn, ghi rõ giả định, sửa được | Làm với phần đã rõ, ghi "kết quả tạm", hỏi một câu |
| Cam kết | Tạo thẻ, chờ bấm Xác nhận | Tạo thẻ hiện đủ tham số để người dùng kiểm (ví dụ ngày không đọc được thì tìm giờ trong 7 ngày tới và nói rõ) | Không tạo thẻ: bỏ bước đặt lịch, gửi tin khỏi kế hoạch, hỏi trước |
| Tài chính, pháp lý | Không làm | Không làm | Không làm |

### 3.4 Chuẩn hoá tiền và ngày

- Model chỉ trả **chữ gốc** (`quote`), ví dụ `"tối đa 12 triệu"`. Code kiểm chữ đó có thật trong tin nhắn rồi mới đổi ra số.
- Tiền: `src/lib/money.ts` (`parseMoney`): "10 củ", "12tr5", "mười lăm triệu", "1 tỏi 2", so sánh "ít hơn", "kém". Đọc theo từng từ, giữ dấu khi người dùng gõ có dấu để không lẫn "tám" với "tầm".
- Ngày giờ: `src/lib/dates.ts` (`parseWhen`): "thứ 7 này", "thứ 7 tuần sau", "t7", "mai 9h". Tính theo giờ Việt Nam (UTC+7) từ đồng hồ trong `settings.ts`, không theo múi giờ của máy. Số trần không bao giờ bị hiểu là ngày hay giờ.
- Test: `tests/money.test.ts`, `tests/dates.test.ts`.

## 4. Kế hoạch cho nhiệm vụ nhiều bước

### 4.1 Cách sinh kế hoạch

Model không viết kế hoạch. Planner (S0) chỉ trả thao tác và danh sách bước; `buildPlan` trong `plan.ts` chọn các bước cần từ **danh mục cố định S0–S8**, điền ngày, địa điểm, ngân sách và số căn rồi đánh số lại. `validatePlan` kiểm schema, mã trùng, vòng lặp, tham chiếu `$Sx` phải thuộc phụ thuộc, tổng ngân sách khớp. Kế hoạch sai thì không chạy.

S0 dùng chung 60 giây theo đồng hồ đo thời lượng cho lần đầu, lần thử tương thích và lần thử lại JSON. S0 báo lỗi khi có thao tác thiếu trích dẫn khớp. S1 vẫn nhận phần đã kiểm chứng để chuẩn bị kết quả đọc; yêu cầu đó dừng trước bước tạo cam kết. S3 lỗi thì trả tập khoảng cách rỗng. Khi S4 lỗi chấm điểm, executor xếp theo giá tăng dần và dùng danh sách dự phòng cho cả thẻ lẫn các bước sau. Thời lượng các bước code cục bộ được ghi để theo dõi; các ngưỡng của chúng là dự toán cho thao tác đồng bộ.

Code hiểu số căn yêu cầu từ số viết bằng chữ hoặc chữ số và thông báo giới hạn 1–10 khi cần chặn. Giá âm, kỳ tính tiền khác tháng và số lẻ thiếu đơn vị cần được làm rõ. Khoảng ngày giữ cả hai đầu; ngày quá khứ giữ cờ và chỉ đưa giờ thay thế để người dùng chọn. Khu vực không có trong dữ liệu được nêu tên, kèm gợi ý khu vực thật; nếu đúng một tên lệch một ký tự (kể cả đảo vị trí liền nhau) thì người dùng xác nhận trước khi áp. Hai cận ngân sách đảo ngược có nút chỉnh mỗi cận về cận kia, và tiêu chí thú cưng mâu thuẫn được hoãn áp dụng.

Khi người dùng nêu mốc ngoài `places`, câu trả lời giữ tên mốc và lý do thiếu dữ liệu, kể cả ở lượt đang ưu tiên hỏi ngân sách. Nếu câu hỏi đang làm rõ mốc, các nút lấy từ `places`.

```mermaid
flowchart LR
  S0[S0 planner: hiểu câu] --> S1[S1 brief.apply]
  S1 --> S2[S2 lọc và gộp trùng]
  S2 --> S3[S3 quãng đường]
  S2 --> S4[S4 xếp hạng theo số căn yêu cầu]
  S3 --> S4
  S4 --> S5[S5 giờ trống căn 1]
  S4 --> S6[S6 nháp tin nhắn]
  S5 --> S7[S7 thẻ xác nhận]
  S7 --> S8[S8 đặt lịch: chỉ qua confirm.ts]
```

### 4.2 Danh mục bước

| id | goal | agent | allowed_tools | depends_on | done_when | budget (vào/ra/lần gọi/ms) | needs_confirmation | on_failure |
|---|---|---|---|---|---|---|---|---|
| S0 | Đổi tin nhắn thành thao tác trên tiêu chí và danh sách bước | planner (`code` khi luật hiểu trọn câu, ngân sách 0) | không | — | `schema_valid_and_quotes_in_message` | 1.600 / 900 / 4 / 30.000 | không | Retry 1 lần với giới hạn ra lớn hơn trong cùng hạn; bỏ thao tác không có căn cứ |
| S1 | Cập nhật Search Brief từ thao tác, tiền và ngày do code chuẩn hoá | code | `brief.apply` | S0 | `every_op_applied_or_in_conflicts` | 0 / 0 / 0 / 500 | không | Báo lỗi áp dụng tiêu chí và giữ brief hiện có |
| S2 | Lọc tin đang hoạt động khớp brief và gộp tin trùng | code | `listings.search` | S1 | `all_match_hard_filters` | 0 / 0 / 0 / 1.000 | không | Rỗng: bỏ các bước sau, hỏi nới tiêu chí kèm số căn |
| S3 | Ước tính quãng đường tới địa điểm | code | `places.resolve`, `geo.distance` | S1, S2 | `distance_for_every_listing_or_place_unknown` | 0 / 0 / 0 / 500 | không | Không có địa điểm: xếp hạng không tính quãng đường, nói rõ |
| S4 | Chấm điểm, chọn tối đa số căn yêu cầu (mặc định 3), kèm lý do | code | `listings.get`, `rank.score` | S1, S2, S3 | `ranked_count_equals_min_of_limit_and_matches` | 0 / 0 / 0 / 500 | không | Hiện các căn khớp theo giá tăng dần |
| S5 | Lấy giờ trống của căn hạng 1 trong ngày yêu cầu | code | `listings.getSlots` | S4 | `all_slots_in_range` | 0 / 0 / 0 / 500 | không | Replan khi tin ngừng hoạt động |
| S6 | Soạn nháp tin nhắn theo mẫu, để trống ô giờ | code | `message.renderTemplate` | S1, S4 | `draft_has_time_slot_and_no_phone` | 0 / 0 / 0 / 500 | không | Bỏ nháp, người dùng tự viết |
| S7 | Tạo thẻ xác nhận đặt lịch đủ tham số | code | `confirm.propose` | S5 (chờ người dùng chọn giờ, `waits_for`) | `pending_confirmation_matches_params` | 0 / 0 / 0 / 500 | không | Giờ hết: lấy lại giờ trống và hỏi lại; replan khi tin ngừng hoạt động |
| S8 | Đặt lịch đúng theo thẻ đã xác nhận, ghi audit | code | `confirm.execute` (executor không có công cụ này; chỉ route xác nhận gọi) | S7 | `booking_equals_confirmed_params` | 0 / 0 / 0 / 1.000 | **có** | Không đặt, nêu lý do, cho tạo lại thẻ |

`inputs` và `output_schema` của từng bước nằm trong JSON (phụ lục). Bước nhận output bước trước qua tham chiếu như `$S4.ranked[0].id`; executor kiểm output theo `output_schema` và chạy hàm `done_when` trước khi đánh dấu xong.

Biến thể:

- Gửi tin: thêm hai bước sau S6, một bước tạo thẻ gửi tin (`confirm.propose`, tham số `listing_id`, `body`) và một bước gửi (`needs_confirmation: true`).
- Viết lại nháp theo ý người dùng: thêm một bước agent planner, tên agent khi gọi model là `composer`, ngân sách 500 vào, 300 ra, 1 lần gọi. Model trả mẫu có ô `{{ten_chu}}`, `{{thoi_gian}}`, `{{tin_dang}}`; code điền ô. Mẫu sai thì dùng mẫu cố định.
- Câu chỉ hỏi thông tin (chi tiết căn, đặt cọc, ngoài phạm vi) và câu hỏi tin mới không tạo kế hoạch, trả lời bằng code.

### 4.3 Cấp cả kế hoạch

- **Tổng ngân sách** = tổng ngân sách các bước. Câu mẫu: 1.600 token vào, 900 token ra, 2.500 tổng, tối đa 4 lần gọi.
- **Khi sắp vượt**: trước mỗi lần gọi, `callModel` từ chối nếu phần còn lại dưới 20% tổng, hết lượt gọi, hoặc không đủ cho ước lượng token vào hay mức ra tối đa của lần gọi đó. Khi bị từ chối, lượt chạy tiếp bằng luật code và mẫu câu, ghi giả định "Model chưa hiểu trọn câu". Panel kế hoạch hiện token đã dùng so với ngân sách và báo "gần hết ngân sách" từ 80%.
- **Song song và điểm đồng bộ**: S5 và S6 chạy song song (`Promise.allSettled`); điểm đồng bộ là câu trả lời, vì câu trả lời cần cả giờ trống và nháp. S3 không chạy song song với S4 vì S4 dùng quãng đường.
- **Rủi ro chính**: căn hạng 1 hết lịch ngày đã chọn; giá căn hạng 1 cũ hơn 30 ngày; model trả JSON sai hoặc bị cắt vì dùng nhiều token suy luận.
- **Replan** (tối đa 2 lần, `max_replans: 2`):
  - `listing_inactive`: tin ngừng hoạt động giữa chừng thì dựng lại kế hoạch với kết quả mới.
  - `criteria_changed`: người dùng đổi tiêu chí khi kế hoạch còn dở thì đóng kế hoạch cũ, dựng kế hoạch mới giữ ý định và ngày cũ. Quá 2 lần thì chỉ tìm và so sánh, phần đặt lịch dừng, kèm lời giải thích.
  - Giờ vừa chọn bị người khác đặt: không replan, mở lại danh sách giờ.

## 5. Tiết kiệm token

### 5.1 Các lớp cắt

Cột "ước lượng" là ước lượng thiết kế. Cột "đo được" lấy từ một lần chạy câu mẫu trên model thật (Phụ lục B) và bộ 30 câu. Chưa đo đối chứng bằng cách tắt từng lớp, nên không có số "tiết kiệm được" đo riêng cho mỗi lớp.

| Lớp cắt | Trong code | Ước lượng tiết kiệm so với gửi lịch sử và tin đăng | Đo được |
|---|---|---|---|
| Luật code xử lý câu ngắn, nút bấm, câu hỏi tin mới, câu hỏi thông tin | `rules.ts`, `turn.ts`; chỉ dùng luật khi hiểu trọn câu (không còn phần thừa, ≤60 ký tự, một mệnh đề) | Khoảng 1.000 token mỗi lượt xuống 0 | Câu mẫu: lượt chọn giờ và lượt xác nhận không gọi model. Bộ 30 câu: 23 lần gọi |
| Tên tiêu chí thay lịch sử chat | Planner nhận `{known, pending, shown, message}` | Khoảng 40 token thay vì 1.000–3.000 | Cả lần gọi planner của câu mẫu là 366 token vào |
| Không gửi tin đăng cho model | Planner và composer không nhận dữ liệu tin đăng | 20 tin khoảng 5.000 token xuống 0 | Trong 366 token vào không có tin đăng nào |
| Kế hoạch do code bung ra | `buildPlan` từ danh mục cố định | Bớt khoảng 1.500 token ra | Planner trả 150 token; kế hoạch 9 bước do code dựng tốn 0 token |
| Câu trả lời và nháp bằng mẫu | `replyFor`, `renderDraft` | Bớt 300–500 token ra và một lần gọi mỗi lượt | Câu mẫu: cả nhiệm vụ 1 lần gọi; câu trả lời và nháp không tốn token |
| Đầu ra JSON ngắn, giới hạn cứng | Planner `maxOutput` 300, retry 600; composer 300 | Chặn đầu ra dài | 150 token ra, không phải retry |
| Prompt hệ thống ngắn, cố định, đứng trước | Hằng `system` trong `planner.ts` | Tận dụng cache nếu nhà cung cấp hỗ trợ; số cached ghi riêng | Số cached: 0 |
| Dừng sớm theo ngân sách | Kiểm ngân sách trong `callModel` | Không gọi khi phần còn lại dưới 20% | Câu mẫu dùng 516/2.500 token, chưa chạm ngưỡng |

Không dùng "model nhỏ cho việc đơn giản": giám khảo chọn một model, và việc đơn giản đã chạy bằng code, không gọi model.

Câu mẫu cần 1 lần gọi planner khi model trả đúng ngay; tối đa 2 lần nếu phải retry. Lần chạy thật: 1 lần gọi, 366 token vào, 150 token ra, 516 token tổng.

### 5.2 Đánh đổi và ngưỡng chất lượng

| Chỗ cắt | Có thể làm giảm chất lượng | Cách giữ |
|---|---|---|
| Luật code thay model | Hiểu sai câu lạ | Chỉ dùng luật khi hiểu **trọn** câu; còn phần chưa hiểu thì gọi model |
| Không gửi lịch sử | Model mất ngữ cảnh câu trước | Gửi tên tiêu chí đã có, loại câu hỏi đang chờ, số căn đang hiện; tham chiếu số thứ tự giải bằng code |
| Không gửi tin đăng | Không trả lời được câu hỏi tự do về căn | Trả lời từ trường có cấu trúc, còn lại hiện mô tả đã che |
| Mẫu câu thay model viết | Câu trả lời khô | Mẫu theo từng tình huống; có composer khi người dùng muốn viết khác |
| Giới hạn đầu ra 300 | Model dùng token suy luận bị cắt | Retry một lần với 600; vẫn hỏng thì dùng luật code |
| Prompt ngắn | Model hiểu sai thao tác | Bộ 30 câu có đáp án; chỉ giữ lần cắt prompt khi không giảm số câu đúng |

Ngưỡng của bộ đánh giá (`tests/eval/`): hành động đúng 100%, brief đúng ≥90%, không vượt ngân sách, không lỗi thực thi. Trên `gpt-6.2-sol` (2026-12-17): brief 30/30, hành động 30/30, câu hỏi 26/30, không vượt ngân sách; 23 lần gọi, 6.866 token vào, 2.565 token ra.

## 6. Hướng nâng cấp

- Nhiều người dùng: thêm đăng nhập, `user_id` lấy từ phiên đăng nhập thay cho mã cố định `renter`.
- Dữ liệu lớn: chuyển SQLite sang PostgreSQL, thêm chỉ mục theo khu vực, giá, số phòng; giữ nguyên ranh giới `listings.ts`.
- Nhiều tiến trình: khóa lượt và key đang ở RAM của một tiến trình; chạy nhiều bản thì cần khóa theo người dùng và nơi giữ key ngắn hạn (vẫn không ghi đĩa).
- Bản đồ thật: thay `geo.distance` (đường chim bay × 1,3) bằng API bản đồ, giữ nhãn "ước tính" khi API lỗi.

## Phụ lục A. Kế hoạch JSON của nhiệm vụ mẫu (chạy thật)

Bản lịch sử, lấy từ trường `tasks[].plan` của nhật ký xuất ra sau khi gửi đúng câu mẫu cho model thật `gpt-6.2-sol` ngày 2026-12-17, giờ đặt `2026-12-17 09:00`, mã nhiệm vụ `T1`. Một script gọi API của app gửi câu mẫu, chọn giờ xem ngày thứ 7 19/12 và xác nhận thẻ đặt lịch (đặt lịch mô phỏng).

```json
{
  "plan_id": "8907b084-4326-4204-84db-be0166c900ae",
  "task_id": "T1",
  "goal": "Tìm 3 căn thuê tốt nhất ở Bình Thạnh hoặc Phú Nhuận, so sánh quãng đường tới Chợ Bến Thành, đặt lịch xem căn tốt nhất ngày 2026-12-19 và soạn nháp tin nhắn cho chủ nhà",
  "now": "2026-12-17T09:00:00+07:00",
  "budget": {
    "input_tokens": 1600,
    "output_tokens": 900,
    "total_tokens": 2500,
    "model_calls": 4,
    "near_limit": "Còn dưới 20% hoặc không đủ cho lần gọi kế thì không gọi model nữa, dùng luật code và mẫu câu"
  },
  "parallel_groups": [
    [
      "S5",
      "S6"
    ]
  ],
  "sync_points": [
    {
      "after": [
        "S5",
        "S6"
      ],
      "at": "reply",
      "reason": "Câu trả lời cần cả khung giờ và nháp tin nhắn"
    }
  ],
  "risks": [
    "Căn hạng 1 hết lịch trong ngày đã chọn",
    "Giá của căn hạng 1 đã cũ hơn 30 ngày",
    "Model trả JSON sai hoặc bị cắt vì dùng nhiều token suy luận"
  ],
  "replan_when": [
    "listing_inactive",
    "criteria_changed"
  ],
  "max_replans": 2,
  "subtasks": [
    {
      "id": "S0",
      "goal": "Đổi tin nhắn thành thao tác trên tiêu chí và danh sách bước",
      "agent": "planner",
      "allowed_tools": [],
      "inputs": {
        "message": "$turn.masked_message",
        "known_criteria": "$brief.keys",
        "pending_question": "$session.pending_question_type",
        "shown_count": "$user.last_shown.length"
      },
      "output_schema": {
        "type": "object",
        "required": [
          "ops",
          "steps",
          "unclear"
        ],
        "properties": {
          "ops": {
            "type": "array",
            "items": {
              "type": "object",
              "required": [
                "op",
                "key",
                "quote"
              ],
              "properties": {
                "op": {
                  "enum": [
                    "set",
                    "replace",
                    "add",
                    "clear"
                  ]
                },
                "key": {
                  "enum": [
                    "areas",
                    "budget_max",
                    "budget_min",
                    "bedrooms",
                    "pets",
                    "commute_to",
                    "min_size"
                  ]
                },
                "quote": {
                  "type": "string"
                }
              }
            }
          },
          "steps": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "unclear": {
            "type": "array",
            "items": {
              "type": "string"
            }
          }
        }
      },
      "depends_on": [],
      "done_when": {
        "check": "schema_valid_and_quotes_in_message",
        "args": {}
      },
      "budget": {
        "input_tokens": 1600,
        "output_tokens": 900,
        "model_calls": 4,
        "timeout_ms": 30000
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 1,
        "fallback": "Dùng luật code và nói rõ phần đã hiểu",
        "replan_when": null
      }
    },
    {
      "id": "S1",
      "goal": "Cập nhật Search Brief từ các thao tác, tiền và ngày do code chuẩn hoá",
      "agent": "code",
      "allowed_tools": [
        "brief.apply"
      ],
      "inputs": {
        "ops": "$S0.ops"
      },
      "output_schema": {
        "type": "object",
        "required": [
          "brief",
          "conflicts",
          "assumptions"
        ],
        "properties": {
          "brief": {
            "type": "object"
          },
          "conflicts": {
            "type": "array",
            "items": {
              "type": "object"
            }
          },
          "assumptions": {
            "type": "array",
            "items": {
              "type": "string"
            }
          }
        }
      },
      "depends_on": [
        "S0"
      ],
      "done_when": {
        "check": "every_op_applied_or_in_conflicts",
        "args": {}
      },
      "budget": {
        "input_tokens": 0,
        "output_tokens": 0,
        "model_calls": 0,
        "timeout_ms": 500
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "Giữ brief cũ và hỏi lại tiêu chí không đọc được",
        "replan_when": null
      }
    },
    {
      "id": "S2",
      "goal": "Lọc tin đang hoạt động khớp brief và gộp tin trùng",
      "agent": "code",
      "allowed_tools": [
        "listings.search"
      ],
      "inputs": {
        "brief": "$S1.brief"
      },
      "output_schema": {
        "type": "object",
        "required": [
          "matches",
          "merged",
          "unknown_pet_count"
        ],
        "properties": {
          "matches": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "merged": {
            "type": "object"
          },
          "unknown_pet_count": {
            "type": "integer"
          }
        }
      },
      "depends_on": [
        "S1"
      ],
      "done_when": {
        "check": "all_match_hard_filters",
        "args": {}
      },
      "budget": {
        "input_tokens": 0,
        "output_tokens": 0,
        "model_calls": 0,
        "timeout_ms": 1000
      },
      "needs_confirmation": false,
      "when_empty": {
        "skip": [
          "S3",
          "S4",
          "S5",
          "S6",
          "S7",
          "S8"
        ],
        "ask": "Nói rõ chưa có căn khớp, tính số căn khi nới từng tiêu chí và đưa thành nút bấm"
      },
      "on_failure": {
        "max_retries": 0,
        "fallback": "Báo không đọc được dữ liệu tin đăng, giữ nguyên brief",
        "replan_when": null
      }
    },
    {
      "id": "S3",
      "goal": "Ước tính quãng đường từ mỗi căn khớp tới Chợ Bến Thành",
      "agent": "code",
      "allowed_tools": [
        "places.resolve",
        "geo.distance"
      ],
      "inputs": {
        "listing_ids": "$S2.matches",
        "place": "$S1.brief.commute_to"
      },
      "output_schema": {
        "type": "object",
        "required": [
          "place_id",
          "distances_km",
          "estimated"
        ],
        "properties": {
          "place_id": {
            "type": [
              "string",
              "null"
            ]
          },
          "distances_km": {
            "type": "object",
            "additionalProperties": {
              "type": "number"
            }
          },
          "estimated": {
            "const": true
          }
        }
      },
      "depends_on": [
        "S1",
        "S2"
      ],
      "done_when": {
        "check": "distance_for_every_listing_or_place_unknown",
        "args": {}
      },
      "budget": {
        "input_tokens": 0,
        "output_tokens": 0,
        "model_calls": 0,
        "timeout_ms": 500
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "Báo chưa có dữ liệu địa điểm, xếp hạng không tính quãng đường",
        "replan_when": null
      }
    },
    {
      "id": "S4",
      "goal": "Chấm điểm, chọn tối đa 3 căn và lập bảng so sánh kèm lý do",
      "agent": "code",
      "allowed_tools": [
        "listings.get",
        "rank.score"
      ],
      "inputs": {
        "listing_ids": "$S2.matches",
        "distances_km": "$S3.distances_km",
        "brief": "$S1.brief",
        "limit": 3
      },
      "output_schema": {
        "type": "object",
        "required": [
          "ranked"
        ],
        "properties": {
          "ranked": {
            "type": "array",
            "maxItems": 3,
            "items": {
              "type": "object",
              "required": [
                "id",
                "score",
                "reasons",
                "stale_price"
              ],
              "properties": {
                "id": {
                  "type": "string"
                },
                "score": {
                  "type": "number"
                },
                "reasons": {
                  "type": "array",
                  "items": {
                    "type": "string"
                  }
                },
                "stale_price": {
                  "type": "boolean"
                }
              }
            }
          }
        }
      },
      "depends_on": [
        "S1",
        "S2",
        "S3"
      ],
      "done_when": {
        "check": "ranked_count_equals_min_of_limit_and_matches",
        "args": {
          "limit": 3
        }
      },
      "budget": {
        "input_tokens": 0,
        "output_tokens": 0,
        "model_calls": 0,
        "timeout_ms": 500
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "Hiện các căn khớp theo giá tăng dần",
        "replan_when": null
      }
    },
    {
      "id": "S5",
      "goal": "Lấy các khung giờ xem còn trống của căn hạng 1 trong ngày 2026-12-19",
      "agent": "code",
      "allowed_tools": [
        "listings.getSlots"
      ],
      "inputs": {
        "listing_id": "L014",
        "from": "2026-12-19",
        "to": "2026-12-19"
      },
      "output_schema": {
        "type": "object",
        "required": [
          "listing_id",
          "slots"
        ],
        "properties": {
          "listing_id": {
            "type": "string"
          },
          "slots": {
            "type": "array",
            "items": {
              "type": "string",
              "format": "date-time"
            }
          }
        }
      },
      "depends_on": [
        "S4"
      ],
      "done_when": {
        "check": "all_slots_in_range",
        "args": {
          "from": "2026-12-19",
          "to": "2026-12-19"
        }
      },
      "budget": {
        "input_tokens": 0,
        "output_tokens": 0,
        "model_calls": 0,
        "timeout_ms": 500
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "Báo không đọc được lịch, giữ kết quả so sánh",
        "replan_when": "listing_inactive"
      }
    },
    {
      "id": "S6",
      "goal": "Soạn nháp tin nhắn cho chủ căn hạng 1 theo mẫu, để trống ô giờ xem",
      "agent": "code",
      "allowed_tools": [
        "message.renderTemplate"
      ],
      "inputs": {
        "listing_id": "L007",
        "brief": "$S1.brief"
      },
      "output_schema": {
        "type": "object",
        "required": [
          "listing_id",
          "draft"
        ],
        "properties": {
          "listing_id": {
            "type": "string"
          },
          "draft": {
            "type": "string",
            "maxLength": 600
          }
        }
      },
      "depends_on": [
        "S1",
        "S4"
      ],
      "done_when": {
        "check": "draft_has_time_slot_and_no_phone",
        "args": {}
      },
      "budget": {
        "input_tokens": 0,
        "output_tokens": 0,
        "model_calls": 0,
        "timeout_ms": 500
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "Bỏ nháp, báo người dùng tự viết trên thẻ gửi tin",
        "replan_when": null
      }
    },
    {
      "id": "S7",
      "goal": "Tạo thẻ xác nhận đặt lịch với đủ tham số",
      "agent": "code",
      "allowed_tools": [
        "confirm.propose"
      ],
      "inputs": {
        "listing_id": "L014",
        "slot": "2026-12-19T15:00:00+07:00"
      },
      "output_schema": {
        "type": "object",
        "required": [
          "confirmation_id",
          "params"
        ],
        "properties": {
          "confirmation_id": {
            "type": "string"
          },
          "params": {
            "type": "object",
            "required": [
              "action",
              "listing_id",
              "slot"
            ],
            "properties": {
              "action": {
                "const": "book_viewing"
              },
              "listing_id": {
                "type": "string"
              },
              "slot": {
                "type": "string",
                "format": "date-time"
              }
            }
          }
        }
      },
      "depends_on": [
        "S5"
      ],
      "waits_for": {
        "input": "slot",
        "options": {
          "listing_id": "$S5.listing_id",
          "slots": "$S5.slots"
        },
        "preferred_time": null,
        "auto_fill_when_single": true,
        "when_empty": "Hỏi một câu: ngày khác của căn hạng 1, hoặc đúng ngày đó ở căn hạng 2, 3. Mỗi lựa chọn gồm listing_id và slot; chọn xong thì soạn lại nháp của S6 theo lựa chọn đó"
      },
      "done_when": {
        "check": "pending_confirmation_matches_params",
        "args": {}
      },
      "budget": {
        "input_tokens": 0,
        "output_tokens": 0,
        "model_calls": 0,
        "timeout_ms": 500
      },
      "needs_confirmation": false,
      "on_failure": {
        "max_retries": 0,
        "fallback": "Lấy lại lịch trống rồi hỏi giờ khác",
        "replan_when": "listing_inactive"
      }
    },
    {
      "id": "S8",
      "goal": "Đặt lịch xem đúng theo thẻ đã xác nhận và ghi audit",
      "agent": "code",
      "allowed_tools": [
        "confirm.execute"
      ],
      "inputs": {
        "confirmation_id": "$S7.confirmation_id"
      },
      "output_schema": {
        "type": "object",
        "required": [
          "booking_id",
          "audit_id"
        ],
        "properties": {
          "booking_id": {
            "type": "string"
          },
          "audit_id": {
            "type": "string"
          }
        }
      },
      "depends_on": [
        "S7"
      ],
      "done_when": {
        "check": "booking_equals_confirmed_params",
        "args": {}
      },
      "budget": {
        "input_tokens": 0,
        "output_tokens": 0,
        "model_calls": 0,
        "timeout_ms": 1000
      },
      "needs_confirmation": true,
      "on_failure": {
        "max_retries": 0,
        "fallback": "Không đặt, nêu lý do và tạo thẻ mới nếu người dùng muốn",
        "replan_when": "listing_inactive"
      }
    }
  ]
}
```

## Phụ lục B. Nhật ký token của nhiệm vụ mẫu (chạy thật)

Cùng lượt chạy ngày 2026-12-17 với Phụ lục A. Trường `plan` tóm tắt kế hoạch T1 có đầy đủ ở Phụ lục A. Thời lượng, trạng thái và số token giữ nguyên theo bản ghi lịch sử (`usage_source: "provider"`). Bản sửa ngày 2026-12-18 chưa đo lại trên model thật.

```json
{
  "run_id": "069dd9ac-7d54-412a-b765-d18bd5025a41",
  "model": "gpt-6.2-sol",
  "provider_host": "api.shopaikey.com",
  "tasks": [
    {
      "task_id": "T1",
      "duration_ms": 5753,
      "plan": {
        "plan_id": "8907b084-4326-4204-84db-be0166c900ae",
        "task_id": "T1",
        "goal": "Tìm 3 căn thuê tốt nhất ở Bình Thạnh hoặc Phú Nhuận, so sánh quãng đường tới Chợ Bến Thành, đặt lịch xem căn tốt nhất ngày 2026-12-19 và soạn nháp tin nhắn cho chủ nhà",
        "now": "2026-12-17T09:00:00+07:00",
        "budget": {
          "input_tokens": 1600,
          "output_tokens": 900,
          "total_tokens": 2500,
          "model_calls": 4,
          "near_limit": "Còn dưới 20% hoặc không đủ cho lần gọi kế thì không gọi model nữa, dùng luật code và mẫu câu"
        },
        "note": "Kế hoạch đầy đủ của chính lượt chạy này ở Phụ lục A."
      },
      "previous_plans": [],
      "subtasks": [
        {
          "id": "S0",
          "status": "done",
          "tokens_used": 516,
          "token_budget": 2500
        },
        {
          "id": "S1",
          "status": "done",
          "tokens_used": 0,
          "token_budget": 0
        },
        {
          "id": "S2",
          "status": "done",
          "tokens_used": 0,
          "token_budget": 0
        },
        {
          "id": "S3",
          "status": "done",
          "tokens_used": 0,
          "token_budget": 0
        },
        {
          "id": "S4",
          "status": "done",
          "tokens_used": 0,
          "token_budget": 0
        },
        {
          "id": "S5",
          "status": "done",
          "tokens_used": 0,
          "token_budget": 0
        },
        {
          "id": "S6",
          "status": "done",
          "tokens_used": 0,
          "token_budget": 0
        },
        {
          "id": "S7",
          "status": "done",
          "tokens_used": 0,
          "token_budget": 0
        },
        {
          "id": "S8",
          "status": "done",
          "tokens_used": 0,
          "token_budget": 0
        }
      ],
      "calls": [
        {
          "call_id": "af24a123-6f95-4e01-9770-112599675c56",
          "task_id": "T1",
          "turn": 1,
          "plan_id": "8907b084-4326-4204-84db-be0166c900ae",
          "subtask_id": "S0",
          "agent": "planner",
          "purpose": "plan",
          "model": "gpt-6.2-sol",
          "provider_host": "api.shopaikey.com",
          "status": "ok",
          "input_tokens": 366,
          "cached_input_tokens": 0,
          "output_tokens": 150,
          "usage_source": "provider",
          "retry_of": null,
          "latency_ms": 5666
        }
      ],
      "totals": {
        "calls": 1,
        "input_tokens": 366,
        "output_tokens": 150,
        "total_tokens": 516
      }
    }
  ]
}
```
