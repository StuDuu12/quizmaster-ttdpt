"""Collect accessible practice questions without treating shuffled choices as answers."""
import argparse
import getpass
import json
import os
from pathlib import Path
import re
import sys
import time
import random
from datetime import datetime, timezone
from urllib.parse import urljoin, urlparse, parse_qs, urlencode
import requests
from polite_scan import PoliteSession, single_worker
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent.parent
BASE = 'https://test.learning2ne1.com/view/'


def now():
    return datetime.now(timezone.utc).isoformat()


def clean(value):
    return re.sub(r'\s+', ' ', value or '').strip()


def norm(value):
    return re.sub(r'^(câu|lần)\s*\d+[\s:.-]*', '', clean(value), flags=re.I).casefold()


def key_of(q):
    host = urlparse(q.get('sourceUrl') or '').hostname
    prefix = 'site:' + host + ':' if host else ''
    return prefix + ('id:' + str(q['questionId']) if q.get('questionId') else q.get('type', 'multiplechoice') + ':' + norm(q['question']))


def own(panel, selector):
    return [el for el in panel.select(selector) if el.find_parent(class_='form-ques') is panel]


def parse_quiz(html, source_url):
    doc = BeautifulSoup(html, 'html.parser')
    result = []
    for i, panel in enumerate(doc.select('.form-ques')):
        titles = own(panel, '.title, h5, #question')
        if not titles:
            continue
        title = BeautifulSoup(str(titles[0]), 'html.parser')
        for el in title.select('.exam'):
            el.decompose()
        sorts = own(panel, 'ul.sortable, ol.sortable, [id^=sortable]')
        selects = own(panel, 'select')
        qtype = 'sequences' if sorts else 'match' if selects else 'fill' if own(panel, 'input[type=text], textarea') else 'multiplechoice'
        id_input = next((el for el in own(panel, 'input[name]') if re.fullmatch(r'id\d+', el['name'])), None)
        images = [urljoin(source_url, el['src']) for el in own(panel, 'img[src]')]
        q = dict(type=qtype, question=clean(title.get_text(' ', strip=True)), questionId=id_input.get('value') if id_input else None,
                 questionIndex=i, answer='', answerStatus='missing', sourceUrl=source_url, images=images, imageUrl=images[0] if images else None)
        if qtype == 'multiplechoice':
            q['options'] = [clean(el.get_text(' ', strip=True)) for el in own(panel, 'label') if el.select_one('input[type=checkbox],input[type=radio]')]
        elif qtype == 'sequences':
            q['sequenceItems'] = [clean(el.get_text(' ', strip=True)) for el in sorts[0].select('li')]
        elif qtype == 'match':
            col_a, col_b = [], []
            for row in own(panel, 'table tr'):
                cells = row.find_all('td', recursive=False)
                if len(cells) < 2:
                    continue
                a = re.match(r'^([a-z])\.\s*(.*)', clean(cells[0].get_text(' ', strip=True)), re.I)
                b = re.match(r'^(\d+)\.\s*(.*)', clean(cells[1].get_text(' ', strip=True)))
                if a:
                    col_a.append(dict(key=a[1].lower(), text=a[2]))
                if b:
                    col_b.append(dict(key=b[1], text=b[2]))
            q['matchData'] = dict(colA=col_a, colB=col_b, pairs=[])
        result.append(q)
    return result


def parse_results(html, rich=(), source_url=BASE + 'show_score_lt.html'):
    doc = BeautifulSoup(html, 'html.parser')
    items = []
    for table in doc.select('table'):
        first = table.select_one('thead tr') or table.select_one('tr')
        if not first:
            continue
        headers = [norm(el.get_text(' ', strip=True)) for el in first.find_all(['th', 'td'], recursive=False)]
        if 'câu hỏi' not in headers or 'đáp án đúng' not in headers:
            continue
        qi, ai = headers.index('câu hỏi'), headers.index('đáp án đúng')
        row_index = 0
        for row in table.select('tr'):
            cells = row.find_all('td', recursive=False)
            if len(cells) <= max(qi, ai):
                continue
            cell = BeautifulSoup(str(cells[qi]), 'html.parser')
            badge = cell.select_one('small,.badge,.text-muted')
            source_type = clean(badge.get_text()).lower() if badge else 'multiplechoice'
            qtype = {'singlechoice': 'multiplechoice', 'matching': 'match', 'sequence': 'sequences'}.get(source_type, source_type)
            for el in cell.select('small,.badge,.text-muted'):
                el.decompose()
            question = clean(cell.get_text(' ', strip=True))
            candidate = rich[row_index] if row_index < len(rich) else None
            r = candidate if candidate and norm(candidate['question']) == norm(question) else {}
            row_index += 1
            ans_cell = BeautifulSoup(str(cells[ai]), 'html.parser')
            for br in ans_cell.select('br'):
                br.replace_with('\n')
            for li in ans_cell.select('li'):
                li.append('\n')
            lines = [clean(s) for s in ans_cell.get_text().splitlines() if clean(s)]
            answer = '\n'.join(lines)
            q = {**r, 'type': qtype, 'sourceType': source_type, 'question': question, 'answer': answer, 'sourceUrl': source_url,
                 'capturedAt': now(), 'answerStatus': 'verified' if answer and norm(answer) != 'bỏ trống' else 'missing'}
            if len(cells) > 6:
                q['learningBit'] = clean(cells[6].get_text(' ', strip=True))
            if qtype == 'sequences':
                steps = lines if len(lines) > 1 else [s for s in re.split(r'\s*(?:→|->)\s*', answer) if s]
                if len(steps) > 1 and (not r.get('sequenceItems') or len(steps) == len(r['sequenceItems'])):
                    q['correctSequence'] = steps
                else:
                    q['answerStatus'] = 'partial' if answer else 'missing'
            elif qtype == 'match':
                md = r.get('matchData') or dict(colA=[], colB=[])
                pairs = []
                for line in lines:
                    parts = re.split(r'\s*\|\s*', line)
                    if len(parts) != 2:
                        continue
                    a = next((x for x in md['colA'] if norm(x['text']) == norm(parts[0])), {})
                    b = next((x for x in md['colB'] if norm(x['text']) == norm(parts[1])), {})
                    pairs.append(dict(colA=parts[0], colB=parts[1], letter=a.get('key', ''), num=b.get('key', '')))
                q['matchData'] = {**md, 'pairs': pairs}
                q['answerStatus'] = 'verified' if md['colA'] and len(pairs) == len(md['colA']) and all(p['letter'] and p['num'] for p in pairs) else 'partial' if answer else 'missing'
            elif qtype == 'multiplechoice':
                parts = [s.strip() for line in lines for s in line.split('|') if s.strip()]
                q['correctAnswers'] = parts if parts and (not r.get('options') or all(any(norm(o) == norm(p) for o in r['options']) for p in parts)) else [answer]
            items.append(q)
    return items


def merge_item(bank, item):
    key = key_of(item)
    old_key = key if key in bank else next((k for k, q in bank.items() if item.get('questionId') and not q.get('questionId') and urlparse(q.get('sourceUrl') or '').hostname == urlparse(item.get('sourceUrl') or '').hostname and q.get('type') == item.get('type') and norm(q['question']) == norm(item['question'])), None)
    old = bank.get(old_key, {})
    result = {**old, **item, 'createdAt': old.get('createdAt') or item.get('createdAt') or now()}
    if not item.get('answer') and old.get('answer'):
        result['answer'] = old['answer']
    if item.get('answerStatus') == 'missing' and old.get('answerStatus') == 'partial':
        result['answerStatus'] = 'partial'
    for field in ('options', 'sequenceItems', 'images', 'imageUrl', 'questionId', 'learningBit'):
        if not item.get(field) and old.get(field):
            result[field] = old[field]
    if item.get('type') == 'match' and old.get('capturedAt') and old.get('matchData') and item.get('matchData'):
        md = item['matchData']
        pairs = {}
        for pair in old['matchData'].get('pairs', []) + md.get('pairs', []):
            a = next((a for a in md['colA'] if norm(a['text']) == norm(pair['colA'])), None)
            b = next((b for b in md['colB'] if norm(b['text']) == norm(pair['colB'])), None)
            if a and b:
                pairs[norm(pair['colA'])] = {**pair, 'letter': a['key'], 'num': b['key']}
        result['matchData'] = {**md, 'pairs': list(pairs.values())}
        if pairs and len(pairs) == len(md['colA']):
            result['answerStatus'] = 'verified'
            result['answer'] = '\n'.join(p['colA'] + ' | ' + p['colB'] for p in pairs.values())
    if old.get('answerStatus') == 'verified' and item.get('answerStatus') != 'verified' and result.get('answerStatus') != 'verified':
        for field in ('answer', 'answerStatus', 'correctSequence', 'correctAnswers', 'matchData'):
            if field in old:
                result[field] = old[field]
    if old_key:
        result['updatedAt'] = now()
        if old_key != key:
            del bank[old_key]
    bank[key] = result
    return not bool(old)


def coverage(q):
    md = q.get('matchData') or {}
    return (bool(q.get('questionId')), q.get('answerStatus') == 'verified', len(q.get('options') or []),
            len(q.get('sequenceItems') or []), len(q.get('correctSequence') or []), len(md.get('colA') or []),
            len(md.get('colB') or []), len(md.get('pairs') or []) if q.get('capturedAt') else 0, len(q.get('images') or []))


def save_bank(bank, report):
    items = sorted(bank.values(), key=lambda q: q.get('createdAt', ''), reverse=True)
    text = json.dumps(items, ensure_ascii=False, indent=2)
    for rel in ('question_bank.json', 'extension/default_bank.json', 'extension/question_bank.json', 'practice_web/question_bank.json'):
        path = ROOT / rel
        tmp = path.with_suffix('.tmp')
        tmp.write_text(text, encoding='utf-8')
        tmp.replace(path)
    for rel in ('default_bank.js', 'extension/default_bank.js', 'practice_web/default_bank.js'):
        path = ROOT / rel
        tmp = path.with_suffix('.tmp')
        tmp.write_text('window.DEFAULT_QUESTION_BANK = ' + text + ';\n', encoding='utf-8')
        tmp.replace(path)
    report.update(total=len(items), verified=sum(q.get('answerStatus') == 'verified' for q in items), at=now())
    report['partialOrMissing'] = len(items) - report['verified']
    (ROOT / 'tools' / 'scan_report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')


def request(session, url, **kwargs):
    res = session.request(kwargs.pop('method', 'GET'), url, timeout=30, **kwargs)
    res.raise_for_status()
    if 'dangnhap' in res.url:
        raise RuntimeError('Phiên đăng nhập hết hạn hoặc đăng nhập không thành công.')
    return res


def discover(session, courses):
    targets = {}
    if not courses:
        doc = BeautifulSoup(request(session, BASE + 'mycourses.html').text, 'html.parser')
        courses = sorted({m[1] for a in doc.select('a[href]') if (m := re.search(r'chude_(\d+)\.html', a['href']))})
    for course in courses:
        for path in (f'chude_{course}.html', f'luyen_tap_learning_bit.php?id_khoa_hoc={course}'):
            res = request(session, BASE + path)
            doc = BeautifulSoup(res.text, 'html.parser')
            for a in doc.select('a[href]'):
                url = urljoin(res.url, a['href'])
                parsed = urlparse(url)
                params = parse_qs(parsed.query)
                if parsed.netloc == urlparse(BASE).netloc and parsed.path.endswith('/luyentap.php') and params.get('id_khoa_hoc') == [course]:
                    params['mode'] = ['BASIC']
                    key = (course, params.get('id_learning_bit_khoa_hoc', [''])[0])
                    targets[key] = parsed._replace(query=urlencode(params, doseq=True)).geturl()
    return list(targets.values())


def save_checkpoint(state):
    path = ROOT / 'scan_checkpoint.json'
    tmp = path.with_suffix('.tmp')
    state['at'] = now()
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding='utf-8')
    tmp.replace(path)


def run_scan(args):
    checkpoint_path = ROOT / 'scan_checkpoint.json'
    stored = json.loads(checkpoint_path.read_text(encoding='utf-8')) if checkpoint_path.exists() else None
    state = stored if args.resume else None
    if args.resume and (not state or state.get('schema') != 2 or state.get('origin') != BASE):
        raise RuntimeError('Không có tiến độ CLI phù hợp để tiếp tục.')
    settings = state['settings'] if state else dict(course=args.course or ['8'], all_courses=args.all_courses, url=args.url, rounds=args.rounds, stale=args.stale, delay=args.delay, minutes=args.max_minutes, continuous=args.continuous)
    config_path = ROOT / '.quizmaster.local.json'
    config = json.loads(config_path.read_text(encoding='utf-8')) if config_path.exists() else {}
    username = os.getenv('QUIZMASTER_USERNAME') or config.get('username') or input('Tài khoản: ')
    password = os.getenv('QUIZMASTER_PASSWORD') or config.get('password') or getpass.getpass('Mật khẩu: ')
    ledger = stored if stored and stored.get('schema') == 2 and stored.get('origin') == BASE else {}
    state = state or dict(schema=2, origin=BASE, settings=settings, urls=[], targetIndex=0, roundInTarget=0, stale=0, cycle=1, blockedUntil=ledger.get('blockedUntil', 0), lastResponse=ledger.get('lastResponse'), wakeAt=ledger.get('wakeAt', 0), uncertainAttempts=ledger.get('uncertainAttempts', []), pendingRound=ledger.get('pendingRound'), uncertainAttempt=ledger.get('uncertainAttempt'))
    report = state.get('report') or dict(rounds=0, scanned=0, added=0, enriched=0, targets=[], reason='running', serverTotal=None)
    state['report'] = report
    state['status'] = 'running'
    def on_throttle(until):
        state['blockedUntil'] = until
        save_checkpoint(state)
    def on_response(at):
        state['lastResponse'] = at
        save_checkpoint(state)
    state.setdefault('uncertainAttempts', [])
    if state.get('uncertainAttempt') and state['uncertainAttempt'] not in state['uncertainAttempts']:
        state['uncertainAttempts'].append(state['uncertainAttempt'])
    session = PoliteSession(interval=settings['delay'], on_throttle=on_throttle, on_response=on_response, deadline=time.time() + settings['minutes'] * 60)
    session.last_response = state.get('lastResponse')
    session.blocked_until = state.get('blockedUntil', 0)
    bank = {}
    path = ROOT / 'question_bank.json'
    if path.exists():
        for q in json.loads(path.read_text(encoding='utf-8-sig')):
            if not q.get('answerStatus'):
                q['answerStatus'] = 'partial' if q.get('type') in ('match', 'sequences') else 'verified' if q.get('answer') else 'missing'
            bank[key_of(q)] = q
    def pause(seconds, label):
        state['wakeAt'] = time.time() + seconds; state['phase'] = label; save_checkpoint(state)
        session.pause(seconds, label)
        state['wakeAt'] = 0; save_checkpoint(state)
    save_checkpoint(state)
    try:
        if state.get('wakeAt', 0) > time.time():
            pause(state['wakeAt'] - time.time(), 'Tiếp tục thời gian nghỉ đã lưu')
        request(session, BASE + 'dangnhap.html', method='POST', data={'username': username, 'password': password, 'submit': ''})
        if not state['urls']:
            state['urls'] = [settings['url']] if settings['url'] else discover(session, [] if settings['all_courses'] else settings['course'])
        for url in state['urls']:
            p = urlparse(url)
            if p.netloc != urlparse(BASE).netloc or not p.path.endswith('/luyentap.php'):
                raise RuntimeError('Chỉ quét bài luyện tập trên test.learning2ne1.com.')
        if not state['urls']:
            raise RuntimeError('Không tìm thấy Learning Bit đang truy cập được.')
        if state.get('pendingRound'):
            pending = state['pendingRound']
            if urlparse(pending['url']).netloc != urlparse(BASE).netloc:
                raise RuntimeError('Nguồn lượt chưa hoàn tất không hợp lệ.')
            result = request(session, BASE + 'show_score_lt.html')
            recovered = parse_results(result.text, (), result.url)
            for item in recovered: merge_item(bank, item)
            report['recoveredRows'] = report.get('recoveredRows', 0) + len(recovered)
            if pending.get('attemptId') and pending['attemptId'] not in state['uncertainAttempts']:
                state['uncertainAttempts'].append(pending['attemptId'])
            state['pendingRound'] = None
            save_bank(bank, report); save_checkpoint(state)
        print(f"Bắt đầu/tiếp tục: {len(bank)} câu, {len(state['urls'])} chủ đề; mỗi yêu cầu cách ít nhất {settings['delay']} giây.", flush=True)
        while time.time() < session.deadline:
            if state['targetIndex'] >= len(state['urls']):
                if not settings['continuous']: break
                state.update(targetIndex=0, roundInTarget=0, stale=0, cycle=state['cycle'] + 1)
                pause(900, 'Nghỉ 15 phút sau chu kỳ')
                continue
            if state['roundInTarget'] >= settings['rounds'] or state['stale'] >= settings['stale']:
                state['targetIndex'] += 1; state['roundInTarget'] = 0; state['stale'] = 0
                save_checkpoint(state); continue
            target = state['urls'][state['targetIndex']]
            if state['roundInTarget'] == 0:
                report['targets'].append(dict(url=target, cycle=state['cycle'], rounds=0, added=0))
                state['targetReportIndex'] = len(report['targets']) - 1
            quiz = request(session, target)
            rich = parse_quiz(quiz.text, quiz.url)
            doc = BeautifulSoup(quiz.text, 'html.parser')
            form = doc.select_one('form[action*="score_luyen_tap"]')
            if not form or not rich:
                raise RuntimeError('Learning Bit chưa mở hoặc không có đề. Đã dừng để kiểm tra.')
            for q in rich: merge_item(bank, q)
            save_bank(bank, report)
            action = urljoin(quiz.url, form['action'])
            if urlparse(action).netloc != urlparse(BASE).netloc or not urlparse(action).path.endswith('/score_luyen_tap.html'):
                raise RuntimeError('Đích nộp bài không thuộc trang test.')
            data = [(x['name'], x.get('value', '')) for x in form.select('input[type=hidden][name]') if not x.has_attr('disabled')]
            attempt_id = next((v for k, v in data if k == 'id_de_luyen_tap'), None)
            if attempt_id in state['uncertainAttempts']:
                raise RuntimeError('Đề trước vẫn đang mở và POST chưa rõ kết quả. Hãy kiểm tra/nộp bài trực tiếp trên web trước khi tiếp tục.')
            data += [('practice_submit_event_sequence', '1'), ('practice_submit_event_at', now())]
            state['pendingRound'] = dict(url=quiz.url, attemptId=attempt_id, at=now()); save_checkpoint(state)
            score = request(session, action, method='POST', data=data)
            items = parse_results(score.text, rich, score.url)
            if not items:
                raise RuntimeError('Không thấy bảng kết quả. Không tự gửi lại bài; các câu đã đọc vẫn được lưu.')
            added = enriched = 0
            for q in items:
                old = bank.get(key_of(q)) or next((x for x in bank.values() if not x.get('questionId') and urlparse(x.get('sourceUrl') or '').hostname == urlparse(q.get('sourceUrl') or '').hostname and x.get('type') == q.get('type') and norm(x['question']) == norm(q['question'])), {})
                before = coverage(old)
                if merge_item(bank, q): added += 1
                elif any(a > b for a, b in zip(coverage(bank[key_of(q)]), before)): enriched += 1
            state['pendingRound'] = None
            topic_stats = state.setdefault('topicStats', {})
            tstat = topic_stats.setdefault(target, {'rounds': 0, 'stale': 0, 'done': False})
            tstat['rounds'] += 1
            tstat['stale'] = 0 if added or enriched else tstat['stale'] + 1
            if tstat['rounds'] >= settings['rounds'] or tstat['stale'] >= settings['stale']:
                tstat['done'] = True
            # Luân phiên thông minh qua cả 3 chủ đề thay vì kẹt ở 1 chủ đề
            if len(state['urls']) > 1:
                found_next = -1
                for step_i in range(1, len(state['urls']) + 1):
                    cand_idx = (state['targetIndex'] + step_i) % len(state['urls'])
                    cand_url = state['urls'][cand_idx]
                    if not topic_stats.get(cand_url, {}).get('done'):
                        found_next = cand_idx
                        break
                if found_next == -1:
                    state['targetIndex'] = len(state['urls'])
                else:
                    state['targetIndex'] = found_next
                    nstat = topic_stats.get(state['urls'][found_next], {})
                    state['roundInTarget'] = nstat.get('rounds', 0)
                    state['stale'] = nstat.get('stale', 0)
            else:
                state['roundInTarget'] += 1
                state['stale'] = 0 if added or enriched else state['stale'] + 1
            report['rounds'] += 1; report['scanned'] += len(items); report['added'] += added; report['enriched'] += enriched
            target_report = report['targets'][state['targetReportIndex']]
            target_report['rounds'] += 1; target_report['added'] += added
            save_bank(bank, report); save_checkpoint(state)
            print(f"Chu kỳ {state['cycle']} · lượt {report['rounds']} (chủ đề {state['targetIndex']}/{len(state['urls'])}): +{added} mới · bổ sung {enriched} · tổng {len(bank)} · trùng {tstat['stale']}/{settings['stale']}", flush=True)
            if report['rounds'] % 25 == 0: pause(25, 'Nghỉ 25 giây sau 25 lượt')
            else: pause(2.5 + random.uniform(0, 1.5), 'Chuyển sang chủ đề tiếp theo')
        report['reason'] = 'time limit' if time.time() >= session.deadline else 'completed accessible cycle'
        state['status'] = 'time_limit' if time.time() >= session.deadline else 'cycle_complete'
    except KeyboardInterrupt:
        report['reason'] = 'stopped by user'; state['status'] = 'stopped'
    except (requests.RequestException, RuntimeError) as err:
        report['reason'] = str(err); state['status'] = 'paused'
        print(f'Đã dừng: {err}', flush=True)
    finally:
        save_bank(bank, report); save_checkpoint(state)
    print(f"Đã lưu {len(bank)} câu. Tiếp tục bằng --resume. Chưa xác định tổng ngân hàng máy chủ.", flush=True)
    return 1 if state['status'] == 'paused' else 0


def main():
    if hasattr(sys.stdout, 'reconfigure'): sys.stdout.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--course', action='append')
    parser.add_argument('--all-courses', action='store_true')
    parser.add_argument('--url')
    parser.add_argument('--rounds', type=int, default=100)
    parser.add_argument('--stale', type=int, default=25)
    parser.add_argument('--delay', type=float, default=3.5)
    parser.add_argument('--continuous', action='store_true', help='Lặp theo chu kỳ, nghỉ 5 phút giữa các chu kỳ.')
    parser.add_argument('--max-minutes', type=int, default=240)
    parser.add_argument('--resume', action='store_true', help='Tiếp tục scan_checkpoint.json, giữ cấu hình của phiên đã lưu.')
    args = parser.parse_args()
    if args.rounds < 1 or args.stale < 1 or args.delay < 2.5 or not 5 <= args.max_minutes <= 1440:
        parser.error('rounds/stale >= 1, delay >= 2.5 giây, max-minutes từ 5 đến 1440.')
    try:
        with single_worker(ROOT / '.quizmaster-scan.lock'):
            return run_scan(args)
    except (OSError, RuntimeError) as err:
        print(f'Không khởi chạy được: {err}. Chỉ chạy một phiên CLI cùng lúc.', flush=True)
        return 1
