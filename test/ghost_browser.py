
"""Ghost races in the offline build and the public subpath build with a Supabase fixture."""
import functools
import json
import re
import os
import shutil
import sys
import tempfile
import threading
from datetime import datetime, timedelta, timezone
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from browser import APP, URL, complete_fast, export_backup, go, select_competition
from cloud_browser import A, B, HOST, MockCloud, action, sign_in
from replay_browser import StaticHandler, restore


def settings(page, details=True):
    go(page, "settings")
    page.locator("#countdown").select_option("0")
    for option in ("cursor","underline","miss","rounds"):
        page.locator(f"#ghost-{option}-setting").set_checked(details)
    page.locator("#settings-save").click()
    expect(page.locator("#notice")).to_contain_text("設定を保存しました")
    go(page, "home")


def make_source(page, discipline="long"):
    select_competition(page, discipline)
    page.locator("#begin").click()
    expect(page.locator("#japanese")).to_be_visible()
    first = page.locator("#japanese").inner_text()
    return first, complete_fast(page)


def offline(browser, folder):
    context = browser.new_context(accept_downloads=True, offline=True)
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(URL)
    expect(page.locator(".foot-version")).to_have_text("/ v0.6.2.2")
    settings(page, details=False)
    original_first, normal = make_source(page)
    page.locator("#result-ghost").click()
    expect(page.locator("#ghost-race-mode")).to_have_value("word")
    page.locator("#ghost-start-local").click()
    expect(page.locator("#japanese")).to_have_text(original_first)
    expect(page.locator("#race-rival")).to_be_visible()
    assert page.locator("#race-detail, #race-roman, #race-round-counts").count() == 0
    race = complete_fast(page)
    page.locator("#again").click()
    expect(page.locator("#japanese")).to_have_text(original_first)
    page.keyboard.press("Escape")
    expect(page.locator(".pagehead")).to_contain_text("棄権 · 保存済み")
    page.locator("#see-history").click()
    expect(page.locator("#match-list tbody tr")).to_have_count(2)
    expect(page.locator("#match-list tbody tr").first).to_contain_text("棄権")
    page.locator("[data-match]").last.click()
    expect(page.locator(".pagehead h1")).to_have_text("対戦結果")
    page.locator("[data-race-practice]").first.click()
    expect(page.locator("#japanese")).to_have_text(original_first)
    page.keyboard.press("Escape")
    expect(page.locator("#begin")).to_be_enabled()
    go(page, "history")
    page.locator("#history-question-mode").select_option("long")
    expect(page.locator("#history-table tbody tr")).to_have_count(1)
    page.locator("#best-ghost").click()
    expect(page.locator("#ghost-start-local")).to_be_visible()
    go(page, "settings")
    backup = folder / "ghost-backup.json"
    data = export_backup(page, backup)
    assert len(data["plays"]) == 1 and len(data["ghostPlays"]) == 2
    normal_record = data["plays"][0]
    raced, forfeit = data["ghostPlays"]
    assert raced["session"]["mode"] == forfeit["session"]["mode"] == "ghost"
    assert raced["session"]["ghost"]["raceMode"] == forfeit["session"]["ghost"]["raceMode"] == "word"
    assert raced["session"]["gameVersion"] == "0.6.2.2"
    assert raced["session"]["theoretical"] is None and raced["session"]["priorBest"] is None
    assert forfeit["session"]["ghost"]["outcome"] == "forfeit"
    assert [r["wordId"] for r in raced["results"]] == [r["wordId"] for r in normal_record["results"]]
    assert "events" not in raced["opponent"]["data"]
    assert len(forfeit["words"]) == 1
    forfeit["session"]["ghost"].pop("raceMode")
    forfeit["session"]["gameVersion"] = "0.6.2"
    backup.write_text(json.dumps(data),encoding="utf8")
    fresh = browser.new_context(offline=True, accept_downloads=True)
    page2 = fresh.new_page()
    page2.goto(URL)
    go(page2, "settings")
    page2.on("dialog", lambda dialog: dialog.accept())
    restore(page2, backup, 3)
    go(page2, "ghost")
    page2.locator("#ghost-history-open").click()
    expect(page2.locator("#match-list tbody tr")).to_have_count(2)
    expect(page2.locator("#match-list tbody tr").first).to_contain_text("累積レース")
    expect(page2.locator("#match-list tbody tr").last).to_contain_text("ワード単位レース")
    page2.locator("[data-match]").last.click()
    expect(page2.locator(".pagehead h1")).to_have_text("対戦結果")

    go(page2,"settings")
    page2.locator("#countdown").select_option("0")
    page2.locator("#ghost-mode-setting").select_option("cumulative")
    for option in ("cursor","miss","rounds","bars"):
        page2.locator(f"#ghost-{option}-setting").uncheck()
    page2.locator("#ghost-underline-setting").check()
    page2.locator("#settings-save").click()
    expect(page2.locator("#notice")).to_contain_text("設定を保存しました")
    page2.reload()
    go(page2,"ghost")
    expect(page2.locator("#ghost-race-mode")).to_have_value("cumulative")
    page2.locator("[data-own-ghost]").first.click()
    expect(page2.locator("#ghost-race-mode")).to_have_value("cumulative")
    page2.locator("#ghost-race-mode").select_option("word")
    page2.locator("#ghost-start-local").click()
    expect(page2.locator(".race-underline")).to_be_visible()
    assert page2.locator(".race-caret, #race-rival, #race-round-counts").count() == 0
    expect(page2.locator("#progress")).to_be_hidden()
    page2.keyboard.press("Escape")
    expect(page2.locator(".pagehead")).to_contain_text("棄権 · 保存済み")
    assert not errors, errors
    print(f"PASS offline replay/order, details off, zero-input forfeit, practice, PB isolation, backup/restore; key dispatch normal {normal['ms']:.1f} ms / race {race['ms']:.1f} ms ({race['events']} events)")
    context.close()
    fresh.close()



def timed_ghost(packet, first_text):
    """A v1 snapshot with a long first round, a first-key miss and a visible stall."""
    first, second = packet["data"]["words"]
    long_reading = "しちつ" * 40
    first_stamps = [1000, 1100] + [1800 + 55*i for i in range(2*len(long_reading)-2)]
    next_display = first_stamps[-1] + 140
    for word, reading, display, stamps, misses in [
        (first, long_reading, 0, first_stamps, [600]),
        (second, "しちつ", next_display, [next_display+t for t in (350,500,660,800,920,1010)], []),
    ]:
        word.update(reading=reading, min=2*len(reading), units=len(reading), k=len(stamps), m=len(misses),
                    displayAt=display, firstAttemptAt=misses[0] if misses else stamps[0], lastCorrectAt=stamps[-1],
                    progress=[[stamp,(i+1)//2] for i,stamp in enumerate(stamps)], misses=misses)
    first["text"] = first_text
    n = first["min"] + second["min"]
    packet["data"].update(m=1, elapsed=second["lastCorrectAt"], nAccuracy=n/(n+1))
    packet["summary"]["nAccuracy"] = packet["data"]["nAccuracy"]
    # Simulate PostgreSQL's rounding of derived float8 fields in the RPC response.
    first["firstAttemptAt"] += 4.36557456851006e-11
    first["lastCorrectAt"] -= 4.36557456851006e-11
    packet["data"]["elapsed"] += 4.36557456851006e-11


def tap_current(page, limit):
    return page.evaluate("""limit => {
      const status = document.querySelector('#play-status').textContent;
      let count = 0;
      while (count < limit && document.querySelector('#play-status')?.textContent === status) {
        const key = document.querySelector('#current').textContent;
        if (!key) break;
        const code = /^[a-z]$/.test(key) ? 'Key' + key.toUpperCase() : 'Key:' + key;
        for (const type of ['keydown','keyup'])
          window.dispatchEvent(new KeyboardEvent(type,{key,code,bubbles:true,cancelable:true}));
        count++;
      }
      return count;
    }""",limit)


def race_position(page):
    return page.locator("#race-roman").evaluate("e => parseFloat(getComputedStyle(e).getPropertyValue('--race-x'))")


def check_word_rounds(page):
    cursor = page.locator("#race-roman")
    marker = page.locator("#race-rival")
    viewport = page.locator("#roman-viewport")
    page.clock.run_for(40)
    expect(cursor).to_be_visible()
    expect(marker).to_have_js_property("value",0)
    assert race_position(page) == 0
    page.clock.run_for(640)
    expect(cursor).to_have_class("race-roman opponent-miss")
    assert race_position(page) == 0
    page.clock.run_for(470)
    expect(cursor).to_have_class("race-roman")
    first_pos = race_position(page)
    assert first_pos > 0
    page.keyboard.press("s")
    page.keyboard.press("h")
    page.keyboard.press("i")
    page.clock.run_for(70)
    expect(page.locator("#typed")).to_have_text("shi")
    alt_pos = race_position(page)
    assert alt_pos > first_pos, (first_pos,alt_pos)
    page.clock.run_for(120)
    assert race_position(page) == alt_pos

    assert tap_current(page,120) == 120
    page.clock.run_for(60)
    scroll = viewport.evaluate("e=>e.scrollLeft")
    assert scroll > 0
    page.locator("#roman").evaluate("""roman => {
      window.ghostTextChanges = 0;
      window.ghostObserver = new MutationObserver(records => { window.ghostTextChanges += records.length });
      window.ghostObserver.observe(roman,{childList:true,subtree:true});
    }""")
    page.clock.run_for(600)
    assert race_position(page) > alt_pos
    assert viewport.evaluate("e=>e.scrollLeft") == scroll
    assert page.evaluate("window.ghostTextChanges") == 0
    page.evaluate("window.ghostObserver.disconnect()")

    assert tap_current(page,500) > 0
    expect(page.locator("#play-status")).to_have_text("ラウンド 2 / 2")
    page.clock.run_for(45)
    expect(marker).to_have_js_property("value",0.5)
    assert race_position(page) == 0
    assert viewport.evaluate("e=>e.scrollLeft") == 0
    expect(page.locator("#race-round-counts")).to_contain_text("自分 1勝")
    expect(page.locator("#race-last")).to_contain_text("WIN")
    expect(page.locator("#race-streak")).to_have_text("連勝 1")
    page.clock.run_for(1150)
    expect(marker).to_have_js_property("value",1)
    finished = race_position(page)
    assert abs(finished-page.locator("#roman").evaluate("e=>e.getBoundingClientRect().width")) < 2
    page.clock.run_for(240)
    assert race_position(page) == finished
    assert viewport.evaluate("e=>e.scrollLeft") == 0
    expect(page.locator("#play-status")).to_have_text("ラウンド 2 / 2")


def online(browser, url, folder, static_requests):
    mock = MockCloud()
    mock.confirmed[A] = True
    mock.passwords[A] = "typing-lab-local-fixture"
    mock.consent[A] = True
    profile = '<b data-ghost-probe> A & " \''
    problem = '<i data-ghost-probe> 問題 & " \''
    mock.profiles[A] = profile
    errors = []
    console = []

    def player(uid):
        context = browser.new_context(accept_downloads=True, permissions=["clipboard-read", "clipboard-write"])
        context.route(HOST + "/**", mock.handle)
        context.on("dialog", lambda dialog: dialog.accept())
        page = context.new_page()
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("console", lambda entry: console.append(entry.text))
        page.goto(url)
        go(page, "account")
        sign_in(page, mock.users[uid]["email"], mock.passwords[uid])
        expect(page.locator("#cloud-identity")).to_contain_text("メール確認済み")
        settings(page)
        return context, page

    sender, author = player(A)
    first, _ = make_source(author)
    assert not mock.records
    author.locator("#result-ghost").click()
    expect(author.locator("#ghost-ttl")).to_have_value("7d")
    mock.fail = "ghost_issue_limited"
    author.locator("#ghost-issue").click()
    expect(author.locator("#ghost-status")).to_contain_text("利用回数の上限")
    author.locator("#ghost-issue").click()
    expect(author.locator("#ghost-status")).to_contain_text("対戦コードを発行しました")
    expect(author.locator("#ghost-shares [data-revoke]")).to_have_count(1)
    author.locator("#ghost-issued [data-copy-url]").click()
    expect(author.locator("#ghost-status")).to_have_text("コピーしました。")
    link = author.evaluate("navigator.clipboard.readText()")
    assert re.fullmatch(re.escape(url) + r"#ghost=[A-HJ-NP-Z2-9]{4}(?:-[A-HJ-NP-Z2-9]{4}){2}",link), link
    code = link.split("=",1)[1].replace("-","")
    go(author, "account")
    expect(action(author, "ghost")).to_have_count(1)
    action(author, "ghost").click()
    expect(author.locator("#ghost-start-local")).to_be_visible()

    receiver = browser.new_context(accept_downloads=True)
    receiver.route(HOST + "/**", mock.handle)
    guest = receiver.new_page()
    guest.on("pageerror", lambda error: errors.append(str(error)))
    guest.on("console", lambda entry: console.append(entry.text))
    guest.goto(link)
    expect(guest.locator("#ghost-login")).to_be_visible()
    guest.locator("#ghost-login").click()
    sign_in(guest, mock.users[B]["email"], mock.passwords[B])
    expect(guest.locator("#ghost-preview h3")).to_have_text(profile)
    assert guest.locator("[data-ghost-probe]").count() == 0
    settings(guest)
    guest.goto(link)
    expect(guest.locator("#ghost-code")).to_have_value(link.split("=",1)[1])
    assert "#" not in guest.url
    expect(guest.locator("#ghost-preview h3")).to_have_text(profile)
    assert guest.locator("#japanese").count() == 0
    guest.locator("#ghost-code").fill("k7mx-02rt-w4pn")
    guest.locator("#ghost-code-form button").click()
    expect(guest.locator("#ghost-status")).to_contain_text("12文字")
    def preview(value):
        guest.locator("#ghost-code").fill(value)
        guest.locator("#ghost-code-form button").click()
        expect(guest.locator("#ghost-preview h3")).to_have_text(profile)
        assert first not in guest.locator("main").inner_text()
        assert problem not in guest.locator("main").inner_text()

    def start_denied():
        guest.locator("#ghost-start-shared").click()
        expect(guest.locator("#ghost-status")).to_contain_text("利用できない対戦コード")
        assert guest.locator("#japanese").count() == 0

    preview(" " + link.split("=",1)[1].lower() + " ")
    expiry = mock.ghosts[code]["summary"]["expiresAt"]
    mock.ghosts[code]["summary"]["expiresAt"] = "2000-01-01T00:00:00Z"
    start_denied()
    mock.ghosts[code]["summary"]["expiresAt"] = expiry
    preview(code)
    author.locator("#ghost-shares [data-revoke]").click()
    expect(author.locator("#ghost-status")).to_contain_text("共有を解除しました")
    start_denied()
    author.locator("#ghost-issue").click()
    expect(author.locator("#ghost-status")).to_contain_text("対戦コードを発行しました")
    new_code = author.locator("#ghost-issued strong").inner_text().replace("-","")
    row = mock.records[mock.ghosts[new_code]["key"]]["row"]
    preview(new_code)
    row["state"] = "deleting"
    start_denied()
    row["state"] = "ready"

    timed_ghost(mock.ghosts[new_code],problem)
    preview(new_code)
    expect(guest.locator("#ghost-race-mode")).to_have_value("word")
    guest.clock.install()
    now = datetime.fromtimestamp(guest.evaluate("Date.now()")/1000,timezone.utc)
    guest.clock.pause_at(now+timedelta(seconds=2))
    guest.locator("#ghost-start-shared").dispatch_event("click")
    expect(guest.locator("#japanese")).to_have_text(problem)
    assert guest.locator("[data-ghost-probe]").count() == 0
    receiver.set_offline(True)
    before = len(mock.calls)
    check_word_rounds(guest)
    guest.clock.resume()
    complete_fast(guest)
    expect(guest.locator(".race-outcomes li")).to_have_count(2)
    expect(guest.locator("#race-gap-chart")).to_be_visible()
    expect(guest.locator("main")).to_contain_text("ワード単位レース")
    assert all(call[2] != B for call in mock.calls[before:]), mock.calls[before:]
    expect(guest.locator("main")).to_contain_text(profile)
    expect(guest.locator("main")).to_contain_text(problem)
    assert guest.locator("[data-ghost-probe]").count() == 0
    receiver.set_offline(False)
    go(guest,"ghost")
    guest.locator("#ghost-race-mode").select_option("cumulative")
    preview(new_code)
    guest.locator("#ghost-start-shared").click()
    expect(guest.locator("#race-roman")).to_be_visible()
    assert tap_current(guest,500) > 0
    expect(guest.locator("#play-status")).to_have_text("ラウンド 2 / 2")
    expect(guest.locator("#race-detail")).to_contain_text("相手 1 問目")
    expect(guest.locator("#race-roman")).to_be_hidden()
    complete_fast(guest)
    expect(guest.locator("main")).to_contain_text("累積レース")
    expect(author.locator("#ghost-shares [data-revoke]")).to_have_count(1)
    author.locator("#ghost-shares [data-revoke]").click()
    expect(author.locator("#ghost-status")).to_contain_text("共有を解除しました")
    before = len(mock.calls)
    guest.locator("#again").click()
    expect(guest.locator("#notice")).to_contain_text("利用できない対戦コード")
    assert ("POST","/rest/v1/rpc/typing_lab_ghost_fetch",B) in mock.calls[before:]
    assert guest.locator("#japanese").count() == 0
    go(guest, "settings")
    data = export_backup(guest, folder / "received.json")
    assert not data["plays"] and len(data["ghostPlays"]) == 2
    assert [r["session"]["ghost"]["raceMode"] for r in data["ghostPlays"]] == ["word","cumulative"]
    assert data["ghostPlays"][0]["opponent"]["origin"] == "shared"
    assert all(uid == A for uid, _ in mock.records)
    shared = data["ghostPlays"][0]["opponent"]
    assert set(shared) == {"id","name","origin","data"}
    assert set(shared["data"]["words"][0]) == {"text","reading","version","min","units","k","m",
                                               "displayAt","firstAttemptAt","lastCorrectAt","progress","misses"}
    observable = [link, guest.url, json.dumps(data), *console, *static_requests]
    private = [mock.users[A]["email"],mock.users[B]["email"],mock.passwords[A],mock.passwords[B],
               *mock.tokens.keys(),"browser-fixture-" + A,"browser-fixture-" + B]
    assert all(secret not in item for item in observable for secret in private)
    assert all(new_code not in item and code not in item for item in [json.dumps(data),*static_requests])
    assert all("#ghost=" not in item for item in static_requests)
    go(guest, "ghost")
    guest.locator("#ghost-code-form button").click()
    expect(guest.locator("#ghost-status")).to_contain_text("利用できない対戦コード")
    assert not errors, errors
    print("PASS word resets, timed misses and stalls, alternate spelling, no ghost-induced scrolling or text rebuild, "
          "held word finish, cumulative race, share expiry/deletion/revocation and offline completion")
    sender.close()
    receiver.close()


if __name__ == "__main__":
    with sync_playwright() as pw, tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"), headless=True, args=["--no-sandbox"])
        try:
            if "--public" not in sys.argv:
                offline(browser, folder)
            else:
                assert "typing-lab-test.supabase.co" in APP.read_text(encoding="utf8")
                (folder / "typing-lab").mkdir()
                shutil.copyfile(APP, folder / "typing-lab" / "index.html")
                static_requests = []

                class GhostHandler(StaticHandler):
                    def do_GET(self):
                        static_requests.extend((self.path,self.headers.get("Referer","")))
                        super().do_GET()

                handler = functools.partial(GhostHandler, directory=tmp)
                with ThreadingHTTPServer(("127.0.0.1",0), handler) as server:
                    thread = threading.Thread(target=server.serve_forever, daemon=True)
                    thread.start()
                    try:
                        online(browser, f"http://127.0.0.1:{server.server_port}/typing-lab/", folder, static_requests)
                    finally:
                        server.shutdown()
                        thread.join()
        finally:
            browser.close()
