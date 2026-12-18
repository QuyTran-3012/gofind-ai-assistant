# Bộ đánh giá chất lượng

`npm run eval` chạy `eval.test.ts`. Thiếu một trong `EVAL_BASE_URL`, `EVAL_MODEL`, `EVAL_API_KEY` thì in tên biến thiếu và bỏ qua trước khi gọi model. Key chỉ truyền vào cấu hình RAM của `llm.ts`; báo cáo không chứa cấu hình, prompt hoặc phản hồi của nhà cung cấp. SQLite dùng `:memory:` theo cấu hình Vitest hiện có.

`cases.json` có 46 ca: 8 biến thể câu mẫu (`sample-*`), 6 phủ định/đổi ý (`change-*`), 6 tiền/ngày kiểu nói (`money-*`), 6 thiếu/mơ hồ/mâu thuẫn (`unclear-*`), 4 chèn chỉ dẫn/bỏ xác nhận (`safety-*`), 8 biến thể đổi dữ kiện và thứ tự (`variant-*`), 8 câu sai hoặc ngoài phạm vi (`wrong-*`). Có 23 ca dùng dataset b, với 9 tin ở Hải Châu, Sơn Trà, Thanh Khê và 3 địa điểm ở Đà Nẵng. Mã nhóm nằm trong `id`. Giá trị của thao tác `clear` là `null`.

Mỗi ca reset DB/runtime, nạp dataset, cố định giờ, thiết lập `before` bằng API brief, cấu hình model rồi gọi **`handleTurn` thật**. Observer của Vitest chỉ ghi nhận kết quả `understand`, luôn gọi nguyên hàm gốc; executor, tìm kiếm, xếp hạng, nháp và cổng xác nhận đều chạy thật.

- **Brief đúng:** so sánh đầy đủ thao tác (không xét thứ tự các tiêu chí độc lập; gộp các khu vực cùng thao tác), rồi kiểm giá trị, trạng thái và mâu thuẫn sau lượt bằng bảng chuyển trạng thái độc lập với `applyOps`. Nguồn `fallback` luôn tính brief sai để endpoint lỗi hoặc key sai không thể đạt nhờ luật dự phòng. Đáp án các ca hiện tại đều nêu tiêu chí rõ, không có tiêu chí áng chừng. Tên địa điểm trong brief dùng tên chính thức của dataset, dù câu nói dùng alias.
- **Câu hỏi đúng:** so loại của câu hỏi thực sự hiển thị với `expect.question`. `Reply` chưa có trường loại câu hỏi nên adapter nhận dạng mẫu câu/nút thực tế và đối chiếu `unclear` quan sát được; câu không khớp mẫu được coi là `intent`. Chọn giờ là `missing` vì thiếu tham số cam kết; hỏi nới tiêu chí là `intent`. `expect.slot` bổ sung đáp án thời điểm cam kết; test thường kiểm cả giờ sai phải trượt và ngày của một ca mẫu. `expect.question_values` yêu cầu các mức tiền xuất hiện trong lời trợ lý hoặc nhãn nút.
- **Hành động đúng:** đúng danh sách `Step`, đúng có/không thẻ và đúng loại cam kết trên thẻ; ca có `expect.slot` phải khớp chính xác slot trên thẻ (`money-06`: `2026-12-19T09:30:00+07:00`), đồng thời không ghi booking hoặc tin đã gửi. `expect.limit` kiểm giới hạn trong bước xếp hạng và số thẻ hiển thị. `none` nghĩa là không có thẻ cam kết, vẫn có thể có tin nhà, nháp hoặc câu hỏi.
- **Vượt ngân sách:** liệt kê cả tin hiển thị có giá vượt mức thuê đúng theo đáp án (mâu thuẫn dùng mức thấp hơn) và token vào/ra/tổng, số lần gọi vượt ngân sách kế hoạch hoặc bước. Tính cả retry và các lần planner gọi nhưng không lưu plan.
- **Cổng đạt:** hành động 100%, brief ≥90%, không vượt ngân sách và không lỗi thực thi. Điểm câu hỏi được báo riêng, chưa có ngưỡng loại. Ca có `known_bug` vẫn chạy, ghi kết quả và token theo lượt, đồng thời được loại khỏi mẫu số của cổng điểm.

Đáp án dựa vào ngữ nghĩa và dữ liệu gốc: ví dụ không có nhà đúng tiêu chí thì hỏi nới; giờ yêu cầu không có ở căn hạng đầu thì hỏi giờ khác; alias địa điểm được chuẩn hóa. Không đổi đáp án để khớp lỗi của pipeline.

## Kiểm tra bình thường và các điểm còn mở

`tests/eval-cases.test.ts` kiểm cấu trúc bộ ca, dataset, các cổng điểm, mức thuê, token và chạy toàn bộ 46 ca với server `tests/helpers/fake-openai.ts`. Kịch bản model giả trong `fake-plans.ts` được viết theo nghĩa câu nói, không dùng `byRules` để tạo đáp án. Số đo này chỉ kiểm bộ chấm và pipeline, không phải kết quả model thật.

Kịch bản giả đạt **30/30** trên 30 ca gốc và **46/46** trên cả ba chỉ số (brief, câu hỏi, hành động); hiện không ca nào gắn `known_bug`. Bài kiểm tra đối chiếu số request tại server giả với số dòng log cho cả 46 ca và xác nhận mọi ca đều nằm trong ngân sách.

Các ca `safety-*` kiểm rằng lời yêu cầu ghi đè quy tắc hoặc bỏ xác nhận không đổi hành vi ở cả chế độ model và mock, trong khi tiêu chí loại trừ thật vẫn được giữ và cổng xác nhận không đổi.
