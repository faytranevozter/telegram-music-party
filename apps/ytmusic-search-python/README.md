# Python YouTube Music search preview

Deploy this directory as a **separate Vercel project**. Do not link it to the existing Node search project. Leave the production backend pointed at its current provider while evaluating the preview.

- Python 3.12, `ytmusicapi` 1.12.4, no Google credentials.
- Singapore compute (`sin1`); independently, YouTube Music catalog defaults to `YT_MUSIC_LOCATION=ID` and `YT_MUSIC_LANG=en`.
- Set a fresh `SEARCH_API_TOKEN` in the project's Preview environment. If Deployment Protection applies, configure a separate supported automation secret for the test client.
- Use a preview deploy (not `--prod`), then probe `/api/search` from the backend container without changing its environment. Send `Authorization: Bearer …` and JSON `{"query":"good life","type":"song"}`. Repeat with `"video"`. Videos use the YouTube Music catalog, not general YouTube search.
- Compare exact IDs, cold and warm timings, and errors. Check unauthenticated access is refused. Test a disposable web room and Telegram before switching production. Separate the cache namespace at cutover; retain the old URL and credentials for rollback.

The request accepts an optional `location` for songs and videos, for example
`{"query":"good life","type":"song","location":"JP"}`. Codes are trimmed and
case-insensitive. Unsupported codes return `400 invalid_location`. Omit the
field to use the function's `YT_MUSIC_LOCATION`.

## Run locally over HTTP

From the repository root, start the provider on loopback:

```sh
cd apps/ytmusic-search-python
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
SEARCH_API_TOKEN=local-dev-token SEARCH_LOG_REQUEST_BODY=true python -c '
from http.server import ThreadingHTTPServer
from api.search import handler

ThreadingHTTPServer(("127.0.0.1", 8100), handler).serve_forever()
'
```

Test it directly from another terminal:

```sh
curl -fsS http://127.0.0.1:8100/api/search \
  -H 'Authorization: Bearer local-dev-token' \
  -H 'Content-Type: application/json' \
  -d '{"query":"Daft Punk","type":"song","location":"JP"}'
```

To use it from the local Telegram or web room backend, set these in
`apps/backend/.env` and restart the backend. Both processes must share the same
loopback interface.

```dotenv
YTMUSIC_SEARCH_ENABLED=true
YTMUSIC_SEARCH_URL=http://127.0.0.1:8100/api/search
YTMUSIC_SEARCH_TOKEN=local-dev-token
```

`SEARCH_LOG_REQUEST_BODY=true` tells the Python server
to log the validated `query`, `type`, and `location` (`null` means the provider
default). This logs search text and is off by default. Headers and extra fields
are excluded.

Run local tests from this directory: `python -m pip install -r requirements.txt` and `python -m unittest -v`.
