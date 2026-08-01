const output = document.querySelector('#rawOutput');
const clear = document.querySelector('#clearButton');
const empty = '아직 수신한 이벤트가 없습니다. 메인 화면에서 심사를 시작하세요.';

try {
  output.textContent = localStorage.getItem('referee-0-raw') || empty;
} catch {
  output.textContent = empty;
}

const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('referee-0-raw') : null;
channel?.addEventListener('message', ({ data }) => {
  if (data?.type === 'reset') output.textContent = '';
  if (data?.type === 'line') {
    output.textContent += `${output.textContent ? '\n\n' : ''}${data.line}`;
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
  }
});

clear.addEventListener('click', () => { output.textContent = ''; });
