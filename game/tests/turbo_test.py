"""Acceptance check: "Śladem marchewki" turbo.

Turbo must switch on when the hamster runs in the carrot's lane and must not
when it runs in another lane. Sampled every frame inside the page while a
scripted "child" either follows the carrot or deliberately avoids it.

Run:  python3 -I repo/game/tests/turbo_test.py http://127.0.0.1:8791/game/
Needs a static server on the repo root. Exit 0 = PASS.
"""
import sys
from playwright.sync_api import sync_playwright

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8791/game/"
fails = []

ON_MAX_MS = 500     # in the carrot's lane this long (not stumbling) -> turbo must be on
OFF_MAX_MS = 1000   # out of its lane this long -> turbo must be off (0.8 s grace allowed)


def check(cond, msg):
    print(("ok   " if cond else "FAIL ") + msg)
    if not cond:
        fails.append(msg)


# Drives the hamster for `ms` with policy 'follow' or 'avoid' and records one
# sample per animation frame. Keys go through the real keydown listener.
SAMPLER = """([policy, ms]) => new Promise(resolve => {
  const h = window.__chomiczki, out = [];
  const t0 = performance.now();
  let lastKey = -1e9, seenLane = h.carrot().lane, seenAt = h.clock();
  const key = code => window.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
  function step() {
    const now = performance.now();
    const c = h.carrot(), lane = h.lane();
    let want = c.lane;
    if (policy === 'avoid') want = c.lane === 0 ? 2 : 0;
    if (policy === 'lazy') {                      // a slow child: reacts 600 ms (game time) after a hop
      if (c.lane !== seenLane) { seenLane = c.lane; seenAt = h.clock(); }
      want = h.clock() - seenAt >= 600 ? c.lane : lane;
    }
    if (policy === 'hit') {                       // steer into the nearest block ahead
      let best = null;
      for (const it of h.items()) if (it.type === 'obs' && it.object.position.z < -1 && (!best || it.object.position.z > best.object.position.z)) best = it;
      want = best ? best.lane : lane;
    }
    if (want !== lane && now - lastKey > 180) { key(want < lane ? 'ArrowLeft' : 'ArrowRight'); lastKey = now; }
    out.push({
      ms: now - t0, lane: h.lane(), cl: c.lane, turbo: !!(h.turbo && h.turbo()),
      st: !!(h.stumbling && h.stumbling()), rt: h.raceTime(), gc: h.clock ? h.clock() : 0, bo: !!(h.boosting && h.boosting()), warn: !!c.warn,
      leaves: h.items().filter(i => i.type === 'leaf').length, fin: h.finished(),
    });
    if (now - t0 < ms && !h.finished()) requestAnimationFrame(step); else resolve(out);
  }
  requestAnimationFrame(step);
})"""


def runs(samples, pred):
    """Yield (start_ms, end_ms, [samples]) for maximal runs where pred holds."""
    cur = []
    for s in samples:
        if pred(s):
            cur.append(s)
        elif cur:
            yield cur
            cur = []
    if cur:
        yield cur


def judge(samples, label):
    bad_off = bad_on = 0
    for r in runs(samples, lambda s: s["lane"] == s["cl"] and not s["st"]):
        for s in r:
            if s["gc"] - r[0]["gc"] > ON_MAX_MS and not s["turbo"]:
                bad_off += 1
    for r in runs(samples, lambda s: s["lane"] != s["cl"]):
        for s in r:
            if s["gc"] - r[0]["gc"] > OFF_MAX_MS and s["turbo"]:
                bad_on += 1
    check(bad_off == 0, f"[{label}] same lane >{ON_MAX_MS}ms always means turbo ({bad_off} bad frames)")
    check(bad_on == 0, f"[{label}] other lane >{OFF_MAX_MS}ms never means turbo ({bad_on} bad frames)")


def rate_all(phases, pred, min_den=0.5):
    """rate() pooled over separately sampled phases (no pairs across a gap)."""
    num = den = 0.0
    for ph in phases:
        for x, y in zip(ph, ph[1:]):
            if pred(x) and pred(y):
                num += y["rt"] - x["rt"]
                den += (y["gc"] - x["gc"]) / 1000
    return num / den if den > min_den else None


def rate(samples, pred):
    """Race-seconds per game-clock second (race.nowMs, same clamped dt as race.t)
    over frames where pred holds for both ends. Wall time is useless here:
    headless swiftshader fps varies and tick() clamps dt."""
    num = den = 0.0
    for a, b in zip(samples, samples[1:]):
        if pred(a) and pred(b):
            num += b["rt"] - a["rt"]
            den += (b["gc"] - a["gc"]) / 1000
    return num / den if den > 0.5 else None


with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=swiftshader", "--enable-unsafe-swiftshader"])
    page = b.new_page()
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
    page.goto(BASE + "?len=60")
    page.wait_for_function("() => window.__chomiczki", timeout=15000)
    has = page.evaluate("() => typeof window.__chomiczki.turbo === 'function'")
    check(has, "test hook exposes turbo()")
    page.click("#start")
    page.wait_for_timeout(200)

    # out-of-domain input: hammer ArrowLeft past the leftmost lane
    for _ in range(6):
        page.keyboard.press("ArrowLeft")
        page.wait_for_timeout(170)
    check(page.evaluate("() => window.__chomiczki.lane()") == 0, "lane clamps at 0 under repeated ArrowLeft")

    follow = page.evaluate(SAMPLER, ["follow", 7000])
    avoid = page.evaluate(SAMPLER, ["avoid", 5000])
    follow2 = page.evaluate(SAMPLER, ["follow", 4000])
    check(not any(s["fin"] for s in follow + avoid + follow2), "race not finished during sampling (len=60)")

    # a stumble switches turbo off by design; at headless fps one costs ~40 frames
    clean = [s for s in follow if not s["st"]]
    ft = sum(s["turbo"] for s in clean) / max(1, len(clean))
    # leaving its lane takes a key press plus the 0.8 s grace, both in GAME time
    settled = [s for s in avoid if s["gc"] - avoid[0]["gc"] > 1200]
    at = sum(s["turbo"] for s in settled) / max(1, len(settled))
    check(ft >= 0.5, f"following the carrot: turbo most of the time ({ft:.0%})")
    check(at <= 0.15, f"avoiding the carrot: turbo almost never ({at:.0%})")
    judge(follow + avoid + follow2, "all")

    # star/seed boosts (1.55) are a separate mechanic: leave those frames out
    every = [follow, avoid, follow2]
    r_on = rate_all(every, lambda s: s["turbo"] and not s["st"] and not s["bo"])
    r_off = rate_all(every, lambda s: not s["turbo"] and not s["st"] and not s["bo"])
    ok_rate = r_on is not None and r_off is not None and r_on >= 1.2 * r_off
    check(ok_rate, f"turbo speeds the race up vs. no turbo (race-s/s on={r_on}, off={r_off})")

    check(any(s["warn"] for s in follow + avoid + follow2), "carrot looks back (warn) before a hop at least once")
    check(max(s["leaves"] for s in follow + avoid + follow2) > 0, "carrot drops leaves on its trail")
    # a slow child must not see turbo flicker on and off at every carrot hop
    lazy = page.evaluate(SAMPLER, ["lazy", 12000])
    flick = 0
    for x, y in zip(lazy, lazy[1:]):
        if y["turbo"] and not x["turbo"] and not x["st"] and not y["st"]:
            flick += 1
    check(flick <= 1, f"slow follower: turbo re-engages at most once ({flick})")
    check(page.evaluate("() => window.__chomiczki.announces()") <= 3,
          "TURBO! is not re-announced on every re-catch")

    # a block hit must switch turbo off and slow the hamster to 0.45
    hits = page.evaluate(SAMPLER, ["hit", 9000])
    stf = [x for x in hits if x["st"]]
    check(len(stf) > 0, f"hit phase produced a stumble ({len(stf)} frames)")
    check(not any(x["turbo"] for x in stf), "no turbo while stumbling")
    r_st = rate_all([hits], lambda x: x["st"], min_den=0.15)
    check(r_st is not None and 0.4 <= r_st <= 0.5, f"stumble slows the race to ~0.45 (got {r_st})")
    check(not errors, f"no console errors {errors[:3]}")
    page.close()

    # short races with fixed random seeds: a carrot trip must never push the
    # carrot past the wheel, nor make it jump when caught
    SEEDED = """(seed => { let a = seed >>> 0; Math.random = () => {
      a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })"""
    WATCH = """() => new Promise(res => { const h = window.__chomiczki, zs = [];
      (function f() { const c = h.carrot(); zs.push([c.z, c.tripping]);
        if (h.state() === 'race' && zs.length < 4000) requestAnimationFrame(f); else res(zs); })(); })"""
    # one tab for all seeds (fewer WebGL contexts); the seed rides in the URL
    worst_z, worst_back, trips = -99.0, 0.0, 0
    pg = b.new_page()
    pg.add_init_script(f"({SEEDED})(+(new URLSearchParams(location.search).get('seed') || 1))")
    for seed in range(1, 9):
        pg.goto(BASE + f"?len=5&seed={seed}")
        pg.wait_for_function("() => window.__chomiczki", timeout=15000)
        pg.click("#start")
        zs = pg.evaluate(WATCH)
        trips += any(tr for _, tr in zs)
        worst_z = max(worst_z, max(z for z, _ in zs))
        # backward = the carrot leaping away from the hamster (z decreasing)
        worst_back = max([worst_back] + [a2[0] - b2[0] for a2, b2 in zip(zs, zs[1:])])
    pg.close()
    check(trips > 0, f"seeded short races include a carrot trip ({trips}/8)")
    check(worst_z < -0.3, f"carrot always in front of the wheel on len=5 (max z={worst_z:.2f})")
    check(worst_back < 1.5, f"carrot never leaps back from the hamster (max per-frame -dz={worst_back:.2f})")
    b.close()

print("PASS" if not fails else f"FAIL ({len(fails)})")
sys.exit(1 if fails else 0)
