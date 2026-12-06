"""Offline Chromium integration test. Set CHROMIUM_PATH for your Chromium executable."""
import copy
import json
import os
import tempfile
import time
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
URL = (ROOT / "dist" / "index.html").as_uri()
APP = ROOT / "dist" / "index.html"


def export_backup(page, target):
    with page.expect_download(timeout=60_000) as info:
        page.locator("#backup").click()
    info.value.save_as(target)
    expect(page.locator("#backup")).to_be_enabled(timeout=60_000)
    return json.loads(target.read_text(encoding="utf-8"))


def start(page):
    page.keyboard.press("Space")
    expect(page.locator("#play-status")).to_have_text("準備")
    expect(page.locator("#counter")).to_have_text("3")
    expect(page.locator("#japanese")).to_be_visible(timeout=4_500)


def complete_fast(page):
    ms = page.evaluate("""() => {
      let events = 0;
      const start = performance.now();
      while (document.querySelector('#end-play')?.disabled === false && events < 20000) {
        const key = document.querySelector('#current').textContent;
        if (!key) throw Error('empty input');
        const code = /^[a-z]$/.test(key) ? 'Key' + key.toUpperCase() : 'Key:' + key;
        for (const type of ['keydown', 'keyup']) {
          window.dispatchEvent(new KeyboardEvent(type, {key, code, bubbles: true, cancelable: true}));
          events++;
        }
      }
      return {ms: performance.now() - start, events};
    }""")
    assert 0 < ms["events"] < 20000 and ms["ms"] < 2000, ms
    expect(page.locator(".pagehead")).to_contain_text("完走 · 保存済み", timeout=12_000)
    return ms


def go(page, route):
    page.locator("nav [data-nav=" + route + "]").click()


def select_question_modes(page, *modes):
    if page.locator("#play-kind").count():
        page.locator("#play-kind").select_option("custom")
    for mode in ("words", "simple", "short", "long"):
        page.locator(f'[data-question-mode="{mode}"]').set_checked(mode in modes)
    page.evaluate("document.activeElement.blur()")


def select_competition(page, mode):
    page.locator("#play-kind").select_option("competition")
    page.locator("#competition-mode").select_option(mode)
    page.evaluate("document.activeElement.blur()")



def check_version_isolation(browser, play):
    context = browser.new_context(offline=True)
    context.add_init_script(script="""
      window.seeded = new Promise((resolve, reject) => {
        const data = """ + json.dumps(play) + """;
        const req = indexedDB.open('typing-lab', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          const sessions = db.createObjectStore('sessions', {keyPath: 'id'});
          sessions.createIndex('date', 'date');
          sessions.add(data.session);
          const words = db.createObjectStore('words', {keyPath: 'id'});
          data.words.forEach(w => words.add(w));
          const results = db.createObjectStore('results', {keyPath: ['sessionId', 'order']});
          results.createIndex('session', 'sessionId');
          data.results.forEach(w => results.add(w));
          const events = db.createObjectStore('events', {keyPath: ['sessionId', 'seq']});
          events.createIndex('session', 'sessionId');
          data.events.forEach(w => events.add(w));
          db.createObjectStore('prefs');
        };
        req.onsuccess = () => { req.result.close(); resolve(); };
        req.onerror = () => reject(req.error);
      });
    """)
    page = context.new_page()
    page.goto(URL)
    page.evaluate("window.seeded")
    expect(page.locator("#begin")).to_be_enabled()
    result = page.evaluate("""() => new Promise((resolve, reject) => {
      const req = indexedDB.open('typing-lab-v04', 7);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['fastest', 'events']);
        const fastest = tx.objectStore('fastest').count();
        const events = tx.objectStore('events').count();
        tx.oncomplete = () => { db.close(); resolve([fastest.result, events.result]); };
      };
    })""")
    assert result == [0, 0], result
    legacy = page.evaluate("""() => new Promise((resolve, reject) => {
      const req = indexedDB.open('typing-lab', 1);
      req.onerror = () => reject(req.error);
      req.onsuccess = () => {
        const db = req.result;
        const count = db.transaction('events').objectStore('events').count();
        count.onsuccess = () => { db.close(); resolve(count.result); };
        count.onerror = () => reject(count.error);
      };
    })""")
    assert legacy == len(play["events"]), legacy
    go(page, "history")
    expect(page.locator("#data")).to_contain_text("プレー記録がありません")
    context.close()

def clone_play(play, id, date):
    row = copy.deepcopy(play)
    old_id = row["session"]["id"]
    row["session"].update(id=id, date=date)
    for result in row["results"]:
        result["sessionId"] = id
    for event in row["events"]:
        event["sessionId"] = id
        event["id"] = event["id"].replace(old_id, id)
        if event["downId"]:
            event["downId"] = event["downId"].replace(old_id, id)
    return row


def check_event_blocks_upgrade(browser, folder, play):
    context = browser.new_context(accept_downloads=True, offline=True)
    context.on("dialog", lambda dialog: dialog.accept())
    context.add_init_script("""window.seededV5 = new Promise((resolve,reject) => {
      const play = """ + json.dumps(play) + """;
      const open = indexedDB.open('typing-lab-v04',5);
      open.onerror = () => reject(open.error);
      open.onupgradeneeded = () => {
        const db = open.result;
        const sessions = db.createObjectStore('sessions',{keyPath:'id'});
        sessions.createIndex('date','date');
        sessions.createIndex('modeDate',['mode','date']);
        sessions.createIndex('best',['discipline','competitionVersion','status','scoreVersion','score']);
        sessions.add(play.session);
        const words = db.createObjectStore('words',{keyPath:'id'});
        play.words.forEach(word=>words.add(word));
        const results = db.createObjectStore('results',{keyPath:['sessionId','order']});
        results.createIndex('session','sessionId');
        results.createIndex('word','wordId');
        play.results.forEach(row=>results.add(row));
        const events = db.createObjectStore('events',{keyPath:['sessionId','seq']});
        events.createIndex('session','sessionId');
        play.events.forEach(event=>events.add(event));
        db.createObjectStore('fastest',{keyPath:['scoreVersion','wordId']});
        db.createObjectStore('syncQueue',{keyPath:'id'});
        db.createObjectStore('cloudCatalog',{keyPath:'id'});
        db.createObjectStore('drafts',{keyPath:'session.id'});
        db.createObjectStore('draftEvents',{keyPath:['sessionId','seq']});
        db.createObjectStore('prefs');
      };
      open.onsuccess = () => {open.result.close(); resolve()};
    });""")
    page = context.new_page()
    page.goto(URL)
    page.evaluate("window.seededV5")
    expect(page.locator("#begin")).to_be_enabled()
    go(page, "settings")
    backup = export_backup(page, folder / "v5-export.json")
    assert backup["plays"] == [play]
    new = clone_play(play, "v6-blocks", play["session"]["date"] + 100)
    incoming = folder / "v5-plus-new.json"
    incoming.write_text(json.dumps({**backup, "plays": [play, new]}), encoding="utf-8")
    page.locator("#restore-file").set_input_files(incoming)
    expect(page.locator("#notice")).to_contain_text("復元 1 件 · 重複スキップ 1 件")
    assert export_backup(page, folder / "v6-export.json")["plays"] == [play, new]

    def store_counts():
        return page.evaluate("""() => new Promise((resolve,reject) => {
          const open=indexedDB.open('typing-lab-v04',7);
          open.onerror=()=>reject(open.error);
          open.onsuccess=()=>{
            const db=open.result, tx=db.transaction(['events','eventBlocks']);
            const legacy=tx.objectStore('events').count(), blocks=tx.objectStore('eventBlocks').count();
            tx.oncomplete=()=>{db.close();resolve([legacy.result,blocks.result])};
          };
        })""")

    assert store_counts() == [len(play["events"]), (len(play["events"]) + 255) // 256]
    page.locator("#delete").click()
    expect(page.locator("#notice")).to_contain_text("プレー記録を削除しました")
    assert store_counts() == [0, 0]
    context.close()
    print("PASS v5-to-v6 mixed event storage, duplicate protection, identical JSON and deletion")


def main():
    with sync_playwright() as pw, tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"),
                                     headless=True, args=["--no-sandbox"])
        context = browser.new_context(accept_downloads=True, offline=True, viewport={"width": 1280, "height": 900})
        context.add_init_script("Math.random = () => .42;")
        page = context.new_page()
        errors = []
        network = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda request: network.append(request.url) if request.url.startswith(("http:", "https:")) else None)

        page.goto(URL)
        expect(page.locator("#begin")).to_be_enabled()
        select_competition(page, "simple")
        if os.getenv("TYPING_SCREENSHOT"):
            page.screenshot(path=os.getenv("TYPING_SCREENSHOT"))
        start(page)
        wrong = "~"
        page.keyboard.press(wrong)
        expect(page.locator("#live-misses")).to_have_text("MISS 1")
        first = page.locator("#current").inner_text()
        page.keyboard.down(first)
        page.keyboard.down(first)
        second = page.locator("#current").inner_text()
        assert first != second
        page.keyboard.down(second)
        page.keyboard.up(first)
        page.keyboard.up(second)
        begin_word = page.locator("#japanese").inner_text()
        for _ in range(50):
            current = page.locator("#current").text_content()
            page.keyboard.down(current)
            crossed = page.locator("#japanese").inner_text() != begin_word
            page.keyboard.up(current)
            if crossed:
                break
        assert crossed
        perf = complete_fast(page)
        expect(page.locator(".panel").filter(has_text="理論スコア")).to_contain_text("過去最速 0 問")
        page.locator("#again").click()
        expect(page.locator("#japanese")).to_be_visible(timeout=4_500)
        perf2 = complete_fast(page)
        expect(page.locator(".panel").filter(has_text="理論スコア")).to_contain_text("今回で補完 0 問")

        page.reload()
        expect(page.locator("#begin")).to_be_enabled()
        start(page)
        page.keyboard.press(page.locator("#current").inner_text())
        page.keyboard.press("Escape")
        expect(page.locator(".pagehead")).to_contain_text("途中終了 · 保存済み")
        page.locator("#again").click()
        expect(page.locator("#japanese")).to_be_visible(timeout=4_500)
        page.keyboard.press(page.locator("#current").inner_text())
        page.evaluate("window.dispatchEvent(new Event('blur'))")
        expect(page.locator(".pagehead")).to_contain_text("フォーカス喪失で中断 · 保存済み")

        go(page, "history")
        expect(page.locator("#history-count")).to_have_text("1–2 / 2")
        page.locator("#include-aborted").check()
        expect(page.locator("#history-count")).to_have_text("1–4 / 4")
        page.locator("#series").select_option("initial")
        with page.expect_download() as info:
            page.locator("#csv-history").click()
        assert info.value.suggested_filename == "sessions.csv"
        page.locator("[data-play]").first.click()
        expect(page.locator(".pagehead")).to_contain_text("プレー結果")

        go(page, "keys")
        expect(page.locator("#keyboard .keycell").first).to_be_visible(timeout=15_000)
        page.locator("#key-field").select_option("hold")
        page.locator("#pair-field").select_option("p90")
        expect(page.locator("#matrix .matrix")).to_be_visible()
        go(page, "grams")
        expect(page.locator("#gram-count")).to_be_visible()
        page.locator("#gram-count").fill("1")
        expect(page.locator("#gram-table tbody tr").first).to_be_visible()
        page.locator("#gram-filter").select_option("missed")
        expect(page.locator("#gram-count")).to_be_visible()
        go(page, "words")
        expect(page.locator("[data-word]").first).to_be_visible()
        page.locator("[data-word]").first.click()
        expect(page.locator("#word-detail h3")).to_be_visible()

        go(page, "settings")
        page.locator("#theme").select_option("dark")
        page.locator("#settings-save").click()
        expect(page.locator("html")).to_have_attribute("data-theme", "dark")
        original = folder / "original.json"
        backup = export_backup(page, original)
        plays = backup["plays"]
        assert len(plays) == 4
        first, second, stopped, lost = plays
        assert first["session"]["m"] == 1
        assert first["session"]["n"] >= 300
        assert second["session"]["historicalWords"] == len(second["words"])
        assert stopped["session"]["reason"] == "escape" and stopped["session"]["k"] == 1
        assert lost["session"]["focus"][0]["type"] == "blur"
        downs = {e["id"]: e for e in first["events"] if e["type"] == "keydown"}
        assert any(e["judgment"] == "repeat" for e in downs.values())
        assert any(e["type"] == "keyup" and e["phase"] == "play" and e["order"] is not None
                   and e["downId"] in downs and downs[e["downId"]]["order"] is not None
                   and e["order"] > downs[e["downId"]]["order"] for e in first["events"])
        assert any(w["frameBeforePaint"] is not None for w in first["results"])
        assert all(e["seq"] == i for i, e in enumerate(first["events"]))
        assert first["session"]["initial"] is not None

        broken = folder / "broken.json"
        broken.write_text(json.dumps({"format": "typing-lab", "version": 999, "plays": []}))
        page.locator("#restore-file").set_input_files(broken)
        expect(page.locator("#notice")).to_contain_text("形式 v3")
        expect(page.locator("#backup")).to_be_enabled()
        page.locator("#restore-file").set_input_files(original)
        expect(page.locator("#notice")).to_contain_text("重複スキップ 4 件")
        expect(page.locator("#backup")).to_be_enabled()
        page.once("dialog", lambda dialog: dialog.dismiss())
        page.locator("#delete").click()
        assert len(export_backup(page, folder / "still.json")["plays"]) == 4
        page.once("dialog", lambda dialog: dialog.accept())
        page.locator("#delete").click()
        expect(page.locator("#notice")).to_contain_text("削除しました")
        assert len(export_backup(page, folder / "empty.json")["plays"]) == 0
        page.locator("#restore-file").set_input_files(original)
        expect(page.locator("#notice")).to_contain_text("復元 4 件")
        expect(page.locator("#backup")).to_be_enabled()
        restored = export_backup(page, folder / "restored.json")
        assert restored == backup
        print("PASS offline gameplay, analysis, exports and restore")
        check_version_isolation(browser, second)
        check_event_blocks_upgrade(browser, folder, second)
        print("PASS v0.4 IndexedDB starts independently and leaves legacy data intact")

        small = folder / "small.json"
        small.write_text(json.dumps({"version": "short", "words": [{"text": "練習", "reading": "れんしゅう"}]}))
        page.locator("#deck-mode").select_option("simple")
        page.locator("#deck-file").set_input_files(small)
        expect(page.locator("#notice")).to_contain_text("問題集を更新しました")
        go(page, "home")
        select_question_modes(page, "simple")
        expect(page.locator("#question-warning")).to_be_visible()
        expect(page.locator("#begin")).to_be_disabled()
        select_competition(page, "simple")
        expect(page.locator("#begin")).to_be_enabled()
        go(page, "settings")
        page.locator("#sample").click()
        expect(page.locator("#notice")).to_contain_text("更新しました")
        expect(page.locator("#append-deck")).to_be_enabled()
        with page.expect_file_chooser() as chooser:
            page.locator("#append-deck").click()
        chooser.value.set_files(small)
        expect(page.locator("#notice")).to_contain_text("1 件追加")
        expect(page.locator(".panel").filter(has_text="出題データ")).to_contain_text("単文 101 問")

        date = second["session"]["date"]
        bulk = [clone_play(second, "batch-" + str(i), date + i + 100) for i in range(160)]
        big = folder / "bulk.json"
        print("Checking large-data restore and input …")
        big.write_text(json.dumps({**backup, "plays": bulk}, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        t = time.perf_counter()
        page.locator("#restore-file").set_input_files(big, timeout=45_000)
        expect(page.locator("#notice")).to_contain_text("復元 160 件", timeout=240_000)
        import_time = time.perf_counter() - t
        t = time.perf_counter()
        go(page, "keys")
        expect(page.locator("#keyboard .keycell").first).to_be_visible(timeout=60_000)
        analysis_time = time.perf_counter() - t
        t = time.perf_counter()
        go(page, "rollover")
        expect(page.locator("#roll-pairs tbody tr").first).to_be_visible(timeout=60_000)
        rollover_time = time.perf_counter() - t
        go(page, "grams")
        page.locator("#gram-filter").select_option("all")
        expect(page.locator("#gram-table tbody tr").first).to_be_visible(timeout=60_000)
        t = time.perf_counter()
        page.locator("#gram-table [data-occurrences]").first.click()
        expect(page.locator("#scene-data tbody tr").first).to_be_visible(timeout=60_000)
        scenes_time = time.perf_counter() - t
        go(page, "history")
        expect(page.locator("#history-count")).to_have_text("1–25 / 162")
        go(page, "home")
        start(page)
        after_bulk = complete_fast(page)

        assert not errors, errors
        assert not network, network
        print("PASS offline Chromium:", browser.version, "(file://, window offline, no HTTP requests)")
        print("PASS countdown, input, repeat, rollover linkage, cross-word release, two finishes, Esc, blur, reload, PB and theory")
        print("PASS analysis panels, history CSV, theme, deck bounds, backup validation, duplicate handling, deletion confirmation, byte-equivalent JSON data")
        print(f"PASS bulk {len(second['events']) * len(bulk):,} key events + 160 plays: restore {import_time:.2f}s, aggregate {analysis_time:.2f}s")
        print(f"PASS bulk rollover {rollover_time:.2f}s and first N-gram occurrence page {scenes_time:.2f}s")
        print(f"PASS accelerated input before bulk {perf['events']} events/{perf['ms']:.2f}ms and {perf2['events']}/{perf2['ms']:.2f}ms")
        print(f"PASS accelerated input after bulk {after_bulk['events']} events/{after_bulk['ms']:.2f}ms")
        browser.close()


if __name__ == "__main__":
    assert APP.is_file(), "Run npm run build first."
    main()
