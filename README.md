# REFEREE-0

범용 연구 아이디어를 제안서 작성 전에 심사하는 로컬 웹 포털입니다. 자연과학, 공학, 의학, 사회과학, 인문학 등 분야와 연구유형을 먼저 판별하고, 실시간 선행근거와 방법론을 결합해 `GO / CONDITIONAL GO / NO-GO`를 판정합니다.

## 처리 흐름

```text
연구 아이디어·2,000자 간략 제안서·PDF 제안서
  → OpenAI: 분야·연구유형 분류, 질문 정형화, 6개 FINER 근거 검색계획
            (짧은 입력이면 같은 응답 안에서 잠정 평가 브리프도 확장)
            (연구초안이 아니면 여기서 NO-GO로 종료)
  → LINER: 정전적 토대 / 최근접 연구 / 반대 근거 / 방법 / 실행성 검색
  → OpenAI: 근거 인용형 심사, 최소 실행 설계, 중단 조건, 제안서 초안
  → 애플리케이션: FINER 예/아니오와 아니오 사유 태그로 최종 판정
```

OpenAI와 LINER의 역할을 분리했습니다. OpenAI는 판단·설계에 두 번 사용하고, LINER는 계획된 검색 레인마다 실제 자료를 수집합니다. 최종 결론은 검색 스니펫을 원문 확인으로 오해하지 않도록 출처 한계를 함께 표시합니다.

## 핵심 기능

- 연구 분야와 연구유형에 맞춘 동적 질문 프레임
- 첫 OpenAI 호출의 연구초안 적격성 게이트: 단어 반복·이름 나열·연구 질문이나 주장이 없는 입력은 검색 전 `NO-GO`
- 2,000자 텍스트 입력과 10MB 이하 PDF 제안서 심사(LIVE 전용)
- 한두 문장 입력을 배경·문제·잠정 공백·연구질문·자료/방법·반증 기준이 있는 평가용 브리프로 자동 확장
- 자동 브리프는 잠정 가설로 표시하고 LINER 근거로 검증하며, 시스템이 추론한 세부사항만으로 FINER를 `예`로 판정하지 않음
- LINER Scholar/Web API의 6개 FINER 근거 레인 병렬 검색과 조건부 Novel 추가 검색
- FINER(Feasible, Interesting, Novel, Ethical, Relevant) 5개 기준의 예/아니오 판정
- `아니오`에 `fatal / remediable / unverified` 사유를 붙이는 고정 판정 규칙
- 기술·연관·예측·인과 등 주장 수준별 판정과 에이전트가 추가한 가정 표시
- 근거 ID가 연결된 문헌 지도와 기여 충돌표
- 단일 최근접 경쟁 연구, 자료 가용성 상태(`confirmed / likely / unverified / unavailable`)
- 정량·실험·임상·공학·컴퓨터과학·이론·질적·인문학 연구에 맞는 Desk → Pilot → Target 설계
- Kill conditions, 윤리·안전 조건, 2-page proposal 초안
- 검색이 판단을 바꾸는 과정을 보여주는 실시간 SSE 진행 화면
- 전체 RAW API 로그를 볼 수 있는 별도 두 번째 화면과 Markdown 보고서 내보내기
- 검색 중복 제거, 단순화 재검색, Web 폴백, 규칙 기반 안전 폴백과 DEMO 모드
- 발표용 108초 서버 예산과 120초 브라우저 상한: 느린 공급자가 있어도 전체 결과 또는 안전 폴백 반환
- Vercel 서버리스 배포와 `?access=` 기능 링크 보호, 기기별 기본 실행 횟수 제한

## 화면 구성과 애니메이션

UI는 긴 세로 보고서 대신 다음 네 장면으로 동작합니다.

```text
연구 아이디어 접수 → 교수 심사실(로딩) → 판정 애니메이션 → 8쪽 결과 보고서
```

결과 보고서는 `최종 판정 / FINER 심사표 / 연구질문 / 문헌 지도 / 차별성 / 자료 가용성 / 실행 설계 / 제안서 초안`의 여덟 페이지로 나뉩니다. 상단 페이지 버튼, 하단 이전·다음 버튼, 키보드 좌우 화살표로 이동할 수 있습니다. 마지막 페이지의 `PDF 심사보고서 저장` 버튼은 여덟 페이지 전체를 A4 가로형 PDF로 저장할 수 있는 인쇄 화면을 엽니다.

캐릭터 자산은 `public/assets`에 있습니다. 첫 화면은 `professor-intake-review.png`, 로딩 APNG는 `professor-smoking-loop.png`, GO 판정 APNG는 `professor-verdict-go.png`, CONDITIONAL GO 판정은 `professor-verdict-conditional-sofa.png`, NO-GO 판정 APNG는 `professor-ashtray-sequence.png`를 사용합니다. 추후 판정별 애니메이션을 교체할 때에는 `public/app.js`의 `VERDICT_SCENES`에서 `GO`, `CONDITIONAL GO`, `NO-GO`의 `animation` 경로만 바꾸면 됩니다. 판정 장면은 4.2초 뒤 자동으로 보고서를 열며, 사용자는 버튼으로 즉시 건너뛸 수 있습니다.

## 실행

Node.js 20 이상이 필요하며 외부 패키지는 없습니다.

공유 ZIP을 받은 경우 운영체제에 맞는 실행 파일을 사용할 수 있습니다.

```text
Windows:       start-windows.bat
macOS/Linux:   sh start-macos-linux.sh
```

Windows 배치 실행기는 4173 포트가 기존 서버에 점유되어 있으면 4174~4193 중 빈 포트를 선택합니다. 서버가 `finer-feasibility-threshold-v7` 응답을 반환한 뒤에만 브라우저를 열며, 정적 파일은 캐시하지 않아 항상 현재 폴더의 최신 UI와 파이프라인을 사용합니다. 각 FINER는 5개 하위항목(총 25개)의 충족 여부와 이유를 표시하며, 실행가능성 하위항목이 2/5 이하이면 즉시 NO-GO로 판정합니다.

두 스크립트 모두 `.env`가 없으면 `.env.example`을 복사합니다. API 키를 넣지 않아도 DEMO 모드는 실행됩니다.

```powershell
Copy-Item .env.example .env
# .env에 두 API 키 입력
node --env-file=.env server.mjs
```

브라우저에서 <http://127.0.0.1:4173>을 엽니다.

```dotenv
LINER_API_KEY=...
OPENAI_API_KEY=...
OPENAI_MODEL=gpt-5.6-terra
PORT=4173
HOST=127.0.0.1
```

두 키가 모두 있을 때만 LIVE 모드가 활성화됩니다. 키는 서버의 `.env`에서만 읽고 브라우저로 전달하지 않습니다. `.env`는 Git에서 제외됩니다. PDF는 OpenAI의 첫 질문 구조화 요청에서만 사용하고 서버 디스크에 저장하지 않습니다.

### Docker

Docker Desktop 또는 Docker Engine이 있다면 다음과 같이 실행합니다.

```sh
cp .env.example .env
docker compose up --build
```

그다음 <http://127.0.0.1:4173>을 엽니다. Docker Compose는 컨테이너 내부의 `HOST`를 자동으로 `0.0.0.0`으로 설정합니다.

## 테스트

```powershell
node --test
```

자동 테스트는 범용 검색계획, 판정 경계값, 실행성 보호 규칙, 중복 제거, DEMO 평가 구조와 근거 참조 무결성을 검증합니다.

## 지연시간 원칙

짧은 입력 확장은 별도 API 요청이 아닙니다. 기존 첫 OpenAI 계획 호출의 구조화 출력에 브리프를 함께 생성하므로 기본 호출 구조는 OpenAI 2회와 병렬 LINER 6레인입니다. Novel 비교 보강 또는 검색 복구가 필요할 때만 LINER 호출이 추가될 수 있습니다.

서버는 기본 108초의 전체 시간예산을 사용합니다. 계획·검색·최종 심사를 단계별로 타임박싱하고, 남은 시간이 부족하면 확보한 근거와 고정 규칙으로 보고서를 완성합니다. 브라우저는 120초에 요청을 중단합니다. 결과의 `performance`와 `providerUsage`에는 단계별 시간, 전체 경과시간, 호출 수, 폴백 여부가 기록됩니다.

```dotenv
EVALUATION_TIME_BUDGET_MS=108000
```

## 공개 데모 URL 배포

`api/status.mjs`, `api/evaluate.mjs`, `vercel.json`이 포함되어 있어 Vercel에 바로 배포할 수 있습니다. 호스팅 환경에는 다음 변수를 비밀 환경변수로 등록합니다.

현재 프로덕션 기본 도메인은 `https://referee-0.vercel.app`입니다. 접근 토큰은 저장소와 공유 ZIP에 넣지 않고 발표용 전체 링크로 별도 전달합니다.

```dotenv
OPENAI_API_KEY=...
LINER_API_KEY=...
OPENAI_MODEL=gpt-5.6-terra
EVALUATION_TIME_BUDGET_MS=108000
DEMO_ACCESS_TOKEN=<충분히 긴 임의 문자열>
DEMO_RATE_LIMIT=6
```

배포 후 심사위원에게는 다음 형태의 링크 하나만 공유합니다.

```text
https://referee-0.vercel.app/?access=<DEMO_ACCESS_TOKEN>
```

브라우저는 URL의 접근 토큰을 같은 출처 API 요청 헤더로 전달합니다. OpenAI·LINER 키는 서버 환경변수에만 있으며 HTML과 ZIP에 포함되지 않습니다. 공개 링크를 넓게 배포하면 API 비용이 발생할 수 있으므로 발표 후 `DEMO_ACCESS_TOKEN`을 교체하거나 배포를 중지하십시오.

## API 문서

- [LINER Search API](https://liner.com/ko/developers/docs/search-api)
- [LINER Search Agent API](https://liner.com/ko/developers/docs/search-agent-api)
- [OpenAI Responses API](https://developers.openai.com/api/docs/guides/latest-model)
- [OpenAI File inputs](https://developers.openai.com/api/docs/guides/file-inputs)
