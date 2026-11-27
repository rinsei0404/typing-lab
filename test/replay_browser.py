"""v0.2 result UI, real v0.1 upgrade (if supplied), and static-host smoke test.

Optional: set LEGACY_APP and LEGACY_BACKUP to the previous build and a v1 JSON
backup. The script uses a fresh context and copies the old HTML before upgrading.
"""
import functools
import json
import os
import shutil
import tempfile
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from browser import APP, complete_fast, export_backup, go, start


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
    expect(page.locator("#progress-label")).not_to_have_text("0 / 300")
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
    expect(page.locator("#progress-label")).to_be_hidden()
    page.keyboard.press("Escape")
    expect(page.locator(".pagehead")).to_contain_text("途中終了 · 保存済み")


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
        old_app = os.getenv("LEGACY_APP")
        old_backup = os.getenv("LEGACY_BACKUP")
        archive = Path(old_backup) if old_backup else None

        shutil.copyfile(old_app or APP, local)
        page.goto(local.as_uri())
        expect(page.locator("#begin")).to_be_enabled()
        if archive is not None:
            source = json.loads(archive.read_text(encoding="utf-8"))
            restore(page, archive, len(source["plays"]))
            if old_app:
                assert export_backup(page, folder / "before-upgrade.json") == source
                shutil.copyfile(APP, local)
                page.reload()
                expect(page.locator("#begin")).to_be_enabled()
                go(page, "settings")
                before = export_backup(page, folder / "after-upgrade.json")
                assert before == source
                print(f"PASS same-origin v0.1 → v0.2: preserved {len(source['plays'])} plays and "
                      f"{sum(len(p['events']) for p in source['plays'])} key events exactly")
            go(page, "history")
            page.locator("[data-play]").first.click()
            expect(page.locator("#replay-chart")).to_be_visible()
            expect(page.locator(".heat-char").first).to_be_visible()
            if os.getenv("REPLAY_SCREENSHOT"):
                page.locator("#replay-heat").screenshot(path=os.getenv("REPLAY_SCREENSHOT"))
            go(page, "home")
        else:
            assert not old_app, "LEGACY_APP requires LEGACY_BACKUP."
            # Three observations support same-bigram history in this isolated fixture.
            for index in range(3):
                if index == 0:
                    start(page)
                else:
                    page.locator("#again").click()
                    expect(page.locator("#japanese")).to_be_visible(timeout=4500)
                complete_paced(page)
            go(page, "settings")
            source = export_backup(page, folder / "fixture.json")
            archive = folder / "fixture.json"
            for record in source["plays"]:
                record["session"]["gameVersion"] = "0.1.0"
                record["session"]["settings"].pop("live", None)
                record["session"]["settings"].pop("timing", None)
            archive.write_text(json.dumps(source), encoding="utf-8")
            go(page, "home")

        measured = play_until_first_word(page)
        check_result(page, has_past=True)
        apply_settings(page)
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
            page.locator("[data-play]").first.click()
            expect(page.locator(".heat-char").first).to_be_visible()
            assert all(req in (route, "/favicon.ico") for req in StaticHandler.requests), StaticHandler.requests
            assert requests and set(requests) <= {("GET", url), ("GET", origin + "/favicon.ico")}, requests
            assert not errors, errors
            server.shutdown()
        print("PASS static subpath, saved play survives reload, IndexedDB isolated by context and origin, "
              "v0.1 JSON restore on web origin, no play-data requests")
        browser.close()


if __name__ == "__main__":
    main()
