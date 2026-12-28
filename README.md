# 피클·뮤즈 초대 생존 보드 (비공식 커뮤니티 보드)

지금 열리는(가입 가능한) 피클·뮤즈 초대 코드만 모아 **1클릭 복사 · 직접 열기 · 생존 투표**를 제공하는 0원 정적 웹입니다.

- 호스팅: Cloudflare Pages 정적 직접 업로드 (빌드 없음). 저장소 루트의 정적 파일을 그대로 게시합니다.
- 공개 주소(예정, 플레이스홀더): <https://pickle-invite-board.pages.dev/>
  - Cloudflare Pages 프로젝트 이름이 확정되기 전까지 쓰는 임시 주소입니다. 실제 `*.pages.dev` 주소가 정해지면 아래 **“Cloudflare Pages 도메인 확정 후 바꿀 곳”**을 모두 교체하세요.
- 피클(Pickle)·뮤즈(Muse) 공식 서비스가 아니며, 상표는 각 권리자에게 있습니다.

## 구성

| 파일 | 역할 |
|---|---|
| `index.html` · `styles.css` · `app.js` | 정적 보드 화면 (외부 스크립트·폰트·추적 0개) |
| `codes.json` | 공개 초대 페이지에서 `accepting:true`를 확인한 코드 목록 |
| `scripts/check_invites.py` | `https://pickle.com/i/{code}` 를 직렬(2초 간격) GET 해서 `<script id="invite-link-data">` 의 `invite.accepting` 만 읽어 `codes.json` 갱신 (로컬 실행용) |
| `og-card.html` → `og-image.png` | 공유 미리보기 이미지 (1200×630). `og-card.html`의 `.url` 텍스트를 바꾼 뒤 `checks/make_og.cjs`로 다시 생성 |
| `robots.txt` · `sitemap.xml` · `.nojekyll` | 검색 로봇 안내 · 사이트맵 · 정적 게시 보조 파일 |

## Cloudflare Pages 도메인 확정 후 바꿀 곳

지금 모든 정적 파일은 플레이스홀더 `https://pickle-invite-board.pages.dev/` 를 운영 주소로 사용합니다.
실제 Cloudflare Pages 주소가 다르면 다음을 한 번에 교체하세요.

| 파일 | 바꿀 값 |
|---|---|
| `index.html` | `link[rel=canonical]` href, `og:url`, `og:image`, `twitter:image`, JSON-LD `WebSite.url` · `WebSite.@id`(`#website`) · `FAQPage.@id`(`#faq`) |
| `robots.txt` | `Sitemap: https://pickle-invite-board.pages.dev/sitemap.xml` |
| `sitemap.xml` | `<loc>https://pickle-invite-board.pages.dev/</loc>` |
| `og-card.html` | `.url` 표시 텍스트 → `checks/make_og.cjs` 실행으로 `og-image.png` 재생성 |
| `verify_prod.py` | `ORIGIN` 상수 |
| `checks/browser_check_prod.cjs` | `ORIGIN` 기본값 |

교체 후에는 `python3 verify_prod.py`로 전수 검증(RULES #14)을 다시 통과시키세요.

## 정직·공정 원칙

- 피클 초대 페이지는 남은 자리 숫자를 공개하지 않으므로 **추정 숫자를 표시하지 않습니다.** `열림 (accepting 확인)` / `마감` / `확인 대기`만 표시합니다.
- 운영자 코드(`7Q4BQQQXBNNR`, `LZJX5GPXS5BH`, `C24NG96ZWFWH`)는 **`accepting:true`로 확인된 열림 상태일 때만** `운영자` 배지 + 대가성 고지와 함께 노출하며, 그동안 목록 **최상단에 고정 순서**로 표시합니다. `accepting:false`로 마감이 확인되면 목록에서 빠집니다.
- `inviter_name` 등 초대자 개인정보는 읽지도, 저장하지도 않습니다.
- 코드는 `invite.accepting` 값만 갱신하며, 요청 실패 시 기존 값을 유지합니다(거짓 마감으로 숨기지 않음).

## Phase 1 제약 (서버 없음)

- 등록·투표·마감 신고는 **이 브라우저(localStorage)에만** 저장되며 다른 방문자와 합산되지 않습니다.
- 내 초대 코드는 등록 창에서 이 브라우저에 저장할 수 있습니다. 공용 보드 등록 제안 기능은 아직 준비 중이며, 운영자가 공개 페이지의 `accepting:true`를 확인한 뒤 `codes.json`에 추가합니다.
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

## 배포 메모

- Cloudflare Pages 정적 직접 업로드 대상은 사이트 파일만 담은 `work/pickle-invite-board-cf/` 입니다(`index.html`, `styles.css`, `app.js`, `codes.json`, `og-image.png`, `robots.txt`, `sitemap.xml`, `og-card.html`).
- `scripts/check_invites.py`의 자동 실행(하루 3회 06:30 / 12:30 / 20:30 KST)은 기존 GitHub Actions가 중지되어 현재 멈춰 있습니다. Cloudflare Worker Cron 등으로 다시 붙일 때 이 스케줄을 사용하세요.
