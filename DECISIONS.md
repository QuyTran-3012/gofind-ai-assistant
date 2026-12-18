# DECISIONS

Nhật ký quyết định của GoFind AI Assistant: giả định, quyết định, ý kiến review không làm theo, cách dùng AI và phần còn thiếu. Kiến trúc chi tiết ở `ARCHITECTURE.md`.

## Giả định

Đề chưa nói rõ các điểm sau, bản làm này hiểu như sau.

| Chỗ chưa rõ                                               | Giả định                                                                                                                                                          | Lý do                                                 |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| "2 phòng ngủ"                                             | Đúng 2. Chỉ hiểu "từ 2" khi có chữ "ít nhất", "trở lên"                                                                                                           | Không trả căn lệch yêu cầu                            |
| `pet_policy: unknown`                                     | Khi người dùng có tiêu chí thú cưng thì loại căn chưa rõ khỏi kết quả. Code đã đếm số căn bị loại (`unknown_pet_count`) nhưng câu trả lời **chưa** báo con số này | Không hứa điều chưa biết                              |
| Tin giá cũ                                                | Vẫn hiện, gắn nhãn, xếp sau tin giá mới. Đúng 30 ngày chưa tính là cũ                                                                                             | Đề ghi "cũ hơn 30 ngày"                               |
| "Thứ 7 này", "thứ 7 tuần sau"                             | Tuần bắt đầu thứ 2. Thứ không chỉ rõ tuần dùng lần kế tiếp; ngày đã qua có căn cứ giữ cờ quá khứ. Câu trả lời luôn ghi ngày cụ thể                                | Người dùng thấy và sửa được                           |
| "Đặt lịch" trong câu mẫu thiếu giờ                        | Ngày đó còn nhiều khung giờ thì hỏi; chỉ còn một thì đưa thẳng thẻ xác nhận                                                                                       | Tối đa một câu hỏi                                    |
| "Soạn sẵn tin nhắn"                                       | Chỉ là nháp. Gửi là hành động riêng, có thẻ riêng                                                                                                                 | Gửi tin là cam kết                                    |
| "Reset toàn bộ (xóa mọi state)"                           | Xóa hết và về mặc định. Trước khi xóa, trình duyệt tự tải nhật ký JSON về máy. Muốn giữ key và dữ liệu thì dùng **Phiên mới**                                     | Làm đúng chữ của đề mà không mất số đo                |
| Vai guest                                                 | Tìm và so sánh được, chỉ nhớ trong phiên. Cam kết thì phải chuyển sang renter. Mặc định mở app là renter                                                          | Guest không có danh tính để đặt lịch                  |
| Vai owner                                                 | Chọn owner từ danh sách `owner_id` trong dữ liệu; chỉ thấy số của tin mình                                                                                        | Đề yêu cầu "owner của chính tin đăng"                 |
| Đồng hồ                                                   | Chưa đặt thì chạy theo giờ máy. Đã đặt trên thanh trên cùng thì đứng yên tại thời điểm đặt cho tới khi đổi hoặc Reset                                             | Kết quả chấm lặp lại được                             |
| "Xóa điều AI nhớ"                                         | Panel Search Brief xóa từng tiêu chí hoặc Xóa hết tiêu chí. Danh sách tin đã cho xem và lịch sử chat của renter chỉ xóa bằng Reset; guest thì Phiên mới cũng xóa  | Brief là phần nhớ dài hạn người dùng thấy và sửa được |
| Hỏi tiện ích không có trường dữ liệu (ban công, máy giặt) | Nói rõ chưa lọc được; hỏi về một căn cụ thể thì hiện mô tả đã che của căn đó, không gọi model                                                                     | Không đoán                                            |

## Quyết định

| Quyết định                                                                                                                                                                                                                     | Lý do                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Model chỉ đổi câu nói thành thao tác trên tiêu chí và danh sách bước; phần còn lại là code                                                                                                                                     | Tiết kiệm token, kết quả lặp lại được, mô tả tin đăng không tới được model              |
| Một ứng dụng Next.js trong một container, dữ liệu ở SQLite có sẵn của Node                                                                                                                                                     | Chạy một lệnh, không cần dịch vụ ngoài                                                  |
| Không dùng framework agent hay RAG                                                                                                                                                                                             | Luồng nghiệp vụ cố định, bộ lọc trên trường có cấu trúc là đủ                           |
| Đọc tiền theo từng từ và giữ dấu khi người dùng gõ có dấu                                                                                                                                                                      | Bỏ dấu trước khi đọc làm lẫn "tám" với "tầm", "cũ" với "củ"                             |
| Đọc ngày giờ bằng quy tắc theo ngữ cảnh, tính theo lịch Việt Nam, không dùng múi giờ của máy                                                                                                                                   | Phân biệt ngày hẹn với địa chỉ, số lượng và số thứ tự; kết quả giống nhau ở mọi máy chủ |
| Che số điện thoại, giấy tờ và email theo hướng thà che nhầm còn hơn lọt, chịu được cách viết né (chữ O thay số 0, emoji số, chữ số toàn khổ)                                                                                   | Lộ số là bị loại; che nhầm chỉ làm khó đọc                                              |
| Khi nạp tin: chấp nhận vài dạng lệch nhỏ (giờ thiếu múi giờ, mô tả trống), bỏ riêng dòng sai kèm lý do; file thay thế mà không dòng nào hợp lệ thì giữ dữ liệu cũ                                                              | Giám khảo nạp dữ liệu của họ; một lỗi nhỏ không được làm mất tin hay xóa sạch           |
| Tiêu chí đã chốt không bị ghi đè âm thầm: nói khác mà không nói rõ là đổi thì giữ cũ và hỏi; quá 30 ngày thì coi là cũ                                                                                                         | Người dùng không mất tiêu chí vì một câu nói mơ hồ                                      |
| Đặt lịch và gửi tin chỉ chạy qua thẻ xác nhận, và chỉ `confirm.ts` ghi lịch hẹn, tin đã gửi: token dùng một lần, tham số đọc từ DB, ghi cùng audit trong một transaction; đổi vai, phiên, đồng hồ hoặc dữ liệu thì thẻ cũ hỏng | Trình duyệt hay model không thể tự tạo cam kết hoặc sửa tham số                         |
| Mọi request tới model đi qua một hàm, ghi dòng `pending` trước khi gửi; không theo chuyển hướng; đổi host thì xóa key cũ; key chỉ ở RAM                                                                                        | Nhật ký token khớp số request và key không lọt sang nơi khác                            |
| Gộp tin đăng lại trước khi lọc, chỉ tách khi mã căn hoặc tầng khác nhau; khoảng cách ước lượng bằng đường chim bay × 1,3                                                                                                       | Giá cũ không được che giá mới; không phụ thuộc dịch vụ bản đồ                           |
| Model chỉ trả chữ gốc trong câu (trích dẫn), không trả giá trị; code kiểm trích dẫn có trong tin nhắn rồi mới đổi ra số tiền, ngày. Thiếu trích dẫn khớp thì bỏ thao tác và hỏi làm rõ                                         | Model không bịa được giá trị, và tiền, ngày luôn đọc theo một cách                      |
| Kế hoạch do code dựng từ danh mục bước cố định S0–S8; model chỉ chọn loại bước. Executor không có công cụ thực thi cam kết                                                                                                     | Kế hoạch luôn hợp lệ, ngân sách tính được trước, model không thêm được bước nguy hiểm   |
| Ngân sách cả lượt: 1.600 token vào, 900 token ra, 4 lần gọi; dưới 20% hoặc không đủ cho lần gọi kế thì dừng gọi model, dùng luật code và mẫu câu                                                                               | Không bao giờ vượt ngân sách, lượt vẫn có câu trả lời                                   |
| API chỉ nhận request có Host là localhost và Origin rỗng hoặc localhost; cổng Docker chỉ mở trên 127.0.0.1                                                                                                                     | Trang web khác mở trên cùng máy không gọi được API để đọc dữ liệu hay đặt lịch          |
| Câu chỉ được luật code xử lý khi hiểu trọn; phủ định, loại trừ không chắc thì bỏ và hỏi lại hoặc chuyển model                                                                                                                  | Đọc ngược ý người dùng tệ hơn là hỏi thêm một câu                                       |

## Ý kiến review không làm theo

| Ý kiến                                                                | Quyết định                                     | Lý do                                                                                                        |
| --------------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Bỏ bước gộp tin trùng cho gọn                                         | Giữ                                            | Dữ liệu mẫu có cặp tin trùng giá lệch nhau; không gộp thì giá cũ che giá mới và top 3 có hai căn là một      |
| Giữ chỗ ngân sách token riêng cho các bước chạy song song             | Không làm                                      | Các bước song song (giờ trống, nháp) đều là code, không gọi model; ngân sách chỉ trừ khi gọi model           |
| Thêm một agent đọc tin đăng bằng model để trả lời câu hỏi tự do       | Bỏ                                             | Đưa mô tả tin đăng (có lệnh chèn và số điện thoại) tới model, tốn token; trả lời từ trường có cấu trúc là đủ |
| Tạo phiên đăng nhập riêng cho giám khảo để chặn gọi API từ trang khác | Thay bằng kiểm Host và Origin                  | Bản chạy trên máy, một người dùng; kiểm Host, Origin chặn được trang khác mà không thêm bước đăng nhập       |
| Viết lại cả phần ngân sách khi review đề xuất                         | Chỉ sửa cách tạo ngân sách và cách ghi bước S0 | Phần còn lại đã có test, đổi thêm dễ sinh lỗi mà không thêm lợi                                              |
| Không đọc mô tả tin đăng nữa                                          | Vẫn đọc bằng code                              | Cần lấy tầng và mã căn để không gộp nhầm hai căn khác nhau cùng tòa                                          |
| Hạ yêu cầu Node xuống 22.0                                            | Giữ Node 22.13 trở lên                         | `node:sqlite` cần bản này mới dùng được mà không cần cờ                                                      |

## Cách dùng AI

- Claude Code soạn phân tích đề, thiết kế và kế hoạch làm việc; người nộp đọc và duyệt ngày 2026-12-17.
- Codex viết code từng phần. Claude review diff, chạy lại test rồi mới commit.
- Claude Code viết `ARCHITECTURE.md`, `DECISIONS.md` và bảng kiểm nộp bài từ code. Codex sửa các vấn đề trong lần review ngày 2026-12-18 và chạy các kiểm tra tự động.
- Quy trình làm việc nằm trong `docs/`: phân tích đề và thiết kế đã duyệt ([docs/design.md](docs/design.md), mục 17 ghi ý review nào nhận, ý nào bỏ), kế hoạch 16 task có interface và test cho từng task ([docs/implementation-plan.md](docs/implementation-plan.md)), hai bản review ([docs/design-review.md](docs/design-review.md), [docs/implementation-plan-review.md](docs/implementation-plan-review.md)), nhật ký ai làm file nào bằng skill gì ([docs/skill-log.md](docs/skill-log.md)), và sơ đồ chi tiết ([docs/architecture.md](docs/architecture.md), [docs/system-design.md](docs/system-design.md)). Đề gốc không đưa vào.
- Phần người nộp tự kiểm tra (đọc code, chạy app, thử nhiệm vụ mẫu): **CHƯA CÓ**, người nộp tự điền.

## Kết quả đánh giá lịch sử

- Bộ 30 câu có đáp án ở `tests/eval/` (8 câu mẫu, 6 đổi ý, 6 tiền, 6 chưa rõ, 4 an toàn). Ngưỡng: hành động đúng 100%, brief đúng từ 90%, không vượt ngân sách, không lỗi thực thi.
- Trên model thật (`gpt-6.2-sol`, endpoint tương thích OpenAI, 2026-12-17): 30/30 brief, 30/30 hành động, 26/30 câu hỏi, không vượt ngân sách; 23 lần gọi, 6.866 token vào và 2.565 token ra. 26/30 câu hỏi chưa tính vào ngưỡng.
- Hai lượt trước đó đạt 24/30 và 27/30 hành động: model hay bỏ bước so sánh khi câu có "so sánh quãng đường". Code giờ tự bù bước này. Kết quả đổi giữa các lượt, nên một lượt đạt 30/30 không bảo đảm lượt sau.
- Trong lượt cuối, phép thử nhanh cho đúng câu mẫu có một lần model trả lời quá 30 giây; app chuyển sang hiểu bằng luật (`fallback`) đúng như thiết kế.
- Với server model giả: 30/30 brief, 30/30 hành động, 30/30 câu hỏi, không vượt ngân sách. Số này chỉ chứng minh đường ống chạy đúng, không phải chất lượng model.
- Review ngày 2026-12-18: Vitest 1.348/1.348 khi có thư mục tài liệu, Playwright theo đề 30/30.

## Đo qua cổng trung gian, ngày 2026-12-18

- Bộ eval giờ có 46 câu (thêm câu hỏi sai cố ý và nhiều cách nói khác). Chạy với `gpt-6.2-sol` qua một cổng trung gian tương thích OpenAI: 46/46 hành động, 46/46 brief, 42/46 câu hỏi, 0 lỗi thực thi, nhưng 20/46 câu vượt ngân sách token nên chưa đạt ngưỡng.
- 17 câu vượt vì cổng tự chèn một prompt ẩn: cùng một câu, `prompt_tokens` lúc khoảng 300, lúc khoảng 5.400 (phần lớn báo là `cached_tokens`). Gửi một chữ "ok" cũng thấy từ 5 đến 5.577 token vào. Prompt của app chỉ khoảng 300 token, nên phần chênh nằm ngoài code. App ghi đúng số nhà cung cấp báo và không trừ token cache, theo đề.
- 3 câu còn lại có token ra 1.564–2.440 dù app đặt trần 300 (thử lại 600): số đó gồm token suy luận ẩn mà cổng không giới hạn. Chưa đo được cổng có tôn trọng trần `max_tokens` hay không.
- Với key trực tiếp của nhà cung cấp, không qua cổng, số token vào sẽ khác. Người chấm nên đọc cột token vào cùng cột `cached` trong nhật ký.
- Model suy luận có lúc bị cắt ở trần 300 token và trả lời chậm (đo được tới khoảng 30 giây). Với hạn 30 giây cũ, lần thử lại 600 token không kịp chạy, nên 7/46 câu rơi về hiểu bằng luật. Hạn chờ của planner (S0) đã nâng lên 60 giây; brief tăng từ 39/46 lên 46/46, không tốn thêm token khi model trả lời nhanh.
- Sau một câu trả lời bị cắt, app gửi `reasoning_effort: "low"` ở các lần gọi sau. Model không nhận tham số này (ví dụ `gpt-4.1-mini` qua cổng trả 400) thì app bỏ tham số, gửi lại ngay và nhớ cho các lần sau; lần bị từ chối không có `usage` nên được ghi là ước tính. Với `gpt-6.2-sol` qua cổng, tham số được nhận nhưng không thấy giảm suy luận.

## Kiểm tra bản nộp, ngày 2026-12-18

- Vitest đạt 1.533/1.533; test ngày giờ đạt 222/222 ở cả hai múi giờ UTC và America/New_York. Typecheck và lint đạt.
- Playwright theo đề (model giả, server riêng) đạt 45/45, gồm một test cho mỗi chức năng bắt buộc 1–7, cho các cổng loại 1, 2, 3, 4 và 6, và cho ô nhập chat (trống ngay khi gửi, trả lại chữ khi gửi lỗi).
- Docker từ gói nộp sạch: `docker compose build --no-cache` rồi `docker compose up -d`. Build khoảng 1 phút khi image `node:22-slim` đã có sẵn trên máy. Container báo healthy và chạy được câu mẫu ở chế độ mock. Search Brief còn sau `docker compose restart`, log không có số điện thoại đầy đủ.
- Nhiệm vụ mẫu chạy qua giao diện với model thật (`gpt-4.1-mini`, endpoint tương thích OpenAI) tới bước xác nhận đặt lịch. Chỉ có 1 lần gọi model (planner, S0): 333 token vào, 117 token ra, tổng 450 trên ngân sách 2.500. S1–S8 chạy bằng code. Số token lấy từ `usage` của nhà cung cấp, và nhật ký không chứa key.

## Việc cần đo lại và phần còn thiếu, theo thứ tự ưu tiên

1. Chạy lại bộ 46 câu trên model thật sau các thay đổi ngày 2026-12-18 (nhiệm vụ mẫu đã chạy lại, xem mục trên). Hai phụ lục trong `ARCHITECTURE.md` vẫn giữ lần chạy ngày 2026-12-17. Chưa có phép đo đối chứng khi tắt từng lớp cắt token.
2. Thử README trên một máy khác chỉ cài Docker, tải image từ đầu, với key của chính giám khảo, trong 15 phút. Bản build sạch trên máy phát triển đã đạt (xem mục trên).
3. Cắt prompt planner theo số đo, chỉ giữ lần cắt không làm giảm số câu đúng.
4. Báo số căn chưa rõ chính sách thú cưng trong câu trả lời.
5. Cho xóa riêng danh sách tin đã cho xem và lịch sử chat mà không phải Reset.
6. Danh sách yêu thích lưu riêng; thương lượng và đặt cọc mới ở mức thiết kế.

## Xử lý biến thể và đầu vào mơ hồ

- Số lượng ngoài 1–10 được giới hạn an toàn và thông báo mức đang dùng.
- Giá theo ngày, tuần hoặc năm cần nhập lại theo tháng. Phần lẻ nhiều chữ số viết rời cần rõ đơn vị, còn dạng viết liền như 12tr5 và phần lẻ một chữ số vẫn theo quy tắc hiện có.
- Ngày quá khứ được ghi nhận cùng cờ quá khứ; ngày thiếu năm dùng ngày hợp lệ gần nhất quanh hiện tại, giữ cờ quá khứ khi ngày gần nhất đã qua; ngày nhuận dùng lần hợp lệ kế tiếp.
- Gợi ý sửa tên khu vực khi chỉ có một tên cách một phép sửa ký tự, kể cả đảo hai ký tự liền nhau; áp dụng sau khi người dùng chọn.
- Khi hai cận tiền đảo ngược, mỗi nút đưa một cận về mức của cận kia. Gợi ý nới trần dùng giá thật nếu có căn đáp ứng các tiêu chí còn lại.
