const OPENAI_URL = 'https://api.openai.com/v1/responses';

export class OpenAIError extends Error {
  constructor(message, { status = 500, code = 'OPENAI_ERROR' } = {}) {
    super(message);
    this.name = 'OpenAIError';
    this.status = status;
    this.code = code;
  }
}

export function extractOutputText(response = {}) {
  if (typeof response.output_text === 'string') return response.output_text;
  return (response.output || [])
    .flatMap((item) => item.content || [])
    .filter((item) => item.type === 'output_text' && typeof item.text === 'string')
    .map((item) => item.text)
    .join('');
}

async function structuredResponse({ name, schema, instructions, input, effort = 'low', verbosity = 'medium', timeoutMs = 60_000 }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new OpenAIError('OPENAI_API_KEY가 설정되지 않았습니다.', { status: 503, code: 'MISSING_OPENAI_KEY' });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(OPENAI_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: process.env.OPENAI_MODEL || 'gpt-5.6-terra',
        reasoning: { effort },
        safety_identifier: 'referee-0-local-user',
        instructions,
        input: Array.isArray(input) ? input : (typeof input === 'string' ? input : JSON.stringify(input)),
        text: {
          verbosity,
          format: { type: 'json_schema', name, strict: true, schema },
        },
      }),
      signal: controller.signal,
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new OpenAIError(
        payload.error?.message || `OpenAI API 오류 (${response.status})`,
        { status: response.status, code: payload.error?.code || 'OPENAI_API_ERROR' },
      );
    }
    const output = extractOutputText(payload);
    if (!output) throw new OpenAIError('OpenAI 응답에 구조화 출력이 없습니다.', { code: 'EMPTY_OPENAI_OUTPUT' });
    return { data: JSON.parse(output), responseId: payload.id || '', model: payload.model || process.env.OPENAI_MODEL || 'gpt-5.6-terra' };
  } catch (error) {
    if (error instanceof OpenAIError) throw error;
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
      throw new OpenAIError('OpenAI 응답이 단계별 시간예산을 초과했습니다.', { status: 504, code: 'OPENAI_TIMEOUT' });
    }
    throw new OpenAIError(`OpenAI 연결 또는 파싱 실패: ${error.message}`, { status: 502, code: 'OPENAI_NETWORK_ERROR' });
  } finally {
    clearTimeout(timeout);
  }
}

const plannerSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['domain', 'subfield', 'researchType', 'researchDraftStatus', 'researchDraftReason', 'scopeStatus', 'scopeReason', 'inputAdequacy', 'briefMode', 'claimType', 'workingTitle', 'centralQuestion', 'proposalSummary', 'assumptions', 'frameFields', 'searchPlan', 'rubricFocus', 'initialConcerns'],
  properties: {
    domain: { type: 'string' },
    subfield: { type: 'string' },
    researchType: { type: 'string' },
    researchDraftStatus: { type: 'string', enum: ['eligible', 'insufficient_but_researchable', 'not_research_draft'] },
    researchDraftReason: { type: 'string' },
    scopeStatus: { type: 'string', enum: ['researchable', 'insufficient_detail', 'out_of_scope', 'impossible_or_fabricated'] },
    scopeReason: { type: 'string' },
    inputAdequacy: { type: 'string', enum: ['thin', 'adequate', 'detailed'] },
    briefMode: { type: 'string', enum: ['expanded', 'summarized'] },
    claimType: { type: 'string', enum: ['descriptive', 'associational', 'predictive', 'causal', 'mechanistic', 'interpretive', 'theoretical', 'design', 'synthesis'] },
    workingTitle: { type: 'string' },
    centralQuestion: { type: 'string' },
    proposalSummary: { type: 'string' },
    assumptions: { type: 'array', items: { type: 'string' } },
    frameFields: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['label', 'value'],
        properties: { label: { type: 'string' }, value: { type: 'string' } },
      },
    },
    searchPlan: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['id', 'label', 'mode', 'query', 'rationale'],
        properties: {
          id: { type: 'string' }, label: { type: 'string' }, mode: { type: 'string', enum: ['scholar', 'web'] },
          query: { type: 'string' }, rationale: { type: 'string' },
        },
      },
    },
    rubricFocus: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['key', 'label', 'criterion'],
        properties: { key: { type: 'string' }, label: { type: 'string' }, criterion: { type: 'string' } },
      },
    },
    initialConcerns: { type: 'array', items: { type: 'string' } },
  },
};

export async function planWithOpenAI({ idea, file = null, inputProfile = null, timeoutMs = null }) {
  const instructions = `당신은 여러 학문 분야의 연구 방법론을 아는 research triage planner다.
가장 먼저 입력이 연구를 위한 아이디어·질문·가설·문제정의·제안서 초안인지 판별한다. 연구 대상만 반복하거나, 이름·단어만 나열하거나, 질문·관계·현상·주장·목적이 전혀 없는 입력은 researchDraftStatus를 not_research_draft로 판정한다. 예를 들어 “트럼프 트럼프 트럼프”는 not_research_draft다. 짧더라도 “트럼프의 관세 정책이 미국 물가에 미친 영향”처럼 연구할 대상과 관계가 있으면 insufficient_but_researchable이다. 충분한 연구 질문이나 초안이면 eligible이다.
not_research_draft이면 scopeStatus는 out_of_scope로 맞추고, researchDraftReason과 scopeReason에 왜 연구초안이 아닌지 간결히 쓴다. 이 경우 입력에 없는 연구질문을 새로 만들어 적격 판정을 주지 않는다.
입력 아이디어를 학문 분야와 연구유형으로 분류한다. 정량 인과연구, 관찰연구, 실험, 임상, 공학·설계, 컴퓨터과학 벤치마크, 이론, 수학적 증명, 질적연구, 인문학적 해석, 체계적 문헌고찰 등 어느 유형도 경제학 틀에 억지로 넣지 않는다.
frameFields는 해당 연구유형에 맞는 5개 필드로 만든다. 예: 처치/결과 대신 현상·자료체·이론틀·핵심 주장·분석 단위를 사용할 수 있다.
searchPlan은 정확히 6개로 만들고 다음 FINER 근거를 각각 수집한다: Relevant의 학문·실무·정책적 필요성, Novel의 가장 가까운 선행연구, Novel의 반대 근거·미해결 공백, Feasible의 적합한 방법·검증 절차, Feasible의 자료·도구·접근성, Ethical의 윤리·법·승인 조건. 앞의 네 검색은 scholar, 뒤의 두 검색은 web을 사용한다. 검색 성능을 위해 query는 영어를 기본으로 하되 지역 고유 데이터·법·규정이 중요하면 현지어를 함께 쓴다.
rubricFocus는 feasible, interesting, novel, ethical, relevant 다섯 FINER 기준을 이 연구유형에 맞게 정의한다.
입력이 모호하면 질문을 되묻지 말고 검증 가능한 후보를 선택해 centralQuestion으로 정형화하며 assumptions에 전제를 공개한다. claimType은 사용자가 실제로 요구한 주장 수준을 분류한다. 인과 질문을 단순 연관성 설계로 검증할 수밖에 없다면 이를 initialConcerns에 명시한다.
inputAdequacy는 입력이 연구 배경·질문·자료·방법을 얼마나 담고 있는지 thin/adequate/detailed로 판별한다. 한두 문장 또는 내용이 단순한 PDF라면 thin이다. thin이면 briefMode를 expanded로, 그 외에는 summarized로 설정한다.
proposalSummary는 단순 요약이 아니라 이후 검색과 평가가 실제로 사용할 5~7문장의 평가용 연구 브리프다. expanded일 때는 배경 맥락, 문제, 정형화된 질문, 잠정 연구 공백, 예상 자료·방법 방향, 검증 또는 반증 기준을 포함한다. 검색 전에는 실제 선행연구를 읽은 것처럼 인용하거나 공백을 사실로 단정하지 말고 반드시 검증할 가설로 표현한다. 사용자가 제공하지 않은 세부사항은 assumptions에도 기록한다. summarized일 때는 제출 내용의 핵심을 보존하면서 같은 항목을 압축한다.
searchPlan의 다섯 검색어는 proposalSummary의 잠정 배경과 공백을 직접 검증하도록 작성한다. 별도의 서론 생성 단계가 없으므로 이 한 번의 계획 응답 안에서 브리프와 검색계획을 모두 완성한다.
scopeStatus는 학술 연구로 심사 가능한지 판별한다. 넓지만 연구 가능한 입력은 insufficient_detail이며, 비연구 입력은 out_of_scope, 존재하지 않는 자료나 허구 근거를 전제로 해야만 가능한 입력은 impossible_or_fabricated로 분류한다.
PDF가 첨부되면 문서 전체의 연구목적·질문·기여·자료·방법·윤리 조건을 읽어 proposalSummary에 압축하고, 사용자가 함께 쓴 텍스트보다 PDF의 구체적 내용을 우선한다.
모든 설명 값은 간결한 한국어로 작성한다. 검색어에는 근거 없는 결론을 넣지 않는다.`;
  const task = inputProfile?.expansionHint === 'required'
    ? '입력이 짧습니다. 추가 모델 호출 없이 이 응답 안에서 가설적 평가 브리프와 검색계획을 함께 만드세요.'
    : inputProfile?.expansionHint === 'assess_pdf'
      ? '첨부 PDF의 완성도를 판별하고, 단순하면 평가 브리프로 확장하고 충분하면 충실히 요약해 검색계획을 만드세요.'
      : '제출 내용을 심사 가능한 평가 브리프로 요약하고 검색계획을 만드세요.';
  const input = file ? [{
    role: 'user',
    content: [
      { type: 'input_file', filename: file.name, file_data: file.data, detail: 'low' },
      { type: 'input_text', text: JSON.stringify({ idea, inputProfile, task }) },
    ],
  }] : { idea, inputProfile, task };
  return structuredResponse({
    name: 'universal_research_plan', schema: plannerSchema, instructions, input,
    effort: 'low', verbosity: 'low', timeoutMs: timeoutMs || (file ? 40_000 : 30_000),
  });
}

const reportSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['workingTitle', 'verdictReason', 'decisionSnapshot', 'claimAssessments', 'finers', 'frameFields', 'literatureMap', 'nearestCompetitor', 'contributionMatrix', 'dataStatus', 'minimumDesign', 'killConditions', 'proposal', 'nextAction', 'ethicalOrSafetyNotes', 'sourceLimitations'],
  properties: {
    workingTitle: { type: 'string' },
    verdictReason: { type: 'string' },
    decisionSnapshot: {
      type: 'object', additionalProperties: false,
      required: ['biggestRisk', 'survivingContribution', 'nextAction', 'stopCondition'],
      properties: {
        biggestRisk: { type: 'string' }, survivingContribution: { type: 'string' },
        nextAction: { type: 'string' }, stopCondition: { type: 'string' },
      },
    },
    claimAssessments: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['claim', 'claimType', 'verdict', 'reason'],
        properties: {
          claim: { type: 'string' }, claimType: { type: 'string' },
          verdict: { type: 'string', enum: ['supported', 'conditional', 'not_supported'] }, reason: { type: 'string' },
        },
      },
    },
    finers: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false,
        required: ['key', 'label', 'answer', 'reason', 'summary', 'explanation', 'nextAction', 'subcriteria', 'evidenceRefs'],
        properties: {
          key: { type: 'string', enum: ['feasible', 'interesting', 'novel', 'ethical', 'relevant'] },
          label: { type: 'string' },
          answer: { type: 'string', enum: ['yes', 'no'] },
          reason: { type: ['string', 'null'], enum: ['fatal', 'remediable', 'unverified', null] },
          summary: { type: 'string' },
          explanation: { type: 'string' },
          nextAction: { type: 'string' },
          subcriteria: {
            type: 'array', minItems: 5, maxItems: 5,
            items: {
              type: 'object', additionalProperties: false,
              required: ['key', 'label', 'met', 'reason', 'evidenceRefs'],
              properties: {
                key: { type: 'string' }, label: { type: 'string' }, met: { type: 'boolean' }, reason: { type: 'string' },
                evidenceRefs: { type: 'array', items: { type: 'string' } },
              },
            },
          },
          evidenceRefs: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    frameFields: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['label', 'value'],
        properties: { label: { type: 'string' }, value: { type: 'string' } },
      },
    },
    literatureMap: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['cluster', 'claim', 'relation', 'evidenceRefs'],
        properties: {
          cluster: { type: 'string' }, claim: { type: 'string' }, relation: { type: 'string' },
          evidenceRefs: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    nearestCompetitor: {
      type: 'object', additionalProperties: false,
      required: ['paper', 'evidenceRef', 'summary', 'questionSimilarity', 'methodSimilarity', 'dataSimilarity', 'survivingDifferences'],
      properties: {
        paper: { type: 'string' }, evidenceRef: { type: 'string' }, summary: { type: 'string' },
        questionSimilarity: { type: 'string', enum: ['high', 'moderate', 'low', 'unknown'] },
        methodSimilarity: { type: 'string', enum: ['high', 'moderate', 'low', 'unknown'] },
        dataSimilarity: { type: 'string', enum: ['high', 'moderate', 'low', 'unknown'] },
        survivingDifferences: { type: 'array', items: { type: 'string' } },
      },
    },
    contributionMatrix: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['paper', 'context', 'method', 'question', 'gap', 'evidenceRef'],
        properties: {
          paper: { type: 'string' }, context: { type: 'string' }, method: { type: 'string' }, question: { type: 'string' },
          gap: { type: 'string' }, evidenceRef: { type: 'string' },
        },
      },
    },
    dataStatus: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['data', 'status', 'evidenceRef', 'risk'],
        properties: {
          data: { type: 'string' }, status: { type: 'string', enum: ['confirmed', 'likely', 'unverified', 'unavailable'] },
          evidenceRef: { type: 'string' }, risk: { type: 'string' },
        },
      },
    },
    minimumDesign: {
      type: 'object', additionalProperties: false,
      required: ['labelA', 'valueA', 'labelB', 'valueB', 'levels', 'designSteps', 'robustness'],
      properties: {
        labelA: { type: 'string' }, valueA: { type: 'string' }, labelB: { type: 'string' }, valueB: { type: 'string' },
        levels: {
          type: 'array', items: {
            type: 'object', additionalProperties: false, required: ['level', 'title', 'goal', 'steps'],
            properties: {
              level: { type: 'string', enum: ['desk', 'pilot', 'target'] }, title: { type: 'string' }, goal: { type: 'string' },
              steps: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        designSteps: { type: 'array', items: { type: 'string' } },
        robustness: { type: 'array', items: { type: 'string' } },
      },
    },
    killConditions: { type: 'array', items: { type: 'string' } },
    proposal: {
      type: 'object', additionalProperties: false,
      required: ['background', 'question', 'contribution', 'hypotheses', 'data', 'identification', 'expectedPatterns', 'limitations'],
      properties: {
        background: { type: 'string' }, question: { type: 'string' }, contribution: { type: 'string' },
        hypotheses: { type: 'array', items: { type: 'string' } }, data: { type: 'string' }, identification: { type: 'string' },
        expectedPatterns: { type: 'string' }, limitations: { type: 'array', items: { type: 'string' } },
      },
    },
    nextAction: { type: 'string' },
    ethicalOrSafetyNotes: { type: 'array', items: { type: 'string' } },
    sourceLimitations: { type: 'array', items: { type: 'string' } },
  },
};

export async function composeWithOpenAI({ idea, evidence, plan, fallback, timeoutMs = 52_000 }) {
  // Give the referee broad lane coverage without allowing unusually long search
  // snippets to dominate the model context or delay the structured response.
  const compactEvidence = evidence.flatMap((group) => group.results.slice(0, 3).map((item, index) => ({
    id: `${group.id}-${index + 1}`,
    lane: group.label,
    title: item.title,
    description: String(item.description || '').slice(0, 700),
    authors: item.authors,
    journal: item.journal,
    date: item.date,
    citationCount: item.citationCount,
    url: item.url,
  })));

  const instructions = `당신은 분야 독립적인 senior research referee다. 경제학적 인과추론만을 기본값으로 삼지 말고, 제공된 domain과 researchType에 맞는 검증 기준을 적용한다.
검색 결과의 제목·스니펫·메타데이터만 근거로 사용한다. 원문을 읽었다고 가장하지 말고, 근거가 약하면 sourceLimitations에 명시한다. 모든 중요한 문헌 판단에는 제공된 evidence id를 정확히 [evidence:relevant-1] 형식으로 연결한다. XML이나 HTML 태그를 출력하지 않는다.
classificationAndPlan.proposalSummary는 검색 전에 만든 평가용 브리프다. 이를 사용자 원문이나 검색 근거로 취급하지 말고, 제공된 evidence와 대조해 배경·공백·방법 방향을 수정한다. briefMode가 expanded이면 모델이 보완한 세부사항 자체를 긍정 판정 근거로 삼지 말고, 검색 근거와 실행 조건이 뒷받침하는 부분만 평가한다.
finers는 정확히 feasible, interesting, novel, ethical, relevant 다섯 항목을 이 순서로 평가한다. 각 answer는 yes/no만 사용한다. yes이면 reason은 null이다. no이면 reason을 반드시 fatal, remediable, unverified 중 하나로 지정한다. fatal은 구조적으로 해결 불가능한 경우, remediable은 범위 축소·설계 보완·절차 마련으로 해결 가능한 경우, unverified는 근거나 확인이 부족한 경우에만 사용한다.
Feasible은 필수 자료·도구·자원·일정·승인으로 실제 수행 가능한지, Interesting은 연구자가 계속 탐구할 의향이 있는지, Novel은 최근접 연구 대비 방어 가능한 차별점이 있는지, Ethical은 법적·윤리적으로 수행 가능한지, Relevant는 학문·실무·정책상 의미 있는 기여인지 평가한다. 단순 미확인이나 계획 미완성을 fatal로 과장하지 않는다. 연구자가 질문을 제출했다면 명시적으로 탐구 의향이 없다고 밝히지 않는 한 Interesting은 yes로 본다.
FINER는 LINER 검색만으로 판정하지 않는다. 사용자 원문에 명시된 사실, classificationAndPlan의 설계 분석, 위험·범위 심사, LINER 외부 근거를 항목 성격에 맞게 함께 사용한다. 단, AI가 임의로 확장한 proposalSummary의 세부사항은 사용자가 실제로 보유한 자원이나 승인을 증명하지 않는다.
Feasible은 입력에 명시된 자료 접근권·도구·인력·기술·예산·일정·파일럿 계획을 1차 근거로 인정하고, LINER의 feasible_methods와 feasible_data는 방법의 적합성과 외부 자원 존재를 보강하는 근거로 사용한다. 두 LINER 레인이 없다는 이유만으로 모든 하위항목을 미충족 처리하지 않는다.
Novel은 반드시 외부 선행연구 비교가 필요하다. novel 레인에서 최근접 연구를 식별하고 novelty_check 레인의 반대 근거와 함께 질문·자료/맥락·방법/이론을 실제로 비교한다. 검색 근거가 있다는 사실만으로 5개를 모두 충족시키지 말고, 반대로 차이가 설명 가능하면 질문·자료·방법 하위항목을 개별적으로 충족시킨다.
Ethical은 위험 수준에 따라 판정한다. 인간대상·민감정보·임상·생물·보안 위험이 없는 저위험 연구는 입력 범위 심사만으로 IRB·동의·개인정보 항목을 ‘해당 없음으로 충족’ 처리할 수 있고 LINER 윤리 인용을 필수로 요구하지 않는다. 위험 신호가 있으면 사용자에게 IRB, 동의, 비식별화, 접근통제, 보관·폐기, 위험 완화 계획이 명시됐는지 평가하고 LINER 기준을 보강 근거로 쓴다.
Relevant는 입력에 명시된 문제·수혜자·활용처와 LINER의 학문·정책·실무 근거를 함께 사용한다. Interesting은 사용자 의향 기준이므로 외부 evidenceRefs가 없어도 된다. evidenceRefs에는 실제로 사용한 LINER 근거만 넣으며, 입력·설계·범위 심사로 판단한 하위항목은 빈 배열이어도 된다.
각 FINER 항목의 summary는 판정 핵심을 한 문장으로 쓴다. explanation은 왜 예 또는 아니오인지 2~3문장으로 설명하며, 입력에서 확인한 사실과 LINER 근거가 무엇인지, 무엇이 확인되지 않았는지를 구분한다. 문헌 근거를 사용하는 문장에는 [evidence:lane-1] 형식의 인용을 넣는다. nextAction은 yes이면 판정을 유지하기 위한 주의사항, no이면 예로 바꾸기 위해 확인하거나 수정할 한 가지 구체적 행동을 쓴다. “근거가 부족하다”만 반복하지 말고 해당 FINER 기준에 맞는 이유를 설명한다.
각 FINER에는 아래 순서와 문구 그대로 정확히 5개의 subcriteria를 만든다. 각 하위항목은 met=true/false, 해당 판정의 구체적 reason, 직접 연결되는 evidenceRefs를 가진다.
- feasible: feasible_1 연구질문의 조작화, feasible_2 적합한 연구방법, feasible_3 자료·도구 접근성, feasible_4 자원·기술 확보, feasible_5 일정·승인 가능성
- interesting: interesting_1 연구자의 탐구 의향, interesting_2 문제의식의 명확성, interesting_3 지적 긴장·궁금증, interesting_4 지속 탐구 가능성, interesting_5 동료·독자의 관심 가능성
- novel: novel_1 최근접 연구 식별, novel_2 질문의 차별성, novel_3 자료·맥락의 차별성, novel_4 방법·이론의 차별성, novel_5 방어 가능한 신규 기여
- ethical: ethical_1 법적 허용 가능성, ethical_2 IRB·승인 경로, ethical_3 동의·대상자 존중, ethical_4 개인정보·보안 보호, ethical_5 위험·편익과 완화 계획
- relevant: relevant_1 학문적 중요성, relevant_2 실무·정책적 중요성, relevant_3 수혜자·이해관계자 명시, relevant_4 결과의 활용 가능성, relevant_5 미해결·시의성 있는 문제
상위 FINER answer는 다섯 subcriteria가 모두 met=true일 때만 yes로 쓴다. 하나라도 false이면 no이며, false의 성격에 맞춰 fatal/remediable/unverified를 지정한다. 해당 없음이 정당한 윤리 하위항목은 그 이유를 설명하고 met=true로 처리한다.
각 subcriteria.reason의 첫 부분에서 근거 유형을 분명히 밝힌다. 예: “사용자 입력에서…”, “LINER 근거에서…”, “입력과 LINER를 종합하면…”, “저위험 범위 심사상…”. 단순히 LINER 결과가 없다는 이유로 실행가능성·윤리성·관련성 점수를 일괄 0점 처리하지 않는다.
claimAssessments에서는 기술·연관·예측·인과·기전·해석 주장을 분리한다. 관찰자료만으로 인과 주장을 지지하지 않는다. 예를 들어 연관성 설계는 conditional이지만 인과 해석은 not_supported일 수 있다.
nearestCompetitor는 가장 위험한 단 한 편을 고르고, 유사도는 정밀 숫자가 아닌 high/moderate/low/unknown으로 표현한다. 근거가 없으면 unknown이라 쓴다.
dataStatus의 confirmed는 제공된 검색 근거가 직접 뒷받침할 때만 사용하고, 나머지는 likely/unverified/unavailable로 보수적으로 구분한다.
minimumDesign은 연구유형에 맞게 작성하되 levels를 desk feasibility, 작은 pilot, target study 세 단계로 분리한다. 첫 단계는 내일부터 확인할 수 있을 만큼 가벼워야 한다. 수식이 필요한 연구만 수식을 쓰고, 질적·인문·이론 연구에는 코퍼스·분석틀·논증·검증 절차를 쓴다.
decisionSnapshot은 가장 큰 위험, 살아남는 기여, 다음 행동, 한 가지 핵심 중단 조건을 각각 한 문장으로 쓴다.
민감한 인간대상, 의료, 생물, 보안, 개인정보 연구에는 윤리·안전·승인 문제를 명시한다. 데이터 접근이나 IRB가 확인되지 않으면 확정적으로 가능하다고 말하지 않는다.
한국어로 구체적이고 비판적으로 작성한다. 칭찬보다 중단 조건과 최소 수정안을 우선한다. verdict 텍스트는 만들지 않는다. 최종 판정은 애플리케이션이 FINER 답과 사유 태그만으로 계산한다.`;

  const compactness = `발표용 시간예산을 지키기 위해 핵심만 쓴다. literatureMap은 최대 4개, contributionMatrix는 최대 3개, dataStatus는 최대 4개, killConditions는 최대 5개로 제한한다. 각 minimumDesign 단계는 3개 이하의 steps를 쓰고, 나머지 배열도 중복 없이 최대 4개로 제한한다. 각 설명은 1~2문장으로 쓴다.`;

  try {
    const response = await structuredResponse({
      name: 'universal_referee_report', schema: reportSchema, instructions,
      input: { idea, classificationAndPlan: plan, evidence: compactEvidence, outputConstraint: compactness },
      effort: 'low', verbosity: 'low', timeoutMs,
    });
    return { ...fallback, ...response.data, synthesis: 'openai', openaiResponseId: response.responseId, openaiModel: response.model };
  } catch (error) {
    return {
      ...fallback,
      synthesis: 'deterministic',
      synthesisError: error.code || 'OPENAI_FALLBACK',
      synthesisErrorDetail: String(error.message || 'Unknown OpenAI error').slice(0, 500),
    };
  }
}
