#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""피클 초대 코드 accepting 상태 확인 스크립트 (0원 · 표준 라이브러리만 사용).

codes.json의 모든 pickle 코드에 대해 `https://pickle.com/i/{code}` 공개 페이지를
직렬로(기본 2초 간격) GET 해서, HTML 안의
    <script id="invite-link-data" type="application/json"> ... </script>
에서 invite.accepting (true / false) 만 읽어 codes.json을 갱신한다.

- 개인정보 최소 수집: inviter_name 등 다른 값은 읽지도, 저장하지도 않는다.
- 일시적 네트워크 오류 시 기존 값을 유지한다(거짓 마감으로 숨기지 않음).
- 파일 내용이 실제로 달라졌을 때만 기록한다(호출 측 워크플로가 git diff로 커밋 여부를 판단).
- 과도한 요청 금지: 요청 간격은 1.5초 미만으로 설정할 수 없다.

사용:
    python3 scripts/check_invites.py                 # codes.json 갱신
    python3 scripts/check_invites.py --dry-run       # 기록 없이 결과만 출력
종료 코드: 0 = 모두 성공, 1 = 일부 실패(성공분은 기록), 2 = 전부 실패(기록 없음)
"""
import argparse
import datetime
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from pathlib import Path

KST = datetime.timezone(datetime.timedelta(hours=9))
DEFAULT_URL_TEMPLATE = "https://pickle.com/i/{code}"
ALLOWED_HOST_SUFFIX = "pickle.com"
MIN_INTERVAL_SEC = 1.5
CODE_RE = re.compile(r"^[A-Z0-9-]{6,24}$")
USER_AGENT = (
    "PickleInviteBoardChecker/1.0 "
    "(+https://github.com/kimhyojin0701-lang/pickle-invite-board; "
    "public invite status check, 3x/day)"
)


class InviteLinkDataParser(HTMLParser):
    """<script id="invite-link-data" type="application/json"> 본문만 추출."""

    def __init__(self):
        super().__init__(convert_charrefs=False)
        self._inside = False
        self._buf = []
        self.raw = None

    def handle_starttag(self, tag, attrs):
        if tag != "script":
            return
        attr_map = {k.lower(): (v or "") for k, v in attrs}
        if attr_map.get("id") == "invite-link-data":
            self._inside = True
            self._buf = []

    def handle_data(self, data):
        if self._inside:
            self._buf.append(data)

    def handle_endtag(self, tag):
        if tag == "script" and self._inside:
            self._inside = False
            self.raw = "".join(self._buf)


def now_kst_iso():
    return datetime.datetime.now(KST).replace(microsecond=0).isoformat()


def extract_accepting(html_text):
    """HTML 문자열에서 invite.accepting(bool) 또는 None을 돌려준다."""
    parser = InviteLinkDataParser()
    parser.feed(html_text)
    parser.close()
    if not parser.raw:
        return None, "invite-link-data 없음"
    try:
        data = json.loads(parser.raw)
    except Exception:
        return None, "invite-link-data JSON 파싱 실패"
    invite = data.get("invite")
    if not isinstance(invite, dict):
        return None, "invite 객체 없음(초대 무효 가능)"
    accepting = invite.get("accepting")
    if isinstance(accepting, bool):
        return accepting, "ok"
    return None, "accepting 값이 boolean이 아님"


def fetch_accepting(code, url_template, timeout, allowed_host=ALLOWED_HOST_SUFFIX):
    """단일 코드를 GET 해서 (accepting, reason) 을 돌려준다. 네트워크 오류는 raise."""
    url = url_template.format(code=urllib.parse.quote(code))
    req = urllib.request.Request(
        url,
        headers={"User-Agent": USER_AGENT, "Accept": "text/html"},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=timeout) as res:
        status = getattr(res, "status", 200)
        final_host = urllib.parse.urlparse(res.geturl()).hostname or ""
        body = res.read().decode("utf-8", "replace")
    if status != 200:
        return None, "HTTP %s" % status
    if not (final_host == allowed_host or final_host.endswith("." + allowed_host)):
        return None, "다른 호스트로 이동됨: %s" % final_host
    return extract_accepting(body)


def write_github_output(values):
    path = os.environ.get("GITHUB_OUTPUT")
    if not path:
        return
    try:
        with open(path, "a", encoding="utf-8") as fh:
            for k, v in values.items():
                fh.write("%s=%s\n" % (k, v))
    except OSError:
        pass


def write_step_summary(lines):
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    try:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write("\n".join(lines) + "\n")
    except OSError:
        pass


def main():
    parser = argparse.ArgumentParser(description="피클 초대 코드 accepting 상태 확인")
    parser.add_argument(
        "--file",
        default=str(Path(__file__).resolve().parent.parent / "codes.json"),
        help="갱신할 codes.json 경로 (기본: 저장소 루트)",
    )
    parser.add_argument(
        "--interval",
        type=float,
        default=2.0,
        help="요청 간 최소 간격(초). 1.5 미만은 허용하지 않음 (기본 2.0)",
    )
    parser.add_argument("--timeout", type=float, default=20.0, help="요청 타임아웃(초)")
    parser.add_argument(
        "--url-template",
        default=DEFAULT_URL_TEMPLATE,
        help="테스트용 URL 템플릿 (기본: %s)" % DEFAULT_URL_TEMPLATE,
    )
    parser.add_argument(
        "--allowed-host",
        default=ALLOWED_HOST_SUFFIX,
        help="응답 최종 호스트 허용값 (기본: %s · 테스트용으로만 낮추기)" % ALLOWED_HOST_SUFFIX,
    )
    parser.add_argument("--dry-run", action="store_true", help="파일을 쓰지 않고 결과만 출력")
    args = parser.parse_args()

    if args.interval < MIN_INTERVAL_SEC:
        print(
            "[check_invites] --interval 은 %.1f초 이상이어야 합니다(과도한 요청 금지)." % MIN_INTERVAL_SEC,
            file=sys.stderr,
        )
        return 2

    path = Path(args.file)
    try:
        original_text = path.read_text(encoding="utf-8")
        data = json.loads(original_text)
    except Exception as exc:
        print("[check_invites] codes.json 을 읽지 못했습니다: %s" % exc, file=sys.stderr)
        return 2

    codes = data.get("codes")
    if not isinstance(codes, list):
        print("[check_invites] codes 배열이 없습니다.", file=sys.stderr)
        return 2

    targets = [
        item
        for item in codes
        if isinstance(item, dict)
        and item.get("service") == "pickle"
        and isinstance(item.get("code"), str)
        and CODE_RE.match(item["code"])
    ]

    run_iso = now_kst_iso()
    checked = 0
    failed = 0
    accepting_changed = False
    summary_lines = ["### 초대 코드 accepting 확인 (%s KST)" % run_iso.replace("T", " ")[:16], ""]

    first = True
    for item in targets:
        code = item["code"]
        if not first:
            time.sleep(args.interval)
        first = False
        old_value = item.get("accepting")
        try:
            new_value, reason = fetch_accepting(code, args.url_template, args.timeout, args.allowed_host)
        except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError) as exc:
            failed += 1
            print("[ERR] %s 요청 실패: %s (기존 값 유지: %r)" % (code, exc, old_value))
            print("::warning title=check_invites::%s 요청 실패 — 기존 값 유지 (%s)" % (code, str(exc)[:120]))
            summary_lines.append("- `%s` — 요청 실패(기존 값 유지): %s" % (code, str(exc)[:120]))
            continue

        checked += 1
        if new_value != old_value:
            accepting_changed = True
            print(
                "[CHG] %s accepting: %r -> %r checked_at=%s"
                % (code, old_value, new_value, run_iso)
            )
            summary_lines.append(
                "- `%s` — **accepting %r → %r** (%s)" % (code, old_value, new_value, reason)
            )
        else:
            print("[OK]  %s accepting=%r (변경 없음, %s)" % (code, new_value, reason))
            summary_lines.append("- `%s` — accepting `%r` (%s)" % (code, new_value, reason))

        item["accepting"] = new_value
        item["checked_at"] = run_iso

    if checked > 0:
        data["generated_at"] = run_iso

    new_text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    file_changed = checked > 0 and new_text != original_text

    if file_changed and not args.dry_run:
        path.write_text(new_text, encoding="utf-8")
        print("[write] %s 갱신 완료 (file_changed=true)" % path)

    exit_code = 0 if failed == 0 else (1 if checked > 0 else 2)
    write_github_output(
        {
            "accepting_changed": "true" if accepting_changed else "false",
            "file_changed": "true" if file_changed else "false",
            "checked": str(checked),
            "failed": str(failed),
            "run_at": run_iso,
        }
    )
    summary_lines.append("")
    summary_lines.append(
        "확인 %d개 · 실패 %d개 · accepting 변경 %s · 파일 변경 %s"
        % (checked, failed, "있음" if accepting_changed else "없음", "있음" if file_changed else "없음")
    )
    write_step_summary(summary_lines)

    print(
        "[check_invites] checked=%d failed=%d accepting_changed=%s file_changed=%s"
        % (checked, failed, str(accepting_changed).lower(), str(file_changed).lower())
    )
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
