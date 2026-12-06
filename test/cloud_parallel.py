"""Run sync concurrency tests against a fresh native PostgreSQL cluster (Unix/WSL)."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from uuid import UUID

ROOT = Path(__file__).resolve().parents[1]
MIGRATIONS = ROOT / "supabase" / "migrations"
A = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa"
B = "bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb"
C = "cccccccc-cccc-4ccc-cccc-cccccccccccc"
GATE = 6120400061


def play_id(n):
    return str(UUID(int=n, version=4))


def source_key(source):
    data = bytearray(hashlib.sha256(("typing-lab-play-v1:" + source).encode()).digest()[:16])
    data[6] = (data[6] & 15) | 128
    data[8] = (data[8] & 63) | 128
    return str(UUID(bytes=bytes(data)))


def literal(value):
    return "'" + value.replace("'", "''") + "'"


def prepare(id, source=None, with_word=False):
    meta = json.dumps(dict(id=source or id, date=1000, mode="custom", status="complete",
                           gameVersion="0.6.0", scoreVersion="2", romanVersion="1", score=123))
    manifest = json.dumps(dict(raw_sha256="a"*64, meta_sha256="b"*64, format_version=1, raw_bytes=140, event_count=18))
    words = json.dumps([dict(id='word:example',text='例文',reading='れいぶん',min=8,version='example')]) if with_word else '[]'
    rows = json.dumps([dict(sessionId=source or id,wordId='word:example',order=0,n=8)]) if with_word else '[]'
    return f"select public.typing_lab_prepare_play('{id}',{literal(meta)},{literal(words)},{literal(rows)},{literal(manifest)});"


def insert_object(owner, id):
    return ("insert into storage.objects values ('typing-lab-logs',"
            f"'{owner}/{id}.json.gz','{owner}','{{\"size\":42,\"mimetype\":\"application/gzip\"}}');")


def remove_object(owner, id):
    return f"delete from storage.objects where bucket_id='typing-lab-logs' and name='{owner}/{id}.json.gz';"


class Database:
    def __init__(self, bin_path, socket):
        self.args = [str(bin_path/"psql"), "-XqAt", "-v", "ON_ERROR_STOP=1", "-h", str(socket), "-U", "postgres", "-d", "postgres"]

    @staticmethod
    def identity(owner, role):
        return (f"set role {role}; set request.jwt.claim.sub = '{owner or ''}'; " if role else "")

    def run(self, sql, owner=None, role=None, actor="", error=None):
        command = self.identity(owner, role or ("authenticated" if owner else None)) + sql
        result = subprocess.run(self.args, input=command, text=True, encoding="utf-8", capture_output=True,
                                env={**os.environ, "PGAPPNAME": actor}, timeout=25)
        if error is not None:
            assert result.returncode and error in result.stderr, result.stderr
            return result.stderr
        assert not result.returncode, (actor, result.stderr)
        return result.stdout.strip()

    @contextmanager
    def gate(self):
        with subprocess.Popen(self.args, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              text=True, encoding="utf-8") as process:
            process.stdin.write(f"begin; select pg_advisory_xact_lock({GATE});\n\\echo held\n")
            process.stdin.flush()
            for line in process.stdout:
                if line.strip() == "held":
                    break
            else:
                raise AssertionError("gate closed prematurely")
            try:
                yield
            finally:
                process.stdin.write("commit;\n\\q\n")
                process.stdin.flush()
                assert process.wait(timeout=10) == 0

    def waiting(self, actor, event="Lock"):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            if self.run(f"select wait_event_type from pg_stat_activity where application_name='{actor}';") == event:
                return
            time.sleep(.025)
        raise AssertionError(f"{actor} did not wait for {event}")

    def feed(self, owner, cursor=0):
        return json.loads(self.run(f"select public.typing_lab_sync_changes({cursor});", owner))

    def pending(self, n, owner=A, source=None, file=True):
        id = play_id(n)
        assert self.run(prepare(id, source), owner) == "pending"
        if file:
            self.run(insert_object(owner, id), owner)
        return id


def finish(id):
    return f"select public.typing_lab_finish_play('{id}',42);"


def delete(id, purge=True):
    return f"select public.typing_lab_sync_delete('{id}',{str(purge).lower()});"


def end_delete(id):
    return f"select public.typing_lab_finish_delete('{id}');"


def revision_rows(db, owner):
    return {row["id"]: row for row in db.feed(owner)["rows"]}


def apply_while_old_clients_write(db, migration, before):
    old_save = db.pending(1)
    old_delete = db.pending(2, B)
    db.run(finish(old_delete), B)
    source = "legacy/旧ローカルID"
    alias = db.pending(3, C, source)
    db.run(finish(alias), C)

    at = "create function typing_lab_internal.track_log()"
    assert migration.count(at) == 1
    stopped_after_backfill = migration.replace(at, f"select pg_advisory_xact_lock({GATE});\n" + at, 1)
    with ThreadPoolExecutor(3) as workers:
        with db.gate():
            applying = workers.submit(db.run, stopped_after_backfill, actor="migration")
            db.waiting("migration")
            saving = workers.submit(db.run, finish(old_save), A, actor="migration-save")
            removing = workers.submit(db.run,
                f"begin; select public.typing_lab_begin_delete('{old_delete}');"
                + remove_object(B, old_delete) + end_delete(old_delete) + "commit;", B, actor="migration-delete")
            if before:
                saving.result(timeout=7)
                removing.result(timeout=7)
            else:
                db.waiting("migration-save")
                db.waiting("migration-delete")
        applying.result()
        saving.result()
        removing.result()

    a, b = revision_rows(db, A), revision_rows(db, B)
    if before:
        assert old_save not in a and b[old_delete]["state"] == "ready"
        print("REPRO old save missing and old delete left as ready when they commit during backfill")
    else:
        assert a[old_save]["state"] == "ready" and b[old_delete]["state"] == "deleted"
        assert revision_rows(db, C)[alias]["source_id"] == source
        print("PASS backfill preserved old ready, concurrent old save and delete recorded")
    return alias, source


def commit_order(db, before):
    earlier, direct, legacy = [db.pending(n) for n in (10, 11, 12)]
    other = db.pending(13, B)
    initial = max(revision_rows(db, A).values(), key=lambda row: row["revision"])["revision"] if db.feed(A)["rows"] else 0
    with ThreadPoolExecutor(3) as workers:
        with db.gate():
            first = workers.submit(db.run, "begin;" + finish(earlier)
                + f"select pg_advisory_xact_lock({GATE});commit;", A, actor="first-a")
            db.waiting("first-a")
            second = workers.submit(db.run,
                "update public.typing_lab_log_files set state='ready',compressed_bytes=42,saved_at=now()"
                f" where user_id='{A}' and session_id='{direct}';", actor="trigger-a")
            legacy_write = workers.submit(db.run, finish(legacy), A, actor="legacy-a")
            db.waiting("legacy-a")
            db.run(finish(other), B)
            other_revision = revision_rows(db, B)[other]["revision"]
            if before:
                second.result(timeout=7)
                visible = db.feed(A, initial)["rows"]
                assert [r["id"] for r in visible] == [direct]
                observed = visible[0]["revision"]
            else:
                db.waiting("trigger-a")
                assert not db.feed(A, initial)["rows"]
        first.result()
        second.result()
        legacy_write.result()

    revisions = revision_rows(db, A)
    assert revisions[earlier]["revision"] < other_revision
    if before:
        assert revisions[earlier]["revision"] < observed
        assert earlier not in {row["id"] for row in db.feed(A, observed)["rows"]}
        print("REPRO same-owner direct trigger advances the cursor before earlier commit")
    else:
        assert revisions[earlier]["revision"] < min(revisions[id]["revision"] for id in (direct, legacy))
        assert other not in revisions
        retry = db.pending(14)
        cursor = max(row['revision'] for row in revisions.values())
        db.run('begin;' + finish(retry) + 'rollback;', A)
        assert not db.feed(A,cursor)['rows']
        db.run(finish(retry), A)
        resumed, = db.feed(A,cursor)['rows']
        assert resumed['id'] == retry and resumed['revision'] > cursor + 1
        print("PASS same-owner legacy RPC and privileged trigger serialize until commit; other owner progresses independently")


def deletion(db, alias, source, before):
    missing = play_id(20)
    assert db.run(delete(missing), A) == "f"
    if before:
        assert db.run(prepare(missing), A) == "pending"
        db.run(delete(alias, False) + remove_object(C, alias) + end_delete(alias), C)
        assert db.run(prepare(play_id(21), source), C) == "pending"
        print("REPRO missing-ID deletion and legacy source under a different play ID permit resurrection")
        return
    assert revision_rows(db, A)[missing]["state"] == "deleted"
    db.run(prepare(missing), A, error="play permanently deleted")
    db.run(prepare(play_id(21), missing), A, error="play permanently deleted")

    db.run(prepare(source_key(source), source), C, error='duplicate key')
    db.run(delete(alias, False) + remove_object(C, alias) + end_delete(alias), C)
    marker = revision_rows(db, C)[alias]
    assert marker["source_key"] == source_key(source) and not marker["purge_local"]
    for id in (alias, source_key(source), play_id(21)):
        db.run(prepare(id, source), C, error="play permanently deleted")
    legitimate = source_key("legacy/別のID")
    assert db.run(prepare(legitimate, "legacy/別のID"), C) == "pending"
    db.run(prepare(play_id(22), "unique but noncanonical"), C, error="play ID does not match source")

    reserved = db.pending(23, file=False)
    with ThreadPoolExecutor(2) as workers:
        with db.gate():
            removing = workers.submit(db.run, "begin;" + delete(reserved)
                + f"select pg_advisory_xact_lock({GATE});commit;", A, actor="reserve")
            db.waiting("reserve")
            upload = workers.submit(db.run, insert_object(A, reserved), A, actor="upload", error="row-level security")
            db.waiting("upload")
        removing.result()
        upload.result()
    deleting = revision_rows(db, A)[reserved]
    assert deleting["state"] == "deleting" and not deleting["purge_local"]
    db.run(end_delete(reserved), A)
    terminal = revision_rows(db, A)[reserved]
    assert terminal["state"] == "deleted" and terminal["purge_local"] and terminal["revision"] > deleting["revision"]

    incoming = db.pending(24, file=False)
    with ThreadPoolExecutor(2) as workers:
        with db.gate():
            upload = workers.submit(db.run, "begin;" + insert_object(A, incoming)
                + f"select pg_advisory_xact_lock({GATE});commit;", A, actor="upload-first")
            db.waiting("upload-first")
            removing = workers.submit(db.run, delete(incoming), A, actor="delete-after-upload")
            db.waiting("delete-after-upload")
        upload.result()
        assert removing.result() == "t"
    db.run(end_delete(incoming), A, error="log deletion incomplete")
    assert not revision_rows(db, A)[incoming]["purge_local"]
    db.run(remove_object(A,incoming) + end_delete(incoming), A)
    assert revision_rows(db, A)[incoming]["purge_local"]
    db.run(prepare(incoming), A, error="play permanently deleted")
    print("PASS pending/missing deletion, both upload races, failure/retry, stale IDs and source aliases")


def permissions_and_pages(db):
    sizes = []
    for owner, start in ((A, 1000), (B, 1200)):
        db.run("".join(delete(play_id(n), False) for n in range(start,start+105)), owner)
        pages, cursor = [], 0
        while True:
            rows = db.feed(owner, cursor)["rows"]
            pages.append(len(rows))
            if rows:
                revisions = [row["revision"] for row in rows]
                assert revisions == sorted(set(revisions)) and all(rev > cursor for rev in revisions)
                cursor = revisions[-1]
            if len(rows) < 100:
                break
        sizes.append(pages)
    assert all(p[0] == 100 and p[1] >= 5 for p in sizes)
    assert db.run(f"select count(*) from public.typing_lab_sync where user_id='{B}';", A) == "0"
    db.run("select public.typing_lab_sync_changes(0);", role="anon", error="permission denied")
    db.run("select typing_lab_internal.lock_owner(null);", A, error="permission denied")
    db.run("select typing_lab_internal.mark_sync(null,null,'deleted');", A, error="permission denied")
    db.run("select typing_lab_internal.cloud_play_key('example');", A, error="permission denied")
    assert db.run(f"select count(*) from storage.objects where owner_id='{B}';", A) == "0"
    live = play_id(1500)
    assert db.run(prepare(live, with_word=True), B) == 'pending'
    db.run(insert_object(B,live) + finish(live) + "select public.typing_lab_set_profile('B');", B)
    assert db.run(f"select count(*) from public.typing_lab_word_results where user_id='{B}';") == '1'
    assert db.run(f"select count(*) from public.typing_lab_problems where user_id='{B}';") == '1'
    db.run(f"delete from storage.objects where owner_id='{B}'; delete from auth.users where id='{B}';")
    for name in ("profiles","consents","sessions","problems","word_results","log_files","sync"):
        assert db.run(f"select count(*) from public.typing_lab_{name} where user_id='{B}';") == "0"
    db.run("select public.typing_lab_sync_changes(0);", B, error="confirmed account required")
    assert db.feed(A)["rows"]
    print(f"PASS paged and owner-scoped feed {sizes}, internal authorization and account cascade")



def ghost_issue_rate(db):
    db.run((MIGRATIONS / "202612020003_typing_lab_ghosts.sql").read_text(encoding="utf8"))
    source = play_id(862001)
    session = dict(id=source, date=1000, mode="competition", status="complete", discipline="long",
                   gameVersion="0.6.1", competitionVersion="1", romanVersion="1", scoreVersion="2",
                   goal=dict(unit="questions", value=2), sources=[dict(mode="long", version="fixture", standard=True)],
                   start=1000.25, elapsed=600.0, score=100, anwpm=100, nwpm=200, nAccuracy=1, m=0)
    words = [dict(id=f"word:{i}", text=str(i), reading="あい", min=2, version="fixture", questionMode="long") for i in range(2)]
    results = [dict(sessionId=source, wordId=w["id"], order=i, n=2, k=2, m=0, complete=True,
                    displayAt=1000.25+300*i, firstAttemptAt=1100.25+300*i, lastCorrectAt=1300.25+300*i)
               for i,w in enumerate(words)]
    manifest = dict(raw_sha256="e"*64,meta_sha256="b"*64,format_version=1,raw_bytes=140,event_count=8)
    fields = ",".join(literal(json.dumps(value)) for value in (session,words,results,manifest))
    assert db.run(f"select public.typing_lab_prepare_play('{source}',{fields});", A) == "pending"
    db.run(insert_object(A,source), A)
    db.run(finish(source), A)

    timing = [dict(progress=[[100+300*i,1],[300+300*i,2]],misses=[]) for i in range(2)]
    tampered = [{**timing[0], "key":"unexpected"}, timing[1]]

    def issue(owner=A, id=source, ttl="7d", payload=timing, actor=""):
        args = f"'{id}','{manifest['raw_sha256']}',{literal(ttl)},{literal(json.dumps(payload))}"
        return json.loads(db.run(f"select public.typing_lab_ghost_issue({args});", owner, actor=actor))

    assert issue(id=play_id(862002)) == {"error":"source-unavailable"}
    assert issue(ttl="invalid") == {"error":"invalid-issue"}
    for _ in range(29):
        assert issue(payload=tampered) == {"error":"invalid-issue"}

    # A queued valid request and a second connection compete for the final admission.
    with ThreadPoolExecutor(max_workers=3) as pool:
        with db.gate():
            primary = pool.submit(db.run, f"begin; select typing_lab_internal.lock_owner('{A}'); "
                                  f"select pg_advisory_xact_lock({GATE}); commit;", actor="ghost-rate-holder")
            db.waiting("ghost-rate-holder")
            first = pool.submit(issue, actor="ghost-rate-first")
            second = pool.submit(issue, actor="ghost-rate-second")
            db.waiting("ghost-rate-first")
            db.waiting("ghost-rate-second")
            assert issue(C) == {"error":"source-unavailable"}
        primary.result()
        packets = [first.result(), second.result()]
    assert sum("code" in packet for packet in packets) == 1, packets
    assert {"error":"limited"} in packets
    assert issue(payload=tampered) == {"error":"limited"}
    assert db.run(f"select hits from public.typing_lab_ghost_rate where user_id='{A}' and action='issue';") == "33"
    assert db.run(f"select hits from public.typing_lab_ghost_rate where user_id='{C}' and action='issue';") == "1"
    db.run(f"update public.typing_lab_ghost_rate set since=now()-interval '24 hours 1 second' where user_id='{A}' and action='issue';")
    assert "code" in issue()
    assert db.run(f"select hits from public.typing_lab_ghost_rate where user_id='{A}' and action='issue';") == "1"
    print("PASS ghost issue: rejected requests charged, last admission atomic on separate connections, per-account isolation, 24-hour reset")
    share = next(packet["summary"]["id"] for packet in packets if "code" in packet)
    db.run(f"update public.typing_lab_ghost_shares set expires_at=now()-interval '1 second' where id='{share}';")
    maintenance = (ROOT/"supabase"/"maintenance"/"purge_expired_ghost_payloads.sql").read_text(encoding="utf8")
    assert db.run(maintenance) == "1"
    assert db.run(maintenance) == "0"
    assert db.run("select count(*) from public.typing_lab_ghost_shares where payload is not null;") == "1"
    retained = db.run(f"select pg_column_size(g) from public.typing_lab_ghost_shares g where id='{share}' and payload is null;")
    print(f"PASS admin expiry cleanup: active row unaffected, expired code retained ({retained} B row excluding indexes)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pg-bin", type=Path, default=Path(shutil.which("initdb") or "initdb").parent)
    parser.add_argument("--before", type=Path, help="Reproduce the defects with a saved copy of the previous SQL")
    args = parser.parse_args()
    initial = MIGRATIONS / "202612020001_typing_lab_cloud.sql"
    migration = args.before or MIGRATIONS / "202612020002_typing_lab_sync.sql"
    with tempfile.TemporaryDirectory(prefix="typing-lab-pg-") as tmp:
        socket = Path(tmp)
        data = socket / "data"
        subprocess.run([args.pg_bin/"initdb", "-D", data, "-U", "postgres", "-A", "trust", "--no-locale", "-E", "UTF8"],
                       stdout=subprocess.DEVNULL, check=True)
        ctl = [args.pg_bin/"pg_ctl","-D",data,"-w"]
        port_options = f"-c listen_addresses='' -k {shlex.quote(tmp)}"
        subprocess.run([*ctl,"-l",socket/"server.log","-o",port_options,"start"],stdout=subprocess.DEVNULL,check=True)
        try:
            db = Database(args.pg_bin, socket)
            print(db.run("show server_version;"))
            db.run((ROOT/"test"/"cloud-fixture.sql").read_text(encoding="utf8"))
            db.run(initial.read_text(encoding="utf8"))
            db.run(f"insert into auth.users values ('{A}',now()),('{B}',now()),('{C}',now());")
            for owner in A,B,C:
                db.run("select public.typing_lab_cloud_consent(true);", owner)
            alias, source = apply_while_old_clients_write(db, migration.read_text(encoding="utf8"), args.before)
            commit_order(db, args.before)
            deletion(db, alias, source, args.before)
            if not args.before:
                permissions_and_pages(db)
                ghost_issue_rate(db)
        finally:
            subprocess.run([*ctl,"-m","fast","stop"],stdout=subprocess.DEVNULL,check=True)


if __name__ == "__main__":
    main()
