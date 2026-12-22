# Reliability

- Browser operations use Playwright's default 5-second timeout.
- Wait operations poll for a configured timeout.
- LLM requests use a 30-second abort timeout.
- Assertions fail closed when the model is uncertain.
- Failures trigger a screenshot saved under `.browserpilot/reports/`.
- Cache entries are promoted only after verification.
- Failed replay or postcondition mismatch invalidates the entry.
