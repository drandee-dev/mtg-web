"""Self-check for login tokens. Run: python test_login_tokens.py

Reproduces 2026-11-30: Supabase signed logins with ES256 while the API accepted only
HS256, so every signed-in user, the admin included, was anonymous. The HS256 secret
may also have been exposed, and anyone holding it could sign in as the admin.

Keys are made here and served by a local HTTP server, so the key fetch is a real
request. Nothing reaches Supabase and there is no AI call.
"""

import json
import logging
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

OLD_SECRET = "test-only-old-shared-secret-0123456789abcdef"
os.environ["SUPABASE_JWT_SECRET"] = OLD_SECRET  # still set on a deployment: ignored

sys.path.insert(0, ".")
import jwt  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec, rsa  # noqa: E402
from fastapi import HTTPException, Request  # noqa: E402

from app import main, usage  # noqa: E402

ADMIN, MEMBER = "admin@example.com", "member@example.com"
KID = "current-key"
KEY = ec.generate_private_key(ec.SECP256R1())
OTHER_KEY = ec.generate_private_key(ec.SECP256R1())


class Keys(BaseHTTPRequestHandler):
    fetches = 0
    status = 200
    body = b""

    def do_GET(self):
        Keys.fetches += 1
        self.send_response(Keys.status)
        self.end_headers()
        self.wfile.write(Keys.body)

    def log_message(self, *a):
        pass


public = json.loads(jwt.algorithms.ECAlgorithm.to_jwk(KEY.public_key()))
GOOD_BODY = json.dumps(
    {"keys": [{**public, "kid": KID, "alg": "ES256", "use": "sig"}]}
).encode()
server = HTTPServer(("127.0.0.1", 0), Keys)
threading.Thread(target=server.serve_forever, daemon=True).start()
ISSUER = f"http://127.0.0.1:{server.server_port}/auth/v1"


def key_set(*keys):
    return json.dumps({"keys": list(keys)}).encode()


def public_jwk(key, **fields):
    jwk = json.loads(jwt.algorithms.ECAlgorithm.to_jwk(key.public_key()))
    return {**jwk, "kid": KID, "alg": "ES256", "use": "sig", **fields}


# Every 200 response that has no usable key in it.
BAD_BODIES = {
    "not JSON": b"<html>not json</html>",
    "a list": b"[]",
    "null": b"null",
    "a string": b'"x"',
    "a number": b"1",
    "no keys field": b"{}",
    "an empty set": key_set(),
    "keys is a string": b'{"keys": "abc"}',
    "keys is an object": b'{"keys": {"a": 1, "b": 2}}',
    "an encryption key": key_set(public_jwk(KEY, use="enc")),
    "a key with no id": key_set(
        {k: v for k, v in public_jwk(KEY).items() if k != "kid"}
    ),
    "a P-384 key labelled ES256": key_set(
        public_jwk(ec.generate_private_key(ec.SECP384R1()))
    ),
    # Each would replace the saved keys if it counted as usable.
    "a P-256 key labelled ES384": key_set(public_jwk(KEY, alg="ES384")),
    "a key whose id is a number": key_set(public_jwk(KEY, kid=5)),
    "a key whose id is true": key_set(public_jwk(KEY, kid=True)),
    "a key whose id is empty": key_set(public_jwk(KEY, kid="")),
    "a key whose id is a list": key_set(public_jwk(KEY, kid=[KID])),
}

_now = 1000.0
time.monotonic = lambda: _now  # only skip() moves it, so limits can be hit exactly


def skip(seconds):
    """Move the clock the key cache reads, instead of sleeping."""
    global _now
    _now += seconds


class Errors(logging.Handler):
    count = 0
    lines = 0  # every level
    text = ""  # every level, tracebacks included

    def emit(self, record):
        Errors.count += record.levelno >= logging.ERROR
        Errors.lines += 1
        Errors.text += self.format(record)


main.log.addHandler(Errors())
main.log.propagate = False  # the failed fetches below are on purpose


def serve(status=200, body=GOOD_BODY):
    Keys.fetches, Keys.status, Keys.body = 0, status, body
    Errors.count, Errors.lines, Errors.text = 0, 0, ""


def reset(status=200, body=GOOD_BODY):
    """A fresh process: nothing cached, a fetch allowed."""
    serve(status, body)
    main._ADMIN_EMAIL = ADMIN
    main._SUPABASE_URL = ISSUER.removesuffix("/auth/v1")
    main._AUTH_ISSUER = ISSUER
    main._jwks = main._jwks_client()
    main._jwks_cache = ({}, float("-inf"))
    main._jwks_next_fetch = float("-inf")


def warm():
    """Keys cached by a real login, and late enough that a fetch is allowed."""
    reset()
    assert who(token(MEMBER)) == ("member", MEMBER)
    skip(31)
    serve()


def token(email=MEMBER, key=KEY, alg="ES256", kid=KID, drop=(), **claims):
    payload = {
        "email": email,
        "aud": "authenticated",
        "iss": ISSUER,
        "exp": int(time.time()) + 600,
        **claims,
    }
    payload = {k: v for k, v in payload.items() if k not in drop}
    return jwt.encode(payload, key, algorithm=alg, headers={"kid": kid})


def request(tok):
    headers = [(b"authorization", f"Bearer {tok}".encode())] if tok else []
    return Request(
        {"type": "http", "headers": headers, "client": ("203.0.113.9", 1234)}
    )


def who(tok):
    return main._get_user_from_jwt(request(tok))


ANON = ("anonymous", "")


def test_real_logins_are_recognised():
    reset()
    assert who(token(MEMBER)) == ("member", MEMBER)
    assert who(token(ADMIN.upper())) == ("admin", ADMIN)
    assert Keys.fetches == 1, f"keys fetched {Keys.fetches} times, not cached"
    no_use = {k: v for k, v in public_jwk(KEY).items() if k != "use"}
    reset(body=key_set(no_use))
    assert who(token(MEMBER)) == ("member", MEMBER), "'use' is optional in a key"
    print("ok: ES256 logins are member or admin, and the keys are fetched once")


def test_other_algorithms_are_refused_without_a_fetch():
    reset()
    assert who(token(ADMIN, key=OLD_SECRET, alg="HS256")) == ANON
    assert who(token(ADMIN, key=None, alg="none")) == ANON
    assert who("not-a-token") == ANON
    assert who(None) == ANON
    assert who(token(ADMIN, kid="")) == ANON
    no_kid = jwt.encode({"email": ADMIN}, OTHER_KEY, algorithm="ES256")
    assert who(no_kid) == ANON
    assert Keys.fetches == 0, f"a refused token caused {Keys.fetches} fetches"
    print("ok: the old HS256 secret, alg none and junk are refused with no fetch")


def test_bad_es256_tokens_are_refused():
    reset()
    bad = {
        "another key with our key id": token(ADMIN, key=OTHER_KEY),
        "expired": token(ADMIN, exp=int(time.time()) - 60),
        "no expiry": token(ADMIN, drop=("exp",)),
        "wrong audience": token(ADMIN, aud="anon"),
        "wrong issuer": token(ADMIN, iss="https://other.supabase.co/auth/v1"),
        "no issuer": token(ADMIN, drop=("iss",)),
        "no email": token(drop=("email",)),
        # Signed by the real key: each of these was a 500.
        "email is a number": token(email=5),
        "email is true": token(email=True),
        "email is a list": token(email=[ADMIN]),
        "email is an object": token(email={"a": ADMIN}),
    }
    for why, tok in bad.items():
        assert who(tok) == ANON, why
    assert who(token(ADMIN)) == ("admin", ADMIN), "a good token stopped working"
    print(f"ok: {len(bad)} kinds of bad ES256 token are refused")


class CountingLock:
    """The app's own key lock, counting the threads that have reached it."""

    def __init__(self, lock):
        self.lock, self.reached = lock, threading.Semaphore(0)

    def __enter__(self):
        self.reached.release()
        self.lock.acquire()

    def __exit__(self, *exc):
        self.lock.release()


def together(tok, n=5):
    """n logins that all find nothing saved and reach the lock before any fetch."""
    got = []
    threads = [
        threading.Thread(target=lambda: got.append(who(tok)), daemon=True)
        for _ in range(n)
    ]
    saved = main._jwks_lock
    main._jwks_lock = CountingLock(saved)
    try:
        with saved:
            assert saved.locked(), "the app's key lock doesn't lock"
            for t in threads:
                t.start()
            for _ in threads:
                reached = main._jwks_lock.reached.acquire(timeout=5)
                assert reached, "a login didn't wait at the lock"
        for t in threads:
            t.join(timeout=10)
            assert not t.is_alive(), "a login never finished"
    finally:
        main._jwks_lock = saved
    return got


def outages():
    return {"a 500": (500, b""), **{w: (200, b) for w, b in BAD_BODIES.items()}}


def forge(n=20):
    for i in range(n):
        assert who(token(ADMIN, key=OTHER_KEY, kid=f"made-up-{i}")) == ANON


def test_made_up_key_ids_cannot_sign_people_out():
    warm()
    forge()
    assert Keys.fetches == 1, f"20 made-up key ids caused {Keys.fetches} fetches"
    for why, (status, body) in outages().items():
        warm()
        serve(status, body)
        forge()
        assert Keys.fetches == 1, f"{why}: 20 made-up ids made {Keys.fetches} fetches"
        assert Errors.count == 1, f"{why}: logged {Errors.count} times"
        assert who(token(MEMBER)) == ("member", MEMBER), f"{why}: signed out"
        skip(31)
        forge()
        assert Keys.fetches == 2, f"{why}: {Keys.fetches} fetches in two windows"
        assert who(token(MEMBER)) == ("member", MEMBER), f"{why}: signed out later"
    print(f"ok: made-up key ids in {len(outages())} kinds of outage sign nobody out")


def test_a_failed_first_fetch_is_tried_once_then_recovers():
    for why, (status, body) in outages().items():
        reset(status, body)
        # Sent together: the ones waiting on the lock must not each fetch.
        got = together(token(ADMIN))
        assert got == [ANON] * 5, (why, got)
        assert Keys.fetches == 1, f"{why}: 5 logins made {Keys.fetches} fetches"
        assert Errors.count == 1, f"{why}: logged {Errors.count} times"
        serve()
        assert who(token(ADMIN)) == ANON and Keys.fetches == 0, f"{why}: asked too soon"
        skip(31)
        assert who(token(ADMIN)) == ("admin", ADMIN), f"{why}: did not recover"
    print("ok: a failed first fetch is logged, tried once per 30 s, then recovers")


def test_good_keys_outlast_a_short_outage_but_not_a_long_one():
    warm()
    skip(280)  # past the refresh age
    serve(500, b"")
    assert who(token(MEMBER)) == ("member", MEMBER), "a failed refresh signed out"
    assert Keys.fetches == 1, f"{Keys.fetches} refreshes, not 1"
    assert who(token(MEMBER)) == ("member", MEMBER), "signed out between refreshes"
    assert Keys.fetches == 1, "refreshed again inside 30 s"
    skip(300)  # past the expiry age
    assert who(token(MEMBER, exp=int(time.time()) + 900)) == ANON, "keys never expire"
    serve()
    skip(31)
    assert who(token(MEMBER)) == ("member", MEMBER)
    print(
        "ok: good keys survive a failed refresh, and expire if refreshes keep failing"
    )


def test_the_limits_are_exactly_30_300_and_600_seconds():
    unknown = token(ADMIN, key=OTHER_KEY, kid="made-up")
    for why, status, body in (("a good", 200, GOOD_BODY), ("a failed", 500, b"")):
        reset()
        assert who(token(MEMBER)) == ("member", MEMBER), "the first login failed"
        serve(status, body)
        for n in (1, 2):  # the first wait follows a good fetch, the second this one
            skip(29.75)
            assert who(unknown) == ANON, f"{why} fetch: made-up id accepted"
            assert Keys.fetches == n - 1, f"{why} fetch: wait {n} is under 30 s"
            skip(0.25)
            assert who(unknown) == ANON, f"{why} fetch: made-up id accepted"
            assert Keys.fetches == n, f"{why} fetch: wait {n} is over 30 s"

    reset()
    assert who(token(MEMBER)) == ("member", MEMBER), "the first login failed"
    skip(299.75)
    assert who(token(MEMBER)) == ("member", MEMBER), "signed out before 300 s"
    assert Keys.fetches == 1, "refreshed before 300 s"
    skip(0.25)
    assert who(token(MEMBER)) == ("member", MEMBER), "signed out at 300 s"
    assert Keys.fetches == 2, "not refreshed at 300 s"

    reset()
    assert who(token(MEMBER)) == ("member", MEMBER), "the first login failed"
    serve(500, b"")
    skip(599.75)
    assert who(token(MEMBER)) == ("member", MEMBER), "keys expired before 600 s"
    skip(0.25)
    assert who(token(MEMBER)) == ANON, "keys still work at 600 s"
    print("ok: fetches wait 30 s, keys refresh at 300 s and expire at 600 s")


def test_key_rotation_is_picked_up_and_old_keys_go():
    warm()
    serve(body=key_set(public_jwk(OTHER_KEY, kid="new-key")))
    new = token(MEMBER, key=OTHER_KEY, kid="new-key")
    assert who(new) == ("member", MEMBER), "a new key was not picked up"
    assert who(token(ADMIN)) == ANON, "a removed key still works"
    assert Keys.fetches == 1, Keys.fetches
    print("ok: a new signing key is picked up and a removed one stops working")


def test_known_logins_do_not_wait_for_a_fetch():
    warm()
    got = []
    with main._jwks_lock:  # as if another request were fetching
        t = threading.Thread(target=lambda: got.append(who(token(MEMBER))), daemon=True)
        t.start()
        t.join(timeout=5)
        assert got == [("member", MEMBER)], "a cached login waited for the lock"
    print("ok: a login whose key is cached does not wait for someone else's fetch")


def test_first_logins_together_share_one_fetch():
    reset()
    got = together(token(MEMBER))
    assert got == [("member", MEMBER)] * 5, got
    assert Keys.fetches == 1, f"5 first logins made {Keys.fetches} fetches"
    print("ok: first logins sent together all work after one fetch")


def test_a_usable_key_works_beside_unusable_ones():
    p384 = public_jwk(ec.generate_private_key(ec.SECP384R1()), kid="odd-key")
    rsa_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    rsa_jwk = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(rsa_key.public_key()))
    rsa_jwk |= {"kid": "rsa-key", "alg": "RS256", "use": "sig"}
    reset(body=key_set(p384, rsa_jwk, public_jwk(KEY)))
    got = who(token(MEMBER, key=OTHER_KEY, kid="odd-key"))
    assert got == ANON, f"the P-384 key's id was accepted: {got}"
    got = who(token(MEMBER))
    assert got == ("member", MEMBER), f"the good key beside them failed: {got}"
    # Were one ever cached, PyJWT refuses it with an error that isn't a token error.
    main._jwks_cache = ({KID: jwt.PyJWK(p384)}, time.monotonic())
    got = who(token(ADMIN))
    assert got == ANON, f"a cached P-384 key was used: {got}"
    print("ok: unusable keys are ignored, and one in the cache is not a 500")


def test_an_odd_key_does_not_lose_the_good_one():
    odd_keys = {
        "alg none": public_jwk(OTHER_KEY, alg="none", kid="odd"),
        "alg is a list": public_jwk(OTHER_KEY, alg=["ES256"], kid="odd"),
        "alg is an object": public_jwk(OTHER_KEY, alg={"a": 1}, kid="odd"),
        "oct with no k": {"kty": "oct", "alg": "HS256", "kid": "odd"},
        "id is a list": public_jwk(OTHER_KEY, kid=["odd"]),
        "id is an object": public_jwk(OTHER_KEY, kid={"a": 1}),
        "id is a number": public_jwk(OTHER_KEY, kid=5),
        "not an object": "odd",
        "null": None,
    }
    for why, odd in odd_keys.items():
        for keys in ((odd, public_jwk(KEY)), (public_jwk(KEY), odd)):
            reset(body=key_set(*keys))
            got = who(token(MEMBER))
            assert got == ("member", MEMBER), f"{why}: the good key was lost: {got}"
            assert list(main._jwks_cache[0]) == [KID], f"{why}: the odd key was saved"
            assert Errors.count == 0, f"{why}: logged as a failed fetch"
    # PyJWT's error for this one contains the whole key.
    secret = {"kty": "oct", "alg": "HS999", "kid": "odd", "k": "never-log-me"}
    reset(body=key_set(secret, public_jwk(KEY)))
    assert who(token(MEMBER)) == ("member", MEMBER), "the good key was lost"
    assert "Skipped unreadable login keys (1)" in Errors.text, "nothing was logged"
    assert "never-log-me" not in Errors.text, "a key's contents were logged"
    reset(body=key_set(*["odd"] * 50, public_jwk(KEY)))
    assert who(token(MEMBER)) == ("member", MEMBER), "the good key was lost"
    assert Errors.lines == 1, f"50 odd keys logged {Errors.lines} lines"
    # Each error type once, so the line stays short however many keys there are.
    warning = "Skipped unreadable login keys (50): AttributeError"
    assert Errors.text == warning, Errors.text
    reset(body=key_set(*["odd"] * 50))
    assert who(token(MEMBER)) == ANON, "a login worked with no readable key"
    assert Errors.text.startswith(warning), "the reason was lost with the last key"
    assert (Errors.lines, Errors.count) == (2, 1), (Errors.lines, Errors.count)
    reset(body=b'{"keys": "abc"}')
    assert who(token(MEMBER)) == ANON, "a string of keys was accepted"
    assert Errors.lines == 1, f"a string of keys logged {Errors.lines} lines"
    print(f"ok: {len(odd_keys)} kinds of odd key don't lose the good key beside them")


def test_no_supabase_means_anonymous():
    reset()
    main._jwks = None
    assert who(token(ADMIN)) == ANON
    assert Errors.count == 0, "treated as an outage, not as unconfigured"
    print("ok: with no Supabase configured every caller is anonymous")


def test_a_bad_supabase_url_with_no_service_key_does_not_stop_the_api():
    # With a service-role key set, usage.py can still stop it.
    env = {k: v for k, v in os.environ.items() if k != "SUPABASE_SERVICE_ROLE_KEY"}
    check = "from app import main; assert main._jwks is None"
    for url in ("", "  ", "abc.supabase.co", "https://["):
        r = subprocess.run(
            [sys.executable, "-c", check],
            # Without this, a child on Windows doesn't write UTF-8 to a pipe.
            env={**env, "SUPABASE_URL": url, "PYTHONIOENCODING": "utf-8"},
            capture_output=True,
            text=True,
            encoding="utf-8",
        )
        assert r.returncode == 0, f"SUPABASE_URL={url!r}: {r.stderr[-300:]}"
        assert "SUPABASE_URL not set or not valid" in r.stderr, f"{url!r}: no warning"
    print("ok: with no service-role key, a bad SUPABASE_URL warns and the API starts")


def test_the_ai_gate_uses_the_role():
    reset()
    attempts = []
    saved = (
        os.environ.get("ANTHROPIC_API_KEY"),
        usage.monthly_total_cents,
        usage.daily_call_count,
        usage.record_attempt,
    )
    os.environ["ANTHROPIC_API_KEY"] = "test-only"  # the gate only checks that it is set
    usage.daily_call_count = lambda key: 0
    usage.record_attempt = attempts.append
    try:
        usage.monthly_total_cents = lambda: main._AI_MONTHLY_BUDGET_CENTS
        main._check_ai_access(request(token(ADMIN)))  # the owner is never capped
        for tok in (token(MEMBER), token(ADMIN, key=OLD_SECRET, alg="HS256")):
            try:
                main._check_ai_access(request(tok))
            except HTTPException as exc:
                assert exc.status_code == 429
            else:
                raise AssertionError("got past a spent budget")
        assert attempts == []
        usage.monthly_total_cents = lambda: 0
        main._check_ai_access(request(token(MEMBER)))
        main._check_ai_access(request(None))
        assert attempts == [MEMBER, "203.0.113.9"], attempts
    finally:
        if saved[0] is None:
            del os.environ["ANTHROPIC_API_KEY"]
        else:
            os.environ["ANTHROPIC_API_KEY"] = saved[0]
        usage.monthly_total_cents, usage.daily_call_count, usage.record_attempt = saved[
            1:
        ]
    print("ok: only a real admin passes a spent budget; members count by email")


if __name__ == "__main__":
    test_real_logins_are_recognised()
    test_other_algorithms_are_refused_without_a_fetch()
    test_bad_es256_tokens_are_refused()
    test_made_up_key_ids_cannot_sign_people_out()
    test_a_failed_first_fetch_is_tried_once_then_recovers()
    test_good_keys_outlast_a_short_outage_but_not_a_long_one()
    test_the_limits_are_exactly_30_300_and_600_seconds()
    test_key_rotation_is_picked_up_and_old_keys_go()
    test_known_logins_do_not_wait_for_a_fetch()
    test_first_logins_together_share_one_fetch()
    test_a_usable_key_works_beside_unusable_ones()
    test_an_odd_key_does_not_lose_the_good_one()
    test_no_supabase_means_anonymous()
    test_a_bad_supabase_url_with_no_service_key_does_not_stop_the_api()
    test_the_ai_gate_uses_the_role()
    server.shutdown()
    print("all login token checks passed")
