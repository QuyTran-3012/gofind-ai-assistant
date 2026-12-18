# Review thiết kế GoFind AI Assistant

Codex · 2026-12-17

**Kết luận.** Nên sửa thiết kế trước khi triển khai. Hướng model hiểu yêu cầu, code thực thi phù hợp với hai trọng tâm chấm điểm là độ chi tiết của kế hoạch giao cho agent khác và mức dùng token khi nhiệm vụ đạt chất lượng. Rủi ro lớn nhất nằm ở quy tắc reset, vòng đời xác nhận, hợp đồng thực thi DAG và cách đo token. Đánh giá này dựa trên bản thiết kế và đề bài. [Bản thiết kế](design.md) · Đề bài

## Cần sửa trước khi triển khai

### 1. Định nghĩa lại Reset toàn bộ

Đề yêu cầu xóa mọi state. Thiết kế §2.2 hiện giữ tin đăng, key, đồng hồ, mã nhiệm vụ và nhật ký token. Dùng **Phiên mới** giữa các nhiệm vụ để giữ bộ nhớ và nhật ký đánh giá. Khi reset toàn bộ, cho giám khảo xuất JSON trước rồi đưa ứng dụng về mặc định, gồm cả dữ liệu đã nạp, cấu hình model, API key trong RAM, đồng hồ, mã nhiệm vụ và nhật ký. Hủy lượt đang chạy hoặc kiểm tra phiên bản phiên chạy trước khi lưu kết quả để một phản hồi cũ không khôi phục state vừa xóa. [Thiết kế §2.2](design.md#22-chỗ-đề-chưa-rõ-và-giả-định) · Công cụ cho giám khảo

**Kiểm chứng.** Đặt key, đồng hồ và mã nhiệm vụ, nạp dữ liệu, tạo thẻ xác nhận, rồi reset trong lúc một lượt đang xử lý. Ứng dụng trở về mặc định và phản hồi cũ không tạo lại dữ liệu.

### 2. Chốt vòng đời xác nhận ở backend

Thiết kế §6 vừa nói lưu tham số vừa nói DB chỉ lưu hash, trong khi backend cần bộ tham số gốc để thực thi. Lưu đối tượng tham số đã chuẩn hóa và bất biến ở server, cùng hash của token ngẫu nhiên. Gắn đề xuất với phiên, người thao tác, loại hành động và phiên bản của tin đăng. Sửa thẻ phải sinh đề xuất mới. Đổi vai, thay phiên hoặc nạp lại dữ liệu phải có quy tắc vô hiệu đề xuất cũ. Giữ thao tác đánh dấu token đã dùng, ghi cam kết và ghi audit trong cùng giao dịch. [Thiết kế §6](design.md#6-cổng-xác-nhận)

**Kiểm chứng.** Thử dùng token cũ sau khi sửa hoặc đổi vai, nạp lại tin cùng ID sau khi mở thẻ, cho hai lượt đặt cùng một khung giờ và gửi lại request sau khi lần đầu đã ghi thành công. Audit và dữ liệu cuối cùng phải cho thấy mỗi cam kết hợp lệ chỉ thực hiện một lần với đúng tham số trên thẻ.

### 3. Viết hợp đồng DAG đầy đủ trước khi làm executor

Thiết kế §9 mới có JSON đầy đủ cho S5. Chốt một JSON mẫu S0–S8 làm dữ liệu kiểm thử cho executor, với đủ mục tiêu, module phụ trách, công cụ được phép, đầu vào và tham chiếu đến bước trước, schema đầu ra, phụ thuộc, điều kiện hoàn thành, ngân sách, điểm xác nhận và xử lý lỗi. Ghi rõ điểm đồng bộ và trạng thái lưu khi chờ người dùng. `slots: []` là truy vấn lịch thành công và dẫn sang nhánh đề xuất lịch khác. S8 chỉ được thực thi sau khi backend nhận xác nhận hợp lệ. Dùng bản xuất từ lần chạy thật làm phụ lục nộp bài. [Thiết kế §9](design.md#9-kế-hoạch-nhiệm-vụ) · Yêu cầu DAG

**Kiểm chứng.** Từ JSON và dữ liệu đầu vào, một người triển khai có thể xác định bước nào chạy song song, bước nào phải dừng và chỗ nào tiếp tục khi người dùng chọn giờ. Kế hoạch và nhật ký thể hiện trạng thái từng bước qua cả các nhánh có lịch, hết lịch và đổi tiêu chí.

### 4. Thực thi ngân sách và ghi đủ mọi lần gọi model

Tính các lần retry và dò tương thích phát sinh trong nhiệm vụ vào giới hạn 3.300 token và 4 lần gọi của kế hoạch mẫu. Trước mỗi HTTP request, giữ chỗ cho input ước lượng và trần output để các bước song song cùng tôn trọng ngân sách. Mọi lần gọi, kể cả kiểm tra kết nối, đều đi qua `callModel()`. Tạo bản ghi lần gọi trước khi gửi, cập nhật bằng `usage` khi nhà cung cấp trả về và đánh dấu `estimated` khi phải ước lượng. Nếu tiến trình bị gián đoạn, giữ dấu vết của lần gọi có kết quả chưa xác định. Token cached vẫn tính vào input và có trường riêng. [Thiết kế §8–10](design.md#8-gọi-model) · Yêu cầu đo token · [OpenAI về cách đếm token](https://developers.openai.com/api/docs/guides/token-counting)

**Kiểm chứng.** Dùng server giả để so số HTTP request với nhật ký xuất ra, gồm lỗi, timeout, retry, dò tương thích và kiểm tra kết nối. Kiểm tra định danh nhiệm vụ, lượt, module, model và `retry_of` vẫn đúng khi đổi model giữa chừng.

### 5. Giảm dữ liệu đưa vào model và khóa cấu hình BYOK

Dùng mẫu câu định sẵn cho `composer` mặc định và hoãn `reader` khỏi luồng bắt buộc. Một câu trích xuất hiện trong mô tả chỉ xác minh được nguồn, còn việc chọn câu liên quan vẫn phụ thuộc vào model. Giữ bộ kiểm tra schema và cổng xác nhận ở code. Chỉ cho phiên giám khảo thay đổi cấu hình BYOK, gắn key với base URL đã xác nhận và yêu cầu nhập lại key khi đổi URL. Ghi rõ cấu hình URL cho model cục bộ và giữ quy tắc cấm redirect. Kiểm tra owner của từng tin ở tầng dữ liệu trước khi trả response, áp dụng cả với API kế hoạch, audit và nhật ký xuất. [Thiết kế §4, §7–8](design.md#4-luồng-một-lượt-chat) · [OWASP về prompt injection](https://genai.owasp.org/llmrisk/llm01-prompt-injection/) · [OWASP về URL do người dùng cấu hình](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)

**Kiểm chứng.** Dữ liệu tin đăng chứa chỉ dẫn lạ không thể đổi brief, thứ hạng hoặc tạo cam kết. Số điện thoại đầy đủ chỉ xuất hiện trong dữ liệu dành cho owner của chính tin đăng. Request đến model và nhật ký xuất không chứa số đầy đủ. Đổi base URL không tự mang key cũ sang đích mới.

## Hai điểm cần kiểm bằng dữ kiện khác câu mẫu

- **Hiểu thao tác trên Search Brief.** Với câu “không cần đúng 2 phòng ngủ nữa”, trích dẫn “2 phòng ngủ” khớp văn bản nhưng thao tác đúng là bỏ ràng buộc. Chốt ngữ nghĩa `set`, `clear`, `replace` và cách xử lý phủ định, khoảng giá, câu nhiều ý. Bộ tối thiểu 30 câu nên chấm riêng thay đổi Search Brief, câu hỏi tiếp theo và hành động được đề xuất. Dùng cùng model, dữ liệu và bộ câu khi đo token trước và sau tối ưu. [Thiết kế §4–5](design.md#4-luồng-một-lượt-chat) · [Thiết kế §10](design.md#10-tiết-kiệm-token)
- **Gộp trùng và xếp hạng.** Hai căn khác nhau trong cùng tòa có thể cùng chủ, cùng diện tích và gần như cùng giá. Dùng điều kiện hiện tại để phát hiện ứng viên trùng, rồi chỉ tự gộp khi có thêm bằng chứng chúng là cùng một căn. Tạo hai bộ dữ liệu đối chứng, một căn đăng lại với câu chữ khác và hai căn riêng trong cùng tòa. Chốt cách phá hòa để thứ hạng lặp lại được với cùng đầu vào. [Thiết kế §5.4](design.md#54-lọc-và-xếp-hạng)

## Thứ tự triển khai đề xuất

1. Chốt hành vi reset, phiên bản đề xuất và vòng đời xác nhận.
2. Hoàn thiện JSON DAG và quy tắc đo token, sau đó dùng chúng làm tiêu chí nghiệm thu cho executor.
3. Chạy một luồng xuyên suốt trên Docker từ bản clone sạch, gồm nạp dữ liệu, cấu hình model, tìm và so sánh căn, chọn giờ, xác nhận và xuất nhật ký. Đo thời gian để đối chiếu giới hạn 15 phút của đề.
4. Chạy lại với bộ dữ liệu và câu hỏi khác ví dụ trong đề. Sau khi luồng này đạt mới tối ưu prompt hoặc mở rộng tính năng.
