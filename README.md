# squig-similar

squiglink 측정 DB에서 기준 모델과 FR(주파수 응답)이 비슷한 이어폰·헤드폰을 찾아 순위를 매기는 정적 웹앱입니다.

별도 백엔드가 없습니다. 대부분 squiglink 사이트가 `Access-Control-Allow-Origin: *` 헤더를 내려주기 때문에, 브라우저가 측정 텍스트를 직접 받아 계산합니다.

> **CORS 예외**: crinacle의 `graph.hangout.audio`는 외부 도메인에서의 측정 파일 요청을 막고 있습니다(IEM DB는 `phone_book.json`도 차단). 해당 DB를 선택하면 오류 표시 후 제외하고 나머지 DB만 분석합니다. 이 DB까지 쓰려면 별도 프록시가 필요합니다.

## 흐름

한 화면에 한 단계씩 넘어가는 구조입니다. 브라우저 뒤로 가기로 이전 단계로 돌아갈 수 있고, `#모델명` 해시 링크로 열면 DB 선택 단계로 바로 진입합니다.

1. **모델 선택**: `squig.link/squigsites.json`에서 DB 목록(약 150곳)을 읽고 각 DB의 `data/phone_book.json`을 받아 검색 색인을 만듭니다. 브랜드 표기가 달라도(`DCA` = `Dan Clark Audio`) 같은 모델로 묶습니다.
2. **DB 선택**: 선택한 모델이 등록된 DB를 모아 보여줍니다. 비교할 DB와 기준 파일(위치별 측정 등)을 고른 뒤 **비교 시작**을 누릅니다.
3. **데이터 받기**: 선택한 DB의 측정 텍스트를 받습니다. 채널 파일 규칙(`L/R` vs `L1..Ln/R1..Rn`)은 DB마다 한 번만 확인해 캐시합니다. 취소하면 DB 선택 화면으로 돌아갑니다.
4. **비교 분석**: 다운로드가 끝나면 dB 차이, 상관계수 `r`, 종합 점수를 계산합니다.
5. **결과**: 종합, 대역별 dB, FR 형태 세 가지 탭으로 결과를 보여주며, 각 행에 squiglink 겹쳐 보기 링크를 붙입니다. 비중·표시 개수·비교 대역을 바꿔도 네트워크 요청 없이 즉시 재계산됩니다.
6. **PNG 내보내기**: 현재 결과 표를 Canvas로 직접 그려 2배 해상도 PNG 미리보기를 띄웁니다. 상단의 "전체 공유하기"는 모든 DB를 한 장에 담고, 각 DB 표 머리글의 "이 테이블 공유하기"는 그 DB만 담습니다. 라이트/다크 이미지 전환, 클립보드 복사, 파일 저장을 지원합니다.

테마는 상단 바의 라이트/다크 버튼으로 바꿀 수 있습니다. 첫 방문 시 OS 테마를 기본값으로 `localStorage`에 저장하며, 이후에는 첫 페인트 전에 바로 적용합니다.

### 캐시와 압축

받은 데이터는 브라우저 IndexedDB에 압축 저장해 재실행 시 캐시에 없는 파일만 받아옵니다.

- **측정 곡선**: 0.001dB 단위 정수의 2차 차분을 zigzag varint로 인코딩한 뒤 `deflate-raw`로 압축합니다. Float32 원본(약 1.9KB)이 곡선당 약 450B로 줄어듭니다.
- **JSON(`phone_book.json` 등)**: `deflate-raw` 압축으로 원본의 약 1/6 크기로 저장합니다.
- 압축은 브라우저 내장 `CompressionStream`을 씁니다(zstd/brotli 미지원). 이전 버전에서 비압축으로 저장된 캐시는 시작 후 백그라운드에서 자동 변환합니다.

## 계산 방식

점수는 두 가지이며, 둘 다 다른 모델과 견준 순위가 아니라 곡선 차이만으로 정한 **절대 점수**(0~100)입니다. 일치율(%)이 아닙니다.

| 항목 | 설명 |
|---|---|
| 곡선 전처리 | L/R 채널과 반복 측정을 dB로 평균하고 1/48옥타브 격자로 보간한 뒤, 인접 5점(약 1/10옥타브) 이동 평균을 적용합니다. |
| 대역 가중치 | 측정 편차가 큰 30Hz 미만과 8kHz 초과 구간은 절반만 반영합니다. |
| 오차 (dB) | 비교 대역(기본 20Hz~20kHz, 슬라이더로 1/3옥타브 단위 조절)의 평균 음량을 맞춘 뒤 남는 편차로 구합니다. 가중 RMS 70% + 상위 10% 편차(가중 90분위) 30%입니다. |
| 오차 점수 | `100 / (1 + (오차 / 3)²)` · 0dB = 100, 1dB ≈ 90, 2dB ≈ 69, 3dB = 50 |
| 형태 점수 | 가중 피어슨 상관계수 `r`로 매깁니다. `100 / (3 − 2r)` · r 1 = 100, 0.9 ≈ 83, 0.8 ≈ 71, 0.5 = 50 |
| 등급 | 85 이상 거의 같음 · 70 이상 매우 비슷 · 50 이상 비슷 · 그 미만 차이 큼 |
| 옥타브별 차이 | 같은 음량 기준에서 각 옥타브의 평균 차이(비교 모델 − 기준)입니다. |

같은 모델을 다시 측정해도 1dB 안팎의 차이가 나므로, 오차 점수 85점(약 1.25dB) 이상은 측정 오차 수준으로 봅니다. 결과 화면에는 오차 점수, 형태 점수, 대역별 오차의 세 탭이 있고, 대역별 오차 탭은 오차 점수 순서를 따릅니다.

변형(패드, 필터 등)이 여러 개인 모델은 각 점수에서 가장 가까운 변형 하나를 씁니다. 위치별 측정은 `Average`만 사용하고, 파일명에 `EQ`가 들어간 항목은 제외합니다.

DB마다 측정 장비(커플러)가 다르므로 점수와 순위는 같은 DB 안에서만 비교합니다. 같은 DB는 보통 같은 장비로 측정하지만, 가끔 다른 장비로 측정한 항목이 섞여 있을 수 있습니다. squiglink 데이터에는 측정 장비 정보가 없어서, 이런 항목은 모델명이나 파일명에 적힌 장비 이름으로만 알아볼 수 있습니다.

## 개발

```bash
npm install
npm run dev      # http://localhost:5173
npm test         # 단위 테스트 (aden.squig.link 실제 측정 픽스처 순위 검증 포함)
npm run build    # dist/ 에 정적 파일 생성
```

## 배포

`main` 브랜치에 push하면 GitHub Actions(`.github/workflows/deploy.yml`)가 테스트와 빌드를 거쳐 `dist/`를 GitHub Pages에 올립니다. Actions 탭에서 "Deploy to GitHub Pages"를 직접 실행할 수도 있습니다.

### 처음 한 번 설정

1. **Pages 켜기**: 저장소의 Settings → Pages → Build and deployment → Source를 **GitHub Actions**로 바꿉니다.
2. **Cloudflare DNS 레코드 추가**: Cloudflare 대시보드의 해당 도메인 → DNS → Records에서 레코드를 추가합니다. 처음에는 프록시를 끄고(**DNS only**, 회색 구름) 추가합니다.
   - 서브도메인(예: `fr.example.com`): `CNAME` · 이름 `fr` · 대상 `<GitHub 사용자명>.github.io`
   - 루트 도메인(예: `example.com`): `CNAME` · 이름 `@` · 대상 `<GitHub 사용자명>.github.io` (Cloudflare가 CNAME 평탄화로 처리합니다)
3. **커스텀 도메인 지정**: Settings → Pages → Custom domain에 도메인을 입력하고 저장합니다. DNS 확인이 끝나면 **Enforce HTTPS**를 켭니다. 인증서 발급에는 몇 분에서 최대 하루가 걸릴 수 있습니다.
4. **(권장) 도메인 소유 확인**: GitHub 계정 Settings → Pages → Add a domain에서 안내하는 `TXT` 레코드를 Cloudflare DNS에 추가합니다. 다른 저장소가 이 도메인을 가져가는 것을 막아 줍니다.

Actions 배포는 저장소의 `CNAME` 파일을 쓰지 않으므로, 도메인은 3번의 저장소 설정에만 넣으면 됩니다.

### Cloudflare 프록시(주황 구름)를 켜고 싶다면

GitHub의 HTTPS 인증서가 발급된 뒤에 켜야 합니다. 켤 때는 Cloudflare의 SSL/TLS 암호화 모드를 **Full**(또는 Full (strict))로 둡니다. **Flexible**로 두면 GitHub의 HTTPS 강제 이동과 맞물려 무한 리디렉션이 생깁니다.

### 다른 곳에 올릴 때

`npm run build`로 나온 `dist/` 폴더를 그대로 정적 호스팅에 올려도 됩니다. `base: "./"` 설정이라 루트 도메인과 하위 경로 모두에서 동작합니다.

## 프로젝트 구조

```
src/core/fr.ts        곡선 파싱, 보간, 비교, 순위 계산 (순수 함수)
src/core/catalog.ts   squiglink URL 규칙, phone book 파싱, 모델 매칭 및 변형 필터
src/core/net.ts       호스트별 동시 요청 제한, 재시도, Abort 처리
src/core/cache.ts     IndexedDB 래퍼 (저장 시 압축, 조회 시 복원, 구버전 캐시 변환)
src/core/codec.ts     곡선 전용 차분 압축 및 JSON deflate 인코딩
src/core/data.ts      DB 목록, phone book, 측정 곡선 로더 (캐시 경유)
src/core/pipeline.ts  DB별 다운로드 -> 분석 -> 설정 변경 재계산 파이프라인
src/core/errors.ts    오류 코드 정의 (문구는 UI에서 번역)
src/ui/views.ts       결과 표 및 미니 SVG 곡선 렌더러
src/ui/exportPng.ts   Canvas 기반 2x PNG 내보내기 (라이트/다크 팔레트)
src/ui/theme.ts       라이트/다크 테마 저장·적용 (초기값은 OS 설정)
src/ui/icons.ts       인라인 SVG 아이콘 (`data-icon` 바인딩)
src/ui/langMenu.ts    상단 바 언어 선택 드롭다운 (키보드 조작 지원)
src/i18n/index.ts     t(), 언어 감지·전환, data-i18n 바인딩
src/i18n/ko.ts        한국어 메시지 (기준 카탈로그)
src/i18n/en.ts        영어 메시지
src/main.ts           5단계 화면 전환, 히스토리, 이벤트 바인딩
test/                 vitest 단위 테스트
test/fixtures/        aden.squig.link 실측 데이터 (AR9000 주변 109개 모델)
```

## 다국어(i18n)

UI, 표, PNG 이미지, 오류 문구는 모두 `src/i18n/`에서 관리합니다.

- **타입 검사**: `ko.ts`가 키 구조의 기준입니다. 다른 언어 파일은 `Messages` 타입을 따르므로 키가 빠지거나 남으면 컴파일 단계에서 걸러집니다. `test/i18n.test.ts`에서 모든 언어의 키와 `{변수}` 일치 여부도 함께 확인합니다.
- **치환과 복수형**: `{name}` 자리는 `t(key, { name })` 인자로 치환되며 숫자는 현재 로케일 형식으로 포맷됩니다. `{ one, other }` 객체를 쓰면 `count` 값에 맞춰 `Intl.PluralRules`로 복수형을 고릅니다.
- **정적 HTML 바인딩**: `index.html`에서는 `data-i18n`(텍스트), `data-i18n-html`(HTML 포함 문구), `data-i18n-attr`(`속성:키`)로 연결합니다.
- **오류 분리**: `src/core/` 모듈은 문장을 직접 만들지 않고 `ErrorCode`만 던지며, UI에서 `errors.*` 키로 변환합니다.
- **언어 결정 순서**: URL 쿼리(`?lang=en`) → 저장된 설정 → 브라우저 언어 순이며, 미지원 언어는 영어로 표시합니다.
- **언어 추가**: `en.ts`를 복사해 번역한 뒤 `src/i18n/index.ts`의 `LOCALES`에 등록하면 상단 바 언어 메뉴에 추가됩니다.
