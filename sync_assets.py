"""Synchronize the three shipped browser entry points after editing shared sources."""
from pathlib import Path
import re
import shutil

root = Path(__file__).resolve().parent
ext_dir = root / 'extension'
practice_dir = root / 'practice_web'
practice_dir.mkdir(exist_ok=True)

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

PWA_FILES = (
    'pwa-manifest.json',
    'sw.js',
)

for folder in (root, practice_dir):
    for name in SHARED_ENGINE_JS:
        src = ext_dir / name
        if not src.exists():
            raise FileNotFoundError(f'Missing shared engine module: {src}')
        shutil.copyfile(src, folder / name)

for name in PWA_FILES:
    src = root / name
    if src.exists():
        shutil.copyfile(src, practice_dir / name)

if (ext_dir / 'icons').is_dir():
    shutil.copytree(ext_dir / 'icons', practice_dir / 'icons', dirs_exist_ok=True)

index_html = (root / 'index.html').read_text(encoding='utf-8')
ext_practice_html = re.sub(
    r'^[ \t]*<link[^>]+href=["\']pwa-manifest\.json["\'][^>]*>\r?\n?',
    '',
    index_html,
    flags=re.MULTILINE,
)

for folder in (ext_dir, practice_dir):
    for name in ('app.js', 'style.css', 'syllabus_data.js'):
        if (root / name).exists():
            shutil.copyfile(root / name, folder / name)
    if (root / 'giao_trinh').is_dir():
        shutil.copytree(root / 'giao_trinh', folder / 'giao_trinh', dirs_exist_ok=True)
    if folder == ext_dir:
        (folder / 'practice.html').write_text(ext_practice_html, encoding='utf-8')
    else:
        (folder / 'index.html').write_text(index_html, encoding='utf-8')
    if (root / 'raw_question_bank.json').exists():
        shutil.copyfile(root / 'raw_question_bank.json', folder / 'raw_question_bank.json')

for folder in (root, practice_dir, ext_dir):
    cfg = folder / 'config.js'
    if not cfg.exists():  # bản thật do build_web.py tạo cho extension; nơi khác để trống (không đồng bộ nhóm sẵn)
        cfg.write_text('globalThis.QM_WEB_CONFIG = null;\n', encoding='utf-8')

print('Synchronized app, styles, HTML, PWA files, and question engine (including v3.0.0 modules).')
