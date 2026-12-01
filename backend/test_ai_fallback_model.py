"""Self-check for the fallback model. Run: python test_ai_fallback_model.py

The fallback runs only when the main model answers "not found", so normal use never
exercises it. This runs the real `_ai_call` against a fake client (no network, no
cost) where the main model is not found, and checks what is sent to the fallback and
what is recorded for it.
"""
import sys
from types import SimpleNamespace

sys.path.insert(0, ".")
from app import config  # noqa: E402

config.bootstrap_mtg_utils()

import anthropic  # noqa: E402
import httpx  # noqa: E402

from app import mtg  # noqa: E402

SENT: list[dict] = []
RECORDED: list[str] = []


def _not_found():
    response = httpx.Response(404, request=httpx.Request("POST", "https://api.test/v1/messages"))
    return anthropic.NotFoundError("model not found", response=response, body=None)


class _Messages:
    def create(self, **kw):
        SENT.append(kw)
        if kw["model"] == mtg._AI_MODEL:
            raise _not_found()
        usage = SimpleNamespace(input_tokens=10, output_tokens=5)
        if "tools" in kw:
            block = SimpleNamespace(type="tool_use", input={"answer": "yes"})
        else:
            block = SimpleNamespace(type="text", text="hello")
        return SimpleNamespace(content=[block], usage=usage, stop_reason="end_turn")


class _Client:
    def __init__(self, **kw):
        self.messages = _Messages()


def test_fallback_gets_the_requests_it_accepts():
    real_client, real_hook = anthropic.Anthropic, mtg.on_ai_usage
    anthropic.Anthropic = _Client
    mtg.on_ai_usage = lambda model, usage: RECORDED.append(model)
    try:
        assert mtg._AI_MODEL_FALLBACK == "claude-haiku-5-5"
        # It thinks by default, so thinking is switched off for it as for the main model.
        assert mtg._AI_MODEL_FALLBACK in mtg._THINKS_BY_DEFAULT

        reply = mtg._ai_call("system", "question", api_key="test")
        assert reply["error"] is False and reply["result"] == "hello", reply
        assert reply["model"] == "claude-haiku-5-5", reply
        assert [kw["model"] for kw in SENT] == [mtg._AI_MODEL, "claude-haiku-5-5"]
        fallback = SENT[-1]
        assert fallback["thinking"] == {"type": "disabled"}, fallback
        # What Haiku 5.5 refuses: sampling parameters, and a last turn that is not the user's.
        assert not {"temperature", "top_p", "top_k"} & set(fallback), fallback
        assert fallback["messages"][-1]["role"] == "user"
        # The cost hook is told which model answered, so it is priced at Haiku 5.5's rate.
        assert RECORDED == ["claude-haiku-5-5"], RECORDED

        # A structured call forces the tool; Haiku 5.5 accepts that.
        SENT.clear()
        schema = {"type": "object", "properties": {"answer": {"type": "string"}}}
        reply = mtg._ai_call("system", "question", api_key="test", schema=schema)
        assert reply["result"] == '{"answer": "yes"}', reply
        assert SENT[-1]["tool_choice"] == {"type": "tool", "name": "respond"}, SENT[-1]
    finally:
        anthropic.Anthropic, mtg.on_ai_usage = real_client, real_hook
    print("ok: the fallback is Haiku 5.5, with thinking off and nothing it refuses")


if __name__ == "__main__":
    test_fallback_gets_the_requests_it_accepts()
    print("\nall passed")
