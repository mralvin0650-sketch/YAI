const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const stripMarkup = (value = '') => String(value)
  .replace(/<\/?[a-z][^>]*>/gi, ' ')
  .replace(/&nbsp;/gi, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/\s+/g, ' ')
  .trim();
const escapePlain = (value = '') => String(value).replace(/[&<>'"]/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;',
})[char]);
const escapeHtml = (value = '') => escapePlain(stripMarkup(value));
const safeUrl = (value = '') => /^https?:\/\//i.test(value) ? value : '#';
const formatBytes = (bytes = 0) => bytes >= 1_048_576
  ? `${(bytes / 1_048_576).toFixed(1)} MB`
  : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const statusLabel = (value = '') => String(value).replaceAll('_', ' ').toUpperCase();
const demoAccess = new URLSearchParams(window.location.search).get('access') || '';
const apiHeaders = (extra = {}) => ({ ...extra, ...(demoAccess ? { 'X-Demo-Access': demoAccess } : {}) });

const dom = {
  form: $('#ideaForm'), input: $('#ideaInput'), counter: $('#charCount'), run: $('#runButton'),
  file: $('#proposalFile'), fileState: $('#fileState'), fileName: $('#fileName'), fileMeta: $('#fileMeta'), removeFile: $('#removeFile'),
  workspace: $('#workspace'), report: $('#report'), apiState: $('#apiState'), modeNote: $('#modeNote'),
  progress: $('#progressBar'), phaseSummary: $('#phaseSummary'), timeline: $('#timeline'), decisions: $('#agentDecisions'),
  evidence: $('#evidenceFeed'), raw: $('#rawFeed'), rawWindow: $('#rawWindowButton'), streamLabel: $('#streamLabel'), sourceCount: $('#sourceCount'),
  auditor: $('#auditorMini'), verdictEmpty: $('#verdictEmpty'), verdictContent: $('#verdictContent'),
  verdictWord: $('#verdictWord'), finerPercent: $('#finerPercent'), finerPassed: $('#finerPassed'), finerBar: $('#finerBar'),
  verdictReason: $('#verdictReason'), decisionRule: $('#decisionRule'), elapsed: $('#elapsed'), runModeBadge: $('#runModeBadge'),
  toast: $('#toast'), export: $('#exportButton'), inputScreen: $('#inputScreen'), verdictScene: $('#verdictScene'),
  verdictAnimation: $('#verdictAnimation'), verdictSceneTitle: $('#verdictSceneTitle'),
  verdictSceneLine: $('#verdictSceneLine'), revealReport: $('#revealReportButton'), newReview: $('#newReviewButton'), brandHome: $('#brandHome'),
  chapterNumber: $('#chapterNumber'), chapterTitle: $('#chapterTitle'), progressPercent: $('#progressPercent'),
  previousPage: $('#previousPage'), nextPage: $('#nextPage'), reportPageLabel: $('#reportPageLabel'), reportPageTitle: $('#reportPageTitle'),
};

const state = {
  status: null,
  mode: 'demo',
  running: false,
  sources: 0,
  result: null,
  file: null,
  timer: null,
  started: null,
  rawLines: [],
  completedPhases: new Set(),
  rawChannel: typeof BroadcastChannel === 'function' ? new BroadcastChannel('referee-0-raw') : null,
  screen: 'input',
  reportPage: 0,
  revealTimer: null,
};

const SCREEN_META = {
  input: ['CHAPTER I', '연구 아이디어 접수'],
  loading: ['CHAPTER II', '교수의 심사실'],
  verdict: ['CHAPTER III', '최종 판정'],
  report: ['CHAPTER IV', '심사 보고서'],
};

const REPORT_PAGE_TITLES = ['최종 판정', 'FINER 심사표', '연구질문 구조', '문헌 지도', '차별성 검토', '자료 가용성', '최소 실행 설계', '제안서 초안'];
const VERDICT_PREVIEW_CODES = new Set(['REFEREE-GO', 'REFEREE-CONDITIONAL-GO', 'REFEREE-NO-GO']);

const VERDICT_SCENES = {
  GO: {
    animation: '/assets/professor-verdict-go.png',
    title: 'GO — 진행해도 좋습니다.',
    line: '핵심 주장이 살아남았습니다. 다만 보고서의 조건을 설계에 반영하십시오.',
  },
  'CONDITIONAL GO': {
    animation: '/assets/professor-verdict-conditional-sofa.png',
    title: 'CONDITIONAL GO — 조건부 통과.',
    line: '연구는 살아남았지만, 몇 가지 치명적 가정을 먼저 해결해야 합니다.',
  },
  'NO-GO': {
    animation: '/assets/professor-ashtray-sequence.png',
    title: 'NO-GO — 이대로는 안 됩니다.',
    line: '지금 쓰기 시작하기보다 질문이나 설계를 바꾸는 편이 낫습니다.',
  },
};

function showScreen(name) {
  const target = $(`[data-screen="${name}"]`);
  if (!target) return;
  state.screen = name;
  clearTimeout(showScreen.hideTimer);
  $$('.screen').forEach((screen) => {
    if (screen === target) {
      screen.hidden = false;
      requestAnimationFrame(() => screen.classList.add('is-active'));
      return;
    }
    screen.classList.remove('is-active');
    setTimeout(() => {
      if (!screen.classList.contains('is-active')) screen.hidden = true;
    }, 400);
  });
  const [chapter, title] = SCREEN_META[name] || ['', ''];
  dom.chapterNumber.textContent = chapter;
  dom.chapterTitle.textContent = title;
  dom.newReview.hidden = name === 'input' || name === 'loading';
}

function showReportPage(page, { focus = false } = {}) {
  const safePage = Math.max(0, Math.min(REPORT_PAGE_TITLES.length - 1, Number(page) || 0));
  state.reportPage = safePage;
  $$('.report-page').forEach((folio, index) => {
    const current = index === safePage;
    folio.hidden = !current;
    folio.classList.toggle('is-current', current);
    if (current) $('.folio-scroll', folio)?.scrollTo({ top: 0, behavior: 'instant' });
  });
  $$('#pageDots button').forEach((button) => button.classList.toggle('active', Number(button.dataset.page) === safePage));
  dom.reportPageLabel.textContent = String(safePage + 1);
  dom.reportPageTitle.textContent = REPORT_PAGE_TITLES[safePage];
  dom.previousPage.disabled = safePage === 0;
  dom.nextPage.disabled = safePage === REPORT_PAGE_TITLES.length - 1;
  if (focus) $(`[data-report-page="${safePage}"] h3`)?.focus?.({ preventScroll: true });
}

function openReport() {
  clearTimeout(state.revealTimer);
  showReportPage(0);
  showScreen('report');
}

function presentVerdict(result) {
  const scene = VERDICT_SCENES[result.verdict] || VERDICT_SCENES['CONDITIONAL GO'];
  dom.verdictScene.dataset.verdict = result.verdict;
  dom.verdictSceneTitle.textContent = scene.title;
  dom.verdictSceneLine.textContent = scene.line;
  dom.verdictAnimation.alt = `${result.verdict} 판정을 내리는 교수 캐릭터`;
  dom.verdictAnimation.src = `${scene.animation}?play=${Date.now()}`;
  dom.report.hidden = false;
  showScreen('verdict');
  clearTimeout(state.revealTimer);
  state.revealTimer = setTimeout(openReport, 4200);
}

function startNewReview(event) {
  event?.preventDefault();
  if (state.running) return toast('현재 심사가 끝난 뒤 새 심사를 시작할 수 있습니다.');
  clearTimeout(state.revealTimer);
  showScreen('input');
  setTimeout(() => dom.input.focus({ preventScroll: true }), 420);
}

function toast(message) {
  dom.toast.textContent = message;
  dom.toast.classList.add('show');
  clearTimeout(toast.timeout);
  toast.timeout = setTimeout(() => dom.toast.classList.remove('show'), 2600);
}

function updateCounter() {
  dom.counter.textContent = dom.input.value.length.toLocaleString('ko-KR');
}

function setMode(mode) {
  if (mode === 'live' && !(state.status?.linerConfigured && state.status?.openaiConfigured)) {
    toast('LIVE 모드는 OpenAI와 LINER API 설정이 모두 필요합니다.');
    return false;
  }
  if (mode === 'demo' && state.file) {
    toast('PDF 심사는 LIVE 모드에서만 가능합니다.');
    return false;
  }
  state.mode = mode;
  $$('.mode').forEach((button) => {
    const active = button.dataset.mode === mode;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  dom.modeNote.textContent = mode === 'live'
    ? 'OpenAI가 질문과 주장 수준을 구조화하고, LINER가 실시간 근거를 수집합니다. PDF는 첫 구조화 단계에서만 읽습니다.'
    : '검증된 데모 근거로 전체 에이전트 흐름을 재현합니다.';
  return true;
}

async function loadStatus() {
  try {
    const response = await fetch('/api/status', { headers: apiHeaders() });
    if (!response.ok) throw new Error(`Status ${response.status}`);
    state.status = await response.json();
    const allReady = state.status.linerConfigured && state.status.openaiConfigured;
    dom.apiState.innerHTML = `<span class="status-dot ${allReady ? 'live' : ''}"></span><span>${allReady ? `OPENAI × LINER · ≤${state.status.maxResponseSeconds || 120}s` : 'DEMO MODE · API 확인 필요'}</span>`;
    const liveButton = $('.mode[data-mode="live"]');
    liveButton.disabled = !allReady;
    liveButton.title = allReady ? 'OpenAI × LINER 실시간 심사' : '서버에 두 API 키를 설정하세요.';
    setMode(allReady ? 'live' : 'demo');
  } catch {
    dom.apiState.innerHTML = '<span class="status-dot"></span><span>SERVER OFFLINE</span>';
  }
}

function persistRaw() {
  const value = state.rawLines.join('\n\n').slice(-250_000);
  try { localStorage.setItem('referee-0-raw', value); } catch { /* Storage may be disabled. */ }
}

function resetRun() {
  clearTimeout(state.revealTimer);
  state.sources = 0;
  state.result = null;
  state.rawLines = [];
  state.completedPhases.clear();
  persistRaw();
  state.rawChannel?.postMessage({ type: 'reset' });
  dom.sourceCount.textContent = '0 sources';
  dom.progress.style.width = '2%';
  dom.progressPercent.textContent = '2%';
  dom.phaseSummary.textContent = '심사 시작';
  dom.streamLabel.textContent = '분야 분류와 검색 계획 수립 중';
  dom.evidence.innerHTML = '<div class="evidence-group"><p><span>REVIEW PIPELINE</span><b>OPENAI → LINER → OPENAI</b></p><div class="source-card"><strong>주장 수준을 먼저 분류한 뒤, 적합한 근거와 방법론을 심사합니다.</strong><small>OpenAI planning · LINER evidence · OpenAI referee</small></div></div>';
  dom.raw.textContent = '';
  dom.decisions.innerHTML = '<p>새 근거가 판단을 바꾸는 순간을 기록합니다.</p>';
  dom.auditor.innerHTML = '<p>FINER 판정이 여기에 표시됩니다.</p>';
  $$('.timeline li').forEach((item) => item.classList.remove('running', 'done'));
  dom.verdictEmpty.hidden = false;
  dom.verdictContent.hidden = true;
  dom.report.hidden = true;
  dom.verdictScene.hidden = true;
  dom.workspace.hidden = false;
  dom.runModeBadge.textContent = state.mode === 'live' ? 'OPENAI × LINER LIVE' : 'DEMO EVIDENCE';
  showReportPage(0);
  startTimer();
  showScreen('loading');
}

function startTimer() {
  clearInterval(state.timer);
  state.started = Date.now();
  dom.elapsed.textContent = '00:00';
  state.timer = setInterval(() => {
    const seconds = Math.floor((Date.now() - state.started) / 1000);
    dom.elapsed.textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    if (seconds === 90) dom.streamLabel.textContent = '시간예산 보호 중 · 120초 이전 결과를 확정합니다.';
  }, 500);
}

function appendRaw(trace) {
  const time = new Date().toISOString();
  const line = `[${time}] ${JSON.stringify(trace, null, 2)}`;
  state.rawLines.push(line);
  dom.raw.textContent += `${line}\n\n`;
  dom.raw.scrollTop = dom.raw.scrollHeight;
  persistRaw();
  state.rawChannel?.postMessage({ type: 'line', line });
}

function setPhase(id, status, label) {
  const item = $(`[data-phase="${id}"]`, dom.timeline);
  if (!item) return;
  item.classList.toggle('running', status === 'running');
  item.classList.toggle('done', status === 'done');
  if (status === 'done') state.completedPhases.add(id);
  dom.phaseSummary.textContent = status === 'done' ? `${label} 완료` : label;
  const progress = Math.max(4, state.completedPhases.size * 25 + (status === 'running' ? 9 : 0));
  const safeProgress = Math.min(100, progress);
  dom.progress.style.width = `${safeProgress}%`;
  dom.progressPercent.textContent = `${safeProgress}%`;
}

function renderDecision(trace) {
  if ($('p', dom.decisions)) dom.decisions.innerHTML = '';
  const item = document.createElement('div');
  item.className = `agent-decision ${trace.type === 'decision_branch' ? 'branch' : ''}`;
  item.innerHTML = `<small>${trace.type === 'decision_branch' ? 'SEARCH REVISION' : 'JUDGMENT UPDATE'}</small><p>${escapeHtml(trace.message || trace.detail || trace.label || '')}</p>`;
  dom.decisions.append(item);
}

function renderEvidenceGroup(trace) {
  const group = document.createElement('div');
  group.className = 'evidence-group';
  const sourceLabel = trace.source === 'liner' ? 'LINER API' : trace.source === 'web' ? 'WEB FALLBACK' : 'DEMO FIXTURE';
  group.innerHTML = `<p><span>${escapeHtml(trace.lane?.toUpperCase())}</span><b>${sourceLabel} · ${trace.count}</b></p>` +
    (trace.results || []).slice(0, 4).map((item) => `
      <a class="source-card" href="${safeUrl(item.url)}" target="_blank" rel="noreferrer">
        <strong>${escapeHtml(item.title)}</strong>
        <small>${escapeHtml([item.journal || item.hostname, item.date, item.citationCount != null ? `${item.citationCount} cites` : ''].filter(Boolean).join(' · '))}</small>
      </a>`).join('');
  dom.evidence.append(group);
  dom.evidence.scrollTop = dom.evidence.scrollHeight;
  state.sources += Number(trace.count || 0);
  dom.sourceCount.textContent = `${state.sources} sources`;
}

function renderMiniFiner(trace) {
  if ($('p', dom.auditor)) dom.auditor.innerHTML = '';
  const row = document.createElement('div');
  row.className = `mini-score ${escapeHtml(trace.answer)}`;
  row.innerHTML = `<div><span>${escapeHtml(trace.label)}</span><i style="--score:${trace.answer === 'yes' ? 100 : 0}%"></i></div><b>${trace.answer === 'yes' ? '예' : '아니오'}</b>`;
  dom.auditor.append(row);
}

function evidenceById(id) {
  return state.result?.evidence?.find((item) => item.id === id);
}

function citationNumber(id) {
  const index = state.result?.evidence?.findIndex((item) => item.id === id) ?? -1;
  return index >= 0 ? index + 1 : id;
}

function evidenceLinks(refs = []) {
  return refs.filter(Boolean).map((ref) => {
    const evidence = evidenceById(ref);
    const number = citationNumber(ref);
    return evidence
      ? `<a class="evidence-ref" href="${safeUrl(evidence.url)}" target="_blank" rel="noreferrer" title="${escapeHtml(evidence.title)}">[${escapePlain(number)}]</a>`
      : `<span class="evidence-ref">[${escapeHtml(number)}]</span>`;
  }).join(' ');
}

function linkedText(value = '') {
  const clean = stripMarkup(value);
  const referencePattern = /\[(?:evidence:)?([a-z][a-z0-9_-]*-\d+)\]|([a-z][a-z0-9_-]*-\d+)/gi;
  let html = '';
  let lastIndex = 0;
  for (const match of clean.matchAll(referencePattern)) {
    const reference = match[1] || match[2];
    if (!evidenceById(reference)) continue;
    html += escapePlain(clean.slice(lastIndex, match.index));
    html += evidenceLinks([reference]);
    lastIndex = match.index + match[0].length;
  }
  return html + escapePlain(clean.slice(lastIndex));
}

function applyVerdict({ verdict, passedCount = 0, subcriteriaPassed, subcriteriaTotal = 25, completionRate, reason }) {
  const resolvedPassed = Number.isFinite(subcriteriaPassed) ? subcriteriaPassed : passedCount * 5;
  const resolvedTotal = Number.isFinite(subcriteriaTotal) && subcriteriaTotal > 0 ? subcriteriaTotal : 25;
  const percentage = Number.isFinite(completionRate) ? completionRate : Math.round((resolvedPassed / resolvedTotal) * 100);
  dom.verdictEmpty.hidden = true;
  dom.verdictContent.hidden = false;
  dom.verdictWord.textContent = verdict;
  dom.verdictWord.dataset.verdict = verdict;
  $('.verdict-paper')?.setAttribute('data-verdict', verdict);
  dom.finerPercent.textContent = percentage;
  dom.finerPassed.textContent = resolvedPassed;
  requestAnimationFrame(() => { dom.finerBar.style.width = `${Math.max(0, Math.min(100, percentage))}%`; });
  dom.verdictReason.innerHTML = linkedText(reason);
}

function handleTrace(trace) {
  appendRaw(trace);
  if (trace.type === 'phase') {
    setPhase(trace.id, trace.status, trace.label);
    dom.streamLabel.textContent = trace.status === 'done' ? `${trace.label} 완료` : trace.label;
  }
  if (trace.type === 'tool_call') dom.streamLabel.textContent = `${trace.tool} · ${trace.lane}`;
  if (trace.type === 'decision_branch') {
    dom.streamLabel.textContent = trace.message;
    renderDecision(trace);
  }
  if (trace.type === 'analysis_update') renderDecision(trace);
  if (trace.type === 'model_call') dom.streamLabel.textContent = `OpenAI · ${trace.tool}`;
  if (trace.type === 'model_result') dom.streamLabel.textContent = trace.message || `OpenAI · ${trace.tool} 완료`;
  if (trace.type === 'model_warning' || trace.type === 'tool_error') dom.streamLabel.textContent = trace.message || '일부 단계가 대체 경로로 진행됩니다.';
  if (trace.type === 'tool_result') renderEvidenceGroup(trace);
  if (trace.type === 'auditor_finer') renderMiniFiner(trace);
  if (trace.type === 'verdict') applyVerdict(trace);
}

async function consumeSse(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value || new Uint8Array(), { stream: !done }).replace(/\r\n/g, '\n');
    const blocks = buffer.split('\n\n');
    buffer = blocks.pop() || '';
    for (const block of blocks) {
      if (!block.trim()) continue;
      let event = 'message';
      const data = [];
      block.split('\n').forEach((line) => {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        if (line.startsWith('data:')) data.push(line.slice(5).trim());
      });
      if (!data.length) continue;
      const payload = JSON.parse(data.join('\n'));
      if (event === 'trace') handleTrace(payload);
      if (event === 'result') renderResult(payload);
      if (event === 'failure') throw new Error(payload.error);
    }
    if (done) break;
  }
}

async function fileToPayload(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ name: file.name, type: 'application/pdf', size: file.size, data: reader.result });
    reader.onerror = () => reject(new Error('PDF를 읽지 못했습니다.'));
    reader.readAsDataURL(file);
  });
}

async function handleFileSelection() {
  const file = dom.file.files?.[0];
  if (!file) return;
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    dom.file.value = '';
    return toast('PDF 파일만 첨부할 수 있습니다.');
  }
  if (file.size > 10 * 1024 * 1024) {
    dom.file.value = '';
    return toast('PDF는 최대 10MB까지 첨부할 수 있습니다.');
  }
  if (!setMode('live')) {
    dom.file.value = '';
    return;
  }
  try {
    state.file = await fileToPayload(file);
    dom.fileName.textContent = file.name;
    dom.fileMeta.textContent = `${formatBytes(file.size)} · 분석 후 저장하지 않음`;
    dom.fileState.hidden = false;
    toast('PDF 제안서를 첨부했습니다.');
  } catch (error) {
    dom.file.value = '';
    toast(error.message);
  }
}

function removeFile() {
  state.file = null;
  dom.file.value = '';
  dom.fileState.hidden = true;
  toast('첨부 PDF를 제거했습니다.');
}

async function runEvaluation(event) {
  event.preventDefault();
  if (state.running) return;
  const idea = dom.input.value.trim();
  const previewMode = VERDICT_PREVIEW_CODES.has(idea.toUpperCase());
  if (!state.file && idea.length < 10) return toast('연구 아이디어를 10자 이상 입력하거나 PDF를 첨부해 주세요.');
  if (idea.length > 2000) return toast('입력은 2,000자를 넘을 수 없습니다.');
  if (state.file && state.mode !== 'live') return toast('PDF 심사는 LIVE 모드에서만 가능합니다.');
  state.running = true;
  dom.run.disabled = true;
  dom.run.querySelector('span').textContent = '심사 진행 중';
  resetRun();
  const controller = new AbortController();
  const clientDeadline = setTimeout(() => controller.abort(), 120_000);
  try {
    const response = await fetch('/api/evaluate', {
      method: 'POST',
      headers: apiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ idea, mode: previewMode ? 'demo' : state.mode, file: previewMode ? null : state.file }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const payload = await response.json().catch(() => ({}));
      throw new Error(payload.error || `서버 오류 (${response.status})`);
    }
    await consumeSse(response);
    dom.progress.style.width = '100%';
    dom.progressPercent.textContent = '100%';
    dom.phaseSummary.textContent = '심사 완료';
    dom.streamLabel.textContent = 'Research Design Contract 생성 완료';
    toast('사전심사가 완료되었습니다.');
  } catch (error) {
    const message = error.name === 'AbortError' ? '120초 응답 상한을 초과해 요청을 중단했습니다. 다시 실행해 주세요.' : error.message;
    appendRaw({ type: 'client_error', message });
    toast(message || '심사 중 오류가 발생했습니다.');
    dom.streamLabel.textContent = '오류로 중단됨';
  } finally {
    clearTimeout(clientDeadline);
    clearInterval(state.timer);
    state.running = false;
    dom.run.disabled = false;
    dom.run.querySelector('span').textContent = '다시 심사하기';
  }
}

function renderFiners(finers = []) {
  $('#finerGrid').innerHTML = finers.map((item, index) => {
    const subcriteria = item.subcriteria || [];
    const metCount = subcriteria.filter((subitem) => subitem.met).length;
    const scoreClass = metCount === 5 ? 'yes' : 'no';
    return `
    <article class="score-card finer-card ${scoreClass} ${escapeHtml(item.reason || '')}">
      <div class="score-top"><span>0${index + 1} / ${escapeHtml(item.label)}</span><span>${metCount === 5 ? '전체 충족' : `${5 - metCount}개 미충족`}</span></div>
      <div class="finer-answer" aria-label="하위항목 5개 중 ${metCount}개 충족"><strong>${metCount}</strong><small>/ 5</small></div>
      ${metCount === 5 ? '<div class="finer-reason pass">5개 모두 충족</div>' : `<div class="finer-reason">${metCount}개 충족 · ${5 - metCount}개 미충족</div>`}
      <p class="finer-summary">${linkedText(item.summary)}</p>
      <div class="finer-subcriteria">
        <div class="finer-subcriteria-head"><strong>5개 하위항목</strong><span>${metCount} / 5 충족</span></div>
        <ol>${subcriteria.map((subitem) => `
          <li class="${subitem.met ? 'met' : 'unmet'}">
            <span class="subcriterion-mark">${subitem.met ? '✓' : '×'}</span>
            <div><b>${escapeHtml(subitem.label)} <em>${subitem.met ? '충족' : '미충족'}</em><small>${subitem.evidenceRefs?.length ? 'LINER + 설계' : '입력·설계 심사'}</small></b><p>${linkedText(subitem.reason)} ${evidenceLinks(subitem.evidenceRefs)}</p></div>
          </li>`).join('')}</ol>
      </div>
      <div class="finer-detail">
        <strong>판정 이유</strong>
        <p>${linkedText(item.explanation || item.summary)} ${evidenceLinks(item.evidenceRefs)}</p>
      </div>
      <div class="finer-detail next">
        <strong>${metCount === 5 ? '유지·확인 사항' : '다음 확인·보완'}</strong>
        <p>${linkedText(item.nextAction || '판정 조건을 확인한 뒤 다시 평가하세요.')}</p>
      </div>
    </article>`;
  }).join('');
}

function renderResult(result) {
  state.result = result;
  applyVerdict({
    verdict: result.verdict,
    passedCount: result.passedCount,
    subcriteriaPassed: result.subcriteriaPassed,
    subcriteriaTotal: result.subcriteriaTotal,
    completionRate: result.completionRate,
    reason: result.verdictReason,
  });
  dom.decisionRule.textContent = result.rule;
  renderFiners(result.finers);

  const basis = result.evaluationBasis;
  const basisCard = $('#evaluationBasisCard');
  basisCard.hidden = !basis?.text;
  if (basis?.text) {
    basisCard.classList.toggle('expanded', Boolean(basis.generated));
    $('#briefModeBadge').textContent = basis.generated ? 'AI-EXPANDED · PROVISIONAL' : 'SUBMITTED BASIS · SUMMARIZED';
    $('#evaluationBasisText').innerHTML = linkedText(basis.text);
    $('#inputAdequacyBadge').textContent = `${statusLabel(result.inputProfile?.adequacy || 'unknown')} INPUT`;
    $('#evaluationBasisCaveat').innerHTML = linkedText(basis.caveat);
  }

  const snapshot = result.decisionSnapshot || {};
  $('#biggestRisk').innerHTML = linkedText(snapshot.biggestRisk || result.killConditions?.[0] || '—');
  $('#survivingContribution').innerHTML = linkedText(snapshot.survivingContribution || result.proposal?.contribution || '—');
  $('#snapshotNextAction').innerHTML = linkedText(snapshot.nextAction || result.nextAction || '—');
  $('#snapshotStopCondition').innerHTML = linkedText(snapshot.stopCondition || result.killConditions?.[0] || '—');

  $('#claimType').textContent = statusLabel(result.claimType || 'claim not classified');
  $('#evidenceConfidence').textContent = `${statusLabel(result.evidenceConfidence || 'unknown')} EVIDENCE`;
  $('#questionContract').innerHTML = (result.frameFields || []).map((item) => `<div><dt>${escapeHtml(item.label)}</dt><dd>${linkedText(item.value)}</dd></div>`).join('');
  $('#assumptionsList').innerHTML = (result.assumptions || []).map((item) => `<li>${linkedText(item)}</li>`).join('') || '<li>명시적으로 추가한 가정 없음</li>';
  $('#claimAssessments').innerHTML = (result.claimAssessments || []).map((item) => `<div class="claim-row"><span>${escapeHtml(item.claimType)}</span><b>${escapeHtml(item.verdict)}</b><p><strong>${linkedText(item.claim)}</strong><br />${linkedText(item.reason)}</p></div>`).join('') || '<p class="empty-note">주장 수준별 판정 정보 없음</p>';

  $('#literatureMap').innerHTML = (result.literatureMap || []).map((item) => `
    <div class="map-item"><strong>${escapeHtml(item.cluster)}</strong><div><p>${linkedText(item.claim)}</p><small>${escapeHtml(item.relation)} · ${evidenceLinks(item.evidenceRefs)}</small></div></div>`).join('');

  const nearest = result.nearestCompetitor || {};
  $('#nearestCompetitor').innerHTML = nearest.paper
    ? `<div><span>NEAREST COMPETITOR</span><h4>${escapeHtml(nearest.paper)} ${evidenceLinks([nearest.evidenceRef])}</h4><p>${linkedText(nearest.summary)}</p><ul>${(nearest.survivingDifferences || []).map((item) => `<li>${linkedText(item)}</li>`).join('')}</ul></div><dl><div><dt>질문</dt><dd>${statusLabel(nearest.questionSimilarity)}</dd></div><div><dt>방법</dt><dd>${statusLabel(nearest.methodSimilarity)}</dd></div><div><dt>자료</dt><dd>${statusLabel(nearest.dataSimilarity)}</dd></div></dl>`
    : '<p class="empty-note">단일 최근접 연구를 확정하지 못했습니다.</p>';

  $('#contributionBody').innerHTML = (result.contributionMatrix || []).map((item) => `
    <tr><td>${escapeHtml(item.paper)}</td><td>${escapeHtml(item.context)}</td><td>${escapeHtml(item.method)}<br /><small>${linkedText(item.question)}</small></td><td>${linkedText(item.gap)}</td><td>${evidenceLinks([item.evidenceRef])}</td></tr>`).join('');

  $('#dataStatusBody').innerHTML = (result.dataStatus || []).map((item) => `
    <tr><td>${escapeHtml(item.data)}</td><td><span class="data-chip ${escapeHtml(item.status)}">${statusLabel(item.status)}</span></td><td>${evidenceLinks([item.evidenceRef]) || '직접 근거 없음'}</td><td>${linkedText(item.risk)}</td></tr>`).join('') || '<tr><td colspan="4">자료 가용성을 아직 확인하지 못했습니다.</td></tr>';

  const design = result.minimumDesign || {};
  $('#designLabelA').textContent = design.labelA || 'PRIMARY CLAIM';
  $('#designLabelB').textContent = design.labelB || 'VALIDATION STRUCTURE';
  $('#treatmentFormula').textContent = design.valueA || '—';
  $('#outcomeFormula').textContent = design.valueB || '—';
  $('#designLevels').innerHTML = ['desk', 'pilot', 'target'].map((key, index) => {
    const level = (design.levels || []).find((item) => item.level === key);
    if (!level) return '';
    return `<article><span>0${index + 1} / ${key.toUpperCase()}</span><h4>${escapeHtml(level.title)}</h4><p>${linkedText(level.goal)}</p><ul>${(level.steps || []).map((step) => `<li>${linkedText(step)}</li>`).join('')}</ul></article>`;
  }).join('');
  $('#designSteps').innerHTML = (design.designSteps || []).map((item) => `<li>${linkedText(item)}</li>`).join('');
  $('#robustness').innerHTML = (design.robustness || []).map((item) => `<li>${linkedText(item)}</li>`).join('');
  $('#killConditions').innerHTML = (result.killConditions || []).map((item) => `<li>${linkedText(item)}</li>`).join('');

  const proposal = result.proposal || {};
  const sections = [
    ['01 / BACKGROUND', proposal.background], ['02 / QUESTION', proposal.question], ['03 / CONTRIBUTION', proposal.contribution],
    ['04 / EXPECTATIONS', proposal.hypotheses], ['05 / DATA · MATERIALS', proposal.data], ['06 / METHOD · VALIDATION', proposal.identification],
    ['07 / EXPECTED PATTERNS', proposal.expectedPatterns], ['08 / LIMITATIONS', proposal.limitations],
  ];
  $('#proposalGrid').innerHTML = sections.map(([label, content]) => `
    <section class="proposal-section"><h4>${label}</h4>${Array.isArray(content) ? `<ul>${content.map((item) => `<li>${linkedText(item)}</li>`).join('')}</ul>` : `<p>${linkedText(content || '—')}</p>`}</section>`).join('');
  $('#nextAction').innerHTML = linkedText(result.nextAction);
  $('#synthesisBadge').textContent = result.synthesis === 'openai' ? `OPENAI ${result.openaiModel || ''} · LINER EVIDENCE` : 'RULE-BASED FALLBACK';
  if (result.providerUsage) {
    const seconds = Math.max(0, Math.round((result.providerUsage.elapsedMs || 0) / 1000));
    dom.runModeBadge.textContent = result.mode === 'live'
      ? `OPENAI ${result.providerUsage.openaiCalls} · LINER ${result.providerUsage.linerCalls} · ${seconds}s`
      : 'DEMO EVIDENCE';
  }
  presentVerdict(result);
}

function reportMarkdown(result) {
  const proposal = result.proposal || {};
  const citations = (result.evidence || []).map((item, index) => `- [${index + 1}] [${stripMarkup(item.title)}](${item.url})`).join('\n');
  const finerLines = (result.finers || []).map((item) => `### ${item.label} — ${item.answer === 'yes' ? '예' : '아니오'}${item.reason ? ` (${item.reason})` : ''} · ${(item.subcriteria || []).filter((subitem) => subitem.met).length}/5 충족

- 핵심 판정: ${stripMarkup(item.summary)}
- 판정 이유: ${stripMarkup(item.explanation || item.summary)}
- ${item.answer === 'yes' ? '유지·확인 사항' : '다음 확인·보완'}: ${stripMarkup(item.nextAction || '판정 조건을 확인한 뒤 다시 평가하세요.')}

#### 하위항목

${(item.subcriteria || []).map((subitem) => `- ${subitem.met ? '✅ 충족' : '❌ 미충족'} **${stripMarkup(subitem.label)}** — ${stripMarkup(subitem.reason)}`).join('\n')}`).join('\n\n');
  const levels = ['desk', 'pilot', 'target'].map((key) => {
    const level = (result.minimumDesign?.levels || []).find((item) => item.level === key);
    return level ? `### ${key.toUpperCase()} — ${level.title}\n${level.goal}\n${(level.steps || []).map((step) => `- ${step}`).join('\n')}` : '';
  }).filter(Boolean).join('\n\n');
  return `# REFEREE-0 Research Design Contract

Generated: ${result.generatedAt}
Mode: ${result.mode.toUpperCase()}
Input: ${result.inputKind || 'text'}
Idea: ${result.idea}

## Evaluation basis

- Mode: ${result.evaluationBasis?.mode || 'summarized'}
- Input adequacy: ${result.inputProfile?.adequacy || 'unknown'}
- Extra OpenAI calls for expansion: ${result.providerUsage?.briefExpansionCalls ?? 0}

${result.evaluationBasis?.text || result.proposalSummary || ''}

> ${result.evaluationBasis?.caveat || ''}

## ${result.verdict} — FINER ${result.passedCount}/5

25개 하위판정 충족률: **${result.completionRate ?? Math.round(((result.subcriteriaPassed || 0) / (result.subcriteriaTotal || 25)) * 100)}%** (${result.subcriteriaPassed || 0}/${result.subcriteriaTotal || 25})

${stripMarkup(result.verdictReason)}

> 실행가능성 하위항목이 2/5 이하이면 NO-GO입니다. 그 외에는 FINER 다섯 기준을 모두 충족하면 GO, fatal인 아니오가 있으면 NO-GO, 나머지는 CONDITIONAL GO입니다.

${finerLines}

## Decision snapshot

- Biggest risk: ${result.decisionSnapshot?.biggestRisk || ''}
- Surviving contribution: ${result.decisionSnapshot?.survivingContribution || ''}
- Next action: ${result.decisionSnapshot?.nextAction || result.nextAction}
- Stop condition: ${result.decisionSnapshot?.stopCondition || result.killConditions?.[0] || ''}

## Formalized question

- Claim type: ${result.claimType || 'unknown'}
- Evidence confidence: ${result.evidenceConfidence || 'unknown'}
${(result.frameFields || []).map((item) => `- ${item.label}: ${item.value}`).join('\n')}

### Agent assumptions
${(result.assumptions || []).map((item) => `- ${item}`).join('\n')}

### Claim-level assessment
${(result.claimAssessments || []).map((item) => `- ${item.claimType} / ${item.verdict}: ${item.claim} — ${item.reason}`).join('\n')}

## Minimum viable design

**${result.minimumDesign?.labelA}:** ${result.minimumDesign?.valueA}

**${result.minimumDesign?.labelB}:** ${result.minimumDesign?.valueB}

${levels}

## Kill conditions

${(result.killConditions || []).map((item) => `- ${item}`).join('\n')}

## Proposal draft

### Background
${proposal.background || ''}

### Question
${proposal.question || ''}

### Contribution
${proposal.contribution || ''}

### Hypotheses
${(proposal.hypotheses || []).map((item) => `- ${item}`).join('\n')}

### Data
${proposal.data || ''}

### Identification
${proposal.identification || ''}

### Expected patterns
${proposal.expectedPatterns || ''}

### Limitations
${(proposal.limitations || []).map((item) => `- ${item}`).join('\n')}

## Next action

${result.nextAction}

## Evidence

${citations}
`;
}

function exportPdfReport() {
  if (!state.result) return toast('먼저 사전심사를 실행하세요.');
  const originalPage = state.reportPage;
  const originalTitle = document.title;
  let restored = false;
  const restore = () => {
    if (restored) return;
    restored = true;
    document.body.classList.remove('printing-report');
    document.title = originalTitle;
    showReportPage(originalPage);
  };

  document.body.classList.add('printing-report');
  document.title = `REFEREE-0-${new Date().toISOString().slice(0, 10)}`;
  $$('.report-page').forEach((page) => {
    page.hidden = false;
    page.classList.add('is-current');
  });
  window.addEventListener('afterprint', restore, { once: true });
  toast('인쇄 창에서 대상을 “PDF로 저장”으로 선택해 주세요.');
  void document.body.offsetHeight;
  try {
    window.print();
  } finally {
    setTimeout(restore, 300);
  }
}

dom.form.addEventListener('submit', runEvaluation);
dom.input.addEventListener('input', updateCounter);
dom.file.addEventListener('change', handleFileSelection);
dom.removeFile.addEventListener('click', removeFile);
dom.rawWindow.addEventListener('click', () => window.open('/raw.html', 'referee0-raw', 'width=820,height=900,resizable=yes,scrollbars=yes'));
$$('.examples button').forEach((button) => button.addEventListener('click', () => {
  dom.input.value = button.dataset.example;
  updateCounter();
  dom.input.focus();
}));
$$('.mode').forEach((button) => button.addEventListener('click', () => setMode(button.dataset.mode)));
$$('.view-tabs button[data-view]').forEach((button) => button.addEventListener('click', () => {
  $$('.view-tabs button[data-view]').forEach((item) => item.classList.toggle('active', item === button));
  dom.evidence.hidden = button.dataset.view !== 'evidence';
  dom.raw.hidden = button.dataset.view !== 'raw';
}));
dom.export.addEventListener('click', exportPdfReport);
dom.revealReport.addEventListener('click', openReport);
dom.newReview.addEventListener('click', startNewReview);
dom.brandHome.addEventListener('click', startNewReview);
dom.previousPage.addEventListener('click', () => showReportPage(state.reportPage - 1));
dom.nextPage.addEventListener('click', () => showReportPage(state.reportPage + 1));
$$('#pageDots button').forEach((button) => button.addEventListener('click', () => showReportPage(button.dataset.page)));
document.addEventListener('keydown', (event) => {
  if (state.screen !== 'report' || event.altKey || event.ctrlKey || event.metaKey) return;
  if (/^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY)$/.test(event.target.tagName)) return;
  if (event.key === 'ArrowLeft' && state.reportPage > 0) showReportPage(state.reportPage - 1);
  if (event.key === 'ArrowRight' && state.reportPage < REPORT_PAGE_TITLES.length - 1) showReportPage(state.reportPage + 1);
});

updateCounter();
showReportPage(0);
loadStatus();
