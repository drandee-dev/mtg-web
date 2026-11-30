"""Self-check for login tokens. Run: python test_login_tokens.py

Reproduces 2026-11-30: Supabase signed logins with ES256 while the API accepted only
HS256, so every signed-in user, the admin included, was anonymous. The HS256 secret
may also have been exposed, and anyone holding it could sign in as the admin.

Keys are made here and served by a local HTTP server, so the key fetch is a real
request. Nothing reaches Supabase and there is no AI call.
"""

import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

OLD_SECRET = "test-only-old-shared-secret-0123456789abcdef"
os.environ["SUPABASE_JWT_SECRET"] = OLD_SECRET  # still set on a deployment: ignored

sys.path.insert(0, ".")
import jwt  # noqa: E402
from cryptography.hazmat.primitives.asymmetric import ec  # noqa: E402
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


def reset(status=200, body=GOOD_BODY):
    """A fresh process: nothing cached, no back-off."""
    Keys.fetches, Keys.status, Keys.body = 0, status, body
    main._ADMIN_EMAIL = ADMIN
    main._AUTH_ISSUER = ISSUER
    main._jwks = jwt.PyJWKClient(
        f"{ISSUER}/.well-known/jwks.json", timeout=main._JWKS_TIMEOUT
    )
    main._jwks_down_until = 0.0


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
    print("ok: ES256 logins are member or admin, and the keys are fetched once")


def test_other_algorithms_are_refused_without_a_fetch():
    reset()
    assert who(token(ADMIN, key=OLD_SECRET, alg="HS256")) == ANON
    assert who(token(ADMIN, key=None, alg="none")) == ANON
    assert who("not-a-token") == ANON
    assert who(None) == ANON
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
    }
    for why, tok in bad.items():
        assert who(tok) == ANON, why
    assert who(token(ADMIN)) == ("admin", ADMIN), "a good token stopped working"
    print(f"ok: {len(bad)} kinds of bad ES256 token are refused")


def test_unknown_key_ids_cannot_sign_people_out():
    reset()
    assert who(token(MEMBER)) == ("member", MEMBER)
    for i in range(20):
        assert who(token(ADMIN, key=OTHER_KEY, kid=f"made-up-{i}")) == ANON
    assert Keys.fetches <= 2, f"20 made-up key ids caused {Keys.fetches} fetches"
    assert main._jwks_down_until == 0.0, "a made-up key id started the back-off"
    assert who(token(MEMBER)) == ("member", MEMBER)
    print("ok: made-up key ids cause no fetch storm and no back-off")


def test_a_failed_fetch_backs_off_then_recovers():
    for status, body in ((500, b""), (200, b"<html>not json</html>")):
        reset(status, body)
        # Sent together: the ones waiting on the lock must not each fetch.
        got = []
        threads = [
            threading.Thread(target=lambda: got.append(who(token(ADMIN))))
            for _ in range(5)
        ]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert got == [ANON] * 5, got
        assert Keys.fetches == 1, f"5 logins in an outage made {Keys.fetches} fetches"
        Keys.status, Keys.body = 200, GOOD_BODY
        assert who(token(ADMIN)) == ANON and Keys.fetches == 1, "asked in back-off"
        main._jwks_down_until = 0.0  # the 30 seconds have passed
        assert who(token(ADMIN)) == ("admin", ADMIN)
    print("ok: a failed key fetch signs callers out, asks once, then recovers")


def test_no_supabase_means_anonymous():
    reset()
    main._jwks = None
    assert who(token(ADMIN)) == ANON
    assert main._jwks_down_until == 0.0, "treated as an outage, not as unconfigured"
    print("ok: with no Supabase configured every caller is anonymous")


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
    test_unknown_key_ids_cannot_sign_people_out()
    test_a_failed_fetch_backs_off_then_recovers()
    test_no_supabase_means_anonymous()
    test_the_ai_gate_uses_the_role()
    server.shutdown()
    print("all login token checks passed")
