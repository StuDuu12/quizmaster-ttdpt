"""Đồng bộ thư mục web tĩnh site/ (và extension/config.js) để triển khai trực tiếp lên Vercel.

  python build_web.py --url https://xxxx.supabase.co --key sb_publishable_...

URL và khóa *publishable/anon* là công khai theo thiết kế của Supabase (bảo vệ nằm ở RLS + mã nhóm).
KHÔNG BAO GIỜ dùng khóa secret/service_role ở đây. Bản web không chứa dữ liệu câu hỏi nào: người dùng nhập mã nhóm để tải về.
"""
import argparse, json, re, shutil, sys
from pathlib import Path

root = Path(__file__).resolve().parent
ap = argparse.ArgumentParser()
ap.add_argument('--url'); ap.add_argument('--key')
ap.add_argument('--default-group'); ap.add_argument('--default-role')
args = ap.parse_args()
cfg_file = root / 'web_config.json'
cfg = json.loads(cfg_file.read_text(encoding='utf-8')) if cfg_file.exists() else {}
url, key = args.url or cfg.get('url'), args.key or cfg.get('anonKey')
default_group = args.default_group if args.default_group is not None else cfg.get('defaultGroup', '')
default_role = args.default_role or cfg.get('defaultRole', 'viewer')
if not (url and key):
    sys.exit('Thiếu --url và --key (lần đầu). Lần sau tự dùng web_config.json.')
if not re.fullmatch(r'https://[a-z0-9-]+\.supabase\.co/?', url):
    sys.exit('URL phải dạng https://xxxx.supabase.co')
if key.startswith('sb_secret_') or 'service_role' in key:
    sys.exit('Đây là khóa SECRET: không được đưa vào trang web công khai. Dùng khóa publishable/anon.')
if key.startswith('eyJ'):  # JWT cũ: đảm bảo không phải service_role
    import base64
    try:
        body = key.split('.')[1]; body += '=' * (-len(body) % 4)
        if json.loads(base64.urlsafe_b64decode(body)).get('role') == 'service_role':
            sys.exit('Khóa này có role service_role: không được đưa vào trang web công khai.')
    except Exception:
        pass
saved_cfg = {'url': url.rstrip('/'), 'anonKey': key}
if default_group:
    saved_cfg['defaultGroup'] = str(default_group).strip()
    saved_cfg['defaultRole'] = str(default_role or 'viewer').strip()
cfg_file.write_text(json.dumps(saved_cfg, indent=2) + '\n', encoding='utf-8')

out = root / 'site'
out.mkdir(exist_ok=True)
for old in out.iterdir():  # xóa nội dung, giữ thư mục (Windows có thể đang giữ thư mục bởi máy chủ thử)
    shutil.rmtree(old) if old.is_dir() else old.unlink()

for name in ('app.js', 'style.css', 'syllabus_data.js', 'pwa-manifest.json', 'sw.js'):
    src = root / name
    if src.exists():
        shutil.copyfile(src, out / name)

if (root / 'giao_trinh').is_dir():
    shutil.copytree(root / 'giao_trinh', out / 'giao_trinh', dirs_exist_ok=True)

if (root / 'extension' / 'icons').is_dir():
    shutil.copytree(root / 'extension' / 'icons', out / 'icons', dirs_exist_ok=True)

SHARED_ENGINE_JS = (
    'quiz-core.js',
    'verifier.js',
    'ai.js',
    'template.js',
    'xlsx.js',
    'docx.js',
    'sync.js',
    'db.js',
    'qr-svg.js',
    'lab-visuals.js',
    'ui-pro.js',
    'ui-study.js',
    'compute-worker.js',
    'runner-core.js',
)
for name in SHARED_ENGINE_JS:
    src = root / 'extension' / name
    if not src.exists():
        sys.exit(f'Thiếu tệp engine bắt buộc: extension/{name}')
    shutil.copyfile(src, out / name)

ext_manifest = json.loads((root / 'extension' / 'manifest.json').read_text(encoding='utf-8'))
asset_ver = str(ext_manifest.get('version', '3.3.4')).strip()
html = (root / 'index.html').read_text(encoding='utf-8')
html = html.replace('  <script src="default_bank.js"></script>\n', '')   # bản web không đóng gói dữ liệu
html = html.replace('<meta charset="UTF-8">', '<meta charset="UTF-8">\n  <meta name="robots" content="noindex, nofollow">', 1)
for ver_asset in ('style.css', 'config.js', 'sync.js', 'ui-pro.js', 'runner-core.js', 'app.js'):
    html = html.replace(f'"{ver_asset}"', f'"{ver_asset}?v={asset_ver}"')
(out / 'index.html').write_text(html, encoding='utf-8')
web_cfg_obj = {'url': url.rstrip('/'), 'anonKey': key}
if default_group:
    web_cfg_obj['defaultGroup'] = str(default_group).strip()
    web_cfg_obj['defaultRole'] = str(default_role or 'viewer').strip()
ext_cfg_obj = dict(web_cfg_obj)
(out / 'config.js').write_text('globalThis.QM_WEB_CONFIG = ' + json.dumps(web_cfg_obj) + ';\n', encoding='utf-8')
(root / 'extension' / 'config.js').write_text('globalThis.QM_WEB_CONFIG = ' + json.dumps(ext_cfg_obj) + ';\n', encoding='utf-8')   # đồng bộ cả Chrome và Brave vào cùng Kho nhóm mặc định
# Không đóng gói dữ liệu: trang chỉ hiện Kho sau khi nhập đúng mã nhóm.
(out / 'question_bank.json').write_text('[]', encoding='utf-8')
(out / 'raw_question_bank.json').write_text('[]', encoding='utf-8')
(out / 'robots.txt').write_text('User-agent: *\nDisallow: /\n', encoding='utf-8')
(out / '_headers').write_text(
    '/*\n'
    '  X-Robots-Tag: noindex, nofollow\n'
    '  Referrer-Policy: no-referrer\n'
    '  X-Content-Type-Options: nosniff\n'
    '/*.js\n'
    '  Cache-Control: no-cache\n'
    '/*.html\n'
    '  Cache-Control: no-cache\n'
    '/sw.js\n'
    '  Cache-Control: no-cache\n'
    '/pwa-manifest.json\n'
    '  Cache-Control: no-cache\n',
    encoding='utf-8',
)
vercel_cfg = {
    'cleanUrls': False,
    # Ảnh của trường không có CORS: xuất Word cần đọc nội dung ảnh nên đi qua tên miền của trang.
    'rewrites': [{'source': '/lms-img/:file', 'destination': 'https://learning2ne1.com/images/:file'}],
    'headers': [
        {
            'source': '/(.*)',
            'headers': [
                {'key': 'X-Robots-Tag', 'value': 'noindex, nofollow'},
                {'key': 'X-Content-Type-Options', 'value': 'nosniff'},
                {'key': 'Referrer-Policy', 'value': 'no-referrer'},
            ],
        },
        {
            'source': '/sw.js',
            'headers': [
                {'key': 'Cache-Control', 'value': 'no-cache, no-store, must-revalidate'},
            ],
        },
        {
            'source': '/(index.html|config.js|app.js|style.css|sync.js|ui-pro.js|runner-core.js)',
            'headers': [
                {'key': 'Cache-Control', 'value': 'no-cache, must-revalidate'},
            ],
        },
    ],
}
(out / 'vercel.json').write_text(json.dumps(vercel_cfg, indent=2) + '\n', encoding='utf-8')

print(f'OK (cả site và extension/config.js): {out} ({len(list(out.iterdir()))} mục) sẵn sàng deploy Vercel')
