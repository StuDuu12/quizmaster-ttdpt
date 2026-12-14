import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock
import sys
import requests
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'tools'))
from polite_scan import PoliteSession, retry_delay, single_worker


class PacingTests(unittest.TestCase):
    def test_only_one_cli_worker_can_hold_the_lock(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / 'scan.lock'
            with single_worker(path):
                with self.assertRaises(OSError):
                    with single_worker(path):
                        self.fail('Second worker acquired the lock')
            with single_worker(path):
                pass

    def rig(self, statuses):
        clock, waits = [1000.0], []
        def sleep(seconds):
            waits.append(seconds); clock[0] += seconds
        responses = []
        for status in statuses:
            res = Mock(status_code=status, headers={'Retry-After': '120'}, text='<html></html>')
            if status >= 400:
                res.raise_for_status.side_effect = requests.HTTPError(str(status))
            responses.append(res)
        session = Mock(); session.request.side_effect = responses
        client = PoliteSession(session=session, clock=lambda: clock[0], sleep=sleep, jitter=lambda: 0, log=lambda *args, **kwargs: None)
        return client, session, waits

    def test_request_gap_applies_to_score_post(self):
        client, session, waits = self.rig([200, 200])
        client.request('GET', 'quiz'); client.request('POST', 'score')
        self.assertGreaterEqual(sum(waits), 8)

    def test_get_429_obeys_retry_after(self):
        client, session, waits = self.rig([429, 200])
        client.request('GET', 'quiz')
        self.assertEqual(session.request.call_count, 2)
        self.assertGreaterEqual(sum(waits), 120)

    def test_post_503_is_not_replayed(self):
        client, session, waits = self.rig([503, 200])
        with self.assertRaises(RuntimeError): client.request('POST', 'score')
        self.assertEqual(session.request.call_count, 1)
        self.assertGreaterEqual(client.blocked_until, 1120)

    def test_403_does_not_retry(self):
        client, session, waits = self.rig([403, 200])
        with self.assertRaises(requests.HTTPError): client.request('GET', 'quiz')
        self.assertEqual(session.request.call_count, 1)

    def test_challenge_with_retryable_status_stops_and_keeps_cooldown(self):
        for status in (429, 503):
            client, session, waits = self.rig([status])
            session.request.side_effect = [Mock(status_code=status, headers={'Retry-After': '120'}, text='<title>Just a moment...</title>')]
            with self.assertRaisesRegex(RuntimeError, 'xác minh'):
                client.request('GET', 'quiz')
            self.assertEqual(session.request.call_count, 1)
            self.assertGreaterEqual(client.blocked_until, 1120)

    def test_retry_date_and_exponential_backoff(self):
        self.assertEqual(retry_delay('Thu, 01 Jan 1970 00:04:00 GMT', clock=100), 140)
        self.assertEqual(retry_delay(None, attempt=2), 120)
