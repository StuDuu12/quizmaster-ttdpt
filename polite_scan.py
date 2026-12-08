"""Sequential HTTP pacing, bounded GET retries, and a single local CLI worker."""
from contextlib import contextmanager
from email.utils import parsedate_to_datetime
from pathlib import Path
from urllib.parse import urlparse
import os
import random
import time
import requests


def retry_delay(value, attempt=0, clock=None):
    clock = time.time() if clock is None else clock
    baseline = min(900, 30 * 2 ** attempt)
    try:
        delay = float(value) if str(value).strip().replace('.', '', 1).isdigit() else parsedate_to_datetime(value).timestamp() - clock
        return max(baseline, delay)
    except (ValueError, TypeError, OverflowError, AttributeError):
        return baseline


class PoliteSession:
    def __init__(self, interval=8, session=None, clock=time.time, sleep=time.sleep, jitter=lambda: random.uniform(0, 3), on_throttle=lambda until: None, deadline=float('inf'), log=print, on_response=lambda at: None):
        self.session = session or requests.Session()
        self.interval = max(2.5, interval)
        self.clock, self.sleep, self.jitter = clock, sleep, jitter
        self.on_throttle, self.deadline = on_throttle, deadline
        self.last_response, self.blocked_until = None, 0
        self.log = log
        self.on_response = on_response

    def pause(self, seconds, label='Nghỉ giữa các lượt', finish_round=False):
        until = self.clock() + max(0, seconds)
        if seconds >= 5:
            self.log(f'{label}: {seconds:.0f} giây.', flush=True)
        while self.clock() < until:
            if not finish_round and self.clock() >= self.deadline:
                raise RuntimeError('Đã hết giới hạn thời gian phiên quét.')
            self.sleep(min(1, until - self.clock()))

    def request(self, method, url, **kwargs):
        method = method.upper()
        for attempt in range(4):
            finish_round = method == 'POST' and urlparse(str(url)).path.endswith('/score_luyen_tap.html')
            if not finish_round and self.clock() >= self.deadline:
                raise RuntimeError('Đã hết giới hạn thời gian phiên quét.')
            due = max(self.blocked_until, 0 if self.last_response is None else self.last_response + self.interval + self.jitter())
            if due > self.clock():
                self.pause(due - self.clock(), 'Chờ trước yêu cầu tiếp theo', finish_round=finish_round)
            res, error = None, None
            try:
                res = self.session.request(method, url, **kwargs)
            except requests.RequestException as err:
                error = err
            finally:
                self.last_response = self.clock()
            self.on_response(self.last_response)
            text = res.text.lower() if res is not None else ''
            challenge = any(marker in text for marker in ('challenge-platform/', 'h-captcha-response', 'g-recaptcha', '<title>just a moment', '<title>access denied', '<title>verify you are human'))
            if error is not None or res.status_code == 429 or res.status_code >= 500:
                self.blocked_until = max(self.blocked_until, self.clock() + retry_delay(res.headers.get('Retry-After') if res is not None else None, attempt, self.clock()))
                self.on_throttle(self.blocked_until)
                if challenge:
                    raise RuntimeError('Trang yêu cầu xác minh truy cập; hãy xử lý trực tiếp rồi tiếp tục.')
                if method == 'GET' and attempt < 3:
                    continue
                if method == 'POST':
                    raise RuntimeError('Kết quả POST chưa rõ; đã dừng, không tự gửi lại bài.')
                raise RuntimeError('Máy chủ chưa sẵn sàng; đã lưu thời gian nghỉ để tiếp tục sau.')
            res.raise_for_status()
            if challenge:
                raise RuntimeError('Trang yêu cầu xác minh truy cập; hãy xử lý trực tiếp rồi tiếp tục.')
            return res


@contextmanager
def single_worker(path):
    """OS releases this lock on exit/crash; no stale PID file or recursive cleanup."""
    handle = Path(path).open('a+b')
    try:
        if handle.tell() == 0:
            handle.write(b'0'); handle.flush()
        handle.seek(0)
        if os.name == 'nt':
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield
    finally:
        handle.close()
