"""Self-check for the card-picture batch cap. Run: python test_image_batch_cap.py

/api/cards/image?names= had no limit on how many names one call could ask for.
The client sends at most 60; the server now refuses more than 100.
"""

import sys

sys.path.insert(0, ".")
from fastapi.testclient import TestClient  # noqa: E402

from app.main import _MAX_IMAGE_BATCH, app  # noqa: E402

client = TestClient(app)


def names(n: int) -> str:
    return "|".join(f"No Such Card {i}" for i in range(n))


def test_a_full_batch_is_answered():
    r = client.get("/api/cards/image", params={"names": names(_MAX_IMAGE_BATCH)})
    assert r.status_code == 200, r.text
    assert len(r.json()["images"]) == _MAX_IMAGE_BATCH
    print(f"ok: {_MAX_IMAGE_BATCH} names answered")


def test_one_over_the_cap_is_refused():
    r = client.get("/api/cards/image", params={"names": names(_MAX_IMAGE_BATCH + 1)})
    assert r.status_code == 400, r.status_code
    assert "max" in r.json()["detail"]
    # An error the CDN stored would be served to everyone for a day.
    assert "s-maxage" not in r.headers.get("cache-control", ""), r.headers
    print("ok: the refusal is not cacheable")
    print(f"ok: {_MAX_IMAGE_BATCH + 1} names refused")


if __name__ == "__main__":
    test_a_full_batch_is_answered()
    test_one_over_the_cap_is_refused()
    print("\nall passed")
