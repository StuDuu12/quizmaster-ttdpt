# Đưa Kho câu hỏi lên web (Netlify, kéo-thả)

Bản web là trang Kho mở bằng link: người dùng nhập **mã nhóm** là xem, tìm, sửa, chốt đáp án và hỏi AI ngay trong trình duyệt,
**không cần cài extension**. Extension chỉ cần cho người đi quét câu hỏi mới từ trang trường.
Dữ liệu nằm ở Supabase của bạn; bản web **không chứa sẵn câu hỏi nào**.

## Đưa lên Netlify
1. Chạy (đã làm sẵn, chạy lại khi sửa code):
   `python build_web.py` → tạo thư mục `site/` và file `QuizMaster-Kho-web.zip`.
2. Vào https://app.netlify.com/drop, đăng nhập (tài khoản miễn phí; không đăng nhập thì site bị xóa sau ít giờ),
   rồi **kéo thư mục `site`** (hoặc file zip) vào khung.
3. Netlify cấp một link dạng `https://tên-ngẫu-nhiên.netlify.app`. Có thể đổi tên ở Site settings → Change site name.
4. Gửi **link** và **mã nhóm** cho thành viên (mã gửi riêng, không đăng cùng link công khai).

Cập nhật bản mới: chạy lại `python build_web.py` rồi vào Deploys của site trên Netlify kéo thả lại `site`.

## Những gì nằm trong trang (và an toàn thế nào)
- `config.js` chứa **Project URL** và khóa **publishable**. Hai thứ này công khai theo thiết kế Supabase; bảo vệ nằm ở chính sách RLS và mã nhóm.
- `build_web.py` từ chối khóa `sb_secret_…` / `service_role`. **Không bao giờ** đưa khóa secret vào trang web.
- Trang có `noindex` và `robots.txt` chặn công cụ tìm kiếm; ai không có mã nhóm chỉ thấy màn nhập mã.
- API key AI (Claude/Gemini) mỗi người tự nhập, lưu trong trình duyệt của họ, không đồng bộ.

## Lưu ý
- Dữ liệu trong trình duyệt là bản sao; nguồn chính là Supabase. Xóa dữ liệu trình duyệt rồi vào lại bằng mã nhóm là tải lại đủ.
- Hãy định kỳ **Excel → Xuất Excel** để sao lưu. Gói miễn phí Supabase tạm dừng project nếu lâu không dùng.
- Bản web chỉ có Kho (không có Luyện tập/Thi thử offline và không quét được trang trường).
