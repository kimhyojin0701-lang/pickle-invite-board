# 피클·뮤즈 초대 생존 보드 (비공식 커뮤니티 보드)

지금 열리는(가입 가능한) 피클·뮤즈 초대 코드만 모아 **1클릭 복사 · 직접 열기 · 생존 투표**를 제공하는 0원 정적 웹입니다.

- 라이브: <https://kimhyojin0701-lang.github.io/pickle-invite-board/>
- 호스팅: GitHub Pages (`gh-pages` 브랜치 루트 · `.nojekyll`) — `gh-pages`에 푸시하면 자동 게시됩니다.
- 피클(Pickle)·뮤즈(Muse) 공식 서비스가 아니며, 상표는 각 권리자에게 있습니다.

## 브랜치 구조

- `main`: 소스(사이트 파일·`scripts/check_invites.py`·README·워크플로)
- `gh-pages`: GitHub Pages가 게시하는 배포본(같은 정적 파일). 자동 accepting 갱신은 `gh-pages`의 `codes.json`에 커밋되면 `main`의 `codes.json`도 같이 맞춰집니다.

## 구성

| 파일 | 역할 |
|---|---|
| `index.html` · `styles.css` · `app.js` | 정적 보드 화면 (외부 스크립트·폰트·추적 0개) |
| `codes.json` | 공개 초대 페이지에서 `accepting:true`를 확인한 코드 목록 |
| `scripts/check_invites.py` | `https://pickle.com/i/{code}` 를 직렬(2초 간격) GET 해서 `<script id="invite-link-data">` 의 `invite.accepting` 만 읽어 `codes.json` 갱신 |
| `.github/workflows/check-invites.yml` | 하루 3회 06:30 / 12:30 / 20:30 KST (+ 수동 `workflow_dispatch`) 실행. `published/codes.json`(gh-pages)를 갱신하고, 변경이 있을 때만 `gh-pages`에 커밋·푸시한 뒤 `main`의 `codes.json`도 동기화 |
| `og-card.html` → `og-image.png` | 공유 미리보기 이미지 (1200×630) |

## 정직·공정 원칙

- 피클 초대 페이지는 남은 자리 숫자를 공개하지 않으므로 **추정 숫자를 표시하지 않습니다.** `열림 (accepting 확인)` / `마감` / `확인 대기`만 표시합니다.
- 운영자 코드(`7Q4BQQQXBNNR`, `LZJX5GPXS5BH`, `C24NG96ZWFWH`)는 **`accepting:true`로 확인된 열림 상태일 때만** `운영자` 배지 + 대가성 고지와 함께 노출하며, 그동안 목록 **최상단에 고정 순서**로 표시합니다. `accepting:false`로 마감이 확인되면 목록에서 빠집니다.
- `inviter_name` 등 초대자 개인정보는 읽지도, 저장하지도 않습니다.
- 코드는 `invite.accepting` 값만 갱신하며, 요청 실패 시 기존 값을 유지합니다(거짓 마감으로 숨기지 않음).

## Phase 1 제약 (서버 없음)

- 등록·투표·마감 신고는 **이 브라우저(localStorage)에만** 저장되며 다른 방문자와 합산되지 않습니다.
- 내 초대 코드는 등록 창에서 이 브라우저에 저장하거나 **[GitHub 이슈로 공용 등록 제안](https://github.com/kimhyojin0701-lang/pickle-invite-board/issues/new)**을 할 수 있습니다. 접수된 제안은 운영자가 공개 페이지의 `accepting:true`를 확인한 뒤 `codes.json`에 추가합니다.
- 마감 신고 2회 자동 숨김 규칙은 동작하지만, 서버 집계가 없어 실사용에서는 이 브라우저 기준으로만 적용됩니다.
- 다음 단계(Phase 2)에서 Cloudflare Worker + KV + Cron 같은 서버 집계를 붙이면 실시간 공용 등록·투표·삭제가 가능해집니다.

## 로컬에서 열기

```bash
python3 -m http.server 4781 --bind 127.0.0.1 --directory .
# 브라우저에서 http://127.0.0.1:4781/ 열기
```

상태 확인 스크립트만 따로 실행:

```bash
python3 scripts/check_invites.py --dry-run   # 기록 없이 확인
python3 scripts/check_invites.py             # codes.json 갱신 (요청 간 2초)
```

## 시간대 메모

GitHub Actions cron은 UTC 기준입니다.

| KST | UTC cron |
|---|---|
| 06:30 | `30 21 * * *` (전날) |
| 12:30 | `30 3 * * *` |
| 20:30 | `30 11 * * *` |

GitHub Actions 스케줄은 수 분~수십 분 지연될 수 있으며, 실제 확인 시각은 `codes.json`의 `generated_at` / `checked_at`에 기록됩니다.
