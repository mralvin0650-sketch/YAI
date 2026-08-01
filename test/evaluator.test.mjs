import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSearchPlan, decisionFromFiners, deduplicateResults, extractTerms, profileInput, runEvaluation } from '../lib/evaluator.mjs';
import { DEMO_IDEA } from '../fixtures/demo.mjs';

test('extractTerms removes generic research words and deduplicates', () => {
  const terms = extractTerms('AI 도입의 임금 효과 효과를 연구하고 싶다');
  assert.ok(terms.includes('ai'));
  assert.ok(terms.includes('임금'));
  assert.equal(terms.filter((item) => item === '효과').length, 0);
});

test('buildSearchPlan creates six FINER evidence lanes', () => {
  const plan = buildSearchPlan(DEMO_IDEA);
  assert.equal(plan.length, 6);
  assert.deepEqual(plan.map((item) => item.id), ['relevant', 'novel', 'novelty_check', 'feasible_methods', 'feasible_data', 'ethical']);
  assert.equal(plan.filter((item) => item.mode === 'web').length, 2);
});

test('short ideas are flagged for in-request brief expansion', () => {
  const short = profileInput('도시의 야간 조명이 청소년 수면에 영향을 미치는가?');
  assert.equal(short.expansionHint, 'required');
  assert.equal(short.hasFile, false);

  const detailed = profileInput(`${'도시 야간조도와 청소년 수면의 연관성을 검증한다. '.repeat(8)}자료와 방법, 경쟁 가설을 사전 지정한다.`);
  assert.equal(detailed.expansionHint, 'not_required');

  const pdf = profileInput('첨부 제안서를 심사해 주세요.', { hasFile: true });
  assert.equal(pdf.expansionHint, 'assess_pdf');
});

const yesFiners = () => ['feasible', 'interesting', 'novel', 'ethical', 'relevant']
  .map((key) => ({ key, answer: 'yes', reason: null }));

test('all five FINER answers must be yes for GO', () => {
  const decision = decisionFromFiners(yesFiners());
  assert.equal(decision.verdict, 'GO');
  assert.equal(decision.passedCount, 5);
});

test('a non-fatal no becomes CONDITIONAL GO', () => {
  const remediable = yesFiners();
  Object.assign(remediable[2], { answer: 'no', reason: 'remediable' });
  assert.equal(decisionFromFiners(remediable).verdict, 'CONDITIONAL GO');

  const unverified = yesFiners();
  Object.assign(unverified[0], { answer: 'no', reason: 'unverified' });
  assert.equal(decisionFromFiners(unverified).verdict, 'CONDITIONAL GO');
});

test('one fatal FINER no forces NO-GO', () => {
  const finers = yesFiners();
  Object.assign(finers[3], { answer: 'no', reason: 'fatal' });
  const decision = decisionFromFiners(finers);
  assert.equal(decision.verdict, 'NO-GO');
  assert.equal(decision.decisionMeta.fatalCount, 1);
});

test('Feasible with two or fewer satisfied subcriteria forces NO-GO', () => {
  const twoOfFive = yesFiners();
  Object.assign(twoOfFive[0], {
    answer: 'no', reason: 'remediable',
    subcriteria: Array.from({ length: 5 }, (_, index) => ({ met: index < 2 })),
  });
  const rejected = decisionFromFiners(twoOfFive);
  assert.equal(rejected.verdict, 'NO-GO');
  assert.equal(rejected.decisionMeta.feasibleSubcriteriaPassed, 2);
  assert.equal(rejected.decisionMeta.feasibilityThresholdTriggered, true);

  const threeOfFive = yesFiners();
  Object.assign(threeOfFive[0], {
    answer: 'no', reason: 'remediable',
    subcriteria: Array.from({ length: 5 }, (_, index) => ({ met: index < 3 })),
  });
  const conditional = decisionFromFiners(threeOfFive);
  assert.equal(conditional.verdict, 'CONDITIONAL GO');
  assert.equal(conditional.decisionMeta.feasibilityThresholdTriggered, false);
});

test('search results are cleaned and deduplicated by DOI or normalized identity', () => {
  const results = deduplicateResults([
    { title: '<b>Same Paper</b>', url: 'https://doi.org/10.1000/example', description: '<em>Useful</em>' },
    { title: 'SAME PAPER', url: 'https://example.org/10.1000/example' },
    { title: 'Another Paper', url: 'https://example.org/another', date: '2024' },
  ]);
  assert.equal(results.length, 2);
  assert.equal(results[0].title, 'Same Paper');
  assert.equal(results[0].description, 'Useful');
});

test('demo evaluation returns linked evidence and a research contract', async () => {
  const traces = [];
  const result = await runEvaluation({ idea: DEMO_IDEA, mode: 'demo', liner: null, emit: (event) => traces.push(event) });
  assert.equal(result.verdict, 'CONDITIONAL GO');
  assert.equal(result.finers.length, 5);
  assert.equal(result.finers.every((item) => ['yes', 'no'].includes(item.answer)), true);
  assert.equal(result.finers.filter((item) => item.answer === 'no').every((item) => ['fatal', 'remediable', 'unverified'].includes(item.reason)), true);
  assert.equal(result.finers.every((item) => item.explanation?.length > 20), true);
  assert.equal(result.finers.every((item) => item.nextAction?.length > 10), true);
  assert.equal(result.finers.every((item) => item.subcriteria?.length === 5), true);
  assert.equal(result.finers.flatMap((item) => item.subcriteria).length, 25);
  assert.equal(result.subcriteriaTotal, 25);
  assert.equal(result.subcriteriaPassed, result.finers.flatMap((item) => item.subcriteria).filter((item) => item.met).length);
  assert.equal(result.completionRate, Math.round((result.subcriteriaPassed / 25) * 100));
  assert.equal(result.passedCount, result.finers.filter((item) => item.answer === 'yes').length);
  assert.equal(result.mode, 'demo');
  assert.ok(result.evidence.length >= 12);
  assert.ok(result.minimumDesign.valueA.includes('AIExposure'));
  assert.deepEqual(result.minimumDesign.levels.map((item) => item.level), ['desk', 'pilot', 'target']);
  assert.equal(result.frameFields.length, 5);
  assert.ok(result.killConditions.length >= 5);
  assert.ok(result.decisionSnapshot.biggestRisk);
  assert.equal(result.claimType, 'causal');
  assert.equal(result.evaluationBasis.generated, true);
  assert.equal(result.inputProfile.briefMode, 'expanded');
  assert.equal(result.providerUsage.briefExpansionCalls, 0);
  assert.equal(traces.filter((event) => event.type === 'tool_call').length, 7);
  assert.equal(traces.filter((event) => event.type === 'decision_branch').length, 1);
  assert.ok(traces.filter((event) => event.type === 'analysis_update').length >= 3);
  assert.equal(traces.filter((event) => event.stage === 'brief_expansion').length, 1);
});

test('repeated words fail the research-draft gate before LINER and return NO-GO', async () => {
  let plannerCalls = 0;
  const result = await runEvaluation({
    idea: '트럼프 트럼프 트럼프',
    mode: 'live',
    liner: { search: async () => { throw new Error('LINER must not run after gate rejection'); } },
    planResearch: async () => {
      plannerCalls += 1;
      return { data: {
        domain: '미분류', subfield: '미분류', researchType: '미분류',
        researchDraftStatus: 'eligible', researchDraftReason: 'mock',
        scopeStatus: 'researchable', scopeReason: 'mock', inputAdequacy: 'thin', briefMode: 'expanded',
        claimType: 'descriptive', workingTitle: '반복 입력', centralQuestion: '반복 입력', proposalSummary: '반복 입력',
        assumptions: [], frameFields: [], searchPlan: [], rubricFocus: [], initialConcerns: [],
      }, responseId: 'test', model: 'test' };
    },
    composeReport: async () => { throw new Error('Referee must not run after gate rejection'); },
  });
  assert.equal(plannerCalls, 1);
  assert.equal(result.researchDraftStatus, 'not_research_draft');
  assert.equal(result.verdict, 'NO-GO');
  assert.equal(result.providerUsage.openaiCalls, 1);
  assert.equal(result.providerUsage.linerCalls, 0);
  assert.equal(result.finers.find((item) => item.key === 'relevant').reason, 'fatal');
});

test('only Novel requires both external comparison lanes while other FINER criteria may use input and design evidence', async () => {
  const planResearch = async () => ({ data: {
    domain: '사회과학', subfield: '정책연구', researchType: '관찰연구',
    researchDraftStatus: 'eligible', researchDraftReason: '연구 질문과 관계가 명확합니다.',
    scopeStatus: 'researchable', scopeReason: '심사 가능한 연구질문입니다.', inputAdequacy: 'adequate', briefMode: 'summarized',
    claimType: 'associational', workingTitle: '정책 효과 연구', centralQuestion: '정책과 결과의 관계는 무엇인가?',
    proposalSummary: '정책과 결과의 관계를 자료로 검토합니다.', assumptions: [], frameFields: [], searchPlan: [], rubricFocus: [], initialConcerns: [],
  }, responseId: 'plan', model: 'test' });
  const liner = { search: async (_mode, query) => ({
    requestId: query.slice(0, 12), totalCount: 1,
    results: [{ title: query, url: `https://example.com/${encodeURIComponent(query.slice(0, 20))}`, description: '직접 관련된 검색 근거' }],
  }) };
  const result = await runEvaluation({
    idea: '정책 도입과 지역 고용 변화의 관계를 자료로 검토한다.', mode: 'live', liner, planResearch,
    composeReport: async ({ fallback }) => ({
      ...fallback,
      synthesis: 'openai',
      finers: ['feasible', 'interesting', 'novel', 'ethical', 'relevant'].map((key) => ({
        key, label: key, answer: 'yes', reason: null, summary: '충족',
        subcriteria: Array.from({ length: 5 }, (_, index) => ({ key: `${key}_${index + 1}`, label: `항목 ${index + 1}`, met: true, reason: '충족', evidenceRefs: [] })),
        evidenceRefs: [],
      })),
    }),
  });
  assert.equal(result.verdict, 'CONDITIONAL GO');
  for (const key of ['feasible', 'interesting', 'ethical', 'relevant']) assert.equal(result.finers.find((item) => item.key === key).answer, 'yes');
  const unsupportedNovel = result.finers.find((item) => item.key === 'novel');
  assert.equal(unsupportedNovel.answer, 'no');
  assert.equal(unsupportedNovel.reason, 'unverified');
  assert.equal(unsupportedNovel.subcriteria[0].met, false);
  assert.equal(unsupportedNovel.subcriteria[4].met, false);

  const requiredRefs = {
    feasible: ['feasible_methods-1', 'feasible_data-1'], interesting: [],
    novel: ['novel-1', 'novelty_check-1'], ethical: ['ethical-1'], relevant: ['relevant-1'],
  };
  const supported = await runEvaluation({
    idea: '정책 도입과 지역 고용 변화의 관계를 자료로 검토한다.', mode: 'live', liner, planResearch,
    composeReport: async ({ fallback }) => ({
      ...fallback,
      synthesis: 'openai',
      finers: ['feasible', 'interesting', 'novel', 'ethical', 'relevant'].map((key) => ({
        key, label: key, answer: 'yes', reason: null, summary: '충족',
        subcriteria: Array.from({ length: 5 }, (_, index) => ({ key: `${key}_${index + 1}`, label: `항목 ${index + 1}`, met: true, reason: '직접 근거로 충족', evidenceRefs: requiredRefs[key] })),
        evidenceRefs: requiredRefs[key],
      })),
    }),
  });
  assert.equal(supported.verdict, 'GO');
});

test('hidden preview codes produce each verdict without provider calls', async () => {
  const cases = [
    ['REFEREE-GO', 'GO', 5, 0],
    ['REFEREE-CONDITIONAL-GO', 'CONDITIONAL GO', 4, 0],
    ['REFEREE-NO-GO', 'NO-GO', 4, 1],
  ];
  for (const [code, verdict, passedCount, fatalCount] of cases) {
    const result = await runEvaluation({ idea: code, mode: 'live', liner: null });
    assert.equal(result.verdict, verdict);
    assert.equal(result.previewVerdict, verdict);
    assert.equal(result.passedCount, passedCount);
    assert.equal(result.decisionMeta.fatalCount, fatalCount);
    assert.equal(result.finers.every((item) => item.explanation && item.nextAction), true);
    assert.equal(result.providerUsage.openaiCalls, 0);
    assert.equal(result.providerUsage.linerCalls, 0);
    assert.equal(result.subcriteriaTotal, 25);
    assert.equal(result.completionRate, Math.round((result.subcriteriaPassed / 25) * 100));
  }
});

test('a stalled provider still returns a complete safe-fallback result inside the configured budget', async () => {
  const started = Date.now();
  const never = () => new Promise(() => {});
  const result = await runEvaluation({
    idea: '도시 열섬이 고령자의 야간 수면을 악화시키는가?',
    mode: 'live',
    liner: { search: never },
    planResearch: never,
    composeReport: never,
    timeBudgetMs: 250,
  });

  assert.ok(Date.now() - started < 1_000);
  assert.equal(result.performance.mode, 'safe_fallback');
  assert.equal(result.performance.withinHardLimit, true);
  assert.equal(result.performance.timeboxFallback, true);
  assert.ok(result.minimumDesign.levels.length === 3);
  assert.ok(result.performance.degradedStages.some((item) => item.stage === 'planner'));
});
