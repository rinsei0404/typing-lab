
"""Ghost races in the offline build and the public subpath build with a Supabase fixture."""
import functools
import json
import re
import os
import shutil
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from browser import APP, URL, complete_fast, export_backup, go, select_competition
from cloud_browser import A, B, HOST, MockCloud, action, sign_in
from replay_browser import StaticHandler, restore


def settings(page, details=True):
    go(page, "settings")
    page.locator("#countdown").select_option("0")
    page.locator("#ghost-details-setting").set_checked(details)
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
    settings(page, details=False)
    original_first, normal = make_source(page)
    page.locator("#result-ghost").click()
    page.locator("#ghost-start-local").click()
    expect(page.locator("#japanese")).to_have_text(original_first)
    expect(page.locator("#race-rival")).to_be_visible()
    assert page.locator("#race-detail").count() == 0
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
    assert raced["session"]["theoretical"] is None and raced["session"]["priorBest"] is None
    assert forfeit["session"]["ghost"]["outcome"] == "forfeit"
    assert [r["wordId"] for r in raced["results"]] == [r["wordId"] for r in normal_record["results"]]
    assert "events" not in raced["opponent"]["data"]
    assert len(forfeit["words"]) == 1
    fresh = browser.new_context(offline=True, accept_downloads=True)
    page2 = fresh.new_page()
    page2.goto(URL)
    go(page2, "settings")
    page2.on("dialog", lambda dialog: dialog.accept())
    restore(page2, backup, 3)
    go(page2, "ghost")
    page2.locator("#ghost-history-open").click()
    expect(page2.locator("#match-list tbody tr")).to_have_count(2)
    page2.locator("[data-match]").last.click()
    expect(page2.locator(".pagehead h1")).to_have_text("対戦結果")
    assert not errors, errors
    print(f"PASS offline replay/order, details off, zero-input forfeit, practice, PB isolation, backup/restore; key dispatch normal {normal['ms']:.1f} ms / race {race['ms']:.1f} ms ({race['events']} events)")
    context.close()
    fresh.close()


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

    mock.ghosts[new_code]["data"]["words"][0]["text"] = problem
    preview(new_code)
    guest.locator("#ghost-start-shared").click()
    expect(guest.locator("#japanese")).to_have_text(problem)
    assert guest.locator("[data-ghost-probe]").count() == 0
    receiver.set_offline(True)
    before = len(mock.calls)
    expect(guest.locator("#race-rival")).to_be_visible()
    expect(guest.locator("#race-detail")).to_contain_text("相手")
    completed = complete_fast(guest)
    assert all(call[2] != B for call in mock.calls[before:]), mock.calls[before:]
    expect(guest.locator("main")).to_contain_text(profile)
    expect(guest.locator("main")).to_contain_text(problem)
    assert guest.locator("[data-ghost-probe]").count() == 0
    receiver.set_offline(False)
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
    assert not data["plays"] and len(data["ghostPlays"]) == 1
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
    print(f"PASS share expiry/revocation/source deletion after preview, rematch recheck, offline race, escaped text, private data isolation; {completed['events']} events in {completed['ms']:.1f} ms")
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
