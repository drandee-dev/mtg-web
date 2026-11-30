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
    assert "pool" not in f, (label, f)
    assert all(isinstance(s["is_land"], bool) for s in f["suggestions"]), (label, f)

# One card, one role: a role sharing cards with an earlier one offers its next ones,
# best first. ai/fills with no key is the same pool with nothing taken out.
full = {f["category"]: f for f in mtg.ai_composition_fills(DECK, bracket=3)["fills"]}
assert list(full) == list(fills), (list(full), list(fills))
shared = [s["name"] for f in full.values() for s in f["suggestions"]]
assert len(shared) > len(set(shared)), "fixture has no card in two roles"
taken: set[str] = set()
for label, f in fills.items():
    want = [p["name"] for p in full[label]["pool"] if p["name"] not in taken]
    want = want[: min(4, f["target"] - f["count"])]
    assert want, (label, "fixture leaves this role with nothing")
    assert [s["name"] for s in f["suggestions"]] == want, (label, f, want)
    taken.update(want)

# A card its role's gap cut off was never offered, so a later role still offers it.
# Every role gets the same candidates; eight ramp cards leave Ramp two short of ten.
RAMP = "Sol Ring|Arcane Signet|Fellwar Stone|Mind Stone|Thought Vessel|Commander's Sphere|Cultivate|Kodama's Reach"
real = mtg._fill_candidates
ramp = real(
    mtg._FILL_SEARCH["ramp"],
    color_identity="WUBG",
    fmt="commander",
    sort="edhrec-desc",
    limit=60,
)
mtg._fill_candidates = lambda *a, **k: list(ramp)
deck = DECK + "".join(f"1 {n}\n" for n in RAMP.split("|"))
full = {f["category"]: f for f in mtg.ai_composition_fills(deck)["fills"]}
free = {
    f["category"]: [s["name"] for s in f["suggestions"]]
    for f in mtg.ai_composition_fills(deck, skip_ai=True)["fills"]
}
mtg._fill_candidates = real
assert full["Ramp"]["target"] - full["Ramp"]["count"] == 2, full["Ramp"]
pool = [p["name"] for p in full["Card draw"]["pool"]]
assert pool == [p["name"] for p in full["Ramp"]["pool"]], "fixture's pools differ"
left = [n for n in pool if n not in free["Lands"] + free["Ramp"]]
assert len(free["Ramp"]) == 2 and free["Card draw"] == left[:4], (free, pool)

# Bad input is a 400/422, not a 500.
assert client.post("/api/deck/fills", json={"decklist": ""}).status_code == 400
assert (
    client.post("/api/deck/fills", json={"decklist": DECK, "bracket": 9}).status_code
    == 422
)

print("test_free_fills: ok")
