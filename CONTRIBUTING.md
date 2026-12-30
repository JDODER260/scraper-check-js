# Helping out

Thank you! Was a person asked for nothing, or did a scraper get in? Open an issue. Please never post anybody's internet address in one.

**A name, a list or a word on the page** is shared by all languages and frameworks, so it belongs in
[django-scraper-check](https://jdoder260.github.io/django-scraper-check/contributing/). `data/` and `tests/conformance.json` are made from there: don't edit them here.

**The code** is in `src/`: `npm install`, then `npm test`. With `REDIS_URL=redis://localhost/0` it tries a real Redis too (it writes `scraper_check:` keys there).

What you send in is under the project's [MIT licence](LICENSE), and must be yours to give.
