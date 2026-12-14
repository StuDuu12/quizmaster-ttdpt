# QuizMaster 1.3.3

Bản 1.3.0 thêm tab **Ngân hàng câu hỏi không có đáp án** và quét chỉ đọc trên trang chính/trang test. Bản 1.2 thêm quét theo chu kỳ có điều tiết tải trên trang test, lưu tiến độ và tiếp tục phiên đã dừng. Tiện ích hỗ trợ extension trên cả `learning2ne1.com` và `test.learning2ne1.com`. Sau khi cập nhật, tải lại tiện ích ở trang quản lý extension, cấp quyền truy cập tên miền mới nếu trình duyệt yêu cầu, rồi tải lại tab luyện tập. Mã câu hỏi được phân biệt theo tên miền để dữ liệu hai trang không ghi đè nhau.

Ngân hàng và bộ quét dùng chung quy tắc nhận dạng câu hỏi. Hỗ trợ trắc nghiệm (cả nhiều đáp án), nối cột, điền từ và sắp xếp.

## Thiết lập nghỉ rõ ràng (1.3.3)

Ô **Nghỉ giữa chu kỳ (phút)** cho phép chọn 1–120 phút, mặc định 15. Ô này khác với **Nghỉ tối thiểu mỗi yêu cầu (giây)** (giãn cách HTTP, áp dụng khi bắt đầu phiên mới). Thiết lập chu kỳ được lưu khi bấm **Áp dụng nghỉ chu kỳ**, hoặc dùng ngay khi bắt đầu/tiếp tục phiên.

Trong lúc đang nghỉ giữa chu kỳ, đổi số phút rồi bấm Áp dụng: thời điểm hết nghỉ được tính lại từ lúc bắt đầu khoảng nghỉ đó. Để kết thúc phần nghỉ chu kỳ đang chờ, bỏ chọn **Lặp lại sau khi quét hết các bài**, rồi bấm Áp dụng. Phiên sẽ dừng sau chu kỳ đã hoàn tất, không đọc thêm một chu kỳ mới. Muốn quét một lượt mới, bấm Quét câu hỏi và lựa chọn sau khi phiên dừng.

Dòng lý do nghỉ phân biệt nghỉ giữa chu kỳ, nghỉ giữa lượt, nghỉ sau 20 lượt, giãn cách yêu cầu/chờ máy chủ và khoảng nghỉ cũ chưa rõ loại. Khoảng chờ bảo vệ do 429/503/Retry-After, giãn cách yêu cầu và nghỉ sau nhiều lượt không bị rút ngắn bởi nút chu kỳ. Khoảng nghỉ giữa chu kỳ mới không còn bị cộng vào khóa giãn cách HTTP chung giữa hai tên miền.

**Dữ liệu nghỉ từ bản cũ:** nếu checkpoint còn lưu rõ lý do nghỉ chu kỳ, tool chuyển sang loại chu kỳ và cho điều chỉnh. Nếu bản cũ đã làm mất lý do (chỉ còn “Tiếp tục thời gian nghỉ đã lưu”), tool ghi rõ là chưa phân loại và giữ thời gian còn lại; không đoán đó là nghỉ tùy chọn rồi bỏ nhầm giới hạn máy chủ. Giới hạn chung do bản cũ ghi lại cũng được giữ đến hết. Điều này chỉ ảnh hưởng khoảng chờ còn tồn tại từ bản cũ.

Tải lại tiện ích rồi tải lại tab; bảng thu thập phải ghi **QuizMaster 1.3.3**. Kiểm thử điều khiển nghỉ tại `/tests/collector-rest.html` không gửi yêu cầu tới website thật.

## Theo dõi quét bị đứng ở 0 lượt (1.3.2)

Dừng phiên cũ, tải lại tiện ích trong trang quản lý extension của Brave/Chrome/Edge, rồi tải lại tab chủ đề. Tiêu đề bảng thu thập phải hiện **QuizMaster 1.3.2**. Chỉ tải lại tiện ích mà giữ nguyên tab cũ có thể làm mã đang chạy mất kết nối với background.

Trong bản mới, số **bài đã lưu** chỉ tăng sau khi lưu thành công. Ngay cả trước bài đầu, bảng hiện số yêu cầu, phản hồi, bài tìm thấy và câu đã đọc. Dòng bước hiện tại cho biết đang đọc chủ đề, tìm Learning Bit, đọc đề hay lưu ngân hàng. Mở **Nhật ký quét và phản hồi máy chủ** để xem đường dẫn, mã HTTP và các lần thử lại. Máy chủ 429/503 sẽ có lý do chờ rõ ràng, vẫn tôn trọng Retry-After.

Nút **Dừng quét** hủy yêu cầu GET đang chờ và không tự gửi lại yêu cầu vừa hủy. Nếu đã bắt đầu nộp POST trên trang test, nút này chờ hoàn tất/lưu kết quả rồi dừng để tránh nộp lại. Yêu cầu HTTP giữ giới hạn 30 giây mỗi lần; các thao tác kết nối/lưu của tiện ích có giới hạn 15 giây và báo lỗi thay vì chờ vô hạn. Thời gian nghỉ giữa các yêu cầu và chu kỳ vẫn được giữ khi tiếp tục.

Đã chạy thử luồng chỉ đọc trên trang chính trong phiên kiểm tra: đọc được một bài, lưu 10 câu, không nộp bài. Chưa tái hiện được phiên treo trên Brave của người dùng; dùng nhật ký mới để xác định lỗi thực tế nếu còn lặp lại. Kiểm thử giả lập tại `/tests/collector-progress.html` bao gồm 503 trước bài đầu, hủy GET đang chờ và background không phản hồi.

## Phân biệt nguồn và trạng thái (1.3.1)

Hai tab **Có đáp án** và **Chưa có đáp án** là hai nhóm không trùng nhau theo cùng mã câu và URL nguồn. Tab Có đáp án gồm đáp án đầy đủ và đáp án một phần, có bộ lọc để tách riêng. Tab Chưa có đáp án chỉ giữ câu chưa có lời giải; bản sao đề gốc của câu đã có lời giải không còn được tính lần nữa ở tab này. Dữ liệu lưu gốc vẫn được giữ nguyên.

Bảng **Phân bố theo nguồn** chia ba nguồn (Trang test, Trang thật, Chưa rõ nguồn) và ba trạng thái (Đầy đủ, Một phần, Chưa có). Bấm số lượng để mở đúng nhóm. Mỗi câu có nhãn nguồn và trạng thái, kèm URL nguồn khi có. Cùng mã ở hai tên miền vẫn được giữ riêng; đáp án trang test không tự chuyển sang câu trang thật. Không gán nguồn cho bản ghi thiếu URL hoặc có tên miền ngoài hai trang này.

Nguồn được lọc cùng với từ khóa, dạng câu và trạng thái; xuất kết quả lọc lấy đúng nhóm đang xem. Xuất toàn bộ lấy toàn bộ tab đang chọn. Số lượng trên tab và trong bảng phân bố được cập nhật khi tiện ích thu thêm dữ liệu hoặc nhập JSON.

## Kho câu hỏi không có đáp án

Mở `http://127.0.0.1:8765/#raw` hoặc tab **Ngân hàng câu hỏi không có đáp án** trong ngân hàng tiện ích. Kho này giữ câu hỏi, ảnh, mã nguồn câu hỏi, tất cả lựa chọn đã đọc được, các bước sắp xếp theo lần hiển thị và hai cột nối riêng. Không lưu đáp án đúng/cặp đúng/thứ tự đúng trong kho này. Có tìm kiếm không dấu, lọc dạng, phân trang, xuất kết quả lọc và nhập/xuất JSON riêng.

1. Tải lại QuizMaster 1.3.0 ở trang quản lý tiện ích rồi tải lại trang chủ đề/bài luyện tập.
2. Trên `learning2ne1.com/view/chude_8.html` hoặc trang tương ứng ở tên miền test, bấm **Quét câu hỏi và lựa chọn**. Dùng phiên tài khoản đã đăng nhập trong trình duyệt.
3. Tool tìm liên kết luyện tập truy cập được, chỉ GET để đọc đề, lưu toàn bộ câu hỏi đang được máy chủ hiển thị và không nộp bài. Mỗi chu kỳ đọc một lần mỗi bài; có thể bật chu kỳ liên tục. Độ trễ, thời gian nghỉ, giới hạn phiên và dừng khi gặp xác minh vẫn áp dụng.
4. Mở **Mở ngân hàng ↗** để xem kho gốc trong tiện ích. Dữ liệu mới của tiện ích cập nhật ở đó. Muốn xem tại localhost: xuất JSON từ tab kho gốc của tiện ích, rồi nhập vào tab kho gốc trên localhost.

Kho gốc có vùng lưu riêng `quizmaster_raw_bank` trong tiện ích và `quizmaster_raw_bank_app` ở localhost. `raw_question_bank.json` chứa 10 câu đã đọc trực tiếp từ một đề ở trang chính khi kiểm tra bản 1.3; file này được nạp vào cả ba bản giao diện. Các câu/cấu trúc có sẵn trong ngân hàng cũ cũng được đưa sang dạng không có lời giải khi mở tab; bản gốc có đáp án được giữ riêng. Câu cũ thiếu lựa chọn sẽ hiện thông báo cần quét để bổ sung, không tự tạo lựa chọn.

**Giới hạn:** đọc lại một đề đang mở có thể chỉ trả lại cùng nhóm câu hỏi. Chế độ chỉ đọc không tự nộp hoặc tạo lượt mới để ép đổi đề. Tool lấy đủ các lựa chọn máy chủ hiển thị trong đề đã đọc, chưa thể bảo đảm đã lấy toàn bộ ngân hàng ẩn hay Learning Bit chưa mở. Khi bạn làm bài/đề mới trên web, mở lại hoặc quét lại để bổ sung.

Khóa phiên của tiện ích được điều phối chung trong background giữa trang chính và trang test; tiến độ lưu riêng từng tên miền và thời gian nghỉ được giữ khi chuyển trang. Không chạy CLI cùng lúc với tiện ích.

## Dùng bản mới

1. Mở `chrome://extensions` hoặc `edge://extensions`, tải lại QuizMaster đã cài từ thư mục `extension`.
2. Tải lại tab trang test. Khi mở `show_score_lt.html`, tool tự đọc bảng kết quả và lưu ngân hàng.
3. Mở trang chủ đề trên **test.learning2ne1.com**, ví dụ `https://test.learning2ne1.com/view/chude_8.html`, hoặc trang luyện tập/kết quả. Bảng thu thập nhận đường dẫn chủ đề hoặc bài `luyentap.php`. Trang chủ đề không cần chứa đáp án: tool tìm bài luyện tập được liên kết, đọc đề, nộp bài và lấy đáp án từ bảng kết quả.
4. Chọn giới hạn lượt/chủ đề, số lượt không có **dữ liệu mới**, độ trễ và thời lượng phiên. Bật **Liên tục theo chu kỳ** rồi bấm **Bắt đầu phiên mới**. Mặc định: 100 lượt/chủ đề, chuyển chủ đề sau 30 lượt không có dữ liệu mới, phiên tối đa 240 phút. Hết các chủ đề, nghỉ 15 phút rồi kiểm tra lại cho đến giới hạn phiên. Chỉ quét các Learning Bit tài khoản truy cập được. Nút **Dừng sau lượt này** lưu xong lượt hiện tại rồi dừng; trong thời gian nghỉ có thể dừng ngay.
5. Mở ngân hàng từ popup hoặc bảng thu thập. Có tìm kiếm không dấu, nhiều từ khóa, cụm từ trong ngoặc kép; tìm cả lựa chọn, hai cột nối và các bước. Có phạm vi chỉ câu hỏi/chỉ đáp án, bộ lọc dạng/trạng thái, phân trang và xuất riêng kết quả lọc.

Quét nhiều lượt thực hiện tạo và nộp bài luyện tập trên trang test. Quét tự động chỉ hoạt động trên tên miền test; trang chính vẫn có công cụ đọc câu hỏi/kết quả và hỗ trợ luyện tập.

## Điều tiết tải và tiếp tục

- Gửi tuần tự, mặc định nghỉ **8–11 giây giữa hai yêu cầu**, kể cả từ đọc đề đến nộp bài; mức tối thiểu cho phép là 5 giây cộng độ trễ ngẫu nhiên.
- Nghỉ thêm **15–20 giây giữa các lượt**, **90 giây sau mỗi 20 lượt**, **15 phút sau một chu kỳ**. Giới hạn phiên mặc định **4 giờ**, tối đa cấu hình 24 giờ.
- Khi gặp 429/lỗi máy chủ/mất kết nối, tăng thời gian chờ từ 30 giây theo cấp số nhân và tôn trọng `Retry-After` nếu dài hơn. Chỉ GET được thử lại, tối đa ba lần; POST không được tự gửi lại.
- Gặp 403, CAPTCHA/trang xác minh, hết đăng nhập hoặc thiếu đề/bảng kết quả thì dừng để kiểm tra trực tiếp. Tool không né cơ chế bảo vệ của web. Không thể đảm bảo website không gặp sự cố; nên tăng độ trễ nếu máy chủ phản hồi chậm.
- **Tiếp tục phiên đã lưu** giữ phạm vi, cấu hình và vị trí quét trước đó. Đóng tab thì phiên dừng; mở lại và bấm tiếp tục. Thời gian nghỉ còn lại được giữ cả khi chọn bắt đầu phiên mới.
- Lượt POST bị mất phản hồi được ghi riêng. Khi tiếp tục, tool chỉ đọc trang kết quả; nếu máy chủ vẫn đưa lại mã đề chưa rõ kết quả, tool từ chối nộp lại. Kiểm tra/nộp lượt này trực tiếp trên web để chuyển sang đề mới; đổi chủ đề không xóa dấu vết lượt chưa rõ.
- Chỉ một tab tiện ích quét trên cùng tên miền trong một hồ sơ trình duyệt. CLI cũng chỉ cho phép một tiến trình trong thư mục tool. **Chỉ chạy một trong hai: tiện ích hoặc CLI**, và không mở nhiều hồ sơ/máy quét cùng tài khoản; hai cách chạy không chia sẻ khóa hoặc thời gian nghỉ.

Tiến độ tiện ích lưu trong bộ nhớ tiện ích; CLI lưu `scan_checkpoint.json`. Câu hỏi/cấu trúc được lưu ngay trước khi nộp để không mất dữ liệu nếu phản hồi lỗi.

## Quét bằng Python

```powershell
python -m pip install -r requirements.txt
python tools/auto_farm.py --all-courses --continuous --delay 8 --max-minutes 240
# Tiếp tục phiên đã lưu, giữ cấu hình cũ:
python tools/auto_farm.py --resume
```

`--all-courses` chỉ tìm bài luyện tập được liên kết trong các khóa học tài khoản đang truy cập được. Mặc định không có tùy chọn này sẽ quét khóa học 8. Có thể dùng `--course 8`, lặp `--course`, hoặc `--url "https://test.learning2ne1.com/view/luyentap.php?..."` để chọn phạm vi cụ thể. `--delay` mặc định 8 giây giữa các yêu cầu (cộng 0–3 giây ngẫu nhiên); yêu cầu tối thiểu 5 giây. CLI chỉ lặp chu kỳ khi có `--continuous`. `--resume` dùng cấu hình trong tiến độ đã lưu. `Ctrl+C` dừng và lưu.

Tài khoản lấy từ biến môi trường `QUIZMASTER_USERNAME`, `QUIZMASTER_PASSWORD`, hoặc file riêng `.quizmaster.local.json`. Nếu chưa có, tool hỏi khi chạy; mật khẩu nhập được ẩn. Tài khoản cấu hình cũ đã được chuyển sang file riêng này, không còn nằm trong mã nguồn. Không chia sẻ file riêng hoặc bản sao lưu cũ có chứa cấu hình cũ.

Sau mỗi lượt, ngân hàng JSON và `default_bank.js` của cả ba bản (gốc, `practice_web`, `extension`) được ghi đồng bộ qua file tạm rồi thay thế. `scan_report.json` lưu phạm vi, số lượt, số câu đã đọc, số câu mới, số bản ghi được bổ sung và lý do dừng. Báo cáo được cập nhật cho lần chạy gần nhất. File cũ trước nâng cấp ở `backups/before-upgrade-2026-10-20.zip`.

## Hiểu trạng thái đáp án

- **Đáp án đầy đủ:** máy chủ trả về đủ đáp án theo cấu trúc đang có.
- **Cần bổ sung:** máy chủ chỉ trả về một phần hoặc dữ liệu nối/sắp xếp cũ chưa được xác nhận.
- **Chưa có đáp án:** lưu được câu hỏi nhưng chưa có đáp án.

Qua kiểm tra thực tế, trang kết quả hiện thường chỉ hiển thị một cặp đúng của câu nối và một bước của câu sắp xếp. Tool giữ nguyên phần này, đồng thời lấy các lựa chọn/hai cột/các bước từ trang làm bài. **Thứ tự lựa chọn đang hiển thị và cặp người dùng đã chọn không được coi là đáp án đúng.** Câu chưa đủ đáp án không được tự điền hoặc tính vào mẫu số chấm điểm. Dữ liệu cũ vẫn có bản sao lưu.

Dữ liệu từ phiên cũ không được dùng để gán mã cho kết quả đang mở. Chỉ luồng quét trực tiếp trang đề → nộp bài → trang kết quả mới gắn cấu trúc vào mã câu hỏi tương ứng; kết quả mở riêng được lưu với dữ liệu xác định được trên chính trang đó.

Các câu có mã nguồn khác nhau được giữ riêng kể cả cùng lời câu hỏi. Dữ liệu cũ chỉ có lời câu hỏi có giới hạn nhận dạng; khi không có mã hoặc hình gốc, không thể khôi phục chắc chắn những câu đã từng bị tool cũ gộp nhầm.

Tool chưa xác định chắc chắn tổng số câu hỏi của ngân hàng máy chủ. Dừng vì nhiều lượt không có dữ liệu mới **không chứng minh đã thu được 100%**. Những Learning Bit chưa được mở cho tài khoản sẽ không được quét. Có thể chạy lại để bổ sung khi trang test có dữ liệu mới.

## Luyện tập và đồng bộ

Mở `index.html` hoặc `tools/start_practice.bat` để xem bản độc lập. Bản độc lập dùng dữ liệu cục bộ của trình duyệt; muốn đưa dữ liệu thu từ extension sang bản này, xuất JSON từ extension rồi nhập vào ngân hàng. Trong bản extension, ngân hàng cập nhật trực tiếp khi bộ quét lưu dữ liệu.

## Kiểm tra mã

```powershell
node --test tests/core.test.js tests/storage.test.js tests/scan-policy.test.js tests/raw-bank.test.js tests/bank-allocation.test.js tests/rest-settings.test.js
python -m unittest discover -s tests
python sync_assets.py
python -m http.server 8765 --bind 127.0.0.1
```

Mở `http://127.0.0.1:8765/tests/browser.html` để chạy kiểm tra DOM với các mẫu HTML câu hỏi đã loại phần tài khoản. Các nguồn dùng chung: `app.js`, `index.html`, `style.css` ở gốc; `extension/quiz-core.js` cho bộ xử lý. Chạy `sync_assets.py` sau khi sửa các nguồn này.

Kiểm tra kho gốc: mở `/tests/raw-app.html` để chạy kiểm tra giao diện bằng bộ nhớ giả lập (không ghi vào kho thật); `/tests/browser.html` kiểm tra quét GET-only và giữ đủ các cấu trúc.
