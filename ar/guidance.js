// Keep new training links out of HTTP logs while accepting existing links.
const q=new URLSearchParams(location.hash.startsWith('#title=') ? location.hash.slice(1) : location.search);
document.getElementById('title').textContent=q.get('title')||'SkillBridge AR · Training Station';
document.getElementById('instruction').textContent=q.get('step')||'Point your camera at the sample target image.';
document.getElementById('warning').textContent=q.get('warning')||'Follow site safety rules. If unsure, stop and ask a qualified trainer.';
document.getElementById('overlay-title').setAttribute('value',(q.get('title')||'APPROVED TRAINING').slice(0,46));
document.getElementById('overlay-step').setAttribute('value',(q.get('step')||'Step 1: Follow the approved procedure.').slice(0,130));
const status=document.getElementById('status');
document.querySelector('a-scene').addEventListener('arReady',()=>status.textContent='Camera ready — point at the sample image target.');
document.querySelector('a-scene').addEventListener('arError',e=>status.textContent='AR error: '+(e.detail?.error||'check camera permission and use HTTPS'));
document.getElementById('tracked-target').addEventListener('targetFound',()=>status.textContent='Image target found · instruction overlay active');
document.getElementById('tracked-target').addEventListener('targetLost',()=>status.textContent='Target lost · point at the training image');
