"""Cào câu hỏi liên tục AN TOÀN TUYỆT ĐỐI (100% GET-only, KHÔNG BAO GIỜ NỘP BÀI POST).

Cơ chế tối ưu tốc độ và bảo vệ tài khoản:
  - KHÔNG gửi POST score_luyen_tap.html -> KHÔNG tính lượt làm sai, KHÔNG chạm khóa 12 tiếng,
    KHÔNG làm tụt điều kiện Tỷ lệ đạt 80% của bất kỳ chủ đề nào.
  - Tự động nhận diện khóa học qua mycourses.html (--course auto / all / <id> / <id1,id2>)
    và đọc chính xác biến `const TIME_LIMIT = <giây>` trên từng đề nháp.
  - Ghi/đọc tệp heartbeat chung (.quizmaster-harvest-state.json) để chia sẻ trạng thái
    cooldown và đồng hồ TIME_LIMIT giữa các lần khởi động lại.
  - Hỗ trợ đồng bộ lên Kho Supabase bằng --push-group hoặc biến môi trường QUIZMASTER_GROUP.
  - Tự động dừng gọn gàng khi đạt 100% độ phủ ngân hàng câu hỏi của toàn bộ chủ đề.

Chạy:
  python safe_continuous_harvest.py
  python safe_continuous_harvest.py --course auto
  python safe_continuous_harvest.py --course 8 --push-group kho-xxxxxxxxxxxx
  QUIZMASTER_GROUP=kho-xxxxxxxxxxxx python safe_continuous_harvest.py
"""
import argparse
import getpass
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlencode, urljoin, urlparse

import requests
from bs4 import BeautifulSoup

from collector_cli import clean, key_of, parse_quiz
from polite_scan import PoliteSession, single_worker

ROOT = Path(__file__).resolve().parent.parent
MAIN_VIEW = 'https://learning2ne1.com/view/'
TEST_VIEW = 'https://test.learning2ne1.com/view/'
HEARTBEAT_PATH = ROOT / '.quizmaster-harvest-state.json'

GENERIC_COURSE_TITLES = {
    'vào học', 'vào khóa học', 'xem chi tiết', 'luyện tập', 'bắt đầu',
    'chủ đề', 'trang chủ', 'khóa học', 'khóa học của tôi', 'chi tiết',
    'tiếp tục', 'học ngay', 'xem thêm', 'bài thi'
}


def load_raw_bank() -> dict:
    bank = {}
    for rel in ('raw_question_bank.json', 'question_bank.json'):
        p = ROOT / rel
        if p.exists():
            try:
                data = json.loads(p.read_text(encoding='utf-8-sig'))
                rows = data if isinstance(data, list) else list(data.values())
                for q in rows:
                    if isinstance(q, dict) and q.get('question'):
                        k = key_of(q)
                        old = bank.get(k, {})
                        bank[k] = {**old, **q}
            except Exception:
                pass
    return bank


def save_raw_bank(bank: dict):
    items = list(bank.values())
    text = json.dumps(items, ensure_ascii=False, indent=2)
    for rel in ('raw_question_bank.json', 'extension/raw_question_bank.json', 'practice_web/raw_question_bank.json'):
        path = ROOT / rel
        if rel != 'raw_question_bank.json' and not path.parent.exists():
            continue
        tmp = path.with_suffix('.tmp')
        tmp.write_text(text, encoding='utf-8')
        tmp.replace(path)


def count_by_bit(bank: dict) -> dict[str, int]:
    counts: dict[str, int] = {}
    for q in bank.values():
        u = q.get('sourceUrl') or ''
        m = re.search(r'id_learning_bit_khoa_hoc=(\d+)', u)
        if m:
            counts[m.group(1)] = counts.get(m.group(1), 0) + 1
    return counts


def resolve_push_group(cli_group: str = '', cfg: dict | None = None) -> str:
    return (
        (cli_group or '').strip()
        or os.getenv('QUIZMASTER_GROUP', '').strip()
        or str((cfg or {}).get('group') or '').strip()
    )


def _clean_course_title(raw: str) -> str:
    title = clean(raw)
    if not title:
        return ''
    title = re.sub(r'\s*\|\s*.*$', '', title).strip()
    if len(title) < 3 or title.casefold() in GENERIC_COURSE_TITLES:
        return ''
    if re.fullmatch(r'khóa(?:\s+học)?\s*#?\d+', title, re.I):
        return ''
    return title


def parse_courses_from_html(html: str, base_url: str = MAIN_VIEW) -> list[dict]:
    soup = BeautifulSoup(html, 'html.parser')
    courses: dict[str, dict] = {}
    for a in soup.select('a[href]'):
        href = a.get('href') or ''
        full = urljoin(base_url, href)
        parsed = urlparse(full)
        m = re.search(r'chude_(\d+)\.html', parsed.path, re.I)
        cid = m.group(1) if m else (parse_qs(parsed.query).get('id_khoa_hoc') or [''])[0]
        if not cid or not cid.isdigit():
            continue
        title = ''
        card = a.find_parent(class_=re.compile(r'card|course|box|item|thumbnail', re.I)) or a.find_parent(['article', 'li', 'tr'])
        if card:
            heading = card.select_one('.course-title, .card-title, h1, h2, h3, h4, h5, .title, strong')
            if heading:
                title = _clean_course_title(heading.get_text(' ', strip=True))
        if not title:
            title = _clean_course_title(a.get('title') or '')
        if not title:
            title = _clean_course_title(a.get_text(' ', strip=True))
        url = f'{MAIN_VIEW}chude_{cid}.html'
        prev = courses.get(cid)
        if not prev:
            courses[cid] = {'id': cid, 'title': title or f'Khóa học #{cid}', 'url': url}
        elif prev['title'].startswith('Khóa học #') and title:
            prev['title'] = title
    return sorted(courses.values(), key=lambda c: int(c['id']))


def discover_courses(polite: PoliteSession) -> list[dict]:
    try:
        res = polite.request('GET', f'{MAIN_VIEW}mycourses.html', timeout=25)
        return parse_courses_from_html(res.text, res.url)
    except Exception:
        return []


def resolve_courses(course_arg: str, polite: PoliteSession) -> list[dict]:
    raw = (course_arg or 'auto').strip()
    if not raw or raw.lower() in ('auto', 'all'):
        discovered = discover_courses(polite)
        if discovered:
            return discovered
        return [{'id': '8', 'title': 'Khóa học #8', 'url': f'{MAIN_VIEW}chude_8.html'}]
    parts = [p.strip() for p in raw.split(',') if p.strip()]
    if parts and all(p.isdigit() for p in parts):
        return [{'id': cid, 'title': f'Khóa học #{cid}', 'url': f'{MAIN_VIEW}chude_{cid}.html'} for cid in parts]
    discovered = discover_courses(polite)
    needle = raw.casefold()
    matched = [c for c in discovered if needle in c['title'].casefold() or needle == c['id']]
    return matched


def discover_topics(polite: PoliteSession, course: str = '8') -> list[dict]:
    # Đọc danh sách chủ đề từ trang chính + đọc dung lượng kho câu (poolSize) từ trang chính hoặc trang test (chỉ GET nhẹ)
    topics: dict[str, dict] = {}
    course_str = str(course)
    candidate_pages = [
        f'{MAIN_VIEW}chude_{course_str}.html',
        f'{MAIN_VIEW}luyen_tap_learning_bit.php?id_khoa_hoc={course_str}',
    ]
    for page_url in candidate_pages:
        try:
            r_main = polite.request('GET', page_url, timeout=25)
        except Exception:
            continue
        soup_main = BeautifulSoup(r_main.text, 'html.parser')
        for box in soup_main.select('.box, .learning-bit-box'):
            title_el = box.select_one('h1,h2,h3,h4,h5')
            title = clean(title_el.get_text()) if title_el else ''
            m_pool = re.search(r'(\d+)\s*\/\s*(\d+)\s*câu', box.get_text(' ', strip=True), re.I)
            box_pool = int(m_pool.group(2)) if m_pool and int(m_pool.group(2)) > 0 else 0
            for a in box.select('a[href*="luyentap.php"]'):
                full = urljoin(r_main.url, a['href'])
                parsed = urlparse(full)
                qs = parse_qs(parsed.query)
                bit_id = (qs.get('id_learning_bit_khoa_hoc') or [''])[0]
                if not bit_id:
                    continue
                qs['mode'] = ['BASIC']
                clean_url = parsed._replace(query=urlencode(qs, doseq=True)).geturl()
                prev = topics.get(bit_id)
                topics[bit_id] = {
                    'bit_id': bit_id,
                    'course_id': course_str,
                    'title': title or (prev['title'] if prev else f'Chủ đề {bit_id}'),
                    'url': clean_url,
                    'pool_size': max(box_pool, prev['pool_size'] if prev else 0),
                    'time_limit_sec': prev['time_limit_sec'] if prev else 300,
                    'next_ready': prev['next_ready'] if prev else 0.0,
                    'rounds': prev['rounds'] if prev else 0,
                    'stale': prev['stale'] if prev else 0,
                }
        # Fallback: scan direct luyentap.php links if page does not use .box/.learning-bit-box wrappers
        if not topics:
            for a in soup_main.select('a[href*="luyentap.php"]'):
                full = urljoin(r_main.url, a['href'])
                parsed = urlparse(full)
                qs = parse_qs(parsed.query)
                bit_id = (qs.get('id_learning_bit_khoa_hoc') or [''])[0]
                if not bit_id:
                    continue
                qs['mode'] = ['BASIC']
                clean_url = parsed._replace(query=urlencode(qs, doseq=True)).geturl()
                topics[bit_id] = {
                    'bit_id': bit_id,
                    'course_id': course_str,
                    'title': clean(a.get_text()) or f'Chủ đề {bit_id}',
                    'url': clean_url,
                    'pool_size': 0,
                    'time_limit_sec': 300,
                    'next_ready': 0.0,
                    'rounds': 0,
                    'stale': 0,
                }
        if topics:
            break

    # Thử lấy pool_size (VD: 260, 87, 70) từ giao diện test nếu trang chính chưa có
    if topics and any(t['pool_size'] == 0 for t in topics.values()):
        try:
            r_test = polite.request('GET', f'{TEST_VIEW}chude_{course_str}.html', timeout=20)
            soup_test = BeautifulSoup(r_test.text, 'html.parser')
            for box in soup_test.select('.box, .learning-bit-box'):
                a = box.select_one('a[href*="id_learning_bit_khoa_hoc="]')
                if not a:
                    continue
                m_bit = re.search(r'id_learning_bit_khoa_hoc=(\d+)', a['href'])
                m_pool = re.search(r'(\d+)\s*\/\s*(\d+)\s*câu', box.get_text(' ', strip=True), re.I)
                if m_bit and m_pool and m_bit.group(1) in topics:
                    topics[m_bit.group(1)]['pool_size'] = max(topics[m_bit.group(1)]['pool_size'], int(m_pool.group(2)))
        except Exception:
            pass
    return list(topics.values())


def is_topic_complete(topic: dict, bit_counts: dict[str, int]) -> bool:
    pool = int(topic.get('pool_size') or 0)
    have = int(bit_counts.get(topic['bit_id'], 0))
    return pool > 0 and have >= pool


def is_all_topics_complete(topics: list[dict], bit_counts: dict[str, int]) -> bool:
    return bool(topics) and all(is_topic_complete(t, bit_counts) for t in topics)


def load_heartbeat(path: Path = HEARTBEAT_PATH) -> dict:
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_heartbeat(state: dict, path: Path = HEARTBEAT_PATH):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding='utf-8')
    tmp.replace(path)


def build_heartbeat(
    topics: list[dict],
    bit_counts: dict[str, int],
    polite: PoliteSession | None,
    status: str,
    courses: list[dict] | None = None,
    session_added: int = 0,
    bank_size: int = 0,
    now_ts: float | None = None,
) -> dict:
    ts = time.time() if now_ts is None else float(now_ts)
    topics_map = {}
    done_count = 0
    for t in topics:
        bit_id = str(t['bit_id'])
        course_id = str(t.get('course_id') or '')
        have = int(bit_counts.get(bit_id, 0))
        pool = int(t.get('pool_size') or 0)
        done = pool > 0 and have >= pool
        if done:
            done_count += 1
        cov = round(min(100.0, (have / pool) * 100.0), 1) if pool > 0 else None
        nxt = float(t.get('next_ready') or 0.0)
        tkey = f'{course_id}:{bit_id}' if course_id else bit_id
        topics_map[tkey] = {
            'bit_id': bit_id,
            'course_id': course_id,
            'title': t.get('title') or f'Chủ đề {bit_id}',
            'url': t.get('url') or '',
            'have': have,
            'pool_size': pool,
            'coverage_pct': cov,
            'done': done,
            'time_limit_sec': int(t.get('time_limit_sec') or 300),
            'next_ready': nxt,
            'next_ready_iso': datetime.fromtimestamp(nxt, timezone.utc).isoformat() if nxt > 0 else '',
            'rounds': int(t.get('rounds') or 0),
            'stale': int(t.get('stale') or 0),
        }
    return {
        'schema': 1,
        'pid': os.getpid(),
        'status': status,
        'updatedAt': datetime.fromtimestamp(ts, timezone.utc).isoformat(),
        'updatedTs': ts,
        'blockedUntil': float(polite.blocked_until) if polite else 0.0,
        'lastResponse': float(polite.last_response) if (polite and polite.last_response is not None) else None,
        'courses': courses or [],
        'topics': topics_map,
        'totals': {
            'bank_size': int(bank_size),
            'session_added': int(session_added),
            'topics_done': done_count,
            'topics_total': len(topics),
            'all_complete': is_all_topics_complete(topics, bit_counts),
        },
    }


def apply_heartbeat(heartbeat: dict, polite: PoliteSession | None, topics: list[dict], now_ts: float | None = None):
    if not isinstance(heartbeat, dict):
        return
    ts = time.time() if now_ts is None else float(now_ts)
    if polite is not None:
        saved_blocked = float(heartbeat.get('blockedUntil') or 0.0)
        if saved_blocked > polite.blocked_until:
            polite.blocked_until = saved_blocked
        saved_last = heartbeat.get('lastResponse')
        if saved_last is not None:
            try:
                saved_last_f = float(saved_last)
                if saved_last_f <= ts and (polite.last_response is None or saved_last_f > polite.last_response):
                    polite.last_response = saved_last_f
            except (TypeError, ValueError):
                pass
    saved_topics = heartbeat.get('topics')
    if not isinstance(saved_topics, dict):
        return
    by_bit = {}
    for entry in saved_topics.values():
        if isinstance(entry, dict) and entry.get('bit_id'):
            by_bit[str(entry['bit_id'])] = entry
    for t in topics:
        bit_id = str(t['bit_id'])
        course_id = str(t.get('course_id') or '')
        saved = saved_topics.get(f'{course_id}:{bit_id}') or saved_topics.get(bit_id) or by_bit.get(bit_id)
        if not isinstance(saved, dict):
            continue
        saved_ready = float(saved.get('next_ready') or 0.0)
        if ts < saved_ready <= ts + 3600:
            t['next_ready'] = max(float(t.get('next_ready') or 0.0), saved_ready)
        saved_pool = int(saved.get('pool_size') or 0)
        if int(t.get('pool_size') or 0) == 0 and saved_pool > 0:
            t['pool_size'] = saved_pool
        saved_tl = int(saved.get('time_limit_sec') or 0)
        if saved_tl > 0:
            t['time_limit_sec'] = saved_tl


def login_both(raw_session: requests.Session, username: str, password: str):
    res = raw_session.post(MAIN_VIEW + 'dangnhap.html', data={'username': username, 'password': password, 'submit': ''}, timeout=20)
    res.raise_for_status()
    if 'dangnhap' in res.url:
        raise RuntimeError('Đăng nhập trang chính thất bại; kiểm tra lại tài khoản/mật khẩu.')
    try:
        raw_session.post(TEST_VIEW + 'dangnhap.html', data={'username': username, 'password': password, 'submit': ''}, timeout=15)
    except Exception:
        pass


def push_to_supabase_if_needed(group_code: str):
    if not group_code:
        return
    push_script = ROOT / 'tools' / 'push_bank.js'
    if push_script.exists():
        subprocess.run(['node', str(push_script), group_code], cwd=str(ROOT), check=False)


def main():
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        '--course',
        default='auto',
        help='Mã khóa học (VD: 8 hoặc 8,12), tên khóa, hoặc "auto"/"all" để tự động phát hiện từ mycourses.html (mặc định: auto)',
    )
    ap.add_argument('--delay', type=float, default=2.8, help='Giãn cách tối thiểu giữa 2 yêu cầu GET (giây, mặc định 2.8s)')
    ap.add_argument('--max-minutes', type=int, default=360, help='Thời lượng chạy tối đa (phút, mặc định 360 phút)')
    ap.add_argument('--stale-limit', type=int, default=35, help='Dừng chủ đề sau N lượt liên tiếp không có câu mới')
    ap.add_argument(
        '--push-group',
        default='',
        help='Khóa gốc nhóm Supabase (ưu tiên cao hơn biến môi trường QUIZMASTER_GROUP) để tự động đẩy câu mới lên Kho chung',
    )
    ap.add_argument(
        '--heartbeat-file',
        default=str(HEARTBEAT_PATH),
        help='Đường dẫn tệp heartbeat chia sẻ trạng thái cooldown và TIME_LIMIT',
    )
    args = ap.parse_args()

    cfg_path = ROOT / '.quizmaster.local.json'
    cfg = json.loads(cfg_path.read_text(encoding='utf-8')) if cfg_path.exists() else {}
    push_group = resolve_push_group(args.push_group, cfg)
    hb_path = Path(args.heartbeat_file)

    username = os.getenv('QUIZMASTER_USERNAME') or cfg.get('username') or input('Tài khoản: ').strip()
    password = os.getenv('QUIZMASTER_PASSWORD') or cfg.get('password') or getpass.getpass('Mật khẩu: ')

    with single_worker(ROOT / '.quizmaster-safe-harvest.lock'):
        raw_sess = requests.Session()
        login_both(raw_sess, username, password)
        deadline = time.time() + args.max_minutes * 60

        topics: list[dict] = []
        discovered_courses: list[dict] = []
        bank = load_raw_bank()
        total_added_session = 0
        final_status = 'stopped'

        def write_hb(status_label: str):
            try:
                bit_counts_now = count_by_bit(bank)
                hb_state = build_heartbeat(
                    topics=topics,
                    bit_counts=bit_counts_now,
                    polite=polite,
                    status=status_label,
                    courses=discovered_courses,
                    session_added=total_added_session,
                    bank_size=len(bank),
                )
                save_heartbeat(hb_state, hb_path)
            except Exception:
                pass

        polite = PoliteSession(
            interval=max(2.5, args.delay),
            session=raw_sess,
            jitter=lambda: 0.4,
            deadline=deadline,
            on_throttle=lambda _until: write_hb('throttled'),
            on_response=lambda _at: write_hb('running'),
        )

        prior_hb = load_heartbeat(hb_path)
        apply_heartbeat(prior_hb, polite, topics)

        discovered_courses = resolve_courses(args.course, polite)
        if not discovered_courses:
            print(f"Không tìm thấy khóa học phù hợp với '--course {args.course}'.", flush=True)
            write_hb('error')
            return 1

        seen_bits: set[str] = set()
        for course in discovered_courses:
            for topic in discover_topics(polite, course['id']):
                if topic['bit_id'] not in seen_bits:
                    seen_bits.add(topic['bit_id'])
                    topics.append(topic)

        if not topics:
            print('Không tìm thấy chủ đề nào đang mở.', flush=True)
            write_hb('error')
            return 1

        # Khôi phục đồng hồ TIME_LIMIT và pool_size đã lưu trong heartbeat
        apply_heartbeat(prior_hb, polite, topics)

        print('=' * 72, flush=True)
        print(' QUIZMASTER - CÀO LIÊN TỤC AN TOÀN 100% (CHỈ ĐỌC GET, BẢO TOÀN MỐC 80%)', flush=True)
        print('=' * 72, flush=True)
        course_summary = ', '.join(f"#{c['id']} {c['title']}" for c in discovered_courses)
        print(f"  Khóa học: {course_summary}", flush=True)
        if push_group:
            print('  Đồng bộ Supabase: ĐÃ BẬT (tự đẩy khi có câu mới)', flush=True)
        print(f"  Heartbeat: {hb_path.name}", flush=True)
        bit_counts = count_by_bit(bank)
        for t in topics:
            have = bit_counts.get(t['bit_id'], 0)
            pool_str = f"/{t['pool_size']}" if t['pool_size'] else ''
            done_tag = ' [ĐỦ 100%]' if is_topic_complete(t, bit_counts) else ''
            print(f"  - [{t['course_id']}:{t['bit_id']}] {t['title']}: đang có {have}{pool_str} câu{done_tag}", flush=True)
        print('-' * 72, flush=True)

        write_hb('running')
        try:
            while time.time() < deadline:
                bit_counts = count_by_bit(bank)
                if is_all_topics_complete(topics, bit_counts):
                    print('Đã đạt 100% độ phủ ngân hàng câu hỏi cho toàn bộ chủ đề. Dừng sạch sẽ.', flush=True)
                    final_status = 'completed'
                    break

                active = []
                for t in topics:
                    if is_topic_complete(t, bit_counts):
                        continue
                    if t['stale'] >= args.stale_limit:
                        continue
                    active.append(t)

                if not active:
                    print('Không còn chủ đề hoạt động (đã đạt 100% độ phủ hoặc chạm giới hạn lặp).', flush=True)
                    final_status = 'completed'
                    break

                # Chọn chủ đề có thời điểm mở đề mới (next_ready) sớm nhất
                active.sort(key=lambda t: (t['next_ready'], -(t['pool_size'] - bit_counts.get(t['bit_id'], 0))))
                nxt = active[0]
                wait_sec = nxt['next_ready'] - time.time()
                if wait_sec > 1.0:
                    write_hb('sleeping')
                    ready_clock = datetime.fromtimestamp(nxt['next_ready']).strftime('%H:%M:%S')
                    polite.pause(wait_sec, f"Đợi đề nháp '{nxt['title']}' hết hạn lúc {ready_clock} (0 nộp bài, an toàn 80%)")

                res = polite.request('GET', nxt['url'], timeout=25)
                if 'dangnhap' in res.url:
                    login_both(raw_sess, username, password)
                    res = polite.request('GET', nxt['url'], timeout=25)

                tl_match = re.search(r'const\s+TIME_LIMIT\s*=\s*(\d+)', res.text)
                tl_sec = int(tl_match.group(1)) if tl_match else 300
                nxt['time_limit_sec'] = tl_sec
                items = parse_quiz(res.text, res.url)

                added = 0
                enriched = 0
                for q in items:
                    q['capturedAt'] = datetime.now(timezone.utc).isoformat()
                    k = key_of(q)
                    if k not in bank:
                        bank[k] = q
                        added += 1
                    else:
                        # Bổ sung lựa chọn/cột nếu bản mới đầy đủ hơn
                        old = bank[k]
                        for field in ('options', 'sequenceItems', 'matchData', 'images', 'imageUrl'):
                            if q.get(field) and not old.get(field):
                                old[field] = q[field]
                                enriched += 1

                nxt['rounds'] += 1
                nxt['stale'] = 0 if (added > 0 or enriched > 0) else nxt['stale'] + 1
                # Đề nháp mới sẽ được máy chủ tự tạo ngay khi TIME_LIMIT về 0 (+2s đệm)
                nxt['next_ready'] = time.time() + max(5, tl_sec) + 2

                if items:
                    save_raw_bank(bank)
                    total_added_session += added
                    if (added > 0 or enriched > 0) and push_group:
                        push_to_supabase_if_needed(push_group)

                bit_counts = count_by_bit(bank)
                write_hb('running')
                summary = ' | '.join(
                    f"{t['title']}: {bit_counts.get(t['bit_id'], 0)}" + (f"/{t['pool_size']}" if t['pool_size'] else '')
                    for t in topics
                )
                now_str = datetime.now().strftime('%H:%M:%S')
                print(
                    f"[{now_str}] Đọc '{nxt['title']}' (lượt {nxt['rounds']}): +{added} mới"
                    + (f", +{enriched} bổ sung" if enriched else '')
                    + f" (đề tiếp sau {tl_sec + 2}s) -> [{summary}]",
                    flush=True,
                )

                if is_all_topics_complete(topics, bit_counts):
                    print('Đã đạt 100% độ phủ ngân hàng câu hỏi cho toàn bộ chủ đề. Dừng sạch sẽ.', flush=True)
                    final_status = 'completed'
                    break
            else:
                final_status = 'time_limit'
        except KeyboardInterrupt:
            final_status = 'stopped'
            raise
        except Exception:
            final_status = 'error'
            raise
        finally:
            write_hb(final_status)

        print(f"Kết thúc phiên ({final_status}): đã thêm +{total_added_session} câu mới. Tổng kho hiện tại: {len(bank)} câu.", flush=True)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print('\nĐã dừng theo yêu cầu người dùng.', flush=True)
