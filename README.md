# QuizMaster (`v3.4.26`)

Chrome Extension (Manifest V3) + Web/PWA quản lý Kho câu hỏi, ôn tập, phòng Lab mô phỏng và trình chạy luyện tập 3 chủ đề cho học phần **Truyền thông đa phương tiện** (HNUE).

## Tính năng chính
- **Kho câu hỏi & Ôn tập (Web/PWA + Extension Side Panel):** Hỗ trợ đủ 4 dạng câu hỏi (Trắc nghiệm 1/nhiều đáp án, Nối cột A-B, Sắp xếp, Điền từ), tìm kiếm tức thì `Ctrl + F`, chế độ Rà soát tập trung, Flashcard, Luyện tập và Thi thử.
- **Suy luận Đúng/Sai toán học từ điểm `%` (`extension/verifier.js`):** Lan truyền ràng buộc theo sóng đồng thời, bộ giải SAT/ILP, tự động chốt câu chứng minh 100% đúng và **bỏ chốt ngay lập tức** mọi đáp án bị chứng minh sai hoặc mâu thuẫn giữa các lượt nộp bài.
  - **Quy tắc chốt (v3.4.26):** chỉ tự chốt khi một lượt nộp có số câu đúng bằng số câu đã điền (10/10, 5/5...) hoặc có đáp án chuẩn từ máy chủ. Suy luận gián tiếp từ điểm 80%/90% không còn tự chốt, và các chốt cũ do suy luận gián tiếp được tự gỡ.
  - **Câu ghép nối:** điểm lượt nộp không tự chốt hay ghi đè đáp án (từng có lượt 10/10 với cặp ghép sai nghĩa); chỉ đáp án máy chủ hoặc bạn tự chốt mới có hiệu lực.
  - Đáp án bạn tự chốt kèm "Đã kiểm tra" không bao giờ bị lượt nào ghi đè.
- **Lịch sử lượt (v3.4.25):** tab trong Kho xem từng lượt nộp của mỗi topic (câu hỏi, đáp án đã nộp, trạng thái Đúng/Sai/Mâu thuẫn/Chưa rõ, đáp án Kho hiện tại), lọc theo topic/điểm, mở nhiều tab chi tiết như trình duyệt.
- **Trình chạy luyện tập 3 Topic & Giám sát 3 màn hình (`extension/runner-core.js`):** Chạy và theo dõi song song 3 chủ đề trên Chrome Extension lẫn Web Vercel, hỗ trợ xếp 3 cửa sổ song song, tùy chọn bật/tắt tự động nộp bài và phát hiện khóa thật từ hệ thống LMS.
- **Đồng bộ nhóm qua Supabase (`extension/sync.js`):** Đồng bộ câu hỏi, đáp án, ghi chú, lượt điểm `%` qua Realtime WebSocket & mã mời TOTP QR 40 giây.
- **Phòng Lab Đa phương tiện (`extension/lab-visuals.js`):** Mô phỏng tương tác Mã đường (NRZ, Manchester, AMI, HDB3...), Cây Huffman, CRC, PCM/Nyquist, Hamming và LZW.

## Cấu trúc thư mục
| Đường dẫn | Nội dung |
|---|---|
| `extension/` | Mã nguồn gốc của engine và Chrome Extension (nguồn sửa chính cho các `*.js` dùng chung) |
| gốc (`app.js`, `index.html`, `style.css`, `sw.js`...) | Bản Web/PWA; `sync_assets.py` sao chép engine từ `extension/` ra đây |
| `tools/` | Công cụ cào/đẩy dữ liệu bằng dòng lệnh (`auto_farm.py`, `collector_cli.py`, `push_bank.js`...) và file `.bat` khởi chạy |
| `docs/` | Hướng dẫn (`HUONG_DAN_*.md`, `UPGRADE_NOTES.md`) và `SUPABASE_SETUP.sql` |
| `tests/` | Kiểm thử Node và Python |
| `giao_trinh/` | Giáo trình PDF |
| `build_web.py`, `build_release.py`, `sync_assets.py` | Script đóng gói và đồng bộ |

## Cho người clone repo: nối vào Kho của chủ Kho
Repo không chứa dữ liệu 427 câu (nằm trên Supabase) và không chứa cấu hình kết nối. Extension chưa có `config.js` sẽ tự lấy cấu hình Kho mặc định từ trang deploy (`quizmaster-ttdpt.vercel.app/config.js`, chỉ nhận URL `*.supabase.co`) rồi tự đồng bộ giống bản deploy; cần có mạng lần đầu. Ngoài ra, chủ Kho mở QuizMaster, panel **Đồng bộ nhóm**, bấm **Chép liên kết mời** (hoặc đưa QR 6 số, hiệu lực 40 giây). Người mới dán liên kết vào ô **Nhập mã số** trên màn hình Kho là vào được, không cần file cấu hình. Mã 6 số trần chỉ dùng được trên máy đã biết máy chủ Supabase, và chỉ khi máy chủ Kho đang mở QuizMaster.

## Cài đặt & Chạy cục bộ

### 1. Cấu hình đồng bộ nhóm (tuỳ chọn)
Sao chép `web_config.example.json` thành `web_config.json`, điền Project URL, khóa publishable Supabase và mã nhóm của bạn (xem `docs/SUPABASE_SETUP.sql` và `docs/HUONG_DAN_WEB.md`):

```bash
python build_web.py
```

### 2. Nạp Chrome Extension (Load unpacked)
1. Chạy `python sync_assets.py` (tạo sẵn `extension/config.js` trống nếu chưa dùng Supabase).
2. Mở `chrome://extensions`, bật **Developer mode**, chọn **Load unpacked** và trỏ vào thư mục `extension/`.

### 3. Đóng gói bản phát hành & Chạy kiểm thử
```bash
# Kiểm thử Node (unit + E2E) và Python
node --test --test-concurrency=2 tests/*.test.js
python -m unittest discover -s tests -p "test_*.py"

# Đồng bộ, kiểm tra cú pháp và đóng gói 1 file ZIP Extension + thư mục site/ deploy Vercel
python build_release.py
```

## Cấu trúc thư mục
- `extension/` — Mã nguồn chính Chrome Extension MV3 và các module dùng chung (`quiz-core.js`, `verifier.js`, `sync.js`, `ai.js`, `runner-core.js`, `ui-pro.js`, `ui-study.js`, `lab-visuals.js`, `background.js`, `content.js`, `web-bridge.js`, `popup.*`).
- `index.html`, `app.js`, `style.css`, `sw.js` — Ứng dụng Web/PWA Kho câu hỏi & Phòng Lab.
- `tests/` — Bộ kiểm thử tự động Node.js & Python (`239` tests).
- `sync_assets.py`, `build_web.py`, `build_release.py` — Script đồng bộ tài nguyên, tạo bản web tĩnh `site/` và đóng gói Extension ZIP.
