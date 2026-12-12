"""Acceptance check: the hamster chases the carrot and catches it.

Run:  python3 -I repo/game/tests/chase_test.py http://127.0.0.1:8791/game/
Needs a static server on the repo root. Exit 0 = PASS.
"""
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8791/game/"
fails = []


def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    if not cond:
        fails.append(msg)


def run_case(page, url, label, catch_within_s):
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto(url)
    page.wait_for_function("() => window.__chomiczki", timeout=15000)
    has_carrot = page.evaluate("() => typeof window.__chomiczki.carrot === 'function'")
    check(has_carrot, f"[{label}] test hook exposes carrot()")
    if not has_carrot:
        return
    page.click("#start")
    page.wait_for_timeout(300)
    c0 = page.evaluate("() => window.__chomiczki.carrot()")
    check(c0["visible"], f"[{label}] carrot visible after START")
    check(c0["z"] < -15, f"[{label}] carrot starts well ahead of the hamster (z={c0['z']:.1f})")
    gate = page.evaluate("() => window.__chomiczki.finishGate().visible")
    check(not gate, f"[{label}] old finish gate is hidden")
    page.wait_for_timeout(1200)
    c1 = page.evaluate("() => window.__chomiczki.carrot()")
    check(c1["z"] > c0["z"], f"[{label}] gap shrinks while racing ({c0['z']:.1f} -> {c1['z']:.1f})")
    # no input at all: the child can never lose, the catch always comes
    page.wait_for_function("() => window.__chomiczki.finished()", timeout=catch_within_s * 1000)
    c2 = page.evaluate("() => window.__chomiczki.carrot()")
    check(-6 < c2["z"] < 0, f"[{label}] carrot is right in front of the hamster when caught (z={c2['z']:.1f})")
    banner = page.inner_text("#finishbanner")
    check("MAM" in banner, f"[{label}] catch banner says MAM CIĘ ({banner!r})")
    page.wait_for_selector("#result:not(.hidden)", timeout=6000)
    check(True, f"[{label}] result screen shown")
    # play again: the carrot runs away again
    page.click("#again")
    page.wait_for_timeout(300)
    c3 = page.evaluate("() => window.__chomiczki.carrot()")
    check(c3["z"] < -15, f"[{label}] after JESZCZE RAZ the carrot is far ahead again (z={c3['z']:.1f})")
    check(not errors, f"[{label}] no console errors {errors[:3]}")


with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=swiftshader", "--enable-unsafe-swiftshader"])
    run_case(b.new_page(), BASE + "?test=1", "test=1", 15)
    # out-of-domain input: garbage length must fall back to the default race, not break the chase
    run_case(b.new_page(), BASE + "?len=abc&test=1", "len=abc", 15)
    b.close()

print("PASS" if not fails else f"FAIL ({len(fails)})")
sys.exit(1 if fails else 0)
