import copy
import json
import os
import shutil
import tempfile
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

from browser import APP, export_backup, go, select_question_modes


def set_range(page, selector, value):
    page.locator(selector).evaluate("(el, time) => { el.value = time; el.dispatchEvent(new Event('input')); }", value)


def main():
    with sync_playwright() as pw, tempfile.TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"), headless=True, args=["--no-sandbox"])
        folder = Path(tmp)
        local = folder / "index.html"
        shutil.copyfile(APP, local)
        context = browser.new_context(accept_downloads=True, offline=True)
        context.add_init_script("Math.random = () => .99")
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.goto(local.as_uri())
        expect(page.locator("#begin")).to_be_enabled()
        go(page, "settings")
        page.locator("#countdown").select_option("0")
        page.locator("#settings-save").click()
        expect(page.locator("#notice")).to_contain_text("設定を保存しました")
        page.locator("#deck-mode").select_option("simple")
        deck = {"version": "replay-test", "words": [{"text": "しか", "reading": "しか"}, {"text": "次の問題", "reading": "abca"}]}
        page.locator("#deck-file").set_input_files({"name": "deck.json", "mimeType": "application/json", "buffer": json.dumps(deck).encode()})
        expect(page.locator("#notice")).to_contain_text("問題集を更新しました")
        go(page, "home")
        select_question_modes(page, "simple")
        page.locator("#custom-goal").fill("8")
        page.locator("#pace-enabled").check()
        page.locator("#pace-target").fill("60000")
        page.locator("#begin").click()
        expect(page.locator("#japanese")).to_have_text("しか")
        page.keyboard.press("j")
        expect(page.locator("#pace-live")).to_contain_text("ゴーストは完了")
        page.keyboard.down("c")
        page.keyboard.down("i")
        page.keyboard.up("c")
        page.keyboard.up("i")
        page.wait_for_timeout(560)
        page.keyboard.down("k")  # Leave its keyup missing at the end of recording.
        page.keyboard.press("a")
        expect(page.locator("#japanese")).to_have_text("次の問題")
        expect(page.locator("#pace-live")).to_contain_text("この問題の差（ミスなし基準） 0 ms")
        assert "ゴーストは完了" not in page.locator("#pace-live").inner_text()
        page.keyboard.type("abca", delay=25)
        expect(page.locator(".pagehead")).to_contain_text("完走 · 保存済み")
        expect(page.locator("#pace-result")).to_contain_text("基準を上回った問題")
        expect(page.locator("#pace-chart")).to_be_visible()
        page.locator("#result-speed summary").click()
        expect(page.locator("#result-speed canvas")).to_be_visible()
        page.locator("#result-replay").click()
        expect(page.locator("#pb-japanese")).to_have_text("しか")
        expect(page.locator("#pb-current")).to_have_text("s")
        expect(page.locator("#pb-tail")).to_have_text("ika")
        expect(page.locator("#pb-marker")).to_be_visible()
        page.locator("#pb-miss-next").click()
        expect(page.locator("#pb-event")).to_contain_text("keydown · j [KeyJ]")
        expect(page.locator('[data-code="KeyJ"]')).to_have_class("pb-held pb-miss")
        page.locator("#pb-event-next").click()
        expect(page.locator("#pb-event")).to_contain_text("keyup · j")
        page.locator("#pb-event-next").click()
        expect(page.locator("#pb-typed")).to_have_text("c")
        expect(page.locator("#pb-current")).to_have_text("i")
        page.locator("#pb-event-next").click()
        expect(page.locator('[data-code="KeyC"]')).to_contain_text("c")
        expect(page.locator(".pb-keyboard .pb-held")).to_have_count(2)
        page.locator("#pb-event-prev").click()
        expect(page.locator(".pb-keyboard .pb-held")).to_have_count(1)
        page.locator("#pb-stall-next").click()
        expect(page.locator("#pb-event")).to_contain_text("押下時間 未計測")
        expect(page.locator("#pb-release-note")).to_contain_text("解放記録なし 1 件")
        page.locator("#pb-word-next").click()
        expect(page.locator("#pb-japanese")).to_have_text("次の問題")
        expect(page.locator("#pb-typed")).to_be_empty()
        page.locator("#pb-word-prev").click()
        expect(page.locator("#pb-japanese")).to_have_text("しか")
        duration = float(page.locator("#pb-seek").get_attribute("max"))
        set_range(page, "#pb-seek", duration)
        expect(page.locator("#pb-typed")).to_have_text("abca")
        set_range(page, "#pb-seek", 0)
        expect(page.locator("#pb-typed")).to_be_empty()
        page.locator("#pb-rate").select_option("0.1")
        expect(page.locator("#pb-rate option")).to_have_count(8)
        page.locator("#pb-play").click()
        page.wait_for_timeout(150)
        page.locator("#pb-play").click()
        pause = float(page.locator("#pb-seek").input_value())
        page.wait_for_timeout(150)
        assert float(page.locator("#pb-seek").input_value()) == pause
        page.locator("#pb-loop-a").fill("0.1")
        page.locator("#pb-loop-b").fill("0.3")
        page.locator("#pb-loop").check()
        page.locator("#pb-rate").select_option("2")
        page.locator("#pb-play").click()
        page.wait_for_timeout(270)
        page.locator("#pb-play").click()
        assert 100 <= float(page.locator("#pb-seek").input_value()) < 300
        page.locator("#pb-zoom").select_option("500")
        assert page.locator("#pb-scroll").evaluate("el => el.scrollWidth > el.clientWidth")
        expect(page.locator("#pb-tape")).to_be_visible()
        expect(page.locator("#pb-speed")).to_be_visible()
        print("PASS word ghost reset and finish, alternate spelling, replay controls, held/miss/release, missing release, stalls, loop and zoom")

        go(page, "settings")
        v05 = export_backup(page, folder / "original.json")
        old = copy.deepcopy(v05["plays"][0])
        previous = old["session"]["id"]
        key = "v04-fixture"
        old["session"].update(id=key, date=old["session"]["date"] - 100_000, gameVersion="0.4.0")
        for row in old["results"]:
            row["sessionId"] = key
            row.pop("initialDisplay", None)
        for event in old["events"]:
            event.update(sessionId=key, id=event["id"].replace(previous, key))
            if event["downId"]:
                event["downId"] = event["downId"].replace(previous, key)
            event.pop("displayTail", None)
            event.pop("normalized", None)
        page.locator("#restore-file").set_input_files({"name": "v04.json", "mimeType": "application/json",
            "buffer": json.dumps({**v05, "plays": [old]}).encode()})
        expect(page.locator("#notice")).to_contain_text("復元 1 件")
        go(page, "history")
        page.locator("#analysis-mode").select_option("custom")
        expect(page.locator("#history-count")).to_have_text("1–2 / 2")
        page.locator("[data-playback='v04-fixture']").click()
        expect(page.locator("#pb-current")).to_have_text("s")
        expect(page.locator("#pb-missing-text")).to_contain_text("元の残り表示がありません")
        expect(page.locator("#pb-ghost")).to_contain_text("累積")
        expect(page.locator("#pb-marker")).to_be_hidden()

        go(page, "grams")
        page.locator("#analysis-discipline").select_option("simple")
        page.locator("#gram-count").fill("1")
        page.locator("#gram-query").fill("ci")
        page.locator('[data-occurrences="ci"]').click()
        expect(page.locator("#scene-count")).to_have_text("1–2 / 2")
        scene = page.locator("#scene-form")
        scene.locator("select[name='sort']").select_option("stall")
        scene.locator("input[name='prev']").fill("^")
        scene.locator("input[name='next']").fill("k")
        scene.get_by_role("button", name="絞り込む").click()
        expect(page.locator("#scene-count")).to_have_text("1–2 / 2")
        choices = page.locator("#scene-data [data-scenes-action='compare']")
        choices.nth(0).click()
        choices.nth(1).click()
        expect(page.locator("#scene-comparison canvas")).to_have_count(2)
        expect(page.locator("#scene-comparison [data-practice='ci']")).to_be_enabled()
        page.locator("#scene-data [data-scenes-action='replay']").first.click()
        expect(page.locator("#pb-typed")).to_have_text("c")
        expect(page.locator("#pb-loop")).to_be_enabled()
        go(page, "words")
        page.locator("#word-query").fill("しか")
        page.locator("[data-word-scene]").first.click()
        page.locator("[data-word-playback]").first.click()
        expect(page.locator("#pb-japanese")).to_have_text("しか")
        expect(page.locator("#pb-typed")).to_be_empty()
        go(page, "rollover")
        expect(page.locator("#roll-pairs")).to_contain_text("ci")
        page.locator("#date-from").fill("2099-01-01")
        page.locator("#apply-date").click()
        expect(page.locator("#roll-count")).to_have_text("0 件")
        assert not errors, errors
        print("PASS v0.4 restore and limited playback, N-gram comparison and jump, word jump, rollover and date filter")
        browser.close()


if __name__ == "__main__":
    main()
