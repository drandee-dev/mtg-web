"""Self-check: Improve's free Fill gaps list (audit J3), POST /api/deck/fills.
Run: python test_free_fills.py

The same verified, ranked pool as ai/fills, with no model call and no AI access
check, and each role carries its count and target for the list's headings.
Uses the real bulk on disk; EDHREC is stubbed and the model call raises.
"""

import os
import sys

sys.path.insert(0, ".")
from app import config  # noqa: E402

config.bootstrap_mtg_utils()

from fastapi.testclient import TestClient  # noqa: E402

from app import main, mtg  # noqa: E402

mtg.combo_search = lambda hd: {}
mtg.edhrec_lookup = lambda *a, **k: {}
mtg._edhrec_cardlists = lambda *a, **k: {}
calls = []


def _no_ai(*a, **k):
    calls.append(a)
    raise AssertionError("the free Fill gaps list made a model call")


mtg._ai_call = _no_ai
client = TestClient(main.app)
DECK = "Commander\n1 Atraxa, Praetors' Voice\nDeck\n1 Forest\n"

# No key on the server: the AI route is refused, the free one answers.
os.environ.pop("ANTHROPIC_API_KEY", None)
assert client.post("/api/deck/ai/fills", json={"decklist": DECK}).status_code == 503
r = client.post("/api/deck/fills", json={"decklist": DECK})
assert r.status_code == 200, r.text

# With a key, ai/fills would ask the model for every thin role; this route never does.
os.environ["ANTHROPIC_API_KEY"] = "test-not-used"
r = client.post("/api/deck/fills", json={"decklist": DECK, "bracket": 3})
os.environ.pop("ANTHROPIC_API_KEY", None)
assert r.status_code == 200, r.text
assert not calls, calls
fills = {f["category"]: f for f in r.json()["fills"]}
assert "Card draw" in fills and "Board wipes" in fills, sorted(fills)
comp = {c["label"]: c for c in mtg.deck_composition(DECK)["categories"]}
for label, f in fills.items():
    # The heading's numbers are the composition's own.
    assert (f["count"], f["target"]) == (comp[label]["count"], comp[label]["target"]), (
        label,
        f,
    )
    assert f["count"] < f["target"], (label, f)
    assert 0 < len(f["suggestions"]) <= 4 or not f["pool"], (label, f)
    assert all(s["name"] in {p["name"] for p in f["pool"]} for s in f["suggestions"]), f

# Bad input is a 400/422, not a 500.
assert client.post("/api/deck/fills", json={"decklist": ""}).status_code == 400
assert (
    client.post("/api/deck/fills", json={"decklist": DECK, "bracket": 9}).status_code
    == 422
)

print("test_free_fills: ok")
