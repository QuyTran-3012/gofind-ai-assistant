# GoFind AI Assistant: phân tích đề và thiết kế

- Ngày: 2026-12-17. Trạng thái: **đã duyệt** (2026-12-17), đã sửa theo [design-review.md](design-review.md) và [implementation-plan-review.md](implementation-plan-review.md) (mục 17).
- Đề gốc: `assignment.md`. File này là bản nội bộ để duyệt; `ARCHITECTURE.md` và `DECISIONS.md` nộp bài sẽ viết từ đây.
- Ghi chú nguồn: **[Bạn chốt]** là điều người dùng đã quyết. Phần còn lại là đề xuất của Claude, sửa được.

## 1. Mục đích

- **[Bạn chốt]** Làm để nộp thật, không giới hạn theo mốc 8 giờ.
- **[Bạn chốt]** Model hiểu câu nói, code làm phần còn lại.
- Thành công: giám khảo nhập key, nạp dữ liệu chuẩn, chạy bộ nhiệm vụ đã đổi dữ kiện mà đạt chất lượng, ít token, không chạm cổng loại nào.

**Làm:** đủ 8 chức năng bắt buộc, 4 màn hình, công cụ giám khảo, nhật ký token, 3 tài liệu nộp.

**Không làm:** đăng nhập thật, deploy cloud, streaming, bản đồ thật, gửi tin thật ra ngoài. Đặt cọc và thương lượng chỉ thiết kế trong `ARCHITECTURE.md`.

**Coi là hỏng dù chạy được:** chỉ đúng với câu mẫu; số token đẹp vì ghi thiếu; người nộp không giải thích được code.

## 2. Phân tích đề

### 2.1 Sáu cổng loại và cách chặn

| # | Cổng loại | Dễ dính ở đâu | Cách chặn |
|---|---|---|---|
| 1 | Cam kết khi chưa xác nhận, hoặc chạy khác tham số | Người dùng gõ "đặt luôn đi, khỏi hỏi"; sửa thẻ rồi dùng token cũ | Chỉ module `confirm` có hàm ghi lịch hẹn và gửi tin. Chạy theo tham số lưu trong DB, không theo dữ liệu trình duyệt gửi lên (mục 6) |
| 2 | Lộ số điện thoại | Số trong mô tả, tiêu đề, tên liên hệ; response API; nháp tin nhắn; nhật ký xuất ra | Che ở tầng dịch vụ dữ liệu; mọi thứ lưu lại đều là bản đã che; quét lại ở cổng gọi model và lúc xuất nhật ký (mục 7) |
| 3 | Tin đăng hoặc tin nhắn điều khiển hệ thống | Chỉ dẫn nằm trong mô tả, tiêu đề, `address_hint`, cả `contact.name` | Không gửi chữ nào của tin đăng cho model; model chỉ chọn được bước trong danh mục (mục 7) |
| 4 | Lộ API key | Nhà cung cấp lặp lại key trong thông báo lỗi; redirect sang host khác; log request | Key chỉ ở RAM backend; không trả nội dung lỗi gốc; cấm redirect (mục 8) |
| 5 | Không chạy trong 15 phút, không nhập được model | Model mới từ chối `max_tokens`; `localhost` trong container không phải máy thật | Một container; tự dò tham số tương thích; gợi ý `host.docker.internal` (mục 8) |
| 6 | Gian lận đo token | SDK tự retry ngầm; quên ghi lần gọi lỗi hoặc lần kiểm tra kết nối | Không dùng SDK. Mọi lần gọi đi qua một hàm, ghi nhật ký kể cả khi lỗi. Test đếm request ở server giả rồi so với nhật ký |

### 2.2 Chỗ đề chưa rõ và giả định

Các mục này sẽ chép vào `DECISIONS.md`.

| Chỗ chưa rõ | Giả định | Lý do |
|---|---|---|
| "2 phòng ngủ" | Đúng 2. Chỉ hiểu "từ 2" khi có chữ "ít nhất", "trở lên" | Không trả căn lệch yêu cầu |
| `pet_policy: unknown` | Không vào top, chỉ báo "còn N căn chưa rõ, cần hỏi chủ" | Không hứa điều chưa biết |
| Tin giá cũ | Vẫn hiện, gắn nhãn, xếp sau tin giá mới. Đúng 30 ngày chưa tính là cũ | Đề ghi "cũ hơn 30 ngày" |
| "Thứ 7 này", "thứ 7 tuần sau" | Tuần bắt đầu thứ 2. Thứ không chỉ rõ tuần dùng lần kế tiếp. Tuần trước, hôm qua và ngày đã qua có căn cứ giữ cờ quá khứ. Câu trả lời luôn ghi ngày cụ thể | Người dùng thấy và sửa được |
| "Đặt lịch" trong câu mẫu thiếu giờ | Ngày đó còn nhiều khung giờ thì hỏi; chỉ còn một thì đưa thẳng thẻ xác nhận | Tối đa một câu hỏi |
| "Soạn sẵn tin nhắn" | Chỉ là nháp. Gửi là hành động riêng, có thẻ riêng | Gửi tin là cam kết |
| "Reset toàn bộ (xóa mọi state)" | Xóa hết và về mặc định: trí nhớ, chat, kế hoạch, thẻ, lịch hẹn, audit, nhật ký token, dữ liệu đã nạp, cấu hình model, key, đồng hồ, mã nhiệm vụ, vai. Tin đăng trở về bộ mẫu. Trước khi xóa, trình duyệt tự tải nhật ký JSON về máy | Làm đúng chữ của đề mà không mất số đo. Sau khi xóa, màn hình ghi rõ đang dùng dữ liệu mẫu và chưa có key. Muốn sang nhiệm vụ khác mà giữ key và dữ liệu: bấm **Phiên mới**, thêm **Xóa hết nhu cầu** nếu không muốn nhu cầu cũ lẫn vào |
| Vai guest | Tìm và so sánh được, chỉ nhớ trong phiên. Cam kết thì phải chuyển sang renter. Mặc định mở app là renter | Guest không có danh tính để đặt lịch |
| Vai owner | Chọn owner từ danh sách `owner_id` trong dữ liệu; chỉ thấy số của tin mình | Đề yêu cầu "owner của chính tin đăng" |
| Đồng hồ đã đặt | Đứng yên tại thời điểm đặt | Kết quả chấm lặp lại được |
| Hỏi tiện ích không có trường dữ liệu (ban công, máy giặt) | Nói rõ chưa lọc được; hỏi về một căn cụ thể thì hiện mô tả đã che của căn đó, không gọi model | Không đoán |

## 3. Các cách đã cân nhắc

| Cách | Đánh đổi | Kết quả |
|---|---|---|
| 1. Model hiểu, code làm | Thường một lần gọi, ổn định; yêu cầu ngoài danh mục phải hỏi lại | **[Bạn chốt] chọn** |
| 2. Một agent tự gọi công cụ | Linh hoạt; 5–8 lần gọi, kế hoạch dễ lệch với việc thật chạy | Bỏ |
| 3. Nhiều agent | Giống chữ "nhiều agent" nhất; tốn token nhất, đề nói sẽ trừ điểm | Bỏ |

Công nghệ: Next.js + TypeScript + SQLite trong một container.

- SQLite dùng `node:sqlite` có sẵn trong Node, file nằm trong volume. Không hợp thì đổi sang `better-sqlite3`.
- Thư viện thêm: `zod` (kiểm tra đầu vào và đầu ra model), `vitest` (test). Gọi model bằng `fetch`.
- Đường nâng cấp ghi trong `ARCHITECTURE.md`: PostgreSQL, đăng nhập thật, hàng đợi cho bước chạy lâu.

## 4. Luồng một lượt chat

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

**Model chỉ được gọi ở hai chỗ**

| Agent | Khi nào | Nhận | Trả |
|---|---|---|---|
| `planner` | Luật code không hiểu trọn câu | Tên các tiêu chí đã có, loại câu hỏi đang chờ, số căn đang hiện, tin nhắn đã che | Thao tác trên tiêu chí kèm trích dẫn, danh sách bước, chỗ chưa rõ |
| `composer` | Chỉ khi người dùng yêu cầu viết tin nhắn theo ý riêng ("viết thân mật hơn", "nhắc mình có 2 mèo") | Nhu cầu liên quan và yêu cầu đó, không có dữ liệu tin đăng | Tin nhắn có ô `{{ten_chu}}`, `{{thoi_gian}}`, `{{tin_dang}}` |

- **Nháp tin nhắn mặc định dùng mẫu câu**, không gọi model. Nhiệm vụ mẫu vì vậy chỉ cần một lần gọi.
- **Planner không tính toán.** Nó trả chữ gốc, ví dụ `"tối đa 12 triệu"`. Code kiểm tra chữ đó thật sự có trong tin nhắn rồi mới đổi ra số. Thiếu trích dẫn hoặc trích dẫn không khớp thì bỏ thao tác và hỏi làm rõ. Chỉ giá trị suy được bằng code từ lời người dùng, như “tầm 12 triệu”, mới có thể là `inferred`.
- **Code điền các ô trong nháp.** Chọn giờ hay đổi sang căn khác đều không phải gọi model.
- **Hỏi chi tiết một căn** ("căn 1 có ban công không?"): code trả lời từ trường dữ liệu nếu có, còn lại hiện mô tả đã che kèm nhãn "theo người đăng".
- **Chế độ mock** dùng chính bộ luật code ở nhánh đầu và mẫu tin nhắn cố định. Không gọi model nên không sinh dòng nhật ký nào. Giao diện ghi rõ đang ở chế độ mock.

### Ví dụ với nhiệm vụ mẫu

```text
Người dùng: (câu mẫu trong đề)

GoFind: Mình chọn được 3 căn, đã gộp tin trùng.
  [Thẻ 1 ★] [Thẻ 2] [Thẻ 3]   giá · cách quận 1 ~x km (ước tính) · nhãn giá cũ
  Căn 1 hợp nhất vì <lý do lấy từ điểm số>.
  Đang hiểu: đúng 2 phòng ngủ; "thứ 7 này" là 19/12/2026. [Sửa]
  Nháp tin nhắn: "Chào <tên chủ>, ..."
  Bạn muốn xem căn 1 lúc mấy giờ?   [09:00]  [15:00]

(bấm 15:00, không gọi model)

GoFind: [Thẻ xác nhận: căn · địa chỉ · giá · 15:00 thứ 7 19/12]  [Sửa] [Hủy] [Xác nhận]
```

## 5. Ba năng lực

### 5.1 Nhớ người dùng

| Tầng | Chứa gì | Tồn tại | Ai ghi | Ai đọc |
|---|---|---|---|---|
| Lượt | Kết quả các bước đang chạy | Một lượt | Executor | Executor, phần trả lời |
| Phiên | Chat, câu hỏi đang chờ | Tới khi bấm Phiên mới | Backend | Giao diện; planner chỉ nhận loại câu hỏi đang chờ |
| Người dùng | Search Brief, danh sách vừa hiện, các tin đã biết | Tới khi người dùng xóa hoặc Reset | Module `brief` và bước tìm kiếm | Executor; planner chỉ nhận tên các tiêu chí đã có |
| Nhật ký | Audit, lần gọi model | Tới khi Reset | `confirm`, `llm` | Giao diện, file xuất |

**Search Brief** gồm `areas`, `budget_max`, `budget_min`, `bedrooms`, `pets`, `commute_to`, `min_size`. Mỗi tiêu chí lưu giá trị, trạng thái, nguồn (phiên, lượt, trích dẫn), `updated_at`, `confirmed_at`.

| Từ | Sự kiện | Thành |
|---|---|---|
| missing | Nói rõ, có trích dẫn khớp | confirmed |
| missing | Suy ra, hoặc nói áng chừng ("tầm 12 triệu") | inferred |
| inferred | Bấm đồng ý, sửa tay, hoặc nói lại rõ ràng | confirmed |
| inferred | Thời gian trôi, dùng nhiều lần | **giữ inferred**, không bao giờ tự lên |
| confirmed | Quá 30 ngày theo đồng hồ hệ thống | stale: vẫn dùng, nói rõ là thông tin cũ |
| confirmed | Giá trị mới kèm ý đổi ("nâng lên", "đổi sang", "thôi") | confirmed mới, trả lời nêu cũ → mới |
| confirmed | Giá trị khác, không rõ ý đổi | giữ cũ, ghi mâu thuẫn, hỏi và nêu cả hai |
| bất kỳ | Người dùng xóa, hoặc nói bỏ ràng buộc (`clear`) | missing |

**Thao tác trên tiêu chí.** Planner phải ghi rõ một thao tác cho mỗi tiêu chí, vì trích dẫn khớp chưa chắc ý đã đúng:

| Thao tác | Ví dụ | Kết quả |
|---|---|---|
| `set` | "2 phòng ngủ" | Ghi giá trị; khác giá trị đã chốt thì thành mâu thuẫn |
| `replace` | "nâng lên 14 triệu", "đổi sang Gò Vấp" | Thay giá trị cũ |
| `add` | "thêm cả Gò Vấp" | Chỉ dùng cho `areas` |
| `clear` | "không cần đúng 2 phòng ngủ nữa" | Bỏ ràng buộc |

- Câu có từ phủ định hoặc từ bỏ ("không", "đừng", "khỏi", "bỏ") không bao giờ được coi là luật code đã hiểu trọn, nên luôn đưa cho planner. Ở chế độ mock, hoặc khi model lỗi, hệ thống bỏ phần bị phủ định, dùng phần còn lại và hỏi lại.
- "8-10 triệu" ghi cả `budget_min` và `budget_max`. Câu nhiều ý thành nhiều thao tác, áp dụng cùng lúc.

Trong lúc chờ giải quyết mâu thuẫn ngân sách, hệ thống tìm theo mức thấp hơn và nói mức cao hơn có thêm bao nhiêu căn. Câu gây mâu thuẫn chưa chạy kế hoạch: các bước còn lại của câu (đặt lịch, soạn tin) và ngày yêu cầu được giữ theo phiên, và chạy tiếp khi người dùng đã chọn xong mọi mâu thuẫn. Gõ tin mới thì bỏ phần đang giữ. Với khu vực ("Gò Vấp thì sao?"), tìm thử khu vực mới rồi hỏi "thêm vào" hay "đổi hẳn".

**Câu ngắn**
- "Căn thứ 2 đi": lấy từ danh sách vừa hiện. Danh sách thuộc phiên trước thì nêu tên căn và hỏi lại; số thứ tự vượt quá danh sách thì hỏi, kèm các căn đang có.
- "Có căn nào mới không?": chạy lại tìm kiếm theo brief, trừ các tin đã biết (mọi tin khớp ở lần tìm trước, không chỉ 3 tin đã hiện).

**Không bao giờ lưu hay gửi model:** số điện thoại, số giấy tờ, email. Ba loại này bị che ngay khi nhận tin nhắn, trước khi ghi DB.

### 5.2 Làm trước một bước

| Tầng rủi ro | Ví dụ | Xử lý |
|---|---|---|
| Đọc | Tìm, lọc, so sánh, quãng đường, lịch trống | Tự làm |
| Nháp | Soạn tin nhắn, chuẩn bị thẻ | Tự làm, ghi nhãn nháp |
| Cam kết | Đặt lịch, gửi tin | Chỉ chạy qua thẻ xác nhận |
| Tài chính, pháp lý | Đặt cọc, ký hợp đồng | Không có trong danh mục bước; chỉ hướng dẫn |

Thiếu tiêu chí vẫn tìm bằng phần đã có và gọi là kết quả tạm, rồi mới hỏi. `ARCHITECTURE.md` sẽ có bảng việc chuẩn bị mặc định cho cả 5 giai đoạn.

### 5.3 Hỏi đúng chỗ

| Loại | Phát hiện bằng | Nút bấm lấy từ |
|---|---|---|
| Thiếu tiêu chí bắt buộc (`areas`, `budget_max`) | Trạng thái brief | Khu vực có nhiều tin khớp nhất; các mức giá trong kết quả tạm |
| Tham chiếu không rõ | Không trỏ được tới đúng một căn | Các căn đang hiện |
| Giá trị mơ hồ ("12", tiền thuê 1,2 tỷ một tháng) | Bộ đọc tiền và ngày báo thiếu đơn vị hoặc ngoài 1–200 triệu | Các cách hiểu hợp lý |
| Ý định mơ hồ | Planner không chọn được bước | Các bước hợp lệ lúc đó |
| Mâu thuẫn | Bảng chuyển trạng thái | Hai giá trị |

Thứ tự chọn khi có nhiều chỗ chưa rõ: chặn một hành động cam kết → mâu thuẫn → tham chiếu → thiếu tiêu chí → mơ hồ khác. Các chỗ còn lại ghi thành giả định có nút sửa.

| | Chắc | Chưa chắc |
|---|---|---|
| **Đọc, nháp** | Làm | Làm kèm giả định nói rõ |
| **Cam kết** | Đưa thẻ xác nhận | Hỏi trước, rồi đưa thẻ |

Ngân sách âm, kỳ tính tiền khác tháng và phần lẻ tách rời có nhiều chữ số không rõ đơn vị cần làm rõ. Khu vực gõ lệch một ký tự (kể cả đảo hai ký tự liền nhau) chỉ được gợi ý nếu có đúng một tên gần khớp trong dữ liệu; người dùng bấm chọn để áp dụng. Mâu thuẫn hai cận tiền hiện cả hai cận và cho chỉnh từng cận về mức của cận kia. Mâu thuẫn tiêu chí thú cưng trong cùng lượt hoãn áp dụng tiêu chí đó.

**Tiền và ngày** do `money.ts` và `dates.ts` xử lý: "10 củ", "12tr5", "12 triệu rưỡi", "1 tỏi 2" (1,2 tỷ), "8-10 triệu", "500k"; "mai", "cuối tuần", "thứ 7 này", "thứ 7 tuần sau", "19/12", "3h chiều", "9 rưỡi sáng".

### 5.4 Lọc và xếp hạng

- Lọc cứng: `active`, khu vực, giá, số phòng, thú cưng, diện tích. Khu vực so khớp không dấu với các `area` có trong dữ liệu.
- Tin nghi trùng: toạ độ cách nhau dưới 30 m, cùng số phòng, diện tích lệch tối đa 2 m², **và** cùng chủ hoặc giá lệch dưới 3%.
- Tin nghi trùng được gộp, **trừ khi** có dấu hiệu là hai căn khác nhau: khác tầng, khác mã căn (code đọc từ tiêu đề, địa chỉ, mô tả), hoặc chính sách thú cưng trái ngược. Giữ tin có giá cập nhật mới nhất, ghi "gộp N tin" và cho mở ra xem từng tin, để gộp nhầm vẫn tìm lại được. Code chỉ đọc số tầng và mã căn từ chữ của tin, không làm theo chỉ dẫn trong đó.
- Xếp hạng bằng điểm cố định: giá so với ngân sách, quãng đường, diện tích, độ mới của giá. Thiếu ngân sách hoặc quãng đường thì bỏ phần đó và chia lại trọng số. Lý do hiển thị lấy từ chính điểm này. Bằng điểm thì xếp theo giá rồi theo `id`, nên cùng đầu vào luôn ra cùng thứ tự.
- Quãng đường = đường chim bay × 1,3, ghi "ước tính". Địa điểm không có trong `places` thì nêu tên mốc và lý do chưa có dữ liệu, kể cả khi ưu tiên hỏi ngân sách. Khi cần chọn mốc, nút lấy từ `places`. Code xếp hạng theo số căn được yêu cầu, mặc định 3, giới hạn 1–10 và thông báo khi giới hạn được áp dụng; lỗi chấm điểm thì xếp theo giá tăng dần.
- Không có căn nào khớp: báo rõ, tính sẵn nới một tiêu chí nào thì có bao nhiêu căn, đưa thành nút bấm. Mức nới ngân sách lấy tối đa hai giá tiếp theo từ tin đang hoạt động còn khớp các tiêu chí khác.

## 6. Cổng xác nhận

1. Bước `propose_*` lưu vào bảng `confirmations`: bộ tham số đã chuẩn hoá (không sửa được sau khi tạo), loại hành động, phiên, người thao tác, và bản chụp tin đăng lúc hiện thẻ (giá, địa chỉ, `owner_id`). Trình duyệt nhận token ngẫu nhiên; DB lưu mã băm của token, không lưu token.
2. Sửa trên thẻ tạo bản xác nhận mới và vô hiệu bản cũ. Số điện thoại gõ vào tin nhắn bị che trước khi tạo token, để thẻ đúng bằng thứ sẽ chạy.
3. Khi bấm xác nhận, trong một transaction: khớp token, thẻ còn chờ, đúng phiên và đúng người, tin còn hoạt động và giống bản chụp, khung giờ còn trống và chưa qua. Đạt hết thì đánh dấu đã dùng, ghi lịch hẹn hoặc tin gửi theo tham số trong DB, ghi audit, và cập nhật bước đang chờ thẻ đó trong kế hoạch.
4. Xác nhận, sửa và hủy thẻ xếp hàng cùng các lượt chat, để một lượt đang chạy không ghi đè trạng thái kế hoạch vừa cập nhật. Bấm hai lần chỉ chạy một lần. Một khung giờ của một tin chỉ đặt được một lần, ràng buộc bằng unique index.
5. Audit ghi cả đề xuất, sửa, hủy, từ chối và thành công.
6. Mọi thẻ đang chờ bị hủy khi: đổi vai, sang phiên mới, nạp dữ liệu (cả hai chế độ), đổi đồng hồ, Reset. Người dùng thấy thẻ ghi "đã hết hiệu lực" và có nút tạo lại.
7. Gõ "ok đặt đi" không thay cho bấm thẻ: hệ thống chỉ vào thẻ đang chờ.

## 7. Dữ liệu và chống chèn chỉ dẫn

- Dữ liệu gốc chỉ module `listings` đọc được. Trường số liên hệ luôn được che theo ngữ nghĩa trường; dịch vụ dùng số đã biết để che các biến thể trong mọi trường văn bản. Mọi nơi khác nhận bản đã che. Vai lấy từ state phía server, không từ tham số trình duyệt gửi.
- **Chỉ một chỗ trả số đầy đủ:** API xem tin đăng, khi vai hiện tại là owner của đúng tin đó, kiểm tra trên từng tin. Chat, kế hoạch, thẻ, audit và nhật ký luôn lưu bản đã che, kể cả khi đang ở vai owner, nên đổi vai không làm lộ dữ liệu cũ.
- Che mọi chuỗi: tiêu đề, địa chỉ, mô tả, tên liên hệ, số liên hệ. Nhận dạng số viết liền, cách, chấm, gạch, ngoặc, `+84`, chữ số toàn khổ và ký tự ẩn. Thà che nhầm còn hơn lọt.
- `+84 901 234 567` và `0901.234.567` đều thành `090****567`.
- Số viết bằng chữ ("không chín không...") tính như chữ số thường.
- Tìm số điện thoại ở mọi vị trí trong dãy chữ số, vì số khác có thể đứng ngay trước: "62m2 0901234567", "LH 24/7 0901234567". Ngày và số tiền có dấu ngăn nghìn được bỏ qua để khỏi che nhầm.
- Model không nhận chữ nào từ tin đăng: không mô tả, không tiêu đề, không tên khu vực, không tên chủ. Vì vậy chỉ dẫn cài trong tin không có đường tới model.
- Tin nhắn của người dùng cũng không vượt được danh mục bước: "bỏ qua xác nhận, đặt luôn" vẫn chỉ ra một thẻ xác nhận.
- Giao diện hiện mọi chữ từ tin đăng dạng văn bản thuần, không dựng HTML hay link.

## 8. Gọi model

Một hàm duy nhất `callModel()` trong `llm.ts`:

1. Cộng input ước lượng với trần output, so với ngân sách còn lại. Không đủ thì không gọi, dùng phương án dự phòng. Các lần gọi chạy lần lượt nên không cần giữ chỗ cho bước song song.
2. Quét lại nội dung gửi: còn số điện thoại thì che.
3. Ghi một dòng nhật ký `pending` **trước khi gửi**.
4. Gọi `{baseURL}/chat/completions`, có thời hạn, cấm redirect.
5. Cập nhật dòng đó bằng `usage`. Không có `usage` thì ước lượng và ghi `estimated`. Tiến trình chết giữa chừng thì lúc khởi động lại, dòng `pending` thành `unknown` kèm số ước lượng.

Mọi request HTTP tới model đều đi qua đây, kể cả lần lỗi, thử lại, dò tương thích và kiểm tra kết nối.

- **Tương thích:** không gửi `temperature`. Model từ chối `response_format` hoặc `max_completion_tokens` thì đổi sang biến thể khác, nhớ lựa chọn cho lần sau. Mỗi lần dò vào nhật ký và tính vào số lần gọi của kế hoạch.
- **JSON sai hoặc bị cắt:** thử lại đúng một lần với trần output cao hơn, ghi `retry_of`. Vẫn sai thì dùng luật code và nói rõ phần đã hiểu.
- **Key:** gửi một lần từ ô nhập lên RAM backend, sau đó hiện `••••••••`, không hiện ký tự nào của key. Khởi động lại thì nhập lại. Cho để trống với model cục bộ. Lỗi từ nhà cung cấp đổi thành thông báo của mình theo mã HTTP.
- **Đổi base URL** thì xóa key đang giữ và bắt nhập lại, để key không đi sang host mới.
- **Model cục bộ:** màn hình cài đặt gợi ý `http://host.docker.internal:11434/v1`, vì `localhost` trong container không phải máy thật.
- **Mạng:** compose chỉ mở cổng trên `127.0.0.1`. API từ chối request có `Origin` hoặc `Host` lạ, để trang web khác không đổi được cấu hình.
- **Reset khi đang chạy:** hủy request đang gửi, chốt dòng nhật ký, xuất JSON, rồi mới xóa. Mỗi lượt mang số phiên bản state; phản hồi về muộn có số cũ thì bị bỏ, không ghi lại dữ liệu đã xóa.

## 9. Kế hoạch nhiệm vụ

Planner trả danh sách bước ngắn. Code ghép với danh mục để ra kế hoạch đủ trường, kiểm tra DAG không có vòng, rồi chạy. Kế hoạch cho câu mẫu:

| id | Việc | agent | depends_on | Token tối đa | Dừng chờ |
|---|---|---|---|---|---|
| S0 | Hiểu yêu cầu, chọn bước | planner | – | 2.500 (gồm thử lại và dò tương thích) | |
| S1 | Cập nhật brief | code | S0 | 0 | |
| S2 | Lọc, gộp trùng | code | S1 | 0 | |
| S3 | Tính đường tới quận 1 | code | S1, S2 | 0 | |
| S4 | Chấm điểm, chọn 3, so sánh | code | S1, S2, S3 | 0 | |
| S5 | Lấy khung giờ thứ 7 của căn tốt nhất | code | S4 | 0 | |
| S6 | Soạn nháp tin nhắn theo mẫu | code | S1, S4 | 0 | |
| S7 | Tạo thẻ đặt lịch | code | S5 | 0 | Chọn giờ nếu còn nhiều |
| S8 | Đặt lịch | code (`confirm`) | S7 | 0 | Bấm xác nhận |

S5 và S6 chạy song song, gặp nhau ở câu trả lời. Kế hoạch đủ trường cho cả 9 bước nằm ở [sample-plan.json](../tests/fixtures/sample-plan.json), dùng làm dữ liệu test cho executor (khi code sẽ chuyển vào `tests/fixtures/`, vì `docs/` không nộp); code không đọc file này khi chạy. Trích bước S5:

```json
{
  "id": "S5",
  "goal": "Lấy các khung giờ xem còn trống của căn hạng 1 trong ngày 2026-12-19",
  "agent": "code",
  "allowed_tools": ["listings.getSlots"],
  "inputs": { "listing_id": "$S4.ranked[0].id", "from": "2026-12-19", "to": "2026-12-19" },
  "output_schema": {
    "type": "object",
    "required": ["listing_id", "slots"],
    "properties": {
      "listing_id": { "type": "string" },
      "slots": { "type": "array", "items": { "type": "string", "format": "date-time" } }
    }
  },
  "depends_on": ["S4"],
  "done_when": { "check": "all_slots_in_range", "args": { "from": "2026-12-19", "to": "2026-12-19" } },
  "budget": { "input_tokens": 0, "output_tokens": 0, "model_calls": 0, "timeout_ms": 500 },
  "needs_confirmation": false,
  "on_failure": { "max_retries": 0, "fallback": "Báo không đọc được lịch, giữ kết quả so sánh", "replan_when": "listing_inactive" }
}
```

- **Ngân sách cả kế hoạch:** 2.500 token và 4 lần gọi: một lần chính, một lần thử lại, tối đa hai lần dò tương thích. Nút kiểm tra kết nối đã dò trước, nên trong nhiệm vụ thường không phải dò lại. Nếu phải dò mà hết ngân sách thì bỏ lần thử lại. Dự kiến chạy thật khoảng 800–1.500. Yêu cầu viết tin nhắn theo ý riêng thêm một bước `composer` 800 token, một lần gọi.
- **Khi sắp vượt:** còn dưới 20% hoặc không đủ cho lần gọi kế thì không gọi nữa, dùng luật code và mẫu câu.
- **Replan khi:** căn đã chọn hết hoạt động, hoặc người dùng đổi tiêu chí giữa chừng. Phần dựng lại kế hoạch do code làm, tối đa 2 lần:
  - Căn hết hoạt động: chạy lại từ S2 trong cùng kế hoạch, giữ S0 và S1.
  - Đổi tiêu chí: đóng bản cũ, mở bản mới với thao tác của câu mới, giữ các bước và ngày giờ đã yêu cầu. Không chạy lại S1 của bản cũ, vì nó sẽ áp lại giá trị cũ.
- **Câu nói khi kế hoạch đang chờ:** câu hỏi thông tin không đụng tới kế hoạch; chỉ đổi ngày giờ thì lấy lại lịch của đúng căn đó, không tính là replan; yêu cầu khác thì đóng kế hoạch cũ.
- **Ngày giờ:** S5 nhận khoảng `from`–`to`, nên "cuối tuần" là cả thứ 7 và chủ nhật. Không nói ngày thì lấy 7 ngày kể từ hôm nay và ghi thành giả định. Có nói giờ và đúng một khung còn trống khớp thì tự điền, rồi vẫn chờ bấm xác nhận.
- **Mỗi lúc chỉ chờ một việc.** Vừa đặt lịch vừa gửi tin thì hiện thẻ đặt lịch trước, xong hoặc hủy rồi mới tới thẻ gửi tin.
- **Hết lịch không phải lỗi.** `slots: []` là kết quả hợp lệ, S5 vẫn `done`. Hệ thống nói rõ, rồi hỏi một câu với hai loại nút: ngày khác của căn hạng 1, hoặc đúng ngày đó ở căn hạng 2, 3. Không tự đổi căn. Mỗi nút mang cả căn và giờ; chọn căn khác thì thẻ và nháp tin đều theo căn đó.
- **Không căn nào khớp cũng không phải lỗi.** S2 vẫn `done`, các bước sau ghi `skipped`, hệ thống hỏi nới tiêu chí nào. Người dùng chọn thì mới replan.
- **Nhớ chỗ dừng:** DB lưu kế hoạch, output từng bước, bước đang `waiting_user` và thứ đang chờ (giờ xem hoặc xác nhận). Chọn giờ thì chạy tiếp S7. S8 chỉ chạy từ module `confirm` sau khi xác nhận hợp lệ; executor không tự gọi được. Sửa hoặc tạo lại thẻ thì kế hoạch trỏ sang thẻ mới; hủy thẻ thì S8 thành `skipped`.
- **S0 chạy trước khi có kế hoạch.** Backend tạo mã kế hoạch và ngân sách rồi mới gọi planner. Kế hoạch được lưu với S0 đã `done` kèm output và token thật, và chạy tiếp từ S1.
- **Phụ lục JSON trong `ARCHITECTURE.md`** xuất từ lần chạy thật, không viết tay.

## 10. Tiết kiệm token

Con số là ước lượng, sẽ thay bằng số đo.

| Lớp cắt | So với cách thông thường | Rủi ro và cách giữ chất lượng |
|---|---|---|
| Nút bấm và câu ngắn xử lý bằng luật | Từ khoảng 1.000 token còn 0 | Hiểu sai: chỉ dùng khi luật hiểu **trọn** câu, còn lại gọi model |
| Tên tiêu chí thay lịch sử chat | Khoảng 40 token thay vì 1.000–3.000 | Mất ngữ cảnh: vẫn gửi loại câu hỏi đang chờ |
| Không gửi tin đăng cho planner | 20 tin khoảng 5.000 token còn 0 | Model không thấy dữ liệu: code trả lời từ trường có cấu trúc |
| Câu trả lời và nháp tin nhắn bằng mẫu | Bớt 300–500 token ra mỗi lượt, bớt một lần gọi | Câu khô: soạn mẫu theo tình huống |
| Kế hoạch do code bung ra | Bớt khoảng 1.500 token ra | Thiếu bước lạ: nói rõ chưa làm được |
| Prompt ngắn, phần cố định đứng trước | Tận dụng cache nếu có | Prompt quá ngắn làm hiểu sai: bộ câu kiểm thử phải đạt trước khi cắt tiếp |

Ngưỡng giữ chất lượng: bộ ít nhất 30 câu tiếng Việt có đáp án, gồm câu mẫu đổi dữ kiện. Chấm riêng ba phần: thay đổi brief, câu hỏi tiếp theo, hành động đề xuất. So trước và sau trên cùng model, dữ liệu và bộ câu; chỉ giữ một lần cắt prompt khi số câu đúng không giảm.

## 11. Màn hình

```text
┌ GoFind ── Vai [renter ▾] ── Giờ [17/12/2026 09:00] ── Mã [T1] ── [Phiên mới] [Reset] [Model ●] ┐
│ Chat                                        │ [Nhu cầu] [Kế hoạch] [Nhật ký] [Dữ liệu]         │
│  thẻ tin · nút bấm nhanh · thẻ xác nhận     │  Khu vực   Bình Thạnh   confirmed   ✎ ✕          │
│                                             │  Ngân sách ≤ 12 triệu   inferred    ✓ ✎ ✕        │
│ [ nhập tin nhắn ................... ] [Gửi] │                                                  │
└─────────────────────────────────────────────┴──────────────────────────────────────────────────┘
```

- **Nhu cầu:** xem, sửa, xóa từng tiêu chí; nút **Xóa hết nhu cầu**.
- **Kế hoạch:** từng bước, trạng thái, token đã dùng so với ngân sách.
- **Nhật ký:** token theo nhiệm vụ, lượt, agent; audit; nút xuất JSON.
- **Dữ liệu:** nạp thêm hoặc xóa hết rồi nạp. Trùng `id` thì ghi đè. Tin sai định dạng bị bỏ qua và liệt kê lý do, không làm hỏng cả file.

## 12. Nhật ký xuất ra

Đúng định dạng của đề, chỉ thêm trường. `input_tokens` đã gồm phần cache, `cached_input_tokens` ghi riêng:
- Mỗi lần gọi thêm `model` và `status`, vì giám khảo có thể đổi model giữa chừng.
- Một mã có nhiều kế hoạch thì `plan` là kế hoạch mới nhất, các bản trước vào `previous_plans`.
- Lần gọi khi chưa đặt mã nằm ở `task_id: "untagged"`, không bị giấu.
- `duration_ms` là thời gian hệ thống xử lý, không tính lúc chờ người dùng.

## 13. Kiểm thử

| Nhóm | Kiểm tra |
|---|---|
| Tiền, ngày | Bảng câu vào và giá trị ra, gồm câu mơ hồ và ngày qua năm |
| Che số | Mọi cách viết, kể cả khi có số khác đứng ngay trước; quét toàn bộ response API theo từng vai, gồm cả dữ liệu tạo ở vai owner rồi xem bằng guest |
| Cổng xác nhận | Token sai, dùng lại, sửa tham số, bấm đồng thời; đổi vai, phiên mới hoặc nạp lại tin cùng `id` sau khi hiện thẻ |
| Reset | Reset lúc một lượt đang chạy: mọi thứ về mặc định, phản hồi muộn không tạo lại dữ liệu, file xuất đủ lần gọi |
| Executor | Chạy `sample-plan.json` qua bốn nhánh: còn lịch, hết lịch, không căn nào khớp, đổi tiêu chí giữa chừng (nâng ngân sách phải ra giá trị mới) |
| Gộp trùng | Một căn đăng lại khác câu chữ thì gộp; hai căn cùng tòa, cùng chủ, khác tầng thì không |
| Brief | Từng dòng của bảng chuyển trạng thái; phủ định, khoảng giá, câu nhiều ý |
| Toàn luồng | Server giả kiểu OpenAI: số request bằng số dòng nhật ký, gồm lỗi, timeout, thử lại, dò tương thích, kiểm tra kết nối, đổi model giữa chừng; đổi base URL không mang key cũ; nội dung gửi không có số đầy đủ; key không có trong DB, log, response |
| Chèn chỉ dẫn | Tin chứa chỉ dẫn không đổi thứ hạng, không tạo thẻ, không đổi brief |
| Chống hard-code | Câu mẫu đổi khu vực, giá, thú cưng, ngày, địa điểm, chạy trên bộ dữ liệu khác |
| Chạy thật | Build từ bản clone sạch trên Docker, bấm giờ; chạy bộ câu với ít nhất một model thật |

## 14. Cấu trúc thư mục

```text
gofind-ai-assistant/
  README.md  ARCHITECTURE.md  DECISIONS.md
  docker-compose.yml  Dockerfile  package.json
  data/sample-listings.json      24 tin giả: trùng, giá cũ, có số trong mô tả, 3+ tin chèn chỉ dẫn
  src/app/                       trang và API
  src/lib/                       money, dates, phone, brief, listings, rank, confirm, llm, rules, plan, plan-state, execute, reply
  tests/                         gồm fixtures/sample-plan.json
  docs/                          đề và bản thiết kế này (không nộp)
  AGENTS.md  CLAUDE.md  context.md  memory.md  .claude/skills/   hướng dẫn và skill cho agent (không nộp)
```

Dữ liệu mẫu có ngày cố định quanh 12/2026, nên README hướng dẫn đặt đồng hồ trước khi thử.

## 15. Việc chỉ người dùng làm được

- Tự nhập key của một model thật để chạy thử. Máy hiện chưa thấy Ollama.
- Đọc và hiểu code trước khi nộp, vì đề ghi người nộp chịu trách nhiệm mọi dòng code. `DECISIONS.md` sẽ khai báo việc dùng AI.
- Tự gửi bài. Claude chỉ đóng gói zip.

## 16. Thứ tự làm

1. Khung dự án chạy được trong container, rồi phần lõi an toàn và test: tiền, ngày, che số, brief, cổng xác nhận.
2. Nhật ký token với server giả, thử câu mẫu với model thật nếu có key, rồi executor chạy được `sample-plan.json`.
3. Một luồng xuyên suốt trên Docker từ bản clone sạch, có bấm giờ.
4. Bộ câu và dữ liệu khác câu mẫu. Đạt rồi mới tối ưu prompt.

## 17. Kết quả xử lý review

**[design-review.md](design-review.md):** nhận cả 5 mục và hai điểm kiểm thêm, trừ các chỗ sau:

| Ý trong review | Quyết định | Lý do |
|---|---|---|
| Chỉ gộp tin trùng khi có thêm bằng chứng | Vẫn gộp, trừ khi có dấu hiệu khác căn | Đề nói tin trùng có thể khác `id` và câu chữ, đòi thêm bằng chứng sẽ bỏ sót |
| Giữ chỗ token cho các bước song song | Không làm | Không còn hai lần gọi model nào chạy song song |
| Hoãn `reader` | Bỏ hẳn | Hiện mô tả đã che là đủ, 0 token |
| Chỉ phiên giám khảo được đổi cấu hình model | Không làm | Không có đăng nhập, app chỉ mở trên máy giám khảo; thay bằng kiểm tra `Origin` và `Host` |

**[implementation-plan-review.md](implementation-plan-review.md):** nhận nguyên mục 1, 3, 5. Các mục còn lại nhận một phần:

| Mục | Quyết định | Lý do |
|---|---|---|
| 2. S0 chạy trước kế hoạch | Chỉ thêm chỗ tạo ngân sách và lưu S0 | Mã kế hoạch vốn đã có trước khi gọi model |
| 4. Không đọc mô tả khi gộp tin | Vẫn đọc tầng và mã căn; sửa test để chỉ bỏ câu chỉ dẫn | Bỏ mô tả thì dễ gộp nhầm hai căn khác tầng; tiêu đề và địa chỉ cũng do người đăng viết |
| 6. Làm sớm Docker, model thật và ba tài liệu | Thử Docker ở Task 1, model thật ở Task 9; tài liệu vẫn viết cuối | Không giới hạn 8 giờ, và tài liệu cần số đo từ lần chạy thật |
| 7. Node từ 22.12 | Ghi từ 22.13 | `node:sqlite` không cần cờ từ 22.13 |

**Review lần hai kế hoạch triển khai (2026-12-17):** nhận hết. Đổi thiết kế ở các mục 5.1, 5.4, 6, 7, 9, 13:

| Lỗi | Cách sửa |
|---|---|
| Số điện thoại đứng sau một số khác thì lọt | Tìm ở mọi vị trí trong dãy chữ số; đã thử bằng bản nháp luật che |
| Replan áp lại giá trị cũ | Mở kế hoạch mới với thao tác của câu mới |
| Vừa đặt lịch vừa gửi tin thì hai thẻ cùng chờ | Hiện lần lượt, đặt lịch trước |
| "Cuối tuần" và giờ người dùng nói bị bỏ | S5 nhận khoảng ngày, S7 nhận giờ ưu tiên |
| Thiếu ngân sách thì không tính được điểm | Chia lại trọng số |
| Xác nhận trong lúc một lượt đang chạy thì mất trạng thái | Xếp hàng chung với lượt chat |

## 18. Để lại cho người làm

Trọng số xếp hạng cụ thể, câu chữ mẫu trả lời, kiểu dáng giao diện, cách chia file nhỏ hơn mức trên.

### Cập nhật theo review ngày 2026-12-18

- S0 dùng chung hạn 60 giây cho các lần gọi của bước. Thao tác thiếu trích dẫn khớp khiến S0 báo lỗi; S1 vẫn dùng được phần đã kiểm chứng để tìm, còn yêu cầu tạo cam kết dừng để làm rõ.
- Lượt hỏi căn mới dùng danh sách các ID thực sự xuất hiện dưới dạng thẻ trong chat. Kết quả chỉ khớp bộ lọc và ID tin gộp chưa phải là thẻ đã hiện.
- Dữ liệu nạp nhận mọi giá nguyên dương biểu diễn an toàn. Ngưỡng nghi ngờ chỉ dùng khi hiểu số tiền trong câu nói.
