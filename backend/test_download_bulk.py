"""Self-check: the local bulk downloader handles Scryfall's current index.
Run: python test_download_bulk.py

Scryfall's bulk-data index now offers only `jsonl_download_uri` (gzipped JSON
Lines) for default_cards; the old code read `download_uri` and died with a
KeyError. load_bulk_cards needs a JSON array, so the download is converted.

No network: requests.Session.get is stubbed.
"""

import gzip
import json
import sys
import tempfile
from pathlib import Path
from unittest import mock

sys.path.insert(0, ".")
from mtg_utils import download_bulk as db

META = {
    "data": [
        {"type": "oracle_cards", "jsonl_download_uri": "https://x/oracle.jsonl.gz"},
        {"type": "default_cards", "jsonl_download_uri": "https://x/default.jsonl.gz"},
    ]
}
PAYLOAD = gzip.compress(b'{"name":"Delver of Secrets"}\n\n{"name":"Lightning Bolt"}\n')


class Resp:
    def __init__(self, body=None, js=None):
        self.body, self.js = body, js

    def raise_for_status(self):
        pass

    def json(self):
        return self.js

    def iter_content(self, chunk_size):
        yield self.body

    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


def fake_get(self, url, **kw):
    if "bulk-data" in url:
        return Resp(js=META)
    assert url == "https://x/default.jsonl.gz", url
    return Resp(body=PAYLOAD)


with (
    tempfile.TemporaryDirectory() as d,
    mock.patch("requests.Session.get", fake_get),
    mock.patch.object(db, "build_sidecar", lambda p: None),
):
    out = db.download_bulk(output_dir=Path(d))
    cards = json.loads(out.read_text(encoding="utf-8"))
    assert [c["name"] for c in cards] == ["Delver of Secrets", "Lightning Bolt"], cards
    left = sorted(p.name for p in Path(d).iterdir())
    assert left == ["default-cards.json"], left

print("OK: jsonl.gz index -> JSON array of 2 cards, no temp files left")
