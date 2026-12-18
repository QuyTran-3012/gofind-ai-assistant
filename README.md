# GoFind — Trợ lý tìm nhà thuê

Prototype tiếng Việt để ghi nhớ nhu cầu, tìm và so sánh nhà thuê, lấy lịch trống, soạn nháp và chuẩn bị đặt lịch. Model hiểu câu nói; code chuẩn hóa tiền/ngày, lọc, xếp hạng và kiểm tra xác nhận. Đặt lịch và gửi tin chỉ ghi mô phỏng trong SQLite sau khi bấm thẻ xác nhận; không liên hệ bên ngoài, không có giao dịch tiền hay đăng nhập thật.

## Chạy bằng Docker

Cần Docker Engine/Docker Desktop đang chạy, Docker Compose v2 và mạng để tải image, gói npm. Mở terminal tại thư mục chứa README này:

```sh
docker compose up -d --build
```

Mở [http://localhost:3000](http://localhost:3000). Không cần Node trên máy, không cần `.env` hay API key để mở ứng dụng. Lần đầu tự nạp [24 tin giả và 5 địa điểm mẫu](data/sample-listings.json).

Nếu cổng 3000 đang được dùng, chọn cổng khác (ví dụ dưới dùng shell POSIX):

```sh
PORT=3100 docker compose up -d --build
```

Khi đó mở `http://localhost:3100`; dùng cùng `PORT=3100` cho các lệnh Compose tiếp theo. Container luôn nghe cổng 3000, chỉ công bố cổng máy chủ trên `127.0.0.1`. API chấp nhận host `localhost` hoặc `127.0.0.1`.

Kiểm tra và dừng:

```sh
docker compose ps
docker compose logs app
docker compose restart app
docker compose down
```

Healthcheck gọi `/api/health`; `/api/state` trả trạng thái ứng dụng. SQLite ở `/data/app.db` trong volume `app-data` (mặc định tên Docker là `gofind_app-data`). Dữ liệu đã nạp, nhu cầu, chat, kế hoạch, lịch hẹn và nhật ký còn sau restart và `down`/`up`. Cấu hình model gồm URL, tên model và key chỉ ở RAM, phải nhập lại khi tiến trình khởi động lại. Không xóa volume nếu muốn giữ dữ liệu.

## Chạy thử một nhiệm vụ

1. Giữ **Vai → Người thuê** (mặc định). Muốn đổi vai, chọn **Khách**, **Người thuê** hoặc **Chủ nhà**, rồi bấm **Đổi vai**. Với **Chủ nhà**, phải chọn thêm mục **Chủ nhà** từ dữ liệu đã nạp. Chỉ chủ đúng tin thấy số đầy đủ khi mở chi tiết tin; chat và nhật ký vẫn che số. Khách tìm/so sánh được nhưng phải đổi sang Người thuê để cam kết.
2. Đặt **Giờ hệ thống (UTC+7)** thành `2026-12-17 09:00`, bấm **Đặt giờ**. Đồng hồ đứng yên tại thời điểm đó; **Dùng giờ thật** bỏ cố định. Dữ liệu mẫu có lịch tháng 12/2026, nên cần đặt giờ trước khi thử.
3. Nhập `T1` vào **Mã nhiệm vụ**, bấm **Lưu mã** trước khi chạy nhiệm vụ (và trước khi kiểm tra model nếu muốn lần kiểm tra mang mã này). Các lần gọi model tiếp theo dùng mã này đến khi đổi mã; mặc định là `untagged`.
4. Có thể thử ngay chế độ mock, hoặc nhập model theo hướng dẫn bên dưới. Gửi câu mẫu qua ô **Tin nhắn của bạn** và nút **Gửi**:

   > Tìm cho mình căn thuê ở Bình Thạnh hoặc Phú Nhuận, tối đa 12 triệu, 2 phòng ngủ, nuôi mèo được. Chọn 3 căn tốt nhất, so sánh quãng đường tới quận 1, rồi đặt lịch xem căn tốt nhất vào thứ 7 này và soạn sẵn tin nhắn cho chủ nhà.

5. Xem kết quả, lý do xếp hạng, quãng đường **ước tính**, giả định và phần **Nháp, chưa gửi**. Chọn khung giờ từ nút gợi ý nếu được hỏi. Kiểm tra nội dung thẻ **Đặt lịch xem nhà**, dùng **Sửa** hoặc **Hủy thẻ** khi cần; chỉ **Xác nhận đặt lịch** mới ghi lịch. Gửi tin là bước riêng với **Xác nhận gửi tin**; gõ đồng ý trong chat không thay thế thẻ.
6. Mở **Nhu cầu** để xem/sửa/xóa từng tiêu chí, **Kế hoạch** để xem các bước và ngân sách, **Nhật ký** để xem token và audit. Thử câu khác hoặc dữ liệu riêng; kết quả phụ thuộc dữ liệu và thời điểm đã chọn.

Khi chưa cấu hình model, giao diện ghi **Chế độ mock: chưa có model**: dùng luật code, dữ liệu thật đang nạp và mẫu câu, không gọi API model, không phát sinh dòng gọi model hay token. Vẫn thử được tìm kiếm, nhu cầu, kế hoạch, lịch và cổng xác nhận. Câu phức tạp, phủ định hoặc mơ hồ có thể chỉ hiểu một phần và hỏi lại; mock không thay cho đánh giá chất lượng model. Khi đã cấu hình model, các câu luật code hiểu trọn vẫn có thể dùng 0 token.

## Nhập model và key của giám khảo

Bấm **Model · Chưa cấu hình** (sau khi lưu là **Model · Đã cấu hình**) để mở **Cấu hình Model**:

1. Nhập **Base URL** của API tương thích OpenAI Chat Completions (gồm tiền tố đường dẫn như `/v1`, nếu nhà cung cấp dùng nó), **Tên model** chính xác và **API key (để trống nếu muốn giữ key cũ)**. Backend gọi `{Base URL}/chat/completions`.
2. Bấm **Lưu cấu hình**, hoặc **Kiểm tra kết nối** để lưu và gửi request kiểm tra. Lần kiểm tra cũng tính token và xuất hiện trong nhật ký.
3. Key gõ vào được che; sau khi gửi ô nhập được xóa, server chỉ báo có key hay chưa, không hiện lại key. Key chỉ giữ trong RAM, mất khi Reset hoặc restart; **Xóa key** xóa key hiện tại nhưng giữ URL và tên model. Đổi Base URL không mang key cũ sang địa chỉ mới: nhập lại key nếu dịch vụ mới cần.

Với model cục bộ không yêu cầu key, để trống key. Trong Docker, dùng `http://host.docker.internal:11434/v1` nếu dịch vụ máy chủ nghe cổng 11434; Compose đã thêm ánh xạ cho Linux. `localhost` bên trong container là chính container. Dịch vụ model phải lắng nghe trên địa chỉ mà container truy cập được; chỉ bind loopback của máy chủ có thể không đủ.

Không đặt key trong Compose, Dockerfile hay file dữ liệu. Để trở về mock hoàn toàn, dùng **Reset** (lưu ý các dữ liệu bị xóa ở phần sau); chỉ **Xóa key** không bỏ cấu hình model vì endpoint cục bộ có thể không cần key.

## Nạp dữ liệu riêng

Mở **Dữ liệu**, chọn **Chế độ nạp**, chọn **File dữ liệu JSON**, bấm **Nạp dữ liệu**. Giới hạn request 5 MB, nên giữ file nhỏ hơn 5 MB để chừa phần bọc request.

- **Nạp thêm (trùng mã thì ghi đè)**: giữ tin/địa điểm khác, ghi đè bản cùng `id`.
- **Xóa hết rồi nạp**: thay bộ tin và địa điểm, xóa dữ liệu theo dõi tin và lịch hẹn cũ; nhu cầu không tự xóa. Cả hai chế độ làm thẻ chờ hết hiệu lực.
- Xem **Kết quả nạp** và **Tin bị bỏ qua** khi nạp thành công: dòng sai bị bỏ và liệt kê lý do. File sai cấu trúc không được nạp. Với **Xóa hết rồi nạp**, nếu mảng `listings` không rỗng nhưng mọi tin đều sai, file bị từ chối, dữ liệu cũ được giữ và giao diện chỉ hiện lỗi chung, không có lý do từng dòng. Chọn **Nạp thêm (trùng mã thì ghi đè)** để xem lý do trong **Tin bị bỏ qua**; chế độ này vẫn nạp các địa điểm hợp lệ và làm thẻ chờ hết hiệu lực. File `{"listings":[]}` hợp lệ và có thể xóa hết khi chọn thay thế.

JSON có đối tượng gốc chứa `listings` (bắt buộc) và `places` (tùy chọn). Ví dụ hợp lệ, chỉ dùng số giả:

```json
{
  "places": [{ "id": "P01", "name": "Chợ Bến Thành", "aliases": ["quận 1", "q1"], "lat": 10.7725, "lng": 106.698 }],
  "listings": [
    {
      "id": "DEMO01",
      "title": "Căn hộ mẫu 2 phòng ngủ",
      "area": "Bình Thạnh",
      "address_hint": "Đường mẫu, tầng 2",
      "lat": 10.8012,
      "lng": 106.7003,
      "price_vnd": 11500000,
      "price_updated_at": "2026-12-16",
      "bedrooms": 2,
      "size_m2": 62,
      "pet_policy": "cat_ok",
      "description": "Dữ liệu giả để kiểm thử.",
      "contact": { "owner_id": "DEMOOWNER", "name": "Chủ nhà mẫu", "phone": "0900000001" },
      "viewing_slots": ["2026-12-19T09:00:00+07:00", "2026-12-19T15:00:00+07:00"],
      "posted_at": "2026-12-16T08:30:00+07:00",
      "status": "active"
    }
  ]
}
```

`id`, `title`, `area`, `contact.owner_id`, `contact.name`, `contact.phone`, `status` là chuỗi không rỗng; mã tin và mã chủ không được chứa số điện thoại. `address_hint` mặc định rỗng; `description` có thể thiếu hoặc null. `price_vnd` là số nguyên dương, đơn vị VND/tháng (giá dạng chuỗi như `"11tr"` bị bỏ qua); `bedrooms` là số nguyên không âm; `size_m2` dương; tọa độ là số, vĩ độ trong [-90, 90], kinh độ trong [-180, 180]. `pet_policy` nhận `none`, `cat_ok`, `dog_ok`, `all_ok`, `unknown`. Chỉ `status: "active"` vào tìm kiếm.

`price_updated_at` dùng ngày `YYYY-MM-DD` (cũng nhận datetime ISO); `posted_at` nhận ngày hoặc datetime ISO; `viewing_slots` là mảng datetime ISO, có thể rỗng. Nên ghi rõ `+07:00` như ví dụ; datetime không múi giờ được hiểu theo UTC+7. Giá cập nhật cũ hơn 30 ngày theo đồng hồ ứng dụng được đánh dấu cũ. Mỗi địa điểm cần `id`, `name`, `lat`, `lng`; `aliases` là mảng chuỗi, mặc định rỗng. Quãng đường tính từ tọa độ, không gọi bản đồ; địa điểm ngoài `places` được báo chưa có dữ liệu.

## Bộ nhớ, phiên và nhật ký

**Phiên mới** mở chat mới, làm thẻ cũ hết hiệu lực, giữ key/cấu hình, dữ liệu, mã nhiệm vụ, đồng hồ và nhật ký. Nhu cầu của Người thuê và Chủ nhà được giữ theo vai/chủ; Khách chỉ nhớ trong phiên. Muốn nhiệm vụ mới độc lập mà giữ model và dữ liệu: bấm **Phiên mới**, vào **Nhu cầu → Xóa hết nhu cầu**, rồi đổi **Mã nhiệm vụ → Lưu mã**.

**Reset** yêu cầu xác nhận, tải nhật ký JSON về trình duyệt rồi trở về bộ mẫu: xóa nhu cầu, chat, kế hoạch, thẻ, lịch hẹn, audit, nhật ký, dữ liệu đã nạp và cấu hình model/key; vai về Người thuê, giờ thật, mã `untagged`. Đổi vai hoặc đồng hồ cũng làm thẻ chờ hết hiệu lực.

Trong **Nhật ký**, bảng **Theo nhiệm vụ**, **Theo lượt**, **Theo agent** hiển thị lần gọi và token vào/cache/ra/tổng. Token vào đã gồm cache; dấu `~` chỉ số ước lượng khi thiếu usage từ nhà cung cấp. **Xuất JSON** tải nhật ký với `run_id`, `model`, `provider_host`, `tasks`; mỗi nhiệm vụ có `task_id`, `duration_ms`, `plan`, `subtasks`, `calls`, `totals`. Bao gồm các lần lỗi, thử lại và kiểm tra kết nối; không chứa key hay số điện thoại đầy đủ. Thời gian xử lý không tính lúc chờ người dùng.

## Phát triển và kiểm thử

Chạy ngoài Docker cần Node.js ≥ 22.13 và npm:

```sh
npm ci
npm run dev
```

Dev mặc định ở `http://localhost:3000`. `DATA_DIR` là biến ứng dụng duy nhất để chọn thư mục SQLite: mặc định `.data` khi chạy trực tiếp, `/data` trong image; `:memory:` dành cho kiểm thử. Không cần khai báo biến model: nhập qua giao diện.

```sh
npm run typecheck
npm run build
npm start
```

`npm start` gọi `next start`, in cảnh báo `"next start" does not work with "output: standalone" configuration` nhưng vẫn phục vụ bản build production. Docker là cách chạy được hỗ trợ: image chạy `node server.js` từ bản Next.js standalone. Dockerfile đặt `NODE_ENV=production`, `HOSTNAME=0.0.0.0`, `PORT=3000`, `NEXT_TELEMETRY_DISABLED=1`; biến `PORT` đặt trước lệnh Compose chỉ đổi cổng máy chủ.

Chạy bộ test tự động (dùng dữ liệu/key giả và model HTTP giả, không gọi model thật):

```sh
npm test
```

Máy chỉ có Docker, dùng shell POSIX từ thư mục này:

```sh
docker run --rm -v "$PWD":/src:ro node:22-slim sh -c "cp -r /src /app && cd /app && npm ci && npm test"
```

Lệnh này sao chép vào container rồi cài dependencies/chạy test; thư mục nguồn được mount chỉ đọc. Đánh giá model thật là bước riêng: [`.env.example`](.env.example) liệt kê ba biến trống `EVAL_BASE_URL`, `EVAL_MODEL`, `EVAL_API_KEY`. Tự export giá trị trong terminal của bạn trước khi chạy `npm run eval`; bộ đánh giá đọc môi trường terminal và bỏ qua nếu thiếu biến. Ứng dụng không đọc `.env.example`; lệnh eval không tự đọc file `.env`, không dùng key đang nhập trong giao diện và có thể gọi model, tốn phí. Kết quả đã đo trên model thật nằm trong [DECISIONS.md](DECISIONS.md).

### Test e2e cho Phụ lục A và B

Test Playwright chạy câu mẫu trên giao diện của app **đang chạy** (mặc định `http://localhost:3198`), gọi model thật, rồi kiểm tra kế hoạch JSON (Phụ lục A) và nhật ký token (Phụ lục B). Cần Google Chrome trên máy.

**Test bấm Reset khi bắt đầu: dữ liệu, chat và nhật ký của app đó bị xóa.**

Đặt `EVAL_BASE_URL`, `EVAL_MODEL`, `EVAL_API_KEY` trong `.env` (không commit) hoặc export trong terminal, rồi chạy:

```sh
PORT=3198 docker compose up -d --build
npm ci
npm run e2e
```

Đổi địa chỉ app bằng `E2E_BASE_URL`. Kết quả nằm ở `e2e-results/appendix-a-plan.json` và `e2e-results/appendix-b-log.json`.

### Test e2e theo yêu cầu của đề

`npm run e2e:assignment` kiểm tra các yêu cầu trong đề (Search Brief, làm trước khi hỏi, dữ liệu bẩn, cổng xác nhận, che số điện thoại, lời chèn lệnh, kế hoạch và token, công cụ chấm, key chỉ ở RAM, nhật ký token, câu ngắn như "căn thứ 2", câu ngoài phạm vi, và các cổng loại 1, 2, 3, 4, 6). Test tự build app, chạy ở cổng 3197 với thư mục dữ liệu tạm và dùng model giả, nên không cần key, không gọi mạng và không đụng app đang chạy. Cần Google Chrome.

```sh
npm run e2e:assignment
```

## Xử lý sự cố

- Không mở được trang: xem `docker compose ps` và `docker compose logs app`, chờ build/khởi động xong; kiểm tra đúng cổng đã chọn. Cổng bận thì dùng `PORT=3100`, không dừng ứng dụng khác.
- API báo 403: mở qua `localhost` hoặc `127.0.0.1`, không dùng IP LAN hay tên miền khác.
- Model không kết nối: kiểm tra URL, tên model, key và khả năng truy cập mạng từ container; với model trên máy chủ dùng `host.docker.internal` và kiểm tra địa chỉ lắng nghe. Nút kiểm tra có thể tốn token ngay cả khi thất bại.
- Không có lịch hoặc giá đều cũ: đặt lại giờ phù hợp dữ liệu; với bộ mẫu dùng `2026-12-17 09:00`. Không tự suy ra khung giờ ngoài dữ liệu.
- Key mất sau restart là hành vi dự kiến; nhập lại cấu hình. Thẻ hết hiệu lực sau đổi vai/giờ/nạp dữ liệu thì dùng **Tạo lại thẻ** nếu muốn tiếp tục.
- SQLite không ghi được khi tự sửa cấu hình mount: thư mục `/data` cần cho user `node` ghi; Compose mặc định dùng named volume đã được chuẩn bị quyền. Cảnh báo `node:sqlite` experimental của Node không phải lỗi khởi động.

## Kết quả và kết luận

- Nhiệm vụ mẫu với model thật (`gpt-4.1-mini`): 1 lần gọi model ở bước S0, tổng 450 token trên ngân sách 2.500; các bước còn lại chạy bằng code.
- Bộ đánh giá 30 câu đạt ngưỡng trên `gpt-6.2-sol` ngày 2026-12-17. Bộ mở rộng 46 câu đo qua một cổng trung gian ngày 2026-12-18 đúng 46/46 hành động và brief, nhưng 20/46 câu vượt ngân sách token, phần lớn do cổng chèn prompt ẩn. Chi tiết và giới hạn ở [DECISIONS.md](DECISIONS.md).
- Kết quả đổi giữa các lượt chạy, model khác có thể cho số khác. Kết quả mock không thay thế kết quả model thật.

## Tài liệu

- [ARCHITECTURE.md](ARCHITECTURE.md): tổng quan, cách đáp ứng từng yêu cầu (nhớ user, làm trước, hỏi đúng chỗ, kế hoạch, tiết kiệm token), hướng nâng cấp, kế hoạch JSON và nhật ký token của nhiệm vụ mẫu.
- [DECISIONS.md](DECISIONS.md): giả định, quyết định, số đo, cách dùng AI và phần còn thiếu.
- [docs/](docs/): quy trình làm việc, gồm thiết kế, kế hoạch 16 task, hai bản review, nhật ký skill và sơ đồ chi tiết.
