// Keep new training links out of HTTP logs via URL fragments while accepting legacy query links.
const rawParams = location.hash.length > 1 && location.hash.includes('=')
  ? location.hash.slice(1)
  : location.search;
const q = new URLSearchParams(rawParams);

const title = q.get('title') || 'SkillBridge AR · Training Station';
const stepText = q.get('step') || 'Point your camera at the station target image.';
const warningText = q.get('warning') || 'Follow site safety rules. If unsure, stop and ask a qualified trainer.';
const stepNum = q.get('stepNum');
const totalSteps = q.get('totalSteps');
const targetName = q.get('targetName') || 'Station target';
const hintText = q.get('hint') || 'Point your camera steadily at the printed station target.';
const fallbackNote = q.get('fallback') || 'Visual guidance only — return to the training screen to record progress.';
const rawTargetSrc = (q.get('targetSrc') || '').trim();
const safeTargetFile = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}\.mind$/.test(rawTargetSrc)
  ? rawTargetSrc
  : 'DrillMachine.mind';

const stepLabel = stepNum && totalSteps
  ? `STEP ${stepNum} OF ${totalSteps}`
  : 'SKILLBRIDGE AR · GUIDED INSTRUCTION';

document.getElementById('step-badge').textContent = stepLabel;
document.getElementById('target-badge').textContent = targetName;
document.getElementById('title').textContent = title;
document.getElementById('instruction').textContent = stepText;
document.getElementById('warning').textContent = warningText;

document.getElementById('fb-badge').textContent = `${stepLabel} · STEP CARD VIEW`;
document.getElementById('fb-title').textContent = title;
document.getElementById('fb-instruction').textContent = stepText;
document.getElementById('fb-warning').textContent = warningText;
document.getElementById('fb-hint').textContent = `Station target: ${targetName} (${safeTargetFile}) — ${hintText}`;
document.getElementById('fb-note').textContent = `${fallbackNote} Visual overlays do not verify physical completion.`;

document.getElementById('overlay-title').setAttribute('value', title.slice(0, 46));
document.getElementById('overlay-step').setAttribute(
  'value',
  (stepNum && totalSteps ? `Step ${stepNum}/${totalSteps}: ` : '') + stepText.slice(0, 120)
);

const scene = document.getElementById('ar-scene');
if (safeTargetFile !== 'DrillMachine.mind') {
  scene.setAttribute(
    'mindar-image',
    `imageTargetSrc: ./${safeTargetFile}; autoStart: true; uiLoading: yes; uiScanning: yes;`
  );
}

const status = document.getElementById('status');
const instructionEl = document.getElementById('instruction');
const toggleTextBtn = document.getElementById('toggle-text');
const fallbackCard = document.getElementById('fallback-card');

function setStatus(message, tone = '') {
  status.textContent = message;
  status.className = tone;
}

function showFallback(reason) {
  fallbackCard.classList.add('active');
  if (reason) setStatus(reason, 'error');
}

toggleTextBtn.addEventListener('click', () => {
  const expanded = instructionEl.classList.toggle('expanded');
  toggleTextBtn.setAttribute('aria-expanded', String(expanded));
  toggleTextBtn.textContent = expanded ? 'Compact step' : 'Expand full step';
});

document.getElementById('open-fallback').addEventListener('click', () => {
  fallbackCard.classList.add('active');
});

document.getElementById('resume-ar').addEventListener('click', () => {
  fallbackCard.classList.remove('active');
});

function closeView() {
  if (window.history.length > 1) {
    window.history.back();
  } else {
    window.close();
    fallbackCard.classList.add('active');
  }
}

document.getElementById('return-btn').addEventListener('click', closeView);
document.getElementById('fb-close').addEventListener('click', closeView);

if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
  showFallback('Camera AR requires HTTPS on phones. Switched to camera-free step-card view.');
} else if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
  showFallback('Camera access is not available in this browser. Switched to step-card view.');
}

scene.addEventListener('arReady', () => {
  setStatus(`Camera ready — scanning for ${targetName}. ${hintText}`);
});

scene.addEventListener('arError', (event) => {
  const detail = event.detail?.error || 'check camera permissions and HTTPS';
  showFallback(`AR unavailable (${detail}). Use Step-card view or return to the training screen.`);
});

const tracked = document.getElementById('tracked-target');
tracked.addEventListener('targetFound', () => {
  setStatus(`Target locked (${targetName}) · overlay active`, 'found');
});
tracked.addEventListener('targetLost', () => {
  setStatus(`Target lost — point camera at ${targetName}, or open Step-card view.`);
});
