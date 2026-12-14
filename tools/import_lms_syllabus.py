"""Tải toàn bộ file giáo trình từ LMS Moodle (https://lms.learning2ne1.com/mod/folder/view.php?id=1675)
hoặc đóng gói mọi file sẵn có trong thư mục giao_trinh/ lên hệ thống QuizMaster (Web + Extension + AI RAG).

Cách dùng:
  1) Tải trực tiếp từ LMS rồi đóng gói:
     python import_lms_syllabus.py --lms-user <tai_khoan_lms> --lms-pass <mat_khau_lms>
  2) Hoặc nếu đã tải file/ZIP vào thư mục giao_trinh/:
     python import_lms_syllabus.py --local-only
"""
import argparse, getpass, io, json, re, subprocess, sys, unicodedata, urllib.parse, zipfile
from datetime import datetime, timezone
from pathlib import Path
from xml.etree import ElementTree as ET
import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT / 'giao_trinh'
DEFAULT_FOLDER_URL = 'https://lms.learning2ne1.com/mod/folder/view.php?id=1675'


def slugify(name: str) -> str:
    s = unicodedata.normalize('NFD', name).encode('ascii', 'ignore').decode('ascii').lower()
    return re.sub(r'[^a-z0-9]+', '-', s).strip('-')[:56] or 'tai-lieu'


def extract_docx_text(path: Path) -> tuple[str, int]:
    try:
        with zipfile.ZipFile(path) as z:
            xml_bytes = z.read('word/document.xml')
        tree = ET.fromstring(xml_bytes)
        paras = []
        for p in tree.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}p'):
            texts = [t.text for t in p.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}t') if t.text]
            if texts:
                paras.append(''.join(texts).strip())
        return '\n\n'.join(filter(None, paras)), max(1, len(paras) // 18)
    except Exception:
        return '', 0


def extract_pptx_text(path: Path) -> tuple[str, int]:
    try:
        slides = []
        with zipfile.ZipFile(path) as z:
            slide_names = sorted(
                [n for n in z.namelist() if re.match(r'^ppt/slides/slide\d+\.xml$', n)],
                key=lambda x: int(re.search(r'(\d+)', x).group(1))
            )
            for idx, sname in enumerate(slide_names, 1):
                tree = ET.fromstring(z.read(sname))
                texts = [t.text.strip() for t in tree.iter('{http://schemas.openxmlformats.org/drawingml/2006/main}t') if t.text and t.text.strip()]
                if texts:
                    slides.append(f'[Slide {idx}]\n' + '\n'.join(texts))
        return '\n\n'.join(slides), len(slides)
    except Exception:
        return '', 0


def load_visual_notes() -> dict:
    p = Path(__file__).resolve().parent / 'syllabus_visual_notes.json'
    if p.exists():
        try:
            return json.loads(p.read_text(encoding='utf-8'))
        except Exception:
            return {}
    return {}


def extract_pdf_text(path: Path) -> tuple[str, int]:
    visual = load_visual_notes().get(path.name, {})
    for mod_name in ('fitz', 'pypdf', 'PyPDF2'):
        try:
            mod = __import__(mod_name)
            if mod_name == 'fitz':
                doc = mod.open(str(path))
                pages = []
                for i, page in enumerate(doc):
                    raw = page.get_text('text').replace('\u0000', '').strip()
                    note = visual.get(str(i + 1), '').strip()
                    body = '\n'.join(filter(None, [raw, note]))
                    if body:
                        pages.append(f'[Trang {i + 1}]\n{body}')
                return '\n\n'.join(pages), len(doc)
            reader = mod.PdfReader(str(path))
            pages = []
            for i, page in enumerate(reader.pages):
                raw = (page.extract_text() or '').replace('\u0000', '').strip()
                note = visual.get(str(i + 1), '').strip()
                body = '\n'.join(filter(None, [raw, note]))
                if body:
                    pages.append(f'[Trang {i + 1}]\n{body}')
            return '\n\n'.join(pages), len(reader.pages)
        except Exception:
            continue
    return '', 0


def extract_text_any(path: Path) -> tuple[str, int]:
    ext = path.suffix.lower()
    if ext == '.pdf':
        return extract_pdf_text(path)
    if ext == '.pptx':
        return extract_pptx_text(path)
    if ext == '.docx':
        return extract_docx_text(path)
    if ext in ('.txt', '.md', '.csv'):
        txt = path.read_text(encoding='utf-8', errors='ignore')
        return txt, max(1, len(txt) // 2500)
    return '', 0


def download_from_lms(folder_url: str, username: str, password: str) -> list[Path]:
    OUT_DIR.mkdir(exist_ok=True)
    session = requests.Session()
    login_url = 'https://lms.learning2ne1.com/login/index.php'
    r0 = session.get(login_url, timeout=20)
    soup0 = BeautifulSoup(r0.text, 'html.parser')
    tok = soup0.select_one('input[name=logintoken]')
    payload = {'username': username, 'password': password}
    if tok:
        payload['logintoken'] = tok.get('value', '')
    r_login = session.post(login_url, data=payload, timeout=20)
    if 'login/index.php' in r_login.url:
        raise RuntimeError('Đăng nhập LMS thất bại (sai tài khoản hoặc mật khẩu LMS Moodle).')

    r_folder = session.get(folder_url, timeout=25)
    if 'enrol/index.php' in r_folder.url:
        raise RuntimeError('Tài khoản LMS này chưa ghi danh vào khóa học chứa thư mục giáo trình.')
    soup = BeautifulSoup(r_folder.text, 'html.parser')

    saved = []
    # 1) Ưu tiên nút "Tải xuống thư mục" (download_folder.php) của Moodle để lấy trọn gói ZIP
    dl_form = soup.select_one('form[action*="download_folder.php"]')
    if dl_form:
        action = urllib.parse.urljoin(r_folder.url, dl_form['action'])
        form_data = {inp['name']: inp.get('value', '') for inp in dl_form.select('input[name]')}
        zres = session.post(action, data=form_data, timeout=90)
        if zres.ok and zres.content[:2] == b'PK':
            with zipfile.ZipFile(io.BytesIO(zres.content)) as z:
                for info in z.infolist():
                    if info.is_dir():
                        continue
                    fname = Path(info.filename).name
                    if not fname or fname.startswith('.'):
                        continue
                    dest = OUT_DIR / fname
                    dest.write_bytes(z.read(info.filename))
                    saved.append(dest)
                    print(f'  [+] Đã tải từ gói ZIP: {fname} ({dest.stat().st_size // 1024} KB)')
            if saved:
                return saved

    # 2) Dự phòng: tải từng liên kết pluginfile.php trong thư mục
    seen = set()
    for a in soup.select('a[href*="pluginfile.php"]'):
        href = urllib.parse.urljoin(r_folder.url, a['href'])
        base_href = href.split('?')[0]
        if base_href in seen:
            continue
        seen.add(base_href)
        fname = urllib.parse.unquote(Path(urllib.parse.urlparse(base_href).path).name)
        if not fname:
            continue
        fres = session.get(href + ('&forcedownload=1' if '?' in href else '?forcedownload=1'), timeout=60)
        if fres.ok:
            dest = OUT_DIR / fname
            dest.write_bytes(fres.content)
            saved.append(dest)
            print(f'  [+] Đã tải tệp: {fname} ({dest.stat().st_size // 1024} KB)')
    return saved


def unpack_any_zips_in_dir():
    OUT_DIR.mkdir(exist_ok=True)
    for zpath in list(OUT_DIR.glob('*.zip')):
        try:
            with zipfile.ZipFile(zpath) as z:
                for info in z.infolist():
                    if info.is_dir():
                        continue
                    fname = Path(info.filename).name
                    if fname and not fname.startswith('.'):
                        dest = OUT_DIR / fname
                        if not dest.exists():
                            dest.write_bytes(z.read(info.filename))
                            print(f'  [+] Đã giải nén: {fname}')
        except Exception as err:
            print(f'  [!] Không giải nén được {zpath.name}: {err}')


def build_syllabus_bundle():
    OUT_DIR.mkdir(exist_ok=True)
    unpack_any_zips_in_dir()
    files = sorted([p for p in OUT_DIR.iterdir() if p.is_file() and p.suffix.lower() not in ('.zip', '.tmp')])
    docs = []
    for idx, fpath in enumerate(files, 1):
        text, pages = extract_text_any(fpath)
        doc_id = f'lms-{idx:02d}-{slugify(fpath.stem)}'
        docs.append({
            'id': doc_id,
            'title': fpath.stem.replace('_', ' '),
            'fileName': fpath.name,
            'fileUrl': f'giao_trinh/{urllib.parse.quote(fpath.name)}',
            'sizeKb': max(1, fpath.stat().st_size // 1024),
            'pages': pages,
            'content': text[:150000],
            'rev': 1,
            'updatedAt': datetime.now(timezone.utc).isoformat()
        })
        print(f'  [*] Đóng gói: {fpath.name} -> {pages} trang/slide, {len(text):,} ký tự văn bản')

    js = 'globalThis.DEFAULT_SYLLABUS_DOCS = ' + json.dumps(docs, ensure_ascii=False, indent=2) + ';\n'
    (ROOT / 'syllabus_data.js').write_text(js, encoding='utf-8')
    subprocess.run([sys.executable, str(ROOT / 'sync_assets.py')], check=True)
    if (ROOT / 'web_config.json').exists():
        subprocess.run([sys.executable, str(ROOT / 'build_web.py')], check=True)
    print(f'Hoàn tất! Đã đưa {len(docs)} tệp giáo trình lên hệ thống (syllabus_data.js + site/giao_trinh/).')
    return docs


def main():
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--url', default=DEFAULT_FOLDER_URL)
    ap.add_argument('--lms-user')
    ap.add_argument('--lms-pass')
    ap.add_argument('--local-only', action='store_true', help='Chỉ đóng gói các file đã có trong thư mục giao_trinh/')
    args = ap.parse_args()

    if not args.local_only:
        cfg_file = ROOT / '.quizmaster.local.json'
        cfg = json.loads(cfg_file.read_text(encoding='utf-8')) if cfg_file.exists() else {}
        user = args.lms_user or cfg.get('lms_username') or input('Tài khoản LMS (lms.learning2ne1.com): ').strip()
        pw = args.lms_pass or cfg.get('lms_password') or getpass.getpass('Mật khẩu LMS: ')
        download_from_lms(args.url, user, pw)
        if args.lms_user and args.lms_pass and cfg_file.exists():
            cfg['lms_username'] = user
            cfg['lms_password'] = pw
            cfg_file.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding='utf-8')

    build_syllabus_bundle()


if __name__ == '__main__':
    main()
