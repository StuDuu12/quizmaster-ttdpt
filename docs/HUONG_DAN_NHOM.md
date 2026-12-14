# Kho câu hỏi dùng chung cho cả nhóm

Mỗi người cài extension QuizMaster. Extension tự đẩy câu hỏi mới quét được và đáp án (đã chốt hoặc tạm) lên một bảng chung,
rồi kéo về mỗi 2 phút. **API key AI không bao giờ được đồng bộ.**

## Người tạo Kho (làm một lần)
1. Tạo project miễn phí tại https://supabase.com.
2. Vào **SQL Editor**, dán toàn bộ file [`SUPABASE_SETUP.sql`](SUPABASE_SETUP.sql) và bấm **Run**.
   (Cũng có nút **Chép SQL thiết lập** trong QuizMaster → Kho → mục *Nhóm* → *Cách tạo Kho dùng chung*.)
3. Vào **Project Settings → API**, chép **Project URL** (`https://xxxx.supabase.co`) và **anon public key**.
4. Đặt một **mã nhóm** dài, khó đoán (8–64 ký tự chữ không dấu, số, `-` hoặc `_`), ví dụ `lop-ttdpt-2026-x7k2`.

## Mỗi thành viên (extension và web giống nhau: chỉ nhập mã nhóm)
Địa chỉ Supabase và khóa công khai đã nhúng sẵn trong extension (`extension/config.js`) và trong trang web, nên không ai phải nhập chúng.
- **Dùng web:** mở link, nhập **mã nhóm** → vào Kho. Không cần cài gì.
- **Dùng extension** (để quét câu hỏi mới): giải nén zip → `chrome://extensions` → Developer mode → Load unpacked,
  rồi mở **Kho ↗** → mục **Nhóm** → nhập **mã nhóm** → tích **Bật đồng bộ**.

## Chủ Kho (người tạo mã)
- Mở Kho trong extension → **Nhóm** → **Tạo mã ngẫu nhiên** (hoặc tự gõ mã), bấm **Chép mã** rồi gửi riêng cho thành viên.
- Đổi sang project Supabase khác: chạy `python build_web.py --url ... --key sb_publishable_...` để cập nhật `config.js`
  cho cả extension và site, rồi gửi lại zip extension và deploy lại site.

## Cách ghép dữ liệu khi nhiều người cùng sửa
- Câu hỏi: ai quét được câu mới thì cả nhóm có.
- Đáp án: mỗi lần sửa, chốt, bỏ chốt hoặc xóa, đáp án tăng **số phiên bản**. Bản có số cao hơn thắng,
  nên một người bỏ chốt thì cả nhóm thấy bỏ chốt. Bản cũ không thể ghi đè bản chốt mới hơn.
- Hai người sửa cùng lúc từ cùng một phiên bản: bản đã chốt thắng, nếu không thì bản mới hơn thắng.
- Đáp án đúng do máy chủ trường trả về (sau khi nộp bài) cũng được chia sẻ và hiện là "đã chốt · đáp án máy chủ".

## Bảo mật và lưu ý
- Ai biết **mã nhóm** đọc và ghi được Kho của nhóm. Đừng đăng công khai; nếu lộ, tạo nhóm mới bằng mã khác và xuất/nhập Excel sang.
- Anon key là khóa công khai theo thiết kế của Supabase; bảo vệ nằm ở mã nhóm và chính sách RLS trong SQL.
- API không cho xóa dữ liệu. Có thể ai đó trong nhóm ghi đè đáp án tạm; dùng **Chốt đáp án** cho câu đã chắc chắn,
  và định kỳ **Excel → Xuất Excel** để sao lưu.
- Gói miễn phí Supabase tạm dừng project sau thời gian dài không dùng; vào dashboard bấm khôi phục nếu cần.

## Làm lại từ đầu (xóa sạch dữ liệu)
Dữ liệu nằm ở 3 nơi; xóa đủ cả 3 mới thật sự sạch:
1. **Trong thư mục dự án** (dữ liệu đóng gói sẵn): `question_bank.json`, `raw_question_bank.json`, `default_bank.js`… Đã làm trống;
   bản sao lưu ở `backups/before-reset-2026-12-03.zip`. Muốn khôi phục: giải nén đè lên thư mục dự án rồi chạy `python sync_assets.py`.
2. **Trong trình duyệt** (extension hoặc web): Kho → **Dữ liệu** → **Xóa dữ liệu trên máy này**, gõ `XOA`. Nút này xóa câu hỏi, đáp án,
   dấu xóa, mốc quét, mốc đồng bộ và **tắt đồng bộ** (để không kéo dữ liệu cũ về). Không xóa API key và mã nhóm.
3. **Trên Supabase** (Kho nhóm): API không cho xóa, nên chạy SQL sau trong **SQL Editor** (chạy với quyền chủ project):
   ```sql
   -- Xóa toàn bộ Kho của MỘT nhóm: thay MA-NHOM bằng mã thật.
   delete from public.kho_items where group_code = 'MA-NHOM';
   -- Hoặc xóa sạch mọi nhóm (cẩn thận, không hoàn tác):
   -- truncate public.kho_items;
   ```
   Cách khác không cần SQL: bấm **Tạo mã ngẫu nhiên** để chuyển sang một nhóm mới trống (nhóm cũ vẫn còn trên Supabase cho đến khi bạn xóa).
