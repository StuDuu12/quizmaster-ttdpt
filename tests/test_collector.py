import unittest
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'tools'))
import auto_farm as collector

FIXTURES = Path(__file__).parent / 'fixtures'


class CollectorTests(unittest.TestCase):
    def test_nested_panels_do_not_mix_choices(self):
        items = collector.parse_quiz((FIXTURES / 'quiz.html').read_text(encoding='utf-8'), collector.BASE + 'luyentap.php')
        self.assertEqual(len(items), 10)
        matches = [q for q in items if q['type'] == 'match']
        self.assertEqual([len(q['matchData']['colA']) for q in matches], [2, 2, 3])

    def test_server_single_step_and_single_pair_stay_partial(self):
        rich = collector.parse_quiz((FIXTURES / 'quiz.html').read_text(encoding='utf-8'), collector.BASE + 'luyentap.php')
        items = collector.parse_results((FIXTURES / 'result.html').read_text(encoding='utf-8'), rich)
        self.assertEqual(len(items), 10)
        for q in items:
            self.assertEqual(q['answerStatus'], 'partial' if q['type'] in ('match', 'sequences') else 'verified')
            self.assertTrue(q['questionId'])
        self.assertNotIn('correctSequence', next(q for q in items if q['type'] == 'sequences'))

    def test_same_title_different_ids_are_retained(self):
        bank = {}
        for qid in ('1', '2'):
            collector.merge_item(bank, {'questionId': qid, 'question': 'Điền từ', 'type': 'fill', 'answer': qid})
        self.assertEqual(len(bank), 2)

    def test_quiz_structure_preserves_previous_partial_answer(self):
        bank = {}
        base = dict(questionId='partial-1', question='Sắp xếp', type='sequences')
        collector.merge_item(bank, dict(base, answer='Bước cuối', answerStatus='partial'))
        collector.merge_item(bank, dict(base, answer='', answerStatus='missing', sequenceItems=['Bước đầu', 'Bước cuối']))
        item = next(iter(bank.values()))
        self.assertEqual(item['answer'], 'Bước cuối')
        self.assertEqual(item['answerStatus'], 'partial')

    def test_unknown_source_is_not_assigned_to_a_known_site(self):
        bank = {}
        collector.merge_item(bank, dict(question='Shared title', type='fill', answer='Unknown source answer'))
        collector.merge_item(bank, dict(questionId='1', question='Shared title', type='fill', answer='', sourceUrl='https://test.learning2ne1.com/view/luyentap.php'))
        self.assertEqual(len(bank), 2)
        sourced = next(q for q in bank.values() if q.get('sourceUrl'))
        self.assertEqual(sourced['answer'], '')


if __name__ == '__main__':
    unittest.main()
