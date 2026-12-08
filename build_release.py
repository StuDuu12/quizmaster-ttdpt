"""Đóng gói bản phát hành duy nhất có gắn số phiên bản cho Chrome Extension (QuizMaster-Extension-vX.Y.Z.zip) và đồng bộ thư mục site/ để deploy Vercel.

Chạy:
  python build_release.py

Đầu ra:
  - QuizMaster-Extension-vX.Y.Z.zip  (tệp ZIP duy nhất, tự dọn bản cũ: giải nén và nạp vào chrome://extensions -> Load unpacked)
  - site/                            (thư mục web tĩnh sẵn sàng deploy trực tiếp lên Vercel)
"""
import json
import re
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
EXT_DIR = ROOT / 'extension'
SITE_DIR = ROOT / 'site'
PRACTICE_DIR = ROOT / 'practice_web'

SECRET_PATTERNS = [
    re.compile(r'sk-ant-[A-Za-z0-9_-]{10,}'),
    re.compile(r'AIza[0-9A-Za-z_-]{20,}'),
    re.compile(r'sb_secret_[A-Za-z0-9_-]+'),
    re.compile(r'"role"\s*:\s*"service_role"'),
]


def check_no_secrets(folder: Path) -> None:
    for path in folder.rglob('*'):
        if not path.is_file() or path.suffix.lower() in {'.png', '.jpg', '.jpeg', '.pdf', '.xlsx', '.zip'}:
            continue
        text = path.read_text(encoding='utf-8', errors='ignore')
        for pat in SECRET_PATTERNS:
            if pat.search(text):
                sys.exit(f'PHÁT HIỆN KHÓA BÍ MẬT trong {path.relative_to(ROOT)}! Hủy đóng gói.')


def check_js_syntax(folders: list[Path]) -> int:
    node = shutil.which('node')
    if not node:
        sys.exit('Không tìm thấy node để kiểm tra cú pháp JS (node --check).')
    checked: set[Path] = set()
    for folder in folders:
        if not folder.is_dir():
            continue
        for path in sorted(folder.rglob('*.js')):
            if not path.is_file():
                continue
            resolved = path.resolve()
            if resolved in checked:
                continue
            checked.add(resolved)
            proc = subprocess.run([node, '--check', str(path)], capture_output=True, text=True)
            if proc.returncode != 0:
                detail = (proc.stderr or proc.stdout or '').strip()
                sys.exit(f'Lỗi cú pháp JS trong {path.relative_to(ROOT)}:\n{detail}')
    return len(checked)


def check_required_assets() -> None:
    required_ext = (
        'manifest.json', 'practice.html', 'db.js', 'qr-svg.js', 'lab-visuals.js',
        'ui-pro.js', 'ui-study.js', 'compute-worker.js', 'runner-core.js', 'web-bridge.js', 'app.js', 'style.css'
    )
    required_site = (
        'index.html', 'db.js', 'qr-svg.js', 'lab-visuals.js', 'ui-pro.js',
        'ui-study.js', 'compute-worker.js', 'runner-core.js', 'pwa-manifest.json', 'sw.js', 'app.js', 'style.css'
    )
    for rel in required_ext:
        if not (EXT_DIR / rel).is_file():
            sys.exit(f'Thiếu tệp bắt buộc trong extension/: {rel}')
    for rel in required_site:
        if not (SITE_DIR / rel).is_file():
            sys.exit(f'Thiếu tệp bắt buộc trong site/: {rel}')
    # Validate JSON manifests
    json.loads((EXT_DIR / 'manifest.json').read_text(encoding='utf-8'))
    pwa = json.loads((SITE_DIR / 'pwa-manifest.json').read_text(encoding='utf-8'))
    if not pwa.get('name') or not pwa.get('start_url'):
        sys.exit('site/pwa-manifest.json thiếu trường bắt buộc (name/start_url).')


def main() -> None:
    subprocess.run([sys.executable, str(ROOT / 'sync_assets.py')], check=True)
    subprocess.run([sys.executable, str(ROOT / 'build_web.py')], check=True)

    check_required_assets()
    js_count = check_js_syntax([EXT_DIR, SITE_DIR, PRACTICE_DIR])
    print(f'Syntax check OK (node --check): {js_count} JS files verified.')

    manifest = json.loads((EXT_DIR / 'manifest.json').read_text(encoding='utf-8'))
    version = manifest['version']
    tag = f'v{version}'

    check_no_secrets(EXT_DIR)
    check_no_secrets(SITE_DIR)

    ext_zip = ROOT / f'QuizMaster-Extension-{tag}.zip'
    for old_zip in sorted(ROOT.glob('QuizMaster-*.zip')):
        if old_zip.is_file():
            old_zip.unlink()

    top_folder = f'QuizMaster-Extension-{tag}'
    ext_count = 0
    with zipfile.ZipFile(ext_zip, 'w', zipfile.ZIP_DEFLATED) as zf:
        for path in sorted(EXT_DIR.rglob('*')):
            if not path.is_file():
                continue
            rel = path.relative_to(EXT_DIR).as_posix()
            zf.write(path, f'{top_folder}/{rel}')
            ext_count += 1

    print(f'Release {tag} ready (1 ZIP duy nhất):')
    print(f'  - {ext_zip.name}: {ext_count} files, {ext_zip.stat().st_size / 1024:.1f} KB (folder: {top_folder}/)')


if __name__ == '__main__':
    main()
