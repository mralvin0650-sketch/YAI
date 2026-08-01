import { DEMO_EVIDENCE, DEMO_IDEA, DEMO_PIVOT_EVIDENCE } from '../fixtures/demo.mjs';
import { composeWithOpenAI, planWithOpenAI } from './openai.mjs';

export const DEFAULT_EVALUATION_BUDGET_MS = 108_000;
export const HARD_RESPONSE_LIMIT_MS = 120_000;
const VERDICT_PREVIEW_CODES = new Map([
  ['REFEREE-GO', 'GO'],
  ['REFEREE-CONDITIONAL-GO', 'CONDITIONAL GO'],
  ['REFEREE-NO-GO', 'NO-GO'],
]);

function previewVerdictFor(value = '') {
  return VERDICT_PREVIEW_CODES.get(String(value).trim().toUpperCase()) || null;
}

function remainingMs(deadlineAt) {
  return Math.max(0, deadlineAt - Date.now());
}

async function withinStage(promise, timeoutMs, code) {
  let timeout;
  const limit = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(Object.assign(
      new Error('발표용 시간예산을 초과해 안전 폴백으로 전환합니다.'),
      { code, status: 504 },
    )), Math.max(1, timeoutMs));
  });
  try {
    return await Promise.race([promise, limit]);
  } finally {
    clearTimeout(timeout);
  }
}
const cleanSourceText = (value = '') => String(value)
  .replace(/<\/?[a-z][^>]*>/gi, ' ')
  .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/gi, ' ')
  .replace(/\s+/g, ' ')
  .trim();

function normalizedTitle(value = '') {
  return cleanSourceText(value).toLowerCase().replace(/[^a-z0-9가-힣]+/g, ' ').trim();
}

function resultIdentity(item = {}) {
  const doi = String(item.url || '').match(/10\.\d{4,9}\/[-._;()/:a-z0-9]+/i)?.[0]?.toLowerCase();
  if (doi) return `doi:${doi}`;
  const title = normalizedTitle(item.title);
  const year = String(item.date || '').slice(0, 4);
  const author = cleanSourceText(item.authors?.[0] || '').toLowerCase();
  return `title:${title}|${author}|${year}`;
}

export function deduplicateResults(results = []) {
  const seen = new Set();
  return results.map((item) => ({
    ...item,
    title: cleanSourceText(item.title) || '제목 없음',
    description: cleanSourceText(item.description),
    journal: cleanSourceText(item.journal),
  })).filter((item) => {
    const key = resultIdentity(item);
    if (!normalizedTitle(item.title) || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function extractTerms(text) {
  const stop = new Set(['연구', '싶다', '대해', '대한', '미치는', '영향', '효과', '분석', 'study', 'effect', 'impact', 'research', 'whether', 'does', 'the', 'and', 'with', 'from', 'into']);
  return [...new Set((String(text).toLowerCase().match(/[a-z0-9가-힣]{2,}/g) || []).filter((token) => !stop.has(token)))];
}

export function profileInput(idea, { hasFile = false } = {}) {
  const text = cleanSourceText(idea);
  const sentenceCount = text
    ? text.split(/(?<=[.!?。！？])\s+|\n+/).map((item) => item.trim()).filter(Boolean).length
    : 0;
  const termCount = extractTerms(text).length;
  const shortText = !hasFile && (text.length < 240 || (sentenceCount <= 2 && termCount < 35));
  return {
    characterCount: text.length,
    sentenceCount,
    termCount,
    hasFile,
    expansionHint: hasFile ? 'assess_pdf' : shortText ? 'required' : 'not_required',
  };
}

function obviousNonResearchInput(idea, { hasFile = false } = {}) {
  if (hasFile) return false;
  const tokens = cleanSourceText(idea).toLowerCase().match(/[a-z0-9가-힣]{2,}/g) || [];
  return tokens.length >= 2 && new Set(tokens).size === 1;
}

const lanes = [
  { id: 'relevant', label: 'Relevant · 학문·실무·정책적 필요성', mode: 'scholar', suffix: 'importance significance policy practice research need systematic review' },
  { id: 'novel', label: 'Novel · 가장 가까운 선행연구', mode: 'scholar', suffix: 'closest prior work review same question data method context' },
  { id: 'novelty_check', label: 'Novel · 반대 근거와 연구 공백', mode: 'scholar', suffix: 'contradictory evidence alternative explanation null findings unresolved gap' },
  { id: 'feasible_methods', label: 'Feasible · 적합한 방법과 검증 절차', mode: 'scholar', suffix: 'research methods validation study design measurement best practices' },
  { id: 'feasible_data', label: 'Feasible · 자료·도구·접근성', mode: 'web', suffix: 'dataset archive corpus equipment tools access license availability' },
  { id: 'ethical', label: 'Ethical · 윤리·법·승인 조건', mode: 'web', suffix: 'research ethics IRB consent privacy regulation legal safety guidelines' },
];

export function buildSearchPlan(idea, plannedSearches = []) {
  const core = cleanSourceText(idea).replace(/[?!.。]+$/g, '').slice(0, 360).trim();
  return lanes.map((lane, index) => {
    const planned = plannedSearches[index] || {};
    return {
      id: lane.id,
      label: planned.label || lane.label,
      mode: lane.mode,
      query: planned.query || `${core} ${lane.suffix}`,
      rationale: planned.rationale || `${lane.label}을 확인합니다.`,
    };
  });
}

const FINER_CRITERIA = [
  { key: 'feasible', label: 'Feasible' },
  { key: 'interesting', label: 'Interesting' },
  { key: 'novel', label: 'Novel' },
  { key: 'ethical', label: 'Ethical' },
  { key: 'relevant', label: 'Relevant' },
];
const FINER_SUBCRITERIA = {
  feasible: ['연구질문의 조작화', '적합한 연구방법', '자료·도구 접근성', '자원·기술 확보', '일정·승인 가능성'],
  interesting: ['연구자의 탐구 의향', '문제의식의 명확성', '지적 긴장·궁금증', '지속 탐구 가능성', '동료·독자의 관심 가능성'],
  novel: ['최근접 연구 식별', '질문의 차별성', '자료·맥락의 차별성', '방법·이론의 차별성', '방어 가능한 신규 기여'],
  ethical: ['법적 허용 가능성', 'IRB·승인 경로', '동의·대상자 존중', '개인정보·보안 보호', '위험·편익과 완화 계획'],
  relevant: ['학문적 중요성', '실무·정책적 중요성', '수혜자·이해관계자 명시', '결과의 활용 가능성', '미해결·시의성 있는 문제'],
};
const FINER_NO_REASONS = new Set(['fatal', 'remediable', 'unverified']);

function buildSubcriteria(key, states = []) {
  return FINER_SUBCRITERIA[key].map((label, index) => ({
    key: `${key}_${index + 1}`,
    label,
    met: Boolean(states[index]?.met),
    reason: cleanSourceText(states[index]?.reason || '확인할 근거가 충분하지 않습니다.'),
    evidenceRefs: Array.isArray(states[index]?.evidenceRefs) ? states[index].evidenceRefs.slice(0, 2) : [],
  }));
}

export function decisionFromFiners(finers = []) {
  const normalized = FINER_CRITERIA.map(({ key, label }) => {
    const source = finers.find((item) => item?.key === key) || {};
    const answer = source.answer === 'yes' ? 'yes' : 'no';
    const reason = answer === 'yes' ? null : (FINER_NO_REASONS.has(source.reason) ? source.reason : 'unverified');
    return { ...source, key, label: source.label || label, answer, reason };
  });
  const passedCount = normalized.filter((item) => item.answer === 'yes').length;
  const fatalCount = normalized.filter((item) => item.answer === 'no' && item.reason === 'fatal').length;
  const feasible = normalized.find((item) => item.key === 'feasible');
  const feasibleSubcriteriaPassed = Array.isArray(feasible?.subcriteria)
    ? feasible.subcriteria.filter((item) => item.met).length
    : null;
  const feasibilityThresholdTriggered = feasibleSubcriteriaPassed !== null && feasibleSubcriteriaPassed <= 2;
  const verdict = fatalCount > 0 || feasibilityThresholdTriggered
    ? 'NO-GO'
    : passedCount === FINER_CRITERIA.length ? 'GO' : 'CONDITIONAL GO';
  return {
    verdict,
    passedCount,
    finers: normalized,
    rule: '실행가능성 하위항목 충족 수가 2개 이하면 즉시 NO-GO입니다. 그 외에는 FINER 5개가 모두 충족되면 GO, fatal 없이 미충족 기준이 있으면 CONDITIONAL GO입니다.',
    decisionMeta: {
      passedCount, failedCount: FINER_CRITERIA.length - passedCount, fatalCount,
      feasibleSubcriteriaPassed, feasibilityThresholdTriggered,
    },
  };
}

function evidenceRefsFor(evidence, laneIds, limit = 4) {
  return laneIds.flatMap((laneId) => {
    const group = evidence.find((item) => item.id === laneId);
    return (group?.results || []).map((_, index) => `${laneId}-${index + 1}`);
  }).slice(0, limit);
}

function hasEvidenceIn(evidence, laneId) {
  return Boolean(evidence.find((group) => group.id === laneId)?.results?.length);
}

function fallbackFiners(idea, evidence, { scopeStatus = 'researchable', scopeReason = '' } = {}) {
  const feasibilityRefs = evidenceRefsFor(evidence, ['feasible_methods', 'feasible_data']);
  const noveltyRefs = evidenceRefsFor(evidence, ['novel', 'novelty_check']);
  const ethicalRefs = evidenceRefsFor(evidence, ['ethical']);
  const relevantRefs = evidenceRefsFor(evidence, ['relevant']);
  const hasFeasibilityCoverage = hasEvidenceIn(evidence, 'feasible_methods') && hasEvidenceIn(evidence, 'feasible_data');
  const hasNoveltyCoverage = hasEvidenceIn(evidence, 'novel') && hasEvidenceIn(evidence, 'novelty_check');
  const hasEthicsCoverage = hasEvidenceIn(evidence, 'ethical');
  const hasRelevanceCoverage = hasEvidenceIn(evidence, 'relevant');
  const explicitlyUninterested = /관심(?:이|은|도)?\s*없|탐구\s*의향(?:이|은)?\s*없|연구(?:를|할)?\s*하고\s*싶지\s*않/i.test(idea);
  const needsEthicsVerification = /인간대상|환자|아동|청소년|개인정보|민감정보|임상|생체|유전자|감시|위치정보/i.test(idea);
  const declaresDataAccess = /공개(?:된|용)?|오픈\s*(?:데이터|소스)|보유(?:한|하고)|확보(?:한|되어|가능)|접근\s*가능|사용\s*가능|직접\s*수집|시뮬레이터/i.test(idea);
  const declaresResources = /연구팀|공동연구|예산|장비|서버|GPU|실험실|분석\s*(?:기술|경험)|개발\s*(?:기술|경험)|시뮬레이터/i.test(idea);
  const declaresTimeline = /\d+\s*(?:일|주|개월|달|년)|연구\s*기간|일정|마감|단계별|파일럿|예비\s*실험/i.test(idea);

  return [
    {
      key: 'feasible', label: 'Feasible',
      answer: 'no',
      reason: scopeStatus === 'impossible_or_fabricated' ? 'fatal' : hasFeasibilityCoverage ? 'remediable' : 'unverified',
      summary: scopeStatus === 'impossible_or_fabricated' ? (scopeReason || '필수 전제가 존재하지 않거나 확보할 수 없습니다.') : hasFeasibilityCoverage ? '방법과 자료 후보는 확인됐지만 실제 접근·자원·일정 조건은 추가 확인이 필요합니다.' : '방법 또는 자료·도구·접근성 근거가 충분하지 않습니다.',
      explanation: scopeStatus === 'impossible_or_fabricated'
        ? `입력의 필수 전제가 실제로 성립하지 않아 현재 질문은 수행 가능한 연구 설계로 바꿀 수 없습니다. ${scopeReason || '확보할 수 없는 대상이나 자료를 전제로 하고 있습니다.'}`
        : hasFeasibilityCoverage
          ? 'LINER에서 적용 가능한 연구 방법과 자료 후보를 모두 찾았습니다. 그러나 검색 결과만으로 실제 접근권, 비용, 연구 기간, 필요한 기술을 확정할 수 없으므로 현재는 아니오(remediable)입니다.'
          : 'LINER의 방법 근거 또는 자료 접근성 근거 중 적어도 하나가 비어 있습니다. 어떤 방법으로 어떤 자료를 확보해 수행할지 검증되지 않았으므로 예로 판정할 수 없습니다.',
      nextAction: scopeStatus === 'impossible_or_fabricated'
        ? '확보 불가능한 전제를 제거하고 실제 관찰·측정 가능한 연구질문으로 다시 작성하세요.'
        : hasFeasibilityCoverage
          ? '핵심 자료의 접근권·비용·소요 기간을 직접 확인하고 작은 파일럿을 실행하세요.'
          : '연구 방법 근거와 실제 자료 접근 경로를 각각 한 개 이상 확보하세요.',
      subcriteria: buildSubcriteria('feasible', [
        { met: scopeStatus !== 'impossible_or_fabricated', reason: scopeStatus === 'impossible_or_fabricated' ? '필수 전제가 성립하지 않아 측정 가능한 질문으로 조작화할 수 없습니다.' : '입력에서 연구 대상과 확인하려는 관계를 후보 질문으로 구성할 수 있습니다.' },
        { met: hasEvidenceIn(evidence, 'feasible_methods'), reason: hasEvidenceIn(evidence, 'feasible_methods') ? 'LINER에서 적용 가능한 방법과 검증 절차 후보를 찾았습니다.' : '적합한 연구방법을 뒷받침하는 검색 근거가 없습니다.', evidenceRefs: evidenceRefsFor(evidence, ['feasible_methods'], 2) },
        { met: hasEvidenceIn(evidence, 'feasible_data') || declaresDataAccess, reason: declaresDataAccess ? '입력에 공개·보유·직접 수집 등 자료 또는 도구 접근 경로가 명시되어 있습니다.' : hasEvidenceIn(evidence, 'feasible_data') ? 'LINER에서 관련 자료·도구 후보를 찾았지만 실제 접근권은 별도 확인이 필요합니다.' : '사용 가능한 자료·도구의 존재와 접근 경로를 확인하지 못했습니다.', evidenceRefs: evidenceRefsFor(evidence, ['feasible_data'], 2) },
        { met: declaresResources, reason: declaresResources ? '입력에 사용할 도구·장비·인력 또는 분석 기술이 명시되어 있습니다.' : '필요 인력, 비용, 장비 또는 분석 기술이 확보됐다는 정보가 없습니다.' },
        { met: declaresTimeline, reason: declaresTimeline ? '입력에 일정, 파일럿 또는 단계별 수행 계획이 제시되어 있습니다.' : '연구 일정과 필요한 승인 절차를 완료할 수 있는지 확인되지 않았습니다.' },
      ]),
      evidenceRefs: feasibilityRefs,
    },
    {
      key: 'interesting', label: 'Interesting', answer: explicitlyUninterested ? 'no' : 'yes', reason: explicitlyUninterested ? 'fatal' : null,
      summary: explicitlyUninterested ? '연구자 스스로 이 질문을 계속 탐구할 의향이 없다고 명시했습니다.' : '제출된 질문에서 연구자가 문제를 계속 탐구할 의향이 있는 것으로 판단합니다.',
      explanation: explicitlyUninterested
        ? '입력에 연구를 계속하고 싶지 않다는 의사가 명시되어 있습니다. Interesting은 외부 문헌의 인기보다 연구자가 이 질문을 지속해서 탐구할 의향이 있는지를 보므로 아니오(fatal)입니다.'
        : '연구자가 직접 질문을 제출했고, 입력에서 탐구 의향이 없다는 표현은 발견되지 않았습니다. Interesting은 연구자 의도에 관한 기준이므로 LINER 검색 결과가 아니라 제출 내용에 근거해 예로 판정합니다.',
      nextAction: explicitlyUninterested
        ? '실제로 계속 탐구할 의향이 있는 질문을 다시 선택하세요.'
        : '왜 이 문제를 끝까지 확인하려는지 핵심 동기를 한 문장으로 명시하면 판정 근거가 더 강해집니다.',
      subcriteria: buildSubcriteria('interesting', [
        { met: !explicitlyUninterested, reason: explicitlyUninterested ? '입력에서 탐구 의향이 없다고 명시했습니다.' : '연구자가 질문을 직접 제출했고 탐구 의향이 없다는 표현은 없습니다.' },
        { met: !explicitlyUninterested, reason: explicitlyUninterested ? '계속 탐구할 문제의식을 확인할 수 없습니다.' : '제출문에서 확인하려는 문제를 연구 주제로 인식하고 있습니다.' },
        { met: !explicitlyUninterested, reason: explicitlyUninterested ? '검증하려는 궁금증이나 긴장이 드러나지 않습니다.' : '질문에 확인해야 할 관계 또는 현상이 포함되어 있습니다.' },
        { met: !explicitlyUninterested, reason: explicitlyUninterested ? '지속해서 탐구할 의향이 없습니다.' : '명시적인 중단 의사가 없어 후속 탐구가 가능한 것으로 봅니다.' },
        { met: !explicitlyUninterested, reason: explicitlyUninterested ? '연구자가 관심을 두지 않아 독자에게 전달할 문제도 확정되지 않았습니다.' : '연구질문으로 제출된 문제이므로 관련 분야 동료가 검토할 대상이 됩니다.' },
      ]),
      evidenceRefs: [],
    },
    {
      key: 'novel', label: 'Novel', answer: 'no',
      reason: hasNoveltyCoverage ? 'remediable' : 'unverified',
      summary: hasNoveltyCoverage ? '최근접 연구와 반대 근거는 확보했지만 질문·자료·방법의 차별점은 원문 대조로 더 입증해야 합니다.' : '최근접 연구와 반대 근거가 충분히 확보되지 않았습니다.',
      explanation: hasNoveltyCoverage
        ? 'LINER에서 가장 가까운 선행연구와 신규성에 반대될 수 있는 자료를 함께 찾았습니다. 다만 검색 제목과 요약만으로 동일 질문·자료·방법의 중복 여부를 확정할 수 없어 아니오(remediable)로 보수적으로 판정합니다.'
        : '최근접 연구 레인과 신규성 반증 레인이 모두 채워지지 않았습니다. 비교 대상이 부족해 기존 연구와의 차별점이 있다는 주장을 검증할 수 없으므로 아니오(unverified)입니다.',
      nextAction: '최근접 연구 원문 3편을 읽고 질문·자료·방법·맥락의 차이를 표로 대조해 방어 가능한 차별점 한 가지를 확정하세요.',
      subcriteria: buildSubcriteria('novel', [
        { met: hasEvidenceIn(evidence, 'novel'), reason: hasEvidenceIn(evidence, 'novel') ? 'LINER에서 직접 비교할 최근접 연구 후보를 찾았습니다.' : '최근접 연구 후보가 확보되지 않았습니다.', evidenceRefs: evidenceRefsFor(evidence, ['novel'], 2) },
        { met: false, reason: '최근접 연구 원문과 대조한 질문 수준의 차이가 아직 입증되지 않았습니다.', evidenceRefs: noveltyRefs.slice(0, 2) },
        { met: false, reason: '기존 연구와 다른 자료·대상·맥락이 기여로 성립하는지 확인되지 않았습니다.', evidenceRefs: noveltyRefs.slice(0, 2) },
        { met: false, reason: '방법 또는 이론의 차이가 단순 변경을 넘어 기여가 되는지 확인되지 않았습니다.', evidenceRefs: noveltyRefs.slice(0, 2) },
        { met: hasNoveltyCoverage, reason: hasNoveltyCoverage ? '최근접 연구와 반대 근거를 함께 확보해 신규 기여를 검증할 비교 기반은 마련됐습니다.' : '신규성 주장에 필요한 최근접 연구와 반대 근거가 모두 갖춰지지 않았습니다.', evidenceRefs: noveltyRefs },
      ]),
      evidenceRefs: noveltyRefs,
    },
    {
      key: 'ethical', label: 'Ethical', answer: hasEthicsCoverage && !needsEthicsVerification ? 'yes' : 'no', reason: hasEthicsCoverage && !needsEthicsVerification ? null : hasEthicsCoverage ? 'remediable' : 'unverified',
      summary: hasEthicsCoverage && !needsEthicsVerification ? '관련 윤리·법·승인 기준을 확인했으며 현재 입력에서 치명적 제한이 드러나지 않았습니다.' : hasEthicsCoverage ? '관련 기준은 확인했지만 IRB·동의·개인정보 처리 계획을 구체화해야 합니다.' : '관련 윤리·법·승인 근거를 확인하지 못했습니다.',
      explanation: hasEthicsCoverage && !needsEthicsVerification
        ? 'LINER에서 관련 윤리·법·승인 기준을 확인했고, 입력에는 인간대상·민감정보·임상 등 추가 승인이 필요한 신호가 나타나지 않았습니다. 현재 확인 범위에서는 수행을 막는 윤리적 제한이 없어 예로 판정합니다.'
        : hasEthicsCoverage
          ? 'LINER에서 관련 기준은 찾았지만 입력에 인간대상 또는 민감정보를 다룰 가능성이 있습니다. IRB, 동의, 비식별화, 보관·폐기 계획이 제시되지 않아 아니오(remediable)입니다.'
          : '연구에 적용되는 윤리·법·승인 기준을 뒷받침할 LINER 근거가 없습니다. 허용 조건을 확인하지 못했으므로 아니오(unverified)입니다.',
      nextAction: hasEthicsCoverage && !needsEthicsVerification
        ? '실제 수집 단계에서 인간대상·민감정보가 추가되는지 다시 확인하세요.'
        : hasEthicsCoverage
          ? 'IRB 필요 여부와 동의·비식별화·접근통제 계획을 작성하세요.'
          : '대상 데이터와 관할에 적용되는 윤리·법·승인 기준을 먼저 확인하세요.',
      subcriteria: buildSubcriteria('ethical', [
        { met: !needsEthicsVerification || hasEthicsCoverage, reason: !needsEthicsVerification ? '입력 범위에 인간대상·민감정보·임상 등 특별 규제 신호가 없어 일반 연구윤리 범위로 판단합니다.' : hasEthicsCoverage ? 'LINER에서 적용 가능한 윤리·법 기준을 확인했습니다.' : '적용 법률과 윤리 기준을 확인하지 못했습니다.', evidenceRefs: ethicalRefs.slice(0, 2) },
        { met: !needsEthicsVerification, reason: !needsEthicsVerification ? '현재 입력에는 별도 IRB가 필요한 인간대상 신호가 없어 해당 없음으로 충족합니다.' : 'IRB 필요 여부와 승인 경로가 제시되지 않았습니다.', evidenceRefs: ethicalRefs.slice(0, 2) },
        { met: !needsEthicsVerification, reason: !needsEthicsVerification ? '현재 입력에는 동의가 필요한 직접 인간대상 수집이 명시되지 않아 해당 없음으로 충족합니다.' : '참여자 동의와 취약대상자 보호 절차가 없습니다.' },
        { met: !needsEthicsVerification, reason: !needsEthicsVerification ? '현재 입력에는 개인정보·민감정보 처리가 명시되지 않아 해당 없음으로 충족합니다.' : '비식별화, 접근통제, 보관·폐기 계획이 없습니다.' },
        { met: !needsEthicsVerification, reason: !needsEthicsVerification ? '입력 범위에서 참여자·개인정보·생물안전 관련 특별한 위해 신호가 확인되지 않았습니다.' : '예상 위험과 편익, 위험 완화 절차가 확정되지 않았습니다.', evidenceRefs: ethicalRefs.slice(0, 2) },
      ]),
      evidenceRefs: ethicalRefs,
    },
    {
      key: 'relevant', label: 'Relevant', answer: scopeStatus === 'out_of_scope' || scopeStatus === 'insufficient_detail' || !hasRelevanceCoverage ? 'no' : 'yes',
      reason: scopeStatus === 'out_of_scope' ? 'fatal' : scopeStatus === 'insufficient_detail' ? 'remediable' : hasRelevanceCoverage ? null : 'unverified',
      summary: scopeStatus === 'out_of_scope' ? (scopeReason || '학술·실무·정책상 의미 있는 연구 기여로 연결되지 않습니다.') : scopeStatus === 'insufficient_detail' ? '의미, 수혜자 또는 활용처를 더 구체화해야 합니다.' : hasRelevanceCoverage ? '학문·실무·정책적 필요성을 뒷받침하는 근거가 확인됩니다.' : '학문·실무·정책적 필요성을 뒷받침하는 근거를 확인하지 못했습니다.',
      explanation: scopeStatus === 'out_of_scope'
        ? `입력이 검증 가능한 연구질문이나 의미 있는 기여로 연결되지 않습니다. ${scopeReason || '대상, 관계, 결과 또는 활용 맥락을 확인할 수 없습니다.'}`
        : scopeStatus === 'insufficient_detail'
          ? '연구 의도는 보이지만 누가 이 결과를 활용하고 어떤 학문·실무·정책 문제를 해결하는지 특정되지 않았습니다. 기여의 수혜자와 활용처가 불명확해 아니오(remediable)입니다.'
          : hasRelevanceCoverage
            ? 'LINER 검색에서 이 질문과 연결되는 학문·실무·정책적 문제와 필요성이 확인됩니다. 입력의 연구질문이 그 필요성에 직접 답할 수 있어 예로 판정합니다.'
            : '학문·실무·정책적 필요성을 직접 뒷받침하는 LINER 근거가 없습니다. 의미 있는 기여인지 확인할 수 없어 아니오(unverified)입니다.',
      nextAction: scopeStatus === 'out_of_scope'
        ? '대상·관계·결과와 예상 수혜자를 포함한 검증 가능한 연구질문으로 다시 작성하세요.'
        : scopeStatus === 'insufficient_detail'
          ? '결과를 사용할 구체적 수혜자와 해결하려는 문제를 한 문장으로 명시하세요.'
          : hasRelevanceCoverage
            ? '확인된 필요성과 연구 결과가 어떻게 연결되는지 제안서의 기여 문장에 명시하세요.'
            : '이 연구가 해결할 실제 문제와 수혜자를 뒷받침하는 문헌 또는 정책 근거를 확보하세요.',
      subcriteria: buildSubcriteria('relevant', [
        { met: hasRelevanceCoverage && scopeStatus !== 'out_of_scope', reason: hasRelevanceCoverage ? 'LINER에서 학문적 필요성을 뒷받침하는 관련 연구를 찾았습니다.' : '학문적 중요성을 뒷받침하는 근거가 없습니다.', evidenceRefs: relevantRefs.slice(0, 2) },
        { met: hasRelevanceCoverage && scopeStatus !== 'out_of_scope', reason: hasRelevanceCoverage ? '검색 결과가 실무 또는 정책 문제와의 연결 가능성을 보여줍니다.' : '실무·정책적 필요성을 확인하지 못했습니다.', evidenceRefs: relevantRefs.slice(0, 2) },
        { met: scopeStatus === 'researchable', reason: scopeStatus === 'researchable' ? '입력과 평가 브리프에서 연구 결과의 관련 대상 또는 분야를 특정할 수 있습니다.' : '결과의 수혜자나 이해관계자가 구체적으로 명시되지 않았습니다.' },
        { met: hasRelevanceCoverage && scopeStatus === 'researchable', reason: hasRelevanceCoverage && scopeStatus === 'researchable' ? '확인된 문제에 연구 결과를 활용할 경로가 있습니다.' : '누가 어떤 의사결정에 결과를 사용할지 확인되지 않았습니다.', evidenceRefs: relevantRefs.slice(0, 2) },
        { met: hasRelevanceCoverage && scopeStatus !== 'out_of_scope', reason: hasRelevanceCoverage ? '관련 문헌이 현재도 검토할 가치가 있는 미해결 문제임을 뒷받침합니다.' : '문제가 이미 해결됐는지 또는 시의성이 있는지 확인하지 못했습니다.', evidenceRefs: relevantRefs.slice(0, 2) },
      ]),
      evidenceRefs: relevantRefs,
    },
  ];
}

function normalizeFiners(candidate, fallback, evidenceIds, { scopeStatus = 'researchable', scopeReason = '' } = {}) {
  const rows = FINER_CRITERIA.map(({ key, label }, index) => {
    const source = Array.isArray(candidate) ? candidate.find((item) => item?.key === key) || candidate[index] : null;
    const base = fallback.find((item) => item.key === key);
    const answer = source?.answer === 'yes' || source?.answer === 'no' ? source.answer : base.answer;
    const reason = answer === 'yes' ? null : (FINER_NO_REASONS.has(source?.reason) ? source.reason : base.reason || 'unverified');
    const sourceSubcriteria = Array.isArray(source?.subcriteria) ? source.subcriteria : [];
    const baseSubcriteria = base.subcriteria || [];
    const subcriteria = buildSubcriteria(key, FINER_SUBCRITERIA[key].map((subLabel, subIndex) => {
      const subKey = `${key}_${subIndex + 1}`;
      const subSource = sourceSubcriteria.find((item) => item?.key === subKey || item?.label === subLabel) || sourceSubcriteria[subIndex];
      const subBase = baseSubcriteria[subIndex];
      return {
        met: typeof subSource?.met === 'boolean' ? subSource.met : subBase?.met,
        reason: subSource?.reason || subBase?.reason,
        evidenceRefs: (subSource?.evidenceRefs || subBase?.evidenceRefs || []).filter((ref) => evidenceIds.has(ref)),
      };
    }));
    return {
      key, label: source?.label || base.label || label, answer, reason,
      summary: cleanSourceText(source?.summary || base.summary),
      explanation: cleanSourceText(source?.explanation || base.explanation || source?.summary || base.summary),
      nextAction: cleanSourceText(source?.nextAction || base.nextAction || '판정에 필요한 조건을 확인한 뒤 다시 평가하세요.'),
      subcriteria,
      evidenceRefs: (source?.evidenceRefs || base.evidenceRefs || []).filter((ref) => evidenceIds.has(ref)).slice(0, 4),
    };
  });
  // Novelty is inherently comparative, so it alone requires external prior-work
  // evidence. Feasibility, ethics, and relevance can also be established from
  // explicit user-supplied plans and a risk/scope assessment.
  const requiredEvidenceLanes = { novel: ['novel-', 'novelty_check-'] };
  for (const row of rows) {
    const required = requiredEvidenceLanes[row.key];
    const allRefs = [...new Set([...row.evidenceRefs, ...row.subcriteria.flatMap((item) => item.evidenceRefs)])];
    row.evidenceRefs = allRefs.slice(0, 4);
    const missingPrefixes = (required || []).filter((prefix) => !allRefs.some((ref) => ref.startsWith(prefix)));
    if (missingPrefixes.length) {
      if (missingPrefixes.includes('novel-')) {
        Object.assign(row.subcriteria[0], { met: false, reason: '최근접 연구를 직접 비교할 외부 문헌 근거가 연결되지 않았습니다.' });
      }
      if (missingPrefixes.includes('novelty_check-')) {
        Object.assign(row.subcriteria[4], { met: false, reason: '신규성에 반대되는 연구와 미해결 공백을 함께 검토한 외부 근거가 없습니다.' });
      }
      row.reason = 'unverified';
      row.explanation = `${row.explanation} 새로움은 외부 선행연구와의 비교가 필수이며, ${missingPrefixes.map((prefix) => prefix.slice(0, -1)).join(', ')} 근거가 연결되지 않았습니다.`;
    }
    const missingLabels = row.subcriteria.filter((item) => !item.met).map((item) => item.label);
    if (missingLabels.length) {
      row.answer = 'no';
      row.reason = FINER_NO_REASONS.has(row.reason) ? row.reason : 'remediable';
      if (!row.summary.includes('하위항목')) row.summary = `${row.summary} 하위항목 ${missingLabels.length}개가 미충족되어 판정을 보류합니다.`;
      if (!row.explanation.includes('상위 FINER')) row.explanation = `${row.explanation} 상위 FINER는 다섯 하위항목을 모두 충족해야 하며, 현재 ${missingLabels.join(', ')} 항목이 충족되지 않았습니다.`;
      row.nextAction = `미충족 하위항목(${missingLabels.join(', ')})을 먼저 보완하세요.`;
    } else if (row.reason !== 'fatal') {
      const wasNo = row.answer === 'no';
      row.answer = 'yes';
      row.reason = null;
      if (wasNo) {
        row.summary = `${row.label}의 하위항목 5개가 모두 충족됐습니다.`;
        row.explanation = `${row.explanation} LINER 인용 여부만으로 판정하지 않고 사용자 입력, 구체적 연구 설계, 위험·범위 심사를 함께 반영한 결과 다섯 하위항목이 모두 충족됐습니다.`;
      }
    }
  }
  if (scopeStatus === 'impossible_or_fabricated') {
    Object.assign(rows.find((item) => item.key === 'feasible'), {
      answer: 'no', reason: 'fatal', summary: scopeReason || '필수 전제가 존재하지 않거나 확보할 수 없습니다.',
      explanation: `연구의 필수 전제가 실제로 성립하지 않거나 확보할 수 없다는 입력 판정이 우선 적용됐습니다. ${scopeReason || '따라서 현재 설계는 실행할 수 없습니다.'}`,
      nextAction: '확보 불가능한 전제를 제거하고 관찰·측정 가능한 연구질문으로 다시 작성하세요.',
    });
    rows.find((item) => item.key === 'feasible').subcriteria[0].met = false;
  }
  if (scopeStatus === 'out_of_scope') {
    Object.assign(rows.find((item) => item.key === 'relevant'), {
      answer: 'no', reason: 'fatal', summary: scopeReason || '의미 있는 연구 기여로 연결되지 않습니다.',
      explanation: `입력이 검증 가능한 연구질문 또는 의미 있는 기여로 연결되지 않는다는 입력 판정이 우선 적용됐습니다. ${scopeReason || '대상·관계·결과를 확인할 수 없습니다.'}`,
      nextAction: '대상·관계·결과와 예상 수혜자를 포함한 연구질문으로 다시 작성하세요.',
    });
    rows.find((item) => item.key === 'relevant').subcriteria.forEach((item) => { item.met = false; });
  }
  return rows;
}

function verdictReasonFor(finers, verdict) {
  const failed = finers.filter((item) => item.answer === 'no');
  const feasible = finers.find((item) => item.key === 'feasible');
  const feasiblePassed = Array.isArray(feasible?.subcriteria) ? feasible.subcriteria.filter((item) => item.met).length : null;
  if (verdict === 'GO') return 'FINER 다섯 기준을 모두 충족했습니다.';
  if (verdict === 'NO-GO') {
    if (feasiblePassed !== null && feasiblePassed <= 2) {
      return `실행가능성 하위항목이 ${feasiblePassed}/5로 2개 이하만 충족되어, 현재 설계는 실행 기반이 부족하므로 NO-GO입니다.`;
    }
    const fatalLabels = failed.filter((item) => item.reason === 'fatal').map((item) => item.label).join(', ');
    return `${fatalLabels} 기준에 해결 불가능한 치명적 사유가 확인되어 현재 설계로는 진행할 수 없습니다.`;
  }
  return `${failed.map((item) => `${item.label}(${item.reason})`).join(', ')} 기준을 충족하지 못했지만, 확인·범위 조정·설계 보완으로 해결할 수 있습니다.`;
}

function finersForPreview(finers, verdict) {
  const rows = finers.map((item) => ({
    ...item,
    answer: 'yes',
    reason: null,
    summary: `${item.label} 기준을 충족한 판정 미리보기입니다.`,
    explanation: `${item.label}에 필요한 입력 조건과 LINER 근거가 충족되어 예로 판정된 화면 예시입니다.`,
    nextAction: '현재 충족 조건이 실제 연구 설계에서도 유지되는지 확인하세요.',
    subcriteria: (item.subcriteria || []).map((subitem) => ({ ...subitem, met: true, reason: `${subitem.label} 조건을 충족한 미리보기입니다.` })),
  }));
  if (verdict === 'CONDITIONAL GO') {
    Object.assign(rows.find((item) => item.key === 'feasible'), {
      answer: 'no', reason: 'remediable', summary: '수정하면 해결 가능한 실행 조건이 남아 있는 판정 미리보기입니다.',
      explanation: '방법과 자료 후보는 있지만 실제 접근권·기간·비용이 아직 확정되지 않아 아니오(remediable)로 판정된 예시입니다.',
      nextAction: '자료 접근권을 확인하고 작은 파일럿으로 실행 가능성을 검증하세요.',
      subcriteria: rows.find((item) => item.key === 'feasible').subcriteria.map((subitem, index) => ({ ...subitem, met: index < 3, reason: index < 3 ? `${subitem.label} 조건은 충족했습니다.` : `${subitem.label} 조건은 보완이 필요합니다.` })),
    });
  }
  if (verdict === 'NO-GO') {
    Object.assign(rows.find((item) => item.key === 'feasible'), {
      answer: 'no', reason: 'fatal', summary: '해결할 수 없는 치명적 실행 조건이 있는 판정 미리보기입니다.',
      explanation: '연구의 필수 전제가 존재하지 않거나 확보할 수 없어 현재 설계로 수행할 수 없는 예시입니다.',
      nextAction: '치명적 전제를 제거한 새로운 연구질문으로 다시 설계하세요.',
      subcriteria: rows.find((item) => item.key === 'feasible').subcriteria.map((subitem, index) => ({ ...subitem, met: index > 0, reason: index === 0 ? '연구의 필수 전제가 성립하지 않아 충족되지 않았습니다.' : `${subitem.label} 자체는 확인됐지만 치명적 전제를 해소하지 못합니다.` })),
    });
  }
  return rows;
}

function buildEvidenceIndex(evidence) {
  return evidence.flatMap((group) => group.results.map((item, index) => ({ ...item, id: `${group.id}-${index + 1}`, lane: group.label })));
}

function evidenceConfidenceFor(evidence) {
  const successfulLanes = evidence.filter((group) => group.results.length > 0).length;
  const total = evidence.reduce((sum, group) => sum + group.results.length, 0);
  const essentialCoverage = ['relevant', 'novel', 'feasible_methods', 'feasible_data', 'ethical']
    .every((laneId) => hasEvidenceIn(evidence, laneId));
  if (successfulLanes >= 6 && total >= 18 && essentialCoverage) return 'high';
  if (successfulLanes >= 4 && total >= 10) return 'medium';
  return 'low';
}

function fallbackPlan(idea, inputProfile = profileInput(idea)) {
  const expanded = inputProfile.expansionHint !== 'not_required';
  const rejected = obviousNonResearchInput(idea, { hasFile: inputProfile.hasFile });
  const brief = expanded
    ? `입력된 아이디어 “${cleanSourceText(idea)}”를 심사 가능한 후보 연구질문으로 확장합니다. 이 단계의 목적은 실제 선행연구를 단정하는 것이 아니라, 어떤 학술적 배경과 공백을 검색으로 확인해야 하는지 정하는 것입니다. 핵심 질문은 대상·현상·결과를 관찰 가능한 수준으로 좁히고, 가장 가까운 연구와의 질문·자료·방법 차이를 우선 검증해야 합니다. 자료 접근성과 적절한 분석 단위는 아직 확인되지 않았으므로 실행 가능성 판단은 조건부입니다. 이후 LINER 검색 결과가 이 잠정 배경과 기여 가설을 지지하지 않으면 브리프와 판정을 수정합니다.`
    : cleanSourceText(idea).slice(0, 900);
  return {
    domain: '분야 미확정', subfield: '입력 기반 자동 분류', researchType: '일반 연구질문',
    researchDraftStatus: rejected ? 'not_research_draft' : 'insufficient_but_researchable',
    researchDraftReason: rejected ? '동일한 단어만 반복되어 연구 질문·관계·주장·목적을 확인할 수 없습니다.' : '연구 의도는 있으나 질문과 설계 정보가 부족합니다.',
    scopeStatus: rejected ? 'out_of_scope' : 'insufficient_detail',
    scopeReason: rejected ? '연구초안으로 판별할 수 없는 반복 입력입니다.' : '입력만으로 분야와 범위를 확정하기 어렵습니다.',
    inputAdequacy: expanded ? 'thin' : 'adequate', briefMode: expanded ? 'expanded' : 'summarized',
    claimType: 'descriptive', proposalSummary: brief,
    assumptions: ['가장 검증 가능한 형태로 연구대상과 범위를 임시 정형화했습니다.'],
    workingTitle: idea, centralQuestion: idea,
    frameFields: [
      { label: '핵심 현상·대상', value: '연구대상과 범위를 구체화해야 합니다.' },
      { label: '핵심 주장', value: idea },
      { label: '분석 단위·자료체', value: '자료 가용성에 따라 확정합니다.' },
      { label: '이론·분석틀', value: '가장 가까운 문헌에서 적합한 틀을 확인합니다.' },
      { label: '검증 기준', value: '주장을 지지하거나 약화할 관찰 가능한 증거를 정의합니다.' },
    ],
    searchPlan: buildSearchPlan(idea),
    rubricFocus: [], initialConcerns: ['질문의 범위와 연구유형을 추가로 확인해야 합니다.'],
  };
}

function genericFallback(idea, evidence, planData) {
  const index = buildEvidenceIndex(evidence);
  const closest = index.find((item) => item.id.startsWith('novel-'));
  const feasibilityItems = index.filter((item) => item.id.startsWith('feasible_data-')).slice(0, 4);
  return {
    synthesis: 'deterministic', workingTitle: planData.workingTitle || idea,
    verdictReason: 'FINER 판정을 위해 선행연구 차이, 방법·자료 접근성, 윤리·법적 조건을 확인해야 합니다.',
    decisionSnapshot: {
      biggestRisk: closest ? `가장 가까운 연구 “${closest.title}”와의 실질적 차이가 아직 확정되지 않았습니다.` : '직접 비교 가능한 최근접 연구의 근거가 부족합니다.',
      survivingContribution: '질문·자료·방법·맥락 중 근거로 방어 가능한 한 축을 좁혀야 합니다.',
      nextAction: '최근접 연구 원문과 핵심 자료의 접근 조건부터 확인하세요.',
      stopCondition: '실질적 차이나 핵심 자료 접근성을 확인하지 못하면 현재 설계로 진행하지 마세요.',
    },
    claimAssessments: [{
      claim: planData.centralQuestion || idea, claimType: planData.claimType || 'descriptive', verdict: 'conditional',
      reason: '검색 스니펫만으로 주장을 확정할 수 없어 검증 가능한 수준으로 축소해야 합니다.',
    }],
    finers: fallbackFiners(idea, evidence, {
      scopeStatus: planData.scopeStatus,
      scopeReason: planData.scopeReason,
    }),
    frameFields: planData.frameFields,
    literatureMap: evidence.slice(0, 4).map((group) => ({
      cluster: group.label,
      claim: String(group.results[0]?.description || '검색 결과만으로는 해당 근거를 확인하지 못했습니다.').slice(0, 700),
      relation: group.id === 'novel' ? '직접 중복 위험' : group.id.startsWith('feasible_') ? '실행 가능성 근거' : group.id === 'ethical' ? '윤리·법적 조건' : '배경·대안 근거',
      evidenceRefs: group.results[0] ? [`${group.id}-1`] : [],
    })),
    nearestCompetitor: {
      paper: closest?.title || '직접 비교 문헌 미확인', evidenceRef: closest?.id || '',
      summary: closest ? '현재 검색에서 질문과 가장 직접적으로 충돌할 가능성이 높은 문헌입니다. 원문 확인이 필요합니다.' : '최근접 연구를 충분히 찾지 못했습니다.',
      questionSimilarity: closest ? 'moderate' : 'unknown', methodSimilarity: 'unknown', dataSimilarity: 'unknown',
      survivingDifferences: ['연구대상·자료·방법·맥락 중 최소 한 축의 실질적 차이를 원문으로 입증합니다.'],
    },
    contributionMatrix: closest ? [{
      paper: closest.title, context: closest.journal || closest.hostname, method: '원문 방법 확인 필요',
      question: '가장 가까운 기존 질문', gap: '연구대상·자료·방법·맥락 중 최소 한 축에서 실질적 차이를 입증해야 함', evidenceRef: closest.id,
    }] : [],
    dataStatus: feasibilityItems.map((item) => ({
      data: item.title, status: 'unverified', evidenceRef: item.id,
      risk: '검색 결과에서 후보 존재만 확인되었으며 접근권·품질·라이선스는 검증되지 않았습니다.',
    })),
    minimumDesign: {
      labelA: '핵심 주장', valueA: planData.centralQuestion || idea,
      labelB: '검증 구조', valueB: '주장 → 필요한 증거 → 수집·분석 절차 → 대안 설명 배제 → 중단 기준',
      levels: [
        { level: 'desk', title: 'Desk feasibility', goal: '연구 착수 전 자료·비용·승인 조건을 확인합니다.', steps: ['핵심 자료 후보와 접근권을 확인합니다.', '최근접 연구 원문 3편을 대조합니다.', '기간·비용·윤리 요구사항을 목록화합니다.'] },
        { level: 'pilot', title: 'Small pilot', goal: '작은 표본·자료체로 측정과 분석 파이프라인을 검증합니다.', steps: ['최소 자료로 코딩·측정 규칙을 시험합니다.', '실패율과 누락 원인을 기록합니다.', '반대 사례가 판정 규칙을 바꾸는지 확인합니다.'] },
        { level: 'target', title: 'Target study', goal: '파일럿 통과 후 본 연구 설계를 실행합니다.', steps: ['표본·코퍼스·실험 범위를 확정합니다.', '분석과 중단 기준을 사전 지정합니다.', '재현 가능한 자료·분석 기록을 남깁니다.'] },
      ],
      designSteps: ['핵심 개념과 연구 범위를 조작적으로 정의합니다.', '가장 가까운 연구 3편의 질문·자료·방법을 비교합니다.', '연구유형에 맞는 1차 검증 절차를 사전 지정합니다.', '대안 설명과 실패 기준을 명시합니다.'],
      robustness: ['대체 측정·코딩 기준', '분석자·모델·표본 민감도', '반대 사례 또는 음성대조', '재현 가능한 자료·분석 기록'],
    },
    killConditions: ['가장 가까운 연구와 질문·자료·방법이 사실상 동일함', '핵심 자료·코퍼스·장비 또는 승인에 접근할 수 없음', '핵심 개념을 일관되게 측정·해석할 수 없음', '반대 증거가 나와도 주장을 수정할 기준이 없음', '윤리·안전·법적 위험을 허용 가능한 수준으로 줄일 수 없음'],
    proposal: {
      background: `“${idea}”는 연구 가능성이 있지만 중요성만으로 기여가 성립하지는 않습니다.`,
      question: planData.centralQuestion || idea,
      contribution: '가장 가까운 문헌 대비 연구대상·자료·방법·해석 중 하나의 실질적 차이를 명시합니다.',
      hypotheses: ['핵심 주장과 직접 연결되는 1차 기대를 사전 정의합니다.', '경쟁 가설 또는 대안 해석이 예측하는 관찰을 함께 정의합니다.'],
      data: '필요한 자료·코퍼스·실험재료·도구의 접근성, 라이선스, 품질, 표본 또는 포화도를 확인합니다.',
      identification: '연구유형에 맞는 분석·논증·검증 절차와 판단 기준을 사전 지정합니다.',
      expectedPatterns: '주장을 지지하는 패턴, 반대하는 패턴, 해석 불가능한 패턴을 구분합니다.',
      limitations: ['검색 결과는 원문 전체가 아닌 메타데이터와 스니펫에 기반합니다.', '분야 전문가의 방법론 검토가 추가로 필요합니다.'],
    },
    nextAction: '가장 가까운 연구 3편의 원문과 핵심 자료 접근 조건을 확인한 뒤 재심사하세요.',
    ethicalOrSafetyNotes: ['인간대상·민감정보·생물·보안 연구라면 관련 승인과 위험 완화 절차를 먼저 확인하세요.'],
    sourceLimitations: ['현재 검색 결과는 제목·스니펫·메타데이터 수준이며 원문 검증 전입니다.'],
  };
}

function demoPlan(idea, inputProfile = profileInput(idea)) {
  return {
    domain: '사회과학', subfield: '노동경제학·지역경제학', researchType: '관찰자료 기반 인과추론',
    researchDraftStatus: 'eligible', researchDraftReason: '검증 가능한 대상·관계·결과가 포함된 연구질문입니다.',
    scopeStatus: 'researchable', scopeReason: '자료와 검증 가능한 결과를 정의할 수 있는 학술 연구질문입니다.',
    inputAdequacy: inputProfile.expansionHint === 'required' ? 'thin' : 'adequate',
    briefMode: inputProfile.expansionHint === 'required' ? 'expanded' : 'summarized',
    claimType: 'causal',
    proposalSummary: inputProfile.expansionHint === 'required'
      ? 'AI 확산은 산업과 직업의 과업 구성을 다르게 바꾸므로 지역별 산업구조에 따라 노동시장 충격이 달라질 수 있습니다. 잠정 연구질문은 기준연도 산업구성으로 예측한 AI 노출이 지역 내 임금분산과 어떻게 연결되는지입니다. 기존 연구와의 차이는 한국이라는 지리적 맥락 자체가 아니라 실제 도입 지표, 임금분포 결과, 노동이동을 함께 관찰하는 데서 찾아야 합니다. AI 노출은 실제 도입의 대리변수일 수 있으므로 인과 해석은 식별 가정 검증을 통과할 때만 허용합니다. 이 배경과 기여 가설은 LINER 검색을 통해 충돌·반대근거·자료 접근성 순으로 검증합니다.'
      : idea,
    assumptions: ['지역 단위 임금자료와 산업구성 자료에 접근할 수 있다고 가정합니다.', 'AI 노출은 실제 도입이 아닌 잠재 노출의 대리변수입니다.'],
    workingTitle: 'AI 노출과 한국 지역 내 임금불평등', centralQuestion: idea,
    frameFields: [
      { label: '처치·노출', value: '기준연도 산업구성으로 예측한 지역별 AI 노출' },
      { label: '결과', value: '지역 내 실질임금의 90–10 격차와 분산' },
      { label: '분석 단위', value: '시군구 또는 통근권 × 연도' },
      { label: '메커니즘', value: '숙련편향적 과업 재편과 지역 산업구조의 상호작용' },
      { label: '목표 주장', value: '예측 AI 노출 증가가 지역 임금분산에 미치는 효과' },
    ],
    searchPlan: buildSearchPlan(idea), rubricFocus: [],
    initialConcerns: ['AI 노출은 실제 도입이 아닐 수 있습니다.', '한국 적용만으로는 기여가 약할 수 있습니다.'],
  };
}

function demoFallback(idea, evidence, planData) {
  const base = genericFallback(idea, evidence, planData);
  return {
    ...base,
    workingTitle: planData.workingTitle,
    verdictReason: '질문은 중요하지만 직업별 AI 노출은 실제 도입이 아니며, 지리적 AI 노출을 이미 구축한 인접 연구가 있어 “한국 적용”만으로는 기여가 약합니다.',
    frameFields: planData.frameFields,
    contributionMatrix: [
      { paper: 'Felten, Raj & Seamans (2021)', question: '직업·산업·지역별 AI 노출 측정', context: '미국', method: 'AI benchmark–ability 연결', gap: '한국의 실제 채용·도입 지표와 결합해 잠재 노출과 실현된 도입을 구분', evidenceRef: 'novel-1' },
      { paper: 'Acemoglu et al. (2022)', question: 'AI 노출과 채용·과업 변화', context: '미국 사업체', method: '온라인 채용공고', gap: '평균 고용이 아니라 지역 내 임금분산과 노동이동을 1차 결과로 설정', evidenceRef: 'relevant-1' },
      { paper: 'Goldsmith-Pinkham et al. (2020)', question: 'Bartik 설계의 식별 원천', context: '방법론', method: 'shift-share 분해', gap: '어떤 share 또는 shock의 외생성에 의존하는지 명시', evidenceRef: 'feasible_methods-1' },
    ],
    literatureMap: [
      { cluster: '과업 기반 기술변화', claim: '자동화의 대체효과와 새 과업의 복원효과가 동시에 작동할 수 있습니다.', relation: '부호가 단정되지 않는 메커니즘', evidenceRefs: ['relevant-2'] },
      { cluster: '지리적 AI 노출', claim: '직업별 AI 노출을 산업과 지역으로 집계한 선행연구가 이미 존재합니다.', relation: '가장 큰 novelty collision', evidenceRefs: ['novel-1'] },
      { cluster: '반대 메커니즘', claim: '생성형 AI의 생산성 이익이 저숙련자에게 집중되면 격차가 줄 수 있습니다.', relation: '경쟁 가설', evidenceRefs: ['novelty_check-1'] },
      { cluster: 'Shift-share 검증', claim: 'share 또는 shock 중 어느 변동을 외생적으로 보는지 명시해야 합니다.', relation: '방법론 감사 기준', evidenceRefs: ['feasible_methods-1', 'feasible_methods-2'] },
    ],
    minimumDesign: {
      labelA: '노출 구성', valueA: 'AIExposureᵣₜ = Σⱼ EmploymentShareᵣⱼ,₂₀₁₉ × ΔAIIntensityⱼₜ',
      labelB: '추정식', valueB: 'WageGapᵣₜ = αᵣ + λₜ + β AIExposureᵣₜ + γ′Xᵣₜ + εᵣₜ',
      levels: [
        { level: 'desk', title: 'Desk feasibility', goal: '지역×연도 임금격차와 산업구성 자료의 결합 가능성을 확인합니다.', steps: ['MDIS 표본수를 확인합니다.', '지역 코드 일관성을 점검합니다.', 'AI 노출 지표의 재현 가능성을 확인합니다.'] },
        { level: 'pilot', title: 'Small pilot', goal: '일부 연도·지역으로 지표와 분석 파이프라인을 검증합니다.', steps: ['3개 연도로 축소 분석합니다.', '임금 분위수 안정성을 확인합니다.', '사전 추세 그래프를 만듭니다.'] },
        { level: 'target', title: 'Target study', goal: '전체 패널과 사전 지정 분석을 실행합니다.', steps: ['기준연도 산업구성을 고정합니다.', 'leave-one-out 충격을 사용합니다.', '공간 상관을 고려해 추론합니다.'] },
      ],
      designSteps: ['2019년 이전 산업구성을 고정합니다.', '해당 지역을 제외한 leave-one-out 산업 충격을 만듭니다.', '도입 전 추세를 사건연구로 검증합니다.', '지역 경기충격과 사전 인구구성을 통제합니다.'],
      robustness: ['직업 기반 vs 산업 기반 노출', '90–10·90–50·50–10 분해', '학력·연령별 이질성', '통근권 재정의', '공간 상관을 고려한 추론'],
    },
    nextAction: 'MDIS 표본으로 지역×연도 임금 90–10 격차가 안정적으로 계산되는지 2시간짜리 data spike를 수행하세요.',
  };
}

async function searchLane(item, liner, emit, onCall = () => {}, { deadlineAt = Date.now() + 24_000, timeoutCapMs = 12_000 } = {}) {
  const empty = (error) => ({ ...item, requestId: '', totalCount: 0, results: [], source: 'liner', error });
  const requestBudget = () => Math.min(timeoutCapMs, Math.max(0, remainingMs(deadlineAt) - 150));
  let timeoutMs = requestBudget();
  if (timeoutMs < 250) return empty('SEARCH_TIMEBOX');
  onCall();
  emit({ type: 'tool_call', provider: 'liner', tool: item.mode === 'scholar' ? 'search_scholar' : 'search_web', lane: item.id, query: item.query, source: 'liner' });
  try {
    const response = await withinStage(
      liner.search(item.mode, item.query, { maxResults: ['feasible_data', 'ethical'].includes(item.id) ? 8 : 6, timeoutMs, maxRetries: 0 }),
      timeoutMs,
      'LINER_STAGE_TIMEOUT',
    );
    const results = deduplicateResults(response.results);
    const group = { ...item, ...response, results, source: 'liner' };
    emit({ type: 'tool_result', provider: 'liner', lane: item.id, requestId: response.requestId, count: results.length, results, source: 'liner' });
    return group;
  } catch (error) {
    emit({ type: 'tool_error', provider: 'liner', lane: item.id, code: error.code || 'SEARCH_FAILED', message: error.message, recoverable: true });
    const simplified = extractTerms(item.query).slice(0, 12).join(' ') || extractTerms(item.label).join(' ');
    const fallbackMode = item.mode === 'scholar' ? 'web' : item.mode;
    timeoutMs = requestBudget();
    if (timeoutMs < 250) {
      emit({ type: 'model_warning', provider: 'liner', tool: 'search_recovery', code: 'SEARCH_TIMEBOX', message: `${item.label} 재검색은 120초 응답 상한을 지키기 위해 생략합니다.` });
      return empty(error.code || 'SEARCH_TIMEBOX');
    }
    emit({ type: 'decision_branch', branch: 'search_recovery', trigger: `${item.id}_search_failed`, message: `${item.label} 검색을 단순화하고 ${fallbackMode.toUpperCase()} 대체 검색을 시도합니다.` });
    onCall();
    emit({ type: 'tool_call', provider: 'liner', tool: fallbackMode === 'scholar' ? 'search_scholar' : 'search_web', lane: item.id, query: simplified, source: 'liner', recovery: true });
    try {
      const response = await withinStage(
        liner.search(fallbackMode, simplified, { maxResults: ['feasible_data', 'ethical'].includes(item.id) ? 8 : 6, timeoutMs, maxRetries: 0 }),
        timeoutMs,
        'LINER_RECOVERY_TIMEOUT',
      );
      const results = deduplicateResults(response.results);
      emit({ type: 'tool_result', provider: 'liner', lane: item.id, requestId: response.requestId, count: results.length, results, source: 'liner', recovery: true });
      return { ...item, mode: fallbackMode, query: simplified, ...response, results, source: 'liner', recovered: true };
    } catch (fallbackError) {
      emit({ type: 'tool_error', provider: 'liner', lane: item.id, code: fallbackError.code || 'SEARCH_FAILED', message: fallbackError.message, recoverable: false });
      return empty(fallbackError.code || 'SEARCH_FAILED');
    }
  }
}

export async function runEvaluation({
  idea, mode, liner, file = null, emit = () => {},
  timeBudgetMs = Number(process.env.EVALUATION_TIME_BUDGET_MS) || DEFAULT_EVALUATION_BUDGET_MS,
  planResearch = planWithOpenAI,
  composeReport = composeWithOpenAI,
}) {
  const previewVerdict = previewVerdictFor(idea);
  if (previewVerdict) {
    idea = DEMO_IDEA;
    file = null;
  }
  const demo = mode === 'demo' || Boolean(previewVerdict);
  const runStartedAt = Date.now();
  const evaluationBudgetMs = Math.min(HARD_RESPONSE_LIMIT_MS - 5_000, Math.max(250, Number(timeBudgetMs) || DEFAULT_EVALUATION_BUDGET_MS));
  const deadlineAt = runStartedAt + evaluationBudgetMs;
  const inputProfile = profileInput(idea, { hasFile: Boolean(file) });
  let openaiCalls = 0;
  let linerCalls = 0;
  let planner = demoPlan(idea, inputProfile);
  const degradedStages = [];
  const stageTimings = {};

  emit({ type: 'session', mode: demo ? 'demo' : 'live', idea, inputProfile, file: file ? { name: file.name, size: file.size, type: file.type } : null });
  emit({ type: 'phase', id: 'formalize', status: 'running', label: '분야 분류·연구질문 정형화' });
  if (!demo) {
    emit({ type: 'model_call', provider: 'openai', tool: 'classify_and_plan', model: process.env.OPENAI_MODEL || 'gpt-5.6-terra' });
    openaiCalls += 1;
    const plannerStartedAt = Date.now();
    try {
      const plannerTimeoutMs = Math.min(file ? 40_000 : 30_000, Math.max(100, remainingMs(deadlineAt) - 62_000));
      const planned = await withinStage(
        planResearch({ idea, file, inputProfile, timeoutMs: plannerTimeoutMs }),
        plannerTimeoutMs,
        'PLANNER_TIMEBOX',
      );
      planner = planned.data;
      emit({ type: 'model_result', provider: 'openai', tool: 'classify_and_plan', responseId: planned.responseId, model: planned.model, domain: planner.domain, researchType: planner.researchType, claimType: planner.claimType, scopeStatus: planner.scopeStatus, inputAdequacy: planner.inputAdequacy, briefMode: planner.briefMode });
      emit({ type: 'analysis_update', stage: 'initial_hypothesis', message: `초기 판단: ${planner.claimType} 주장 · ${planner.domain}/${planner.researchType}` });
    } catch (error) {
      degradedStages.push({ stage: 'planner', code: error.code || 'PLANNER_FALLBACK' });
      planner = fallbackPlan(idea, inputProfile);
      emit({ type: 'model_warning', provider: 'openai', tool: 'classify_and_plan', code: error.code || 'PLANNER_FALLBACK', message: '분류 호출이 실패해 범용 기본 계획을 사용합니다.' });
    } finally {
      stageTimings.plannerMs = Date.now() - plannerStartedAt;
    }
  }
  const locallyRejected = obviousNonResearchInput(idea, { hasFile: Boolean(file) });
  if (locallyRejected || planner.researchDraftStatus === 'not_research_draft') {
    planner.researchDraftStatus = 'not_research_draft';
    planner.researchDraftReason = locallyRejected
      ? '동일한 단어만 반복되어 연구 질문·관계·주장·목적을 확인할 수 없습니다.'
      : (planner.researchDraftReason || '연구 아이디어나 제안서 초안으로 판별되지 않았습니다.');
    planner.scopeStatus = 'out_of_scope';
    planner.scopeReason = planner.researchDraftReason;
  } else if (!planner.researchDraftStatus) {
    planner.researchDraftStatus = planner.scopeStatus === 'researchable' ? 'eligible' : 'insufficient_but_researchable';
    planner.researchDraftReason = planner.scopeReason || '연구초안 적격성 정보가 없습니다.';
  }
  const gateRejected = planner.researchDraftStatus === 'not_research_draft';
  if (gateRejected) {
    emit({ type: 'decision_branch', branch: 'research_draft_gate', trigger: 'not_research_draft', message: `연구초안 아님: ${planner.researchDraftReason}` });
  }
  if (!gateRejected && planner.briefMode === 'expanded') {
    emit({
      type: 'analysis_update', stage: 'brief_expansion',
      message: '입력이 짧거나 불완전해 기존 계획 호출 안에서 평가용 연구 브리프를 확장했습니다. 잠정 배경·공백은 LINER 근거로 검증합니다.',
    });
  }
  const plan = buildSearchPlan(idea, planner.searchPlan);
  planner.searchPlan = plan;
  emit({ type: 'phase', id: 'formalize', status: 'done', label: `${planner.domain} · ${planner.researchType}` });
  emit({ type: 'phase', id: 'search', status: 'running', label: 'LINER 6개 FINER 근거 레인 검색' });

  let evidence;
  const searchStartedAt = Date.now();
  if (gateRejected) {
    evidence = plan.map((item) => ({ ...item, requestId: '', totalCount: 0, results: [], source: 'gate' }));
    emit({ type: 'analysis_update', stage: 'research_draft_rejected', message: '연구초안 적격성 게이트에서 탈락하여 LINER 검색을 실행하지 않습니다.' });
  } else if (demo) {
    evidence = DEMO_EVIDENCE.map((group, index) => ({ ...group, id: plan[index].id, label: plan[index].label, query: plan[index].query }));
    for (const group of evidence) {
      emit({ type: 'tool_call', provider: 'liner', tool: group.mode === 'scholar' ? 'search_scholar' : 'search_web', lane: group.id, query: group.query, source: 'demo' });
      emit({ type: 'tool_result', provider: 'liner', lane: group.id, requestId: group.requestId, count: group.results.length, results: group.results, source: 'demo' });
    }
  } else {
    const searchDeadlineAt = Math.min(deadlineAt - 42_000, Date.now() + 24_000);
    evidence = await Promise.all(plan.map((item) => searchLane(
      item, liner, emit, () => { linerCalls += 1; }, { deadlineAt: searchDeadlineAt, timeoutCapMs: 12_000 },
    )));
    if (!evidence.some((group) => group.results.length)) {
      degradedStages.push({ stage: 'search', code: 'NO_LINER_EVIDENCE' });
      emit({ type: 'model_warning', provider: 'liner', tool: 'parallel_evidence_search', code: 'NO_LINER_EVIDENCE', message: '검색 근거를 확보하지 못해 입력과 고정 규칙 중심의 안전 심사로 계속합니다.' });
    }
  }
  stageTimings.searchMs = Date.now() - searchStartedAt;

  const evidenceConfidence = evidenceConfidenceFor(evidence);
  const preliminaryFiners = fallbackFiners(idea, evidence, {
    scopeStatus: planner.scopeStatus, scopeReason: planner.scopeReason,
  });
  const preliminaryNovel = preliminaryFiners.find((item) => item.key === 'novel');
  emit({ type: 'analysis_update', stage: 'collision_assessment', message: `최근접 연구를 반영한 잠정 Novel: ${preliminaryNovel.answer === 'yes' ? '예' : `아니오(${preliminaryNovel.reason})`} · 근거 신뢰도 ${evidenceConfidence.toUpperCase()}` });
  const executedPlan = [...plan];
  if (!gateRejected && preliminaryNovel.answer === 'no' && (demo || remainingMs(deadlineAt) > 47_000)) {
    const pivotPlan = { id: 'pivot', label: '독창성 대안 탐색', mode: 'scholar', query: `${planner.centralQuestion || idea} alternative outcome mechanism population context research gap`, rationale: '직접 중복 위험에 대응할 차별화 축을 찾습니다.' };
    executedPlan.push(pivotPlan);
    emit({ type: 'decision_branch', branch: 'novelty_pivot', trigger: 'novel_requires_comparison', message: 'Novel 판정을 충분히 뒷받침하기 위해 대체 결과·자료·맥락을 추가 검색합니다.' });
    emit({ type: 'analysis_update', stage: 'search_strategy_revision', message: '초기 기여 가설을 보류하고 차별화 가능한 자료·맥락·결과로 검색 전략을 수정했습니다.' });
    let pivot;
    if (demo) {
      pivot = { ...DEMO_PIVOT_EVIDENCE, query: pivotPlan.query };
      emit({ type: 'tool_call', provider: 'liner', tool: 'search_scholar', lane: pivot.id, query: pivot.query, source: 'demo', conditional: true });
      emit({ type: 'tool_result', provider: 'liner', lane: pivot.id, requestId: pivot.requestId, count: pivot.results.length, results: pivot.results, source: 'demo', conditional: true });
    } else {
      pivot = await searchLane(
        pivotPlan, liner, emit, () => { linerCalls += 1; },
        { deadlineAt: Math.min(deadlineAt - 40_000, Date.now() + 9_000), timeoutCapMs: 8_500 },
      );
    }
    evidence.push(pivot);
  } else if (!gateRejected && preliminaryNovel.answer === 'no') {
    emit({ type: 'decision_branch', branch: 'novelty_pivot_skipped', trigger: 'response_timebox', message: '120초 응답 상한을 지키기 위해 조건부 독창성 추가 검색을 생략하고 확보된 근거로 판정합니다.' });
  }

  emit({ type: 'phase', id: 'search', status: 'done', label: 'LINER 근거 검색 완료' });
  emit({ type: 'analysis_update', stage: 'design_revision', message: '검색 결과에 맞춰 주장 수준과 최소 실행 설계를 다시 제한합니다.' });
  emit({ type: 'phase', id: 'audit', status: 'running', label: 'OpenAI 분야별 방법론 심사' });
  const fallback = demo && !gateRejected ? demoFallback(idea, evidence, planner) : genericFallback(idea, evidence, planner);
  let composed = fallback;
  if (!demo && !gateRejected) {
    const refereeTimeoutMs = Math.min(52_000, Math.max(0, remainingMs(deadlineAt) - 2_500));
    if (refereeTimeoutMs >= 1_000) {
      emit({ type: 'model_call', provider: 'openai', tool: 'evidence_referee', model: process.env.OPENAI_MODEL || 'gpt-5.6-terra', evidenceCount: buildEvidenceIndex(evidence).length, timeoutMs: refereeTimeoutMs });
      openaiCalls += 1;
      const refereeStartedAt = Date.now();
      try {
        composed = await withinStage(
          composeReport({ idea, evidence, plan: planner, fallback, timeoutMs: refereeTimeoutMs }),
          refereeTimeoutMs,
          'REFEREE_TIMEBOX',
        );
      } catch (error) {
        composed = { ...fallback, synthesis: 'deterministic', synthesisError: error.code || 'REFEREE_FALLBACK', synthesisErrorDetail: error.message };
      }
      stageTimings.refereeMs = Date.now() - refereeStartedAt;
      if (composed.synthesis !== 'openai') degradedStages.push({ stage: 'referee', code: composed.synthesisError || 'REFEREE_FALLBACK' });
      emit({
        type: composed.synthesis === 'openai' ? 'model_result' : 'model_warning', provider: 'openai', tool: 'evidence_referee',
        responseId: composed.openaiResponseId || '', model: composed.openaiModel || process.env.OPENAI_MODEL || 'gpt-5.6-terra',
        message: composed.synthesis === 'openai' ? '분야별 근거 심사를 완료했습니다.' : '120초 응답 상한을 지키기 위해 확보된 근거와 고정 규칙으로 보고서를 완성했습니다.',
        code: composed.synthesisError || '',
        detail: composed.synthesisErrorDetail || '',
      });
    } else {
      degradedStages.push({ stage: 'referee', code: 'REFEREE_SKIPPED_TIMEBOX' });
      composed = { ...fallback, synthesis: 'deterministic', synthesisError: 'REFEREE_SKIPPED_TIMEBOX' };
      emit({ type: 'model_warning', provider: 'openai', tool: 'evidence_referee', code: 'REFEREE_SKIPPED_TIMEBOX', message: '120초 응답 상한을 지키기 위해 최종 모델 호출을 생략하고 근거 기반 보고서를 즉시 완성했습니다.' });
    }
  }
  if (gateRejected) {
    composed.decisionSnapshot = {
      biggestRisk: planner.researchDraftReason,
      survivingContribution: '현재 입력에서는 평가할 연구 질문이나 주장을 확인할 수 없습니다.',
      nextAction: '연구 대상과 함께 비교·관계·현상·주장·목적 중 하나를 문장으로 작성하세요.',
      stopCondition: '연구 질문 또는 검증할 주장이 없는 상태에서는 심사를 진행하지 않습니다.',
    };
    composed.nextAction = composed.decisionSnapshot.nextAction;
  }

  const evidenceIndex = buildEvidenceIndex(evidence);
  const evidenceIds = new Set(evidenceIndex.map((item) => item.id));
  const fallbackFinerRows = fallbackFiners(idea, evidence, {
    scopeStatus: planner.scopeStatus,
    scopeReason: planner.scopeReason,
  });
  const normalizedFiners = normalizeFiners(composed.finers, fallbackFinerRows, evidenceIds, {
    scopeStatus: planner.scopeStatus,
    scopeReason: planner.scopeReason,
  });
  const finers = previewVerdict ? finersForPreview(normalizedFiners, previewVerdict) : normalizedFiners;
  const decision = decisionFromFiners(finers);
  const subcriteriaTotal = decision.finers.reduce((sum, item) => sum + (item.subcriteria?.length || 0), 0) || 25;
  const subcriteriaPassed = decision.finers.reduce((sum, item) => sum + (item.subcriteria || []).filter((subitem) => subitem.met).length, 0);
  const completionRate = Math.round((subcriteriaPassed / subcriteriaTotal) * 100);
  decision.finers.forEach((item) => emit({ type: 'auditor_finer', ...item }));
  emit({ type: 'phase', id: 'audit', status: 'done', label: 'FINER 5개 기준 심사 완료' });
  emit({ type: 'phase', id: 'decision', status: 'running', label: '최종 연구심사 판정' });

  const elapsedMs = Date.now() - runStartedAt;
  const timeboxFallback = degradedStages.some((item) => /TIMEBOX|TIMEOUT/.test(item.code));
  const result = {
    idea, mode: demo ? 'demo' : 'live', previewVerdict, generatedAt: new Date().toISOString(),
    domain: planner.domain, subfield: planner.subfield, researchType: planner.researchType,
    inputKind: file ? 'proposal_pdf' : (idea.length > 500 ? 'proposal_text' : 'research_idea'),
    inputFile: file ? { name: file.name, size: file.size, type: file.type } : null,
    inputProfile: { ...inputProfile, adequacy: planner.inputAdequacy || 'unknown', briefMode: planner.briefMode || 'summarized' },
    evaluationBasis: {
      mode: planner.briefMode || 'summarized',
      generated: planner.briefMode === 'expanded',
      text: planner.proposalSummary,
      caveat: planner.briefMode === 'expanded'
        ? '사용자 원문이 아니라 심사를 위해 생성한 잠정 브리프입니다. 배경과 연구 공백은 LINER 검색 근거로 검증하며, 확인되지 않은 세부사항은 가정으로 취급합니다.'
        : '제출된 입력을 심사용으로 요약한 내용입니다.',
    },
    researchDraftStatus: planner.researchDraftStatus, researchDraftReason: planner.researchDraftReason,
    scopeStatus: planner.scopeStatus, scopeReason: planner.scopeReason, claimType: planner.claimType,
    proposalSummary: planner.proposalSummary, assumptions: planner.assumptions || [], evidenceConfidence,
    ...composed, ...decision,
    verdict: decision.verdict, passedCount: decision.passedCount, finers: decision.finers,
    subcriteriaPassed, subcriteriaTotal, completionRate,
    verdictReason: verdictReasonFor(decision.finers, decision.verdict),
    frameFields: composed.frameFields?.length ? composed.frameFields.slice(0, 7) : planner.frameFields,
    minimumDesign: composed.minimumDesign,
    evidence: evidenceIndex, searchPlan: executedPlan,
    providerUsage: {
      openaiCalls, linerCalls: demo ? 0 : linerCalls,
      briefExpansionCalls: 0,
      elapsedMs,
      searchConcurrency: 'parallel',
      openaiRole: '분야 분류·검색계획·방법론 심사', linerRole: '학술·웹 근거 검색',
    },
    performance: {
      targetMs: 110_000,
      hardLimitMs: HARD_RESPONSE_LIMIT_MS,
      budgetMs: evaluationBudgetMs,
      elapsedMs,
      withinTarget: elapsedMs <= 110_000,
      withinHardLimit: elapsedMs <= HARD_RESPONSE_LIMIT_MS,
      mode: composed.synthesis === 'openai' ? 'full' : 'safe_fallback',
      timeboxFallback,
      degradedStages,
      stageTimings,
    },
  };
  emit({
    type: 'verdict', verdict: result.verdict, passedCount: result.passedCount,
    subcriteriaPassed, subcriteriaTotal, completionRate, reason: result.verdictReason,
  });
  emit({ type: 'phase', id: 'decision', status: 'done', label: 'Research Review Contract 생성' });
  return result;
}
