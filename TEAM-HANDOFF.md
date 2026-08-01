# REFEREE-0 팀 공유 문서

## 한 줄 소개

REFEREE-0는 연구 아이디어 또는 간략 제안서를 논문 작성 전에 사전심사하는 근거 중심 에이전트입니다. OpenAI가 질문·주장 수준을 구조화하고, LINER가 선행연구와 자료·방법 근거를 검색한 뒤, OpenAI와 고정 판정 규칙이 `GO / CONDITIONAL GO / NO-GO`를 결정합니다.

## 현재 구현 범위

- Vercel 공개 프로덕션 배포: `https://referee-0.vercel.app` (접근 토큰은 별도 공유)
- 최대 2,000자 연구 아이디어·간략 제안서 입력
- LIVE 모드에서 10MB 이하 PDF 연구제안서 첨부
- 한두 문장 입력을 기존 OpenAI 계획 호출 안에서 5~7문장 평가용 연구 브리프로 자동 확장
- 첫 OpenAI 계획 호출에서 연구초안 적격성을 판별하고 부적격 입력은 LINER 검색 전에 `NO-GO` 처리
- 자동 브리프의 잠정 배경·공백·가정은 LINER 검색으로 검증하고, 생성된 세부사항 자체만으로 FINER를 `예`로 판정하지 않음
- 자연과학, 공학, 의학, 사회과학, 인문학 등 범용 연구유형 분류
- FINER에 직접 매핑된 LINER Scholar 4개 레인과 Web 2개 레인의 병렬 근거 검색
- 검색 중복 제거, 단순화 재검색, Web 폴백
- 기술·연관·예측·인과·기전·해석 등 주장 수준별 판정
- FINER 5개 기준의 예/아니오 및 `fatal / remediable / unverified` 사유 태그
- 단일 최근접 경쟁 연구, 자료 가용성 상태, Desk → Pilot → Target 설계
- Kill conditions, 2-page proposal 초안, Markdown 보고서
- 실시간 에이전트 궤적과 별도 RAW API 두 번째 화면

## 판정 규칙

| FINER 답 | 최종 판정 |
|---|---|
| 다섯 항목 모두 `예` | `GO` |
| `아니오`가 있지만 `fatal`은 없음 | `CONDITIONAL GO` |
| `fatal`인 `아니오`가 하나 이상 | `NO-GO` |

`예`의 reason은 `null`이며, `아니오`는 해결 불가 `fatal`, 수정 가능 `remediable`, 확인 부족 `unverified` 중 하나를 반드시 가집니다.
- 숫자는 성공확률이 아니라 구성요소가 공개된 rubric-based heuristic임

## 가장 빠른 실행 방법

### Windows

1. Node.js 20 이상을 설치합니다.
2. `start-windows.bat`을 실행합니다.
3. LIVE 모드를 사용할 팀원은 자동 생성된 `.env`에 각자 발급받은 API 키를 입력합니다.
4. <http://127.0.0.1:4173>을 엽니다.

### macOS / Linux

```sh
sh start-macos-linux.sh
```

### Docker

```sh
cp .env.example .env
# LIVE 모드가 필요하면 .env에 각자 API 키 입력
docker compose up --build
```

브라우저에서 <http://127.0.0.1:4173>을 엽니다.

## API 키 원칙

- 이 ZIP에는 실제 API 키가 포함되어 있지 않습니다.
- `.env.example`만 공유되며, 팀원은 자신의 `.env`를 만들어야 합니다.
- `.env`를 메신저, Git 또는 화면 공유로 전달하지 마십시오.
- 과거 채팅이나 시연 화면에 노출된 키는 폐기하고 새로 발급하십시오.

## 속도 설계

- 자동 브리프를 위한 별도 API 호출은 `0회`입니다.
- 기본 호출 구조는 OpenAI 2회 + LINER 6레인 병렬 검색입니다.
- 잠정 Novel 판정이 `아니오`일 때만 조건부 LINER 추가 검색이 1회 발생할 수 있습니다.
- 결과 객체의 `providerUsage.elapsedMs`, `openaiCalls`, `linerCalls`, `briefExpansionCalls`로 실제 실행을 확인할 수 있습니다.

## 검증 상태

- Node 단위 테스트 12개 통과
- 정확히 2,000자 입력 확인
- 이전 5레인 버전 LIVE 텍스트 심사: OpenAI 2회, LINER 5개 레인, 32개 근거 연결 확인
- 실제 PDF를 OpenAI 파일 입력으로 구조화하고 LINER 검색계획에 반영되는 것 확인
- 짧은 입력 감지, 자동 브리프 표시, 브리프 추가 호출 0회, FINER 판정 경계를 자동 테스트로 확인
- 이전 5레인 버전 38자 한 문장 LIVE 검증: OpenAI 2회, LINER 5회, 32개 근거, 자동 브리프 카드, 총 1분 39초 확인(단일 실행값이며 지연시간 보장은 아님)
- 발표용 시간예산 적용 후 LIVE 재검증: 68.2초, OpenAI 2회, LINER 7회(복구 포함), 근거 31개, 완전 심사 모드 확인
- 공개 Vercel URL LIVE 재검증: 61.5초, 근거 38개, `CONDITIONAL GO`, 완전 심사 모드·시간예산 폴백 없음 확인
- 공급자 무한대기 모사에서도 설정 예산 안에 3단계 최소 설계가 있는 안전 폴백 반환 확인
- 390px 모바일 레이아웃 확인

## 알려진 제한

- LINER 결과는 검색 메타데이터와 스니펫이므로 중요한 판단은 원문 재확인이 필요합니다.
- OpenAI 최종 심사가 제한시간을 넘기면 검색 근거와 고정 규칙을 이용한 안전 폴백 보고서를 반환합니다.
- PDF는 첫 구조화 단계에서만 OpenAI로 전달되고 서버 디스크에는 저장하지 않습니다.
- LIVE 모드는 OpenAI와 LINER API 키가 모두 있어야 합니다.
- 공개 배포는 서버리스 본문 크기 제한의 영향을 받을 수 있으므로 발표용 PDF는 3MB 이하를 권장합니다. 텍스트 입력은 동일하게 최대 2,000자입니다.

## 주요 파일

```text
public/             포털 UI와 RAW 두 번째 화면
lib/openai.mjs      OpenAI 구조화·심사 호출과 스키마
lib/liner.mjs       LINER Search API 클라이언트
lib/evaluator.mjs   검색 오케스트레이션과 최종 FINER 판정 규칙
server.mjs          정적 서버, SSE, PDF 입력 검증
api/                Vercel 서버리스 API 엔드포인트
vercel.json         120초 함수 제한과 배포 설정
test/               판정 경계와 평가 파이프라인 테스트
```

## 다음 개발 후보

1. 공개 데모의 지연시간·오류율·API 비용 대시보드
2. 팀별 평가 가중치 프리셋과 버전 기록
3. 검색 근거 원문 확인 상태와 연구자 수동 검토 체크리스트
4. 평가 이력 저장·비교와 공동 코멘트
