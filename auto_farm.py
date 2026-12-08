"""QuizMaster collector entry point. Run --help for scan options."""
from collector_cli import BASE, parse_quiz, parse_results, merge_item, main

if __name__ == "__main__":
    raise SystemExit(main())
