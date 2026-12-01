"""Self-check for AI cost accounting. Run: python test_usage_pricing.py

This is the money path: it decides when the monthly budget cap trips. Each case
below is a way the old two-constant version got the number wrong.
"""
import sys

sys.path.insert(0, ".")
from app import usage  # noqa: E402


class U:
    """Stands in for the SDK usage object."""

    def __init__(self, inp, out, read=0, write=0):
        self.input_tokens = inp
        self.output_tokens = out
        self.cache_read_input_tokens = read
        self.cache_creation_input_tokens = write


def test_priced_per_model():
    # 1M in + 1M out at Sonnet 5's $2/$10.
    assert usage.cost_cents("claude-sonnet-5", U(1_000_000, 1_000_000)) == 1200

    # The fallback model is far cheaper. The old code billed it at Sonnet's rate.
    haiku = usage.cost_cents("claude-haiku-5-5", U(1_000_000, 1_000_000))
    sonnet = usage.cost_cents("claude-sonnet-5", U(1_000_000, 1_000_000))
    assert haiku < sonnet, (haiku, sonnet)
    # Different input and output counts, so swapped prices fail: 80K in at $0.10/M and
    # 20K out at $0.50/M is 0.8 + 1.0 cents; swapped it would be 4.0 + 0.2.
    mixed = usage.cost_cents("claude-haiku-5-5", U(80_000, 20_000))
    assert abs(mixed - 1.8) < 1e-9, mixed
    print("ok: each model is billed at its own rate")


def test_haiku_long_prompt_rate_card():
    """Haiku 5.5 bills a prompt over 100K tokens at $0.50 / $2.50, all of it."""
    short = usage.cost_cents("claude-haiku-5-5", U(100_000, 10_000))
    assert abs(short - 1.5) < 1e-9, short  # exactly 100K is still the cheap card: 1.0 + 0.5
    long = usage.cost_cents("claude-haiku-5-5", U(100_001, 10_000))
    assert abs(long - 7.50005) < 1e-9, long  # 5.00005 + 2.5
    # The prompt is input plus cache reads and writes: 50K + 60K read = 110K.
    cached = usage.cost_cents("claude-haiku-5-5", U(50_000, 10_000, read=60_000))
    assert abs(cached - 5.3) < 1e-9, cached  # 2.5 + 0.3 (reads at 0.1x) + 2.5
    # Cache writes count too: 50K + 60K written = 110K, with writes at 1.25x the long input rate.
    written = usage.cost_cents("claude-haiku-5-5", U(50_000, 10_000, write=60_000))
    assert abs(written - 8.75) < 1e-9, written  # 2.5 + 3.75 + 2.5
    # Another model's price does not change with prompt length.
    assert usage.cost_cents("claude-sonnet-5", U(200_000, 0)) == 40
    print("ok: a long Haiku 5.5 prompt is billed on its own rate card")


class _Resp:
    def __init__(self, data, count):
        self.data, self.count = data, count


class _Query:
    def __init__(self, resp):
        self.resp = resp

    def select(self, *a, **k):
        return self

    def eq(self, *a):
        return self

    def gte(self, *a):
        return self

    def execute(self):
        return self.resp


class _Client:
    def __init__(self, resp):
        self.resp = resp

    def table(self, name):
        return _Query(self.resp)


def test_monthly_total_when_the_api_returns_fewer_rows_than_exist():
    """The API caps rows per request, so a month past the cap would sum short and never trip."""
    real_client = usage._client
    try:
        usage._down_until = 0.0
        rows = [{"cost_cents": c} for c in (2.0, 4.0)]
        usage._client = _Client(_Resp(rows, 2))
        assert usage.monthly_usage() == (6.0, 2, "ok")
        # 2 rows came back of 8 that exist: the total is scaled by 8 / 2.
        usage._client = _Client(_Resp(rows, 8))
        assert usage.monthly_usage() == (24.0, 8, "ok")
        usage._client = _Client(_Resp([], 0))
        assert usage.monthly_usage() == (0, 0, "ok")
    finally:
        usage._client = real_client
        usage._down_until = 0.0
    print("ok: a partial page of cost rows is scaled to the true count")


def test_cached_tokens_are_billed():
    """Anthropic reports cache reads/writes outside input_tokens."""
    # A deck call whose 5,600-token payload was served from cache.
    cached = usage.cost_cents("claude-sonnet-5", U(200, 500, read=5600))
    uncached = usage.cost_cents("claude-sonnet-5", U(200, 500))
    assert cached > uncached, "cached tokens must cost something, not nothing"

    # Reads are a tenth of the input rate, writes a 1.25x premium.
    read_only = usage.cost_cents("claude-sonnet-5", U(0, 0, read=1_000_000))
    write_only = usage.cost_cents("claude-sonnet-5", U(0, 0, write=1_000_000))
    assert read_only == 20, read_only        # 200 * 0.1
    assert write_only == 250, write_only     # 200 * 1.25
    assert write_only > read_only * 10
    print("ok: cache reads and writes are billed, at their own multipliers")


def test_unknown_model_does_not_bill_zero():
    """A typo must overstate the bill, never hide it."""
    unknown = usage.cost_cents("claude-sonnet-9-typo", U(1_000_000, 1_000_000))
    assert unknown > 0
    assert unknown >= usage.cost_cents("claude-opus-5", U(1_000_000, 1_000_000))
    print("ok: an unknown model bills at the highest known rate")


def test_missing_cache_fields_do_not_crash():
    """Older SDK responses, and the Haiku path, may omit the cache fields."""

    class Bare:
        input_tokens = 100
        output_tokens = 50

    assert usage.cost_cents("claude-sonnet-5", Bare()) > 0
    print("ok: a usage object without cache fields still prices")


if __name__ == "__main__":
    test_priced_per_model()
    test_haiku_long_prompt_rate_card()
    test_monthly_total_when_the_api_returns_fewer_rows_than_exist()
    test_cached_tokens_are_billed()
    test_unknown_model_does_not_bill_zero()
    test_missing_cache_fields_do_not_crash()
    print("\nall passed")
