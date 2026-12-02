"""Self-check for refused and empty AI replies. Run: python test_ai_refusals.py

Uses the real bulk card index on disk; the Anthropic client is faked, so nothing is
billed. A refusal is an HTTP 200 with stop_reason "refusal": before this check it read
as a success, so a strategy could show the model's refusal text as the deck's strategy.
Every refusal must end as an error, with usage still recorded and no second call.
"""

import json
import logging
import sys
from types import SimpleNamespace

sys.path.insert(0, ".")
from app import config  # noqa: E402

config.bootstrap_mtg_utils()

import anthropic  # noqa: E402

from app import mtg  # noqa: E402

mtg.combo_search = lambda hd: {}  # external services; not what's under test
mtg.edhrec_lookup = lambda names, timeout=None: {}

DECK = """Commander
1 Silverquill, the Disputant

Deck
1 Esper Sentinel
1 Bitterblossom
1 Plains
"""
USER_SECRET = "USER-PROMPT-TEXT"

_calls: list[dict] = []
_next: list = []
_stream_next: list = []  # (chunks, final message)
_usage: list = []
mtg.on_ai_usage = lambda model, usage: _usage.append(model)


def _msg(content, stop, details=None):
    return SimpleNamespace(
        content=content,
        usage=SimpleNamespace(input_tokens=5, output_tokens=7),
        stop_reason=stop,
        stop_details=details,
    )


def _text(text, stop="end_turn", details=None):
    return _msg([SimpleNamespace(type="text", text=text)], stop, details)


def _tool(inp, stop="tool_use"):
    return _msg([SimpleNamespace(type="tool_use", name="respond", input=inp)], stop)


class _FakeStream:
    def __init__(self, chunks, final):
        self.text_stream = iter(chunks)
        self._final = final

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def get_final_message(self):
        return self._final


class _FakeClient:
    def __init__(self, **_):
        self.messages = SimpleNamespace(create=self._create, stream=self._stream)

    def _create(self, **kw):
        _calls.append(kw)
        return _next.pop(0)

    def _stream(self, **kw):
        _calls.append(kw)
        return _FakeStream(*_stream_next.pop(0))


anthropic.Anthropic = _FakeClient


class _Capture(logging.Handler):
    def emit(self, record):
        _logged.append(record.getMessage())


_logged: list[str] = []
_log = logging.getLogger("mtg-web")
_log.addHandler(_Capture())
_log.propagate = False

REFUSED = mtg.AI_REFUSED_MESSAGE
schema = {"type": "object", "properties": {"a": {"type": "string"}}}


def reset():
    _calls.clear()
    _next.clear()
    _stream_next.clear()
    _usage.clear()
    _logged.clear()


# --- _ai_call: a refusal is an error, with or without text ---------------- #
cases = (
    ("plain, no text", _msg([], "refusal"), None),
    ("plain, with text", _text("I won't help with that.", "refusal"), None),
    ("structured, with tool input", _tool({"a": "partial"}, "refusal"), schema),
    (
        "with a category",
        _text("", "refusal", SimpleNamespace(type="refusal", category="cyber")),
        None,
    ),
)
for label, reply, sch in cases:
    reset()
    _next[:] = [reply]
    out = mtg._ai_call("sys", USER_SECRET, api_key="test", schema=sch)
    assert out["error"] is True and out["result"] == REFUSED, (label, out)
    assert len(_calls) == 1, (label, "a refusal must not trigger a second call")
    assert _usage == ["claude-sonnet-5"], (label, "tokens were spent; record them")
    assert len(_logged) == 1 and "refused" in _logged[0], (label, _logged)
    assert USER_SECRET not in _logged[0], (label, "never log the user's text")
assert "category=cyber" in _logged[0], _logged
reset()
_next[:] = [_text("", "refusal", SimpleNamespace(type="refusal", category=None))]
assert mtg._ai_call("sys", "hi", api_key="test")["result"] == REFUSED
assert "category=None" in _logged[0], _logged

# --- _ai_call: an empty reply is an error too ----------------------------- #
for blank in ("", "  \n"):
    reset()
    _next[:] = [_text(blank)]
    out = mtg._ai_call("sys", "hi", api_key="test")
    assert out["error"] is True and out["result"] == mtg.EMPTY_REPLY_MESSAGE, out
    _next[:] = [_text(blank)]
    out = mtg._ai_call("sys", "hi", api_key="test", schema=schema)
    assert out["error"] is True and out["result"] == mtg.AI_UNREADABLE_MESSAGE, out

# Normal replies are untouched.
reset()
_next[:] = [_text("A real answer.")]
out = mtg._ai_call("sys", "hi", api_key="test")
assert out["error"] is False and out["result"] == "A real answer.", out
_next[:] = [_tool({"a": "x"})]
out = mtg._ai_call("sys", "hi", api_key="test", schema=schema)
assert out["error"] is False and json.loads(out["result"]) == {"a": "x"}, out


# --- _ai_call_stream: a refusal after text ends as an error, never "done" -- #
def events():
    out = mtg._ai_call_stream("sys", USER_SECRET, api_key="test")
    return [json.loads(e.removeprefix("data: ").strip()) for e in out]


for label, chunks in (("after text", ["Sure, here", " is"]), ("no text", [])):
    reset()
    _stream_next[:] = [(chunks, _msg([], "refusal"))]
    ev = events()
    assert ev[-1] == {"status": "error", "message": REFUSED}, (label, ev)
    assert not any(e["status"] == "done" for e in ev), (label, ev)
    # The text that arrived was sent; the client keeps it, marked incomplete.
    assert [e["text"] for e in ev if e["status"] == "streaming"] == chunks, (label, ev)
    assert len(_calls) == 1 and _usage == ["claude-sonnet-5"], (label, _calls, _usage)
    assert len(_logged) == 1 and USER_SECRET not in _logged[0], (label, _logged)
# A normal stream still ends "done".
reset()
_stream_next[:] = [(["Hello", " there"], _msg([], "end_turn"))]
ev = events()
assert ev[-1]["status"] == "done" and ev[-1]["text"] == "Hello there", ev

# --- the callers turn a refusal into an error the page shows -------------- #
# Strategy used to show refusal prose as the strategy itself.
reset()
_next[:] = [_text("I can't help build this deck.", "refusal")]
res = mtg.ai_strategy(DECK, fmt="commander", api_key="test")
assert res["error"] is True and res["message"] == REFUSED and res["strategy"] == "", res

# Explain used to answer error=False with a "Parse error" card, saved over ratings.
reset()
_next[:] = [_text("No.", "refusal")]
res = mtg.ai_explain_recommendations(DECK, ["Sol Ring"], fmt="commander", api_key="test")
assert res["error"] is True and res["message"] == REFUSED, res

reset()
_next[:] = [_text("", "refusal")]
res = mtg.wizard_narrate("Silverquill, the Disputant", "ramp", ["Sol Ring"], DECK, api_key="test")
assert res["error"] is True and res["message"] == REFUSED, res

reset()
_next[:] = [_text("Declined.", "refusal")]
res = mtg.ai_optimize(DECK, fmt="commander", api_key="test")
assert res["error"] is True and res["message"] == REFUSED, res

# Fills still offers the free, unranked pool after a refusal, one call per category.
reset()
_next[:] = [_text("No.", "refusal")] * 20
res = mtg.ai_composition_fills(DECK, fmt="commander", api_key="test")
assert _calls, "fills made no AI call (the deck needs a thin category)"
assert res["error"] is False and res["fills"], res
for f in res["fills"]:
    assert f["suggestions"] == f["pool"][: len(f["suggestions"])], f
assert len(_logged) == len(_calls) and all("refused" in m for m in _logged), _logged

print("ok: refusals and empty replies are errors, usage kept, one call, no user text logged")
