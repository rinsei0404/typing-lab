"""Result UI, separate practice and normal records, and static-host smoke test."""
import functools
import json
import os
import shutil
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from browser import APP, ROOT, complete_fast, export_backup, go, select_competition, select_question_modes, start


class StaticHandler(SimpleHTTPRequestHandler):
    requests = []

    def log_message(self, *_):
        pass

    def do_GET(self):
        self.requests.append(self.path)
        super().do_GET()

    def do_POST(self):
        self.requests.append("POST " + self.path)
        self.send_error(405)


def restore(page, backup, count):
    go(page, "settings")
    page.locator("#restore-file").set_input_files(backup)
    expect(page.locator("#notice")).to_contain_text(f"復元 {count} 件", timeout=20_000)
    expect(page.locator("#backup")).to_be_enabled()


def play_until_first_word(page):
    start(page)
    assert page.locator("#live-score").inner_text() == "—"
    page.keyboard.press("~")
    expect(page.locator("#live-misses")).to_have_text("MISS 1")
    first_word = page.locator("#japanese").inner_text()
    for _ in range(100):
        page.keyboard.press(page.locator("#current").text_content())
        if page.locator("#japanese").inner_text() != first_word:
            break
    else:
        raise AssertionError("The first word did not advance")
    expect(page.locator("#live-words")).to_have_text("1")
    expect(page.locator("#live-score")).not_to_have_text("—")
    expect(page.locator("#progress-label")).to_have_text("1 / 15")
    expect(page.locator("#live-accuracy")).not_to_have_text("100.00%")
    page.keyboard.press("~")
    expect(page.locator("#live-misses")).to_have_text("MISS 2")
    expect(page.locator("#live-words")).to_have_text("1")
    return complete_fast(page)


def complete_paced(page):
    page.evaluate("""async () => {
      for (let i = 0; document.querySelector('#end-play')?.disabled === false && i < 650; i++) {
        const key = document.querySelector('#current').textContent;
        for (const type of ['keydown', 'keyup']) {
          window.dispatchEvent(new KeyboardEvent(type, {key, code: 'Fixture:' + key, cancelable: true}));
        }
        await new Promise(resolve => setTimeout(resolve, 2));
      }
    }""")
    expect(page.locator(".pagehead")).to_contain_text("完走 · 保存済み")


def check_result(page, has_past):
    expect(page.locator("#replay-chart")).to_be_visible()
    page.locator("#replay-series").select_option("word")
    page.locator("#replay-axis").select_option("time")
    page.locator("#replay-chart").hover()
    expect(page.locator("#replay-point")).to_contain_text("単体 Score")
    expect(page.locator("#replay-point")).to_contain_text("累積 Score")
    page.locator("#replay-axis").select_option("progress")
    page.locator("#replay-series").select_option("nwpm")
    page.locator("#replay-chart").focus()
    page.keyboard.press("ArrowRight")
    expect(page.locator("#replay-point")).to_contain_text("第1問")
    page.locator("#replay-sort").select_option("score")
    values = page.locator("#replay-words table tbody tr td:nth-child(4)").all_text_contents()
    nums = [float(v) for v in values if v != "—"]
    assert nums and nums == sorted(nums, reverse=True), nums
    page.locator("#replay-sort").select_option("order")

    expect(page.locator(".heat-char.first").first).to_be_visible()
    if has_past:
        page.locator("#heat-basis").select_option("past")
        expect(page.locator("#heat-reference")).to_contain_text("プレーの中央値 ", timeout=20_000)
        page.locator("#heat-basis").select_option("bigram")
        expect(page.locator("#heat-reference")).to_contain_text("3 件未満は未計測", timeout=20_000)
        comparable = page.locator(".heat-char:not(.first):not(.band-unknown):not(.unknown)").first
        comparable.hover()
        expect(page.locator("#key-inspector")).to_contain_text("中央値")
    page.locator("#heat-basis").select_option("session")
    expect(page.locator("#heat-reference")).to_contain_text("今回の中央値")
    page.locator(".heat-char.bad").first.hover()
    expect(page.locator("#key-inspector")).to_contain_text("有効キー")
    expect(page.locator("#key-inspector")).to_contain_text("ロールオーバー")
    expect(page.locator("#key-inspector")).to_contain_text("過去の同一ワード・位置")
    expect(page.locator(".replay-metrics").first).to_contain_text("P95")
    expect(page.locator(".replay-metrics").first).to_contain_text("初打鍵時間の割合")
    if page.locator("[data-stall-order]").count():
        page.locator("[data-stall-order]").first.click()
        expect(page.locator("#key-inspector")).to_be_visible()


def apply_settings(page):
    go(page, "settings")
    page.locator("#live-setting").uncheck()
    page.locator("summary").filter(has_text="打鍵間隔の色と閾値").click()
    page.locator("#threshold-slower").fill("1.1")
    page.locator("#settings-save").click()
    expect(page.locator("#notice")).to_contain_text("閾値は")
    page.locator("#threshold-slower").fill("2.9")
    page.locator("#color-stall").fill("#8466dd")
    page.locator("#settings-save").click()
    expect(page.locator("#notice")).to_contain_text("設定を保存しました")
    page.reload()
    expect(page.locator("#begin")).to_be_enabled()
    go(page, "settings")
    expect(page.locator("#live-setting")).not_to_be_checked()
    expect(page.locator("#threshold-slower")).to_have_value("2.9")
    expect(page.locator("#color-stall")).to_have_value("#8466dd")
    go(page, "home")
    start(page)
    expect(page.locator(".live-summary")).to_be_hidden()
    expect(page.locator("#progress-label")).to_be_visible()
    page.keyboard.press(page.locator("#current").inner_text())
    page.keyboard.press("Escape")
    expect(page.locator(".pagehead")).to_contain_text("途中終了 · 保存済み")


def check_practice(page, folder):
    def fastest():
        return page.evaluate("""() => new Promise((resolve, reject) => {
          const open = indexedDB.open('typing-lab-v04', 6);
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const rows = db.transaction('fastest').objectStore('fastest').getAll();
            rows.onsuccess = () => { db.close(); resolve(rows.result); };
            rows.onerror = () => reject(rows.error);
          };
        })""")

    go(page, "settings")
    expect(page.locator("#correct-sound")).not_to_be_checked()
    expect(page.locator("#miss-sound")).to_be_checked()
    expect(page.locator("#countdown")).to_have_value("3")
    page.locator("#countdown").select_option("0")
    page.locator("#correct-volume").fill("61")
    page.locator("#miss-volume").fill("20")
    page.locator("#correct-preview").click()
    page.locator("#miss-preview").click()
    page.locator("#correct-sound").check()
    page.locator("#miss-sound").uncheck()
    page.locator("#settings-save").click()
    expect(page.locator("#notice")).to_contain_text("設定を保存しました")
    page.reload()
    expect(page.locator("#begin")).to_be_enabled()
    go(page, "settings")
    expect(page.locator("#countdown")).to_have_value("0")
    expect(page.locator("#correct-sound")).to_be_checked()
    expect(page.locator("#miss-sound")).not_to_be_checked()
    expect(page.locator("#correct-volume")).to_have_value("61")
    expect(page.locator("#miss-volume")).to_have_value("20")
    go(page, "home")
    page.keyboard.down("Space")
    expect(page.locator("#japanese")).to_be_visible(timeout=1000)
    expect(page.locator("#counter")).to_be_hidden()
    page.keyboard.down("Space")
    page.keyboard.up("Space")
    complete_fast(page)
    go(page, "settings")
    baseline = export_backup(page, folder / "normal-before-practice.json")
    fastest_before = fastest()
    assert fastest_before
    normal = baseline["plays"][-1]
    assert normal["session"]["scoreVersion"] == "2"
    assert normal["session"]["anwpm"] is not None
    assert all(event["code"] != "Space" for event in normal["events"])
    assert normal["session"]["m"] == 0

    page.locator("#deck-mode").select_option("simple")
    page.locator("#deck-file").set_input_files({
        "name": "practice-deck.json", "mimeType": "application/json",
        "buffer": br'{"version":"practice","words":[{"text":"shi","reading":"\u3057"}]}',
    })
    expect(page.locator("#notice")).to_contain_text("問題集を更新しました")
    go(page, "practice")
    select_question_modes(page, "simple")
    page.locator("#practice-targets").fill("shi")
    page.locator("#practice-count").fill("1")
    page.locator("#practice-density").fill("100")
    expect(page.locator("#practice-availability")).to_contain_text("100.00%")
    page.locator("#practice-start").click()
    expect(page.locator("#prompt")).to_be_visible(timeout=1000)
    expect(page.locator("#roman")).to_have_text("shi")
    expect(page.locator("#live-score")).to_have_count(0)
    page.keyboard.press("s")
    page.keyboard.press("i")
    expect(page.locator(".pagehead")).to_contain_text("完走 · 保存済み")
    expect(page.locator("#practice-details tbody tr").first).to_contain_text("shi")
    counts = page.locator("#practice-details tbody tr").first.locator("td").all_text_contents()
    assert counts[:4] == ["shi", "1", "1", "0"], counts
    expect(page.locator("#practice-details")).to_contain_text("通常プレーへの転移")
    expect(page.locator("#practice-details")).to_contain_text("練習の前半と後半")
    expect(page.locator("#practice-details")).to_contain_text("標本不足")
    page.locator("#see-history").click()
    expect(page.locator("#analysis-mode")).to_have_value("practice")
    expect(page.locator("#history-count")).to_have_text("1–1 / 1")
    expect(page.locator("#series option[value=score]")).to_have_count(0)
    page.locator("#analysis-mode").select_option("competition")
    normals = sum(p["session"]["status"] == "complete" for p in baseline["plays"])
    expect(page.locator("#history-count")).to_have_text(f"1–{normals} / {normals}")

    go(page, "settings")
    exported = export_backup(page, folder / "practice-backup.json")
    assert [p for p in exported["plays"] if p["session"]["mode"] == "competition"] == baseline["plays"]
    practiced = next(p for p in exported["plays"] if p["session"]["mode"] == "practice")
    assert all(practiced["session"][key] is None for key in ("score", "anwpm", "priorBest", "theoretical"))
    assert practiced["results"][0]["offeredPath"] == "shi" and practiced["results"][0]["path"] == "si"
    assert practiced["session"]["questions"] == {"modes": ["simple"], "length": None}
    assert len(practiced["events"]) == 4
    assert fastest() == fastest_before
    page.locator("#sample").click()
    expect(page.locator("#notice")).to_contain_text("問題集を更新しました")
    go(page, "keys")
    page.locator('[data-practice="a"]:visible').click()
    expect(page.locator("#prompt")).to_be_visible(timeout=1000)
    expect(page.locator("#live-score")).to_have_count(0)
    page.keyboard.press(page.locator("#current").inner_text())
    page.keyboard.press("Escape")
    expect(page.locator(".pagehead")).to_contain_text("途中終了 · 保存済み")
    go(page, "home")
    page.locator("#begin").click()
    expect(page.locator("#prompt")).to_be_visible(timeout=1000)
    complete_fast(page)
    go(page, "history")
    page.locator("#analysis-mode").select_option("practice")
    page.locator("[data-play]").first.click()
    expect(page.locator("#practice-details")).to_contain_text("練習後 1 回")
    print("PASS countdown zero, startup Space excluded, audio settings, practice routes, mode separation, transfer refresh")


def check_question_modes(browser, local, folder):
    context = browser.new_context(offline=True, accept_downloads=True)
    page = context.new_page()
    page.goto(local.as_uri())
    expect(page.locator("#begin")).to_be_enabled()
    expect(page.locator("#competition-count")).to_contain_text("100 問")
    go(page, "settings")
    page.locator("#countdown").select_option("0")
    page.locator("#settings-save").click()
    expect(page.locator("#notice")).to_contain_text("設定を保存しました")

    def play():
        page.locator("#begin").click()
        expect(page.locator("#prompt")).to_be_visible()
        complete_fast(page)

    modes = {"words": 30, "simple": 15, "short": 10, "long": 2}
    for mode, count in modes.items():
        go(page, "home")
        select_competition(page, mode)
        expect(page.locator("#competition-count")).to_contain_text(f"終了条件 {count} 問")
        expect(page.locator("#question-controls")).to_have_count(0)
        if mode != "long":
            play()
            continue
        page.set_viewport_size({"width": 440, "height": 820})
        page.locator("#pace-enabled").check()
        page.locator("#pace-target").fill("450")
        page.locator("#begin").click()
        expect(page.locator("#play-status")).to_have_text("第 1 問 / 2 問")
        expect(page.locator("#roman")).to_have_css("white-space", "pre")
        assert page.locator("#end-play").evaluate("el => el.getBoundingClientRect().bottom <= innerHeight")
        viewport = page.locator("#roman-viewport")
        window = viewport.evaluate("(el) => ({ scroll: el.scrollLeft, wide: el.scrollWidth > el.clientWidth })")
        assert window["wide"] and window["scroll"] == 0, window
        page.keyboard.press("~")
        page.evaluate("""() => {
          window.fixtureKey = () => {
            const key = document.querySelector('#current').textContent;
            for (const type of ['keydown', 'keyup'])
              window.dispatchEvent(new KeyboardEvent(type, {key, code: 'Fixture:' + key, cancelable: true}));
          };
          for (let i = 0; i < 80; i++) window.fixtureKey();
        }""")
        page.wait_for_function("document.querySelector('#roman-viewport').scrollLeft > 0")
        before = viewport.evaluate("(el) => el.scrollLeft")
        page.keyboard.press("~")
        assert viewport.evaluate("(el) => el.scrollLeft") == before
        page.set_viewport_size({"width": 570, "height": 820})
        expect(page.locator("#pace-live")).to_contain_text("正確率込み")
        page.evaluate("""() => {
          const word = document.querySelector('#japanese').textContent;
          for (let i = 0; i < 650 && document.querySelector('#japanese').textContent === word; i++) window.fixtureKey();
        }""")
        expect(page.locator("#play-status")).to_have_text("第 2 問 / 2 問")
        page.wait_for_function("document.querySelector('#roman-viewport').scrollLeft === 0")
        complete_fast(page)
        expect(page.locator("#pace-chart")).to_be_visible()
        expect(page.locator("#pace-result tbody tr")).to_have_count(2)
        page.locator("#result-replay").click()
        expect(page.locator("#pb-japanese")).to_be_visible()
        expect(page.locator("#pb-roman")).to_have_css("white-space", "pre")
        assert page.locator("#pb-roman-scroll").evaluate("el => el.scrollWidth > el.clientWidth")
        page.locator("#pb-word-next").click()
        expect(page.locator("#pb-word-status")).to_have_text("第 2 問 / 2 問")
        page.locator("#pb-back").click()
        page.set_viewport_size({"width": 1280, "height": 900})
    go(page, "home")
    select_question_modes(page, "words", "simple")
    expect(page.locator("#question-count")).to_contain_text("200 問")
    page.locator("#custom-goal").fill("500")
    page.locator("#pace-enabled").uncheck()
    play()
    go(page, "home")
    page.locator("#question-length").check()
    select_question_modes(page, "long")
    expect(page.locator("#question-count")).to_contain_text("該当 0 問")
    expect(page.locator("#question-warning")).to_be_visible()
    expect(page.locator("#begin")).to_be_disabled()
    page.keyboard.press("Space")
    expect(page.locator("#begin")).to_be_disabled()
    go(page, "practice")
    page.locator("#practice-targets").fill("a")
    expect(page.locator("#question-count")).to_contain_text("該当 0 問")
    expect(page.locator("#practice-shortage")).to_be_visible()
    expect(page.locator("#practice-start")).to_be_disabled()
    select_question_modes(page, "simple")
    count = sum(10 <= len(w["text"]) <= 20 for w in
                json.loads((ROOT / "data" / "simple.json").read_text(encoding="utf-8"))["words"])
    expect(page.locator("#question-count")).to_contain_text(f"該当 {count} 問")
    go(page, "home")
    expect(page.locator("#question-count")).to_contain_text(f"該当 {count} 問")
    play()

    expect(page.locator(".panel").filter(has_text="理論スコア")).to_have_count(0)
    go(page, "history")
    page.locator("#analysis-mode").select_option("competition")
    for mode in modes:
        page.locator("#history-question-mode").select_option(mode)
        expect(page.locator("#history-count")).to_have_text("1–1 / 1")
        expect(page.locator("#filtered-best b").last).not_to_have_text("—")
    page.locator("#analysis-mode").select_option("custom")
    expect(page.locator("#history-count")).to_have_text("1–2 / 2")
    page.locator("#history-question-mode").select_option("mixed")
    expect(page.locator("#history-count")).to_have_text("1–1 / 1")
    page.locator("#history-question-mode").select_option("simple")
    expect(page.locator("#history-count")).to_have_text("1–1 / 1")
    page.locator("#history-length").select_option("exact")
    expect(page.locator("#history-count")).to_have_text("1–1 / 1")
    expect(page.locator("#history-table")).to_contain_text("単文 / 10〜20文字")
    expect(page.locator("#filtered-best")).to_have_count(0)
    go(page, "stability")
    page.locator("#analysis-mode").select_option("measured")
    expect(page.locator("#interval-trend")).to_be_visible()
    page.locator('#analysis-discipline').select_option("long")
    expect(page.locator("#interval-trend")).to_be_visible()
    go(page, "grams")
    page.locator("#analysis-discipline").select_option("all")
    page.locator("#gram-count").fill("1")
    page.locator("#gram-extra").check()
    expect(page.locator("#gram-table").get_by_text("IQR ms")).to_be_visible()
    page.locator("[data-context]").first.click()
    expect(page.locator("#gram-context")).to_contain_text("対象区間だけ")
    go(page, "keys")
    page.get_by_text("単一キーの時間分布と練習優先度").click()
    expect(page.get_by_role("columnheader", name="P95 ms")).to_be_visible()
    go(page, "settings")
    data = export_backup(page, folder / "question-modes.json")
    assert [p["session"]["questions"]["modes"] for p in data["plays"]] == [
        *[[mode] for mode in modes], ["words", "simple"], ["simple"]]
    assert [p["session"]["mode"] for p in data["plays"]] == ["competition"] * 4 + ["custom"] * 2
    assert [len(p["results"]) for p in data["plays"][:4]] == list(modes.values())
    assert data["plays"][3]["session"]["paceTarget"] == 450
    assert data["plays"][3]["session"]["m"] == 2
    for p in data["plays"][4:]:
        assert p["session"]["n"] >= 500 > p["session"]["n"] - p["results"][-1]["n"]
        assert p["session"]["theoretical"] is None and p["session"]["priorBest"] is None
    assert data["plays"][-1]["session"]["questions"]["length"] == {"min": 10, "max": 20}
    for play_data in data["plays"]:
        condition = play_data["session"]["questions"]
        assert all(word["questionMode"] in condition["modes"] for word in play_data["words"])
        if condition["length"] is not None:
            assert all(10 <= len(word["text"]) <= 20 for word in play_data["words"])
    context.close()
    print("PASS four competitions, custom 500-key finish, single-line long prompt, pace, stability, contexts and score isolation")


def main():
    assert APP.is_file(), "Run npm run build first."
    with sync_playwright() as pw, tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"),
                                     headless=True, args=["--no-sandbox"])
        context = browser.new_context(accept_downloads=True, offline=True, viewport={"width": 1280, "height": 900})
        context.add_init_script("Math.random = () => .42;")
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        local = folder / "index.html"
        shutil.copyfile(APP, local)
        page.goto(local.as_uri())
        expect(page.locator("#begin")).to_be_enabled()
        select_competition(page, "simple")
        # Three observations support same-bigram history in this isolated fixture.
        for index in range(3):
            if index == 0:
                start(page)
            else:
                page.locator("#again").click()
                expect(page.locator("#japanese")).to_be_visible(timeout=4500)
            complete_paced(page)
        go(page, "home")

        measured = play_until_first_word(page)
        check_result(page, has_past=True)
        if os.getenv("REPLAY_SCREENSHOT"):
            page.locator("#replay-heat").screenshot(path=os.getenv("REPLAY_SCREENSHOT"))
        apply_settings(page)
        check_practice(page, folder)
        check_question_modes(browser, local, folder)
        go(page, "settings")
        archive = folder / "fixture.json"
        source = export_backup(page, archive)
        assert not errors, errors
        print(f"PASS live values and switch, replay charts, sorting, interval details, thresholds; "
              f"{measured['events']} dense events in {measured['ms']:.2f} ms")

        static_path = folder / "host"
        route = "/typing-lab/"
        shutil.copytree(APP.parent, static_path / route.strip("/"))
        handler = functools.partial(StaticHandler, directory=str(static_path))
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            origin = f"http://127.0.0.1:{server.server_port}"
            url = origin + route
            requests = []

            def record_request(request):
                if request.url.startswith(("http://", "https://")):
                    requests.append((request.method, request.url))

            context.set_offline(False)
            context.on("request", record_request)
            assert page.goto(url).ok
            expect(page.locator("#begin")).to_be_enabled()
            assert page.evaluate("document.baseURI") == url

            other_context = browser.new_context()
            other_context.on("request", record_request)
            other_player = other_context.new_page()
            other_player.on("pageerror", lambda error: errors.append(str(error)))
            assert other_player.goto(url).ok
            expect(other_player.locator("#begin")).to_be_enabled()
            start(other_player)
            complete_fast(other_player)
            other_player.reload()
            expect(other_player.locator("#begin")).to_be_enabled()
            go(other_player, "history")
            expect(other_player.locator("#history-count")).to_have_text("1–1 / 1")
            other_context.close()

            go(page, "settings")
            assert not export_backup(page, folder / "fresh-origin.json")["plays"]
            restore(page, archive, len(source["plays"]))
            assert export_backup(page, folder / "hosted-restored.json") == source
            go(page, "history")
            page.locator("#history-question-mode").select_option("simple")
            page.locator("[data-play]").first.click()
            expect(page.locator(".heat-char").first).to_be_visible()
            assert all(req in (route, "/favicon.ico") for req in StaticHandler.requests), StaticHandler.requests
            assert requests and set(requests) <= {("GET", url), ("GET", origin + "/favicon.ico")}, requests
            assert not errors, errors
            server.shutdown()
        print("PASS static subpath, saved play survives reload, IndexedDB isolated by context and origin, "
              "normal and practice JSON restore on web origin, no play-data requests")
        browser.close()


if __name__ == "__main__":
    main()
