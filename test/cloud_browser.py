import base64
import functools
import gzip
import json
import os
import secrets
import shutil
import tempfile
import threading
import time
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import expect, sync_playwright

from browser import APP, complete_fast, export_backup, go, select_competition
from replay_browser import StaticHandler

HOST = "https://typing-lab-test.supabase.co"
A = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"
B = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb"


class MockCloud:
    def __init__(self):
        self.users = {uid: {"id": uid, "email": f"{letter}@typing-lab.invalid", "aud": "authenticated", "role": "authenticated",
                           "email_confirmed_at": "2026-12-02T00:00:00Z", "app_metadata": {"provider": "email"},
                           "user_metadata": {}, "created_at": "2026-12-02T00:00:00Z"} for uid, letter in [(A, "a"), (B, "b")]}
        self.passwords = {A: "", B: secrets.token_hex(12)}
        self.tokens = {}
        self.confirmed = {A: False, B: True}
        self.consent = {A: False, B: False}
        self.profiles = {}
        self.records = {}
        self.files = {}
        self.markers = {}
        self.ghosts = {}
        self.revision = 0
        self.cursors = []
        self.failed_cursor = None
        self.prepare_ids = []
        self.calls = []
        self.fail = None
        self.invite = secrets.token_hex(25)
        self.recovery = secrets.token_hex(25)

    def mark(self, key, state, purge=False):
        old = self.markers.get(key, {})
        purge = purge or old.get('purge_local', False)
        if old.get('state') == state and old.get('purge_local') == purge:
            return
        self.revision += 1
        self.markers[key] = dict(id=key[1], source_key=old.get('source_key',key[1]), revision=self.revision, state=state, purge_local=purge)

    def seed_overview(self, owner, id):
        self.records[(owner,id)] = {
            'row':dict(id=id,source_id=id,played_ms=1000,state='ready',mode='custom',discipline=None,
                       status='complete',score=123,saved_at='2026-12-02T00:00:00Z'),
            'manifest':dict(compressed_bytes=42,raw_sha256='a'*64,meta_sha256='b'*64)
        }
        self.mark((owner,id),'ready')

    def session(self, uid):
        expires = int(time.time()) + 3600

        def part(value):
            return base64.urlsafe_b64encode(json.dumps(value).encode()).decode().rstrip("=")

        token = part({"alg": "HS256", "typ": "JWT"}) + "." + part({"sub": uid, "exp": expires, "role": "authenticated"}) + ".bG9jYWw"
        self.tokens[token] = uid
        return {"access_token": token, "refresh_token": "browser-fixture-" + uid, "expires_in": 3600,
                "expires_at": expires, "token_type": "bearer", "user": self.users[uid]}

    def handle(self, route):
        req = route.request
        parsed = urlparse(req.url)
        method, path = req.method, parsed.path
        uid = self.tokens.get(req.headers.get("authorization", "").removeprefix("Bearer "))
        headers = {"access-control-allow-origin": "*", "access-control-allow-headers": req.headers.get("access-control-request-headers", "*"),
                   "access-control-expose-headers": "x-supabase-api-version", "x-supabase-api-version": "2024-01-01",
                   "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS"}

        def reply(body=None, status=200):
            if isinstance(body, bytes):
                return route.fulfill(status=status, headers=headers, content_type="application/gzip", body=body)
            return route.fulfill(status=status, headers=headers, content_type="application/json", body=json.dumps(body))

        if method == "OPTIONS":
            return reply(None, 204)
        self.calls.append((method, path, uid))
        body = json.loads(req.post_data or "{}") if "application/json" in req.headers.get("content-type", "") else {}
        if path == "/auth/v1/verify":
            linked = body.get("token_hash")
            if linked == self.invite and body.get("type") == "invite":
                self.invite = ""
                self.confirmed[A] = True
                return reply(self.session(A))
            if linked == self.recovery and body.get("type") == "recovery":
                return reply(self.session(A))
            return reply({"code": "otp_expired", "message": "Expired"}, 403)
        if path == "/auth/v1/token" and parse_qs(parsed.query).get("grant_type") == ["password"]:
            target = next((key for key, value in self.users.items() if value["email"] == body.get("email")), None)
            if not target or not self.confirmed[target] or self.passwords[target] != body.get("password"):
                return reply({"code": "invalid_credentials", "message": "Invalid credentials"}, 400)
            return reply(self.session(target))
        if path == "/auth/v1/recover":
            return reply({})
        if not uid:
            return reply({"code": "42501"}, 401)
        if path == "/auth/v1/user" and method == "PUT":
            self.passwords[uid] = body["password"]
            return reply(self.users[uid])
        if path == "/auth/v1/user":
            return reply(self.users[uid])
        if path == "/auth/v1/logout":
            return reply(None, 204)
        if "/rpc/typing_lab_" in path:
            name = path.rsplit("typing_lab_", 1)[1]
            key = (uid, body.get("p_id"))
            row = self.records.get(key)
            if name.startswith("ghost_"):
                assert not parsed.query and not parsed.fragment and not req.headers.get("referer")
            if name == "ghost_issue":
                assert set(body) == {"p_id", "p_raw_sha", "p_ttl", "p_timings"}
                if self.fail == "ghost_issue_limited":
                    self.fail = None
                    return reply({"error": "limited"})
                assert row["row"]["state"] == "ready" and row["manifest"]["raw_sha256"] == body["p_raw_sha"]
                assert "p_timings" in body and all(set(w) == {"progress", "misses"} for w in body["p_timings"])
                session = row["session"]
                words = {w["id"]: w for w in row["words"]}
                copy = {k: session[k] for k in ("discipline", "date", "elapsed", "score", "anwpm", "nwpm", "nAccuracy", "m")}
                copy.update(version=1, words=[])
                for result, timing in zip(row["results"], body["p_timings"], strict=True):
                    word = words[result["wordId"]]
                    copy["words"].append(dict(**{k: word[k] for k in ("text", "reading", "version", "min")},
                                             units=len(word["reading"]), k=result["k"], m=result["m"],
                                             **{k: result[k] - session["start"] for k in ("displayAt", "firstAttemptAt", "lastCorrectAt")}, **timing))
                code = "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(12))
                summary = {k: copy[k] for k in ("discipline", "date", "score", "anwpm", "nAccuracy")}
                summary.update(id=secrets.token_hex(16), count=len(copy["words"]),
                               name=self.profiles.get(uid, "テストプレーヤー"), expiresAt=None if body["p_ttl"] == "forever" else "2099-01-01T00:00:00Z")
                self.ghosts[code] = dict(code=code, key=key, summary=summary, data=copy)
                return reply(dict(code=code, summary=summary))
            if name == "ghost_list":
                return reply([dict(code=g["code"],summary=g["summary"]) for g in self.ghosts.values() if g["key"][0] == uid])
            if name == "ghost_fetch":
                assert set(body) == {"p_code", "p_download"}
                g = self.ghosts.get(body["p_code"])
                expiry = g["summary"]["expiresAt"] if g else None
                if (not g or self.records.get(g["key"], {}).get("row", {}).get("state") != "ready" or
                        (expiry and datetime.fromisoformat(expiry) <= datetime.now(timezone.utc))):
                    return reply({"error": "unavailable"})
                return reply(dict(summary=g["summary"], data=g["data"]) if body["p_download"] else dict(summary=g["summary"]))
            if name == "ghost_revoke":
                self.ghosts = {k:g for k,g in self.ghosts.items() if not (g["key"][0] == uid and g["summary"]["id"] == body["p_id"])}
                return reply(None, 204)
            if name == "list_plays":
                rows = [r["row"] for (owner, _), r in self.records.items() if owner == uid]
                return reply({"rows": rows[body["p_offset"]:body["p_offset"]+25], "total": len(rows),
                              "saved": sum(r["state"] == "ready" for r in rows), "cloud_enabled": self.consent[uid],
                              "display_name": self.profiles.get(uid), "last_saved": next((r["saved_at"] for r in rows if r["state"] == "ready"), None)})
            if name == "sync_changes":
                self.cursors.append((uid,body['p_after']))
                if body['p_after'] == self.failed_cursor:
                    self.failed_cursor = None
                    return route.abort('internetdisconnected')
                rows = []
                for record, marker in self.markers.items():
                    if record[0] != uid or marker['revision'] <= body['p_after']:
                        continue
                    ready = self.records.get(record) if marker['state'] == 'ready' else None
                    summary = dict(ready['row']) if ready else dict.fromkeys(('source_id', 'played_ms', 'mode', 'discipline', 'status', 'score', 'saved_at'))
                    for field in ('compressed_bytes', 'raw_sha256', 'meta_sha256'):
                        summary[field] = ready['manifest'][field] if ready else None
                    rows.append({**summary, **marker,
                                 'purge_local':marker['state'] == 'deleted' and marker['purge_local']})
                active = [r for (owner, _), r in self.records.items() if owner == uid and r['row']['state'] == 'ready']
                return reply(dict(rows=sorted(rows, key=lambda item: item['revision'])[:100], consent=self.consent[uid],
                                  ready=len(active), bytes=sum(r['manifest']['compressed_bytes'] for r in active)))
            if name == "set_profile":
                self.profiles[uid] = body["p_name"]
                return reply(None, 204)
            if name == "cloud_consent":
                self.consent[uid] = body["p_enabled"]
                return reply(None, 204)
            if name == "prepare_play":
                self.prepare_ids.append(key)
                if not self.consent[uid]:
                    return reply({'code': '42501', 'message': 'cloud consent required'}, 403)
                if self.fail in ('quota', 'auth'):
                    error, self.fail = self.fail, None
                    return reply({'code': 'quota_exceeded'} if error == 'quota' else {}, 507 if error == 'quota' else 401)
                if key in self.markers and self.markers[key]['state'] != 'ready':
                    return reply({'code': '55000', 'message': 'play permanently deleted'}, 400)
                if row:
                    assert row["manifest"]["raw_sha256"] == body["p_manifest"]["raw_sha256"]
                    return reply(row["row"]["state"])
                summary = body["p_session"]
                self.records[key] = {"session": summary, "words": body["p_words"], "results": body["p_results"], "manifest": body["p_manifest"],
                                     "row": {"id": key[1], "source_id": summary["id"], "played_ms": summary["date"], "state": "pending",
                                             "mode": summary["mode"], "discipline": summary["discipline"], "score": summary["score"],
                                             "status": summary["status"], "saved_at": None}}
                return reply("pending")
            if name == "finish_play":
                if self.fail == "finish":
                    self.fail = None
                    return reply({}, 500)
                assert len(self.files[key]) == body["p_compressed_bytes"]
                row["manifest"]["compressed_bytes"] = body["p_compressed_bytes"]
                row["row"].update(state="ready", saved_at="2026-12-02T00:00:00Z")
                self.mark(key, 'ready')
                return reply(None, 204)
            if name == "get_play":
                return reply({k: v for k, v in row.items() if k != "row"} if row and row["row"]["state"] == "ready" else None)
            if name in ('begin_delete', 'sync_delete'):
                if row:
                    row['row']['state'] = 'deleting'
                    self.mark(key, 'deleting', body.get('p_purge', False))
                elif name == 'sync_delete':
                    self.mark(key, 'deleted', body.get('p_purge', False))
                return reply(bool(row))
            if name == "finish_delete":
                if self.fail in ('delete','delete-stuck'):
                    if self.fail == 'delete':
                        self.fail = None
                    return reply({}, 500)
                assert key not in self.files
                self.records.pop(key, None)
                if row:
                    self.mark(key, 'deleted')
                return reply(None, 204)
        if path.startswith("/storage/v1/object/"):
            if method == "DELETE":
                owner, filename = body["prefixes"][0].split("/")
            else:
                owner, filename = path.rsplit("/", 2)[-2:]
            key = (owner, filename.removesuffix(".json.gz"))
            if owner != uid:
                return reply({"code": "AccessDenied"}, 403)
            if method == "POST":
                if self.fail == "upload":
                    self.fail = None
                    return route.abort("internetdisconnected")
                if key in self.files:
                    return reply({"error": "Duplicate", "statusCode": "409"}, 400)
                assert req.headers.get("x-upsert") == "false"
                blob = req.post_data_buffer
                assert json.loads(gzip.decompress(blob))["version"] == 1
                self.files[key] = blob
                return reply({"Key": path})
            if method == "GET":
                return reply(self.files[key]) if key in self.files else reply({"code": "NoSuchKey"}, 404)
            if method == "DELETE":
                self.files.pop(key, None)
                return reply([])
        raise AssertionError((method, path))


def sign_in(page, email, password):
    form = page.locator("#cloud-login")
    form.locator("[name=email]").fill(email)
    form.locator("[name=password]").fill(password)
    form.get_by_role("button", name="ログイン").click()


def action(page, name):
    return page.locator(f'[data-cloud="{name}"]')


def run(browser, url, folder):
    mock = MockCloud()
    context = browser.new_context(accept_downloads=True)
    context.route(HOST + "/**", mock.handle)
    context.on("dialog", lambda dialog: dialog.accept())
    page = context.new_page()
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.goto(url)
    go(page, "settings")
    page.locator("#countdown").select_option("0")
    page.locator("#settings-save").click()
    expect(page.locator("#notice")).to_contain_text("設定を保存しました")
    go(page, "home")
    select_competition(page, "simple")
    page.locator("#begin").click()
    complete_fast(page)
    go(page, "settings")
    local = export_backup(page, folder / "local.json")
    assert len(local["plays"]) == 1 and not mock.calls
    go(page, "account")
    sign_in(page, mock.users[A]["email"], secrets.token_hex(10))
    expect(page.locator("#cloud-message")).to_contain_text("メールアドレスまたはパスワード")
    page.goto(url + "#account&token_hash=" + mock.invite + "&type=invite")
    expect(page.get_by_text("招待を承認して登録")).to_be_visible()
    assert "token_hash" not in page.url
    action(page, "verify").click()
    expect(page.locator("#cloud-password")).to_be_visible()
    original = secrets.token_hex(12)
    page.locator("#cloud-password input").fill(original)
    page.locator("#cloud-password button").click()
    expect(page.locator("#cloud-message")).to_contain_text("パスワードを保存しました")
    expect(page.locator("#cloud-identity")).to_contain_text("メール確認済み")
    expect(action(page, "upload")).to_have_count(0)
    page.reload()
    expect(page.locator("#cloud-identity")).to_contain_text(mock.users[A]["email"])
    name = '<img src=x onerror=alert(1)>'
    page.locator("#cloud-profile input").fill(name)
    page.locator("#cloud-profile button").click()
    expect(page.locator("#cloud-profile input")).to_have_value(name)
    expect(page.locator("#cloud-panel img")).to_have_count(0)
    action(page, "consent").click()
    expect(page.locator("#cloud-message")).to_have_text("クラウド保存を有効にしました。")

    mock.fail = "upload"
    action(page, "upload").click()
    expect(page.locator("#cloud-message")).to_contain_text("通信できません")
    assert len(mock.records) == 1 and not mock.files
    action(page, "refresh").click()
    expect(page.get_by_role("cell", name="保存途中")).to_be_visible()
    mock.fail = "finish"
    page.get_by_role("button", name="保存を再試行").click()
    expect(page.locator("#cloud-message")).to_contain_text("HTTP 500")
    assert len(mock.files) == 1
    page.get_by_role("button", name="保存を再試行").click()
    expect(page.get_by_role("cell", name="保存済み")).to_be_visible()
    action(page, "upload").click()
    expect(page.locator("#cloud-message")).to_contain_text("このプレーは保存済みです")
    assert len(mock.records) == 1 and len(mock.files) == 1
    with page.expect_download() as info:
        action(page, "export").click()
    downloaded = folder / "download.json"
    info.value.save_as(downloaded)
    assert json.loads(downloaded.read_text(encoding="utf8")) == local
    action(page, "replay").click()
    expect(page.locator("#pb-japanese")).to_be_visible()
    page.locator("#pb-event-next").click()
    expect(page.locator("#pb-event")).to_contain_text("keydown")
    print("PASS invite, confirmation, sign-in error, session persistence, opt-in, interrupted gzip upload/finish, retry, exact export and replay")

    other = context.new_page()
    other.goto(url + "#account")
    expect(other.locator("#cloud-identity")).to_contain_text(mock.users[A]["email"])
    action(other, "logout").click()
    expect(other.locator("#cloud-login")).to_be_visible()
    expect(page.locator("#pb-japanese")).to_have_count(0)
    sign_in(other, mock.users[B]["email"], mock.passwords[B])
    expect(other.locator("#cloud-identity")).to_contain_text(mock.users[B]["email"])
    expect(other.get_by_text("クラウドのプレーはありません。")).to_be_visible()
    expect(other.locator("#cloud-profile input")).to_have_value("")
    expect(action(other, "export")).to_have_count(0)
    action(other, "logout").click()
    expect(other.locator("#cloud-login")).to_be_visible()
    other.locator("summary").filter(has_text="パスワード再設定").click()
    other.locator("#cloud-recover input").fill(mock.users[A]["email"])
    other.locator("#cloud-recover button").click()
    expect(other.locator("#cloud-message")).to_contain_text("再設定メール")
    other.goto(url + "#account&token_hash=" + mock.recovery + "&type=recovery")
    action(other, "verify").click()
    expect(other.locator("#cloud-password")).to_be_visible()
    other.locator("#cloud-password input").fill(secrets.token_hex(12))
    other.locator("#cloud-password button").click()
    expect(other.get_by_role("cell", name="保存済み")).to_be_visible()
    mock.fail = "delete"
    action(other, "delete").click()
    expect(other.locator("#cloud-message")).to_contain_text("HTTP 500")
    assert not mock.files and len(mock.records) == 1
    action(other, "refresh").click()
    expect(other.get_by_role("cell", name="削除途中")).to_be_visible()
    action(other, "delete").click()
    expect(other.get_by_text("クラウドのプレーはありません。")).to_be_visible()
    assert not mock.records and not errors, errors
    action(other, 'logout').click()
    expect(other.locator('#cloud-login')).to_be_visible()
    go(other, "settings")
    assert export_backup(other, folder / "after-delete.json") == local
    print("PASS log-out and account switch across tabs, recovery, interrupted deletion and local data retention")


if __name__ == "__main__":
    assert "typing-lab-test.supabase.co" in APP.read_text(encoding="utf8"), "Build with the test Supabase URL and a dummy publishable key."
    with sync_playwright() as pw, tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        (folder / "typing-lab").mkdir()
        shutil.copyfile(APP, folder / "typing-lab" / "index.html")
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_PATH"), headless=True, args=["--no-sandbox"])
        handler = functools.partial(StaticHandler, directory=tmp)
        with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                run(browser, f"http://127.0.0.1:{server.server_port}/typing-lab/", folder)
            finally:
                server.shutdown()
                thread.join()
                browser.close()
