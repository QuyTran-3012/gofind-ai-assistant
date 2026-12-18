# Review kế hoạch triển khai GoFind AI Assistant

Ngày 2026-12-17

**Nên sửa kế hoạch trước khi triển khai.** Kiến trúc để model hiểu yêu cầu và dùng code thực thi phù hợp với đề. Các điểm cần chốt nằm ở luồng chọn lịch, ngân sách DAG, trạng thái sau xác nhận và quy trình tạo bản nộp trong giới hạn 8 giờ. Review dựa trên kế hoạch, đề bài, thiết kế và JSON mẫu. Thư mục hiện mới có tài liệu, nên các nhận xét về hành vi dựa trên hợp đồng trong plan. [Kế hoạch triển khai](implementation-plan.md) · Đề bài · [Thiết kế](design.md) · [JSON mẫu](../tests/fixtures/sample-plan.json)

## P1 · Cần sửa trước khi triển khai

### 1. Nhánh hết lịch có thể tạo thẻ cho sai căn

Task 10 cho chọn giờ ở căn hạng 2 hoặc 3, nhưng `PlanState` chỉ lưu `options: string[]` và S7 vẫn lấy `listing_id` của căn hạng 1 từ S5. Nếu hai căn có cùng giờ, chỉ nhìn `slot` sẽ không xác định được căn người dùng chọn. Lưu và kiểm tra cặp `{ listing_id, slot }` trong trạng thái chờ, rồi dùng đúng cặp đó để tạo thẻ. Kiểm thử hai căn có cùng giờ và đối chiếu căn trên thẻ, nháp và bản ghi đặt lịch. [Task 10](implementation-plan.md#task-10-kế-hoạch-và-executor) · [S7 trong JSON mẫu](../tests/fixtures/sample-plan.json)

### 2. S0 gọi model trước khi có DAG và thiếu bước chuyển kết quả vào DAG

`understand()` gọi model xong mới có dữ liệu cho `buildPlan()`, trong khi S0 trong kế hoạch chính là lần hiểu đó và có ngân sách 2.500 token. Tạo `plan_id` và ngân sách trước request đầu tiên, truyền cùng ngân sách qua các lần dò và thử lại, rồi ghi S0 đã hoàn tất cùng output và usage để executor tiếp tục từ S1. Kiểm tra số HTTP request, tổng usage và trạng thái S0 trên cùng `plan_id`. [Task 9](implementation-plan.md#task-9-hiểu-câu-nói) · [Task 10](implementation-plan.md#task-10-kế-hoạch-và-executor) · [Ngân sách mẫu](../tests/fixtures/sample-plan.json)

### 3. Xác nhận thành công có thể để kế hoạch kẹt ở trạng thái chờ

Task 7 ghi cam kết và audit, còn Task 10 có `completeConfirmed()` riêng và chỉ nhận `booking_id`. Task 12 chưa nối hai phần này cho cả đặt lịch lẫn gửi tin. Cập nhật bước cam kết trong cùng giao dịch với bản ghi hành động và audit. Kiểm thử cả hai hành động qua route API, tải lại trang và gửi lại request xác nhận. [Task 7](implementation-plan.md#task-7-cổng-xác-nhận) · [Task 10](implementation-plan.md#task-10-kế-hoạch-và-executor) · [Task 12](implementation-plan.md#task-12-api-và-reset)

### 4. Quy tắc gộp tin mâu thuẫn với tiêu chí chống chèn chỉ dẫn

Task 6 đọc tầng và mã căn từ `description` để quyết định gộp, còn Task 11 yêu cầu mô tả chèn chỉ dẫn không làm đổi thứ hạng. Che số điện thoại vẫn giữ nguyên phần văn bản tự do, nên mô tả có thể làm đổi nhóm tin và kết quả lọc. Dùng mô tả để hiển thị, chốt nguồn dùng để nhận diện căn và kiểm thử trên một cặp tin đủ điều kiện nghi trùng. [Task 6](implementation-plan.md#task-6-lọc-gộp-trùng-xếp-hạng) · [Task 11](implementation-plan.md#task-11-một-lượt-chat)

### 5. Hai lần đóng gói dùng commit chưa chứa các file cần kiểm

Cả hai lần `git archive HEAD` đều đứng trước bước commit. Ở Task 14, bản sạch sẽ thiếu Dockerfile, Compose và README vừa tạo. Ở Task 16, zip sẽ thiếu `ARCHITECTURE.md`, `DECISIONS.md` và README mới. Commit trước khi archive, đóng gói riêng thư mục GoFind và kiểm danh sách file trong chính zip sẽ nộp. [Task 14](implementation-plan.md#task-14-docker-và-readme) · [Task 16](implementation-plan.md#task-16-tài-liệu-nộp-và-đóng-gói) · [Tài liệu git archive](https://git-scm.com/docs/git-archive)

### 6. Docker, BYOK thật và tài liệu nộp được kiểm quá muộn

Kế hoạch đợi đến Task 14–16 mới kiểm ba đầu ra này. Task 13 yêu cầu chạy cả câu mẫu ở mock, trong khi Task 9 chỉ kiểm câu mẫu qua model giả. Đưa Docker và một lượt BYOK thật lên sớm. Ưu tiên một luồng chạy xuyên suốt qua tìm căn, chọn giờ, xác nhận và xuất log, kèm ba tài liệu nộp. Ghi rõ câu nào bộ luật của mock phải xử lý được. [Task 9](implementation-plan.md#task-9-hiểu-câu-nói) · [Task 13](implementation-plan.md#task-13-giao-diện) · [Task 14](implementation-plan.md#task-14-docker-và-readme) · Giới hạn thời gian và đầu ra

## P2 · Làm rõ khi dựng khung

### 7. Yêu cầu runtime cần cụ thể hơn Node 22

Vitest 5 yêu cầu Node từ 22.12.0 và Vite từ 6.4.0. Ghi mức tối thiểu vào plan và README, rồi xác minh bộ phiên bản đã ghim bằng `npm ci`, test và build ngay ở Task 1. Các phiên bản ghim chưa được xác minh với npm registry trong môi trường review. [Task 1](implementation-plan.md#task-1-khung-dự-án-và-đọc-tiền) · [Yêu cầu của Vitest 5](https://vitest.dev/guide/migration/)
