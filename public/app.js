const toggleBtn = document.getElementById('toggleBtn');
const statusBadge = document.getElementById('statusBadge');
const interimText = document.getElementById('interimText');
const transcriptEl = document.getElementById('transcript');
const orb = document.getElementById('orb');
const orbRing = document.getElementById('orbRing');
const orbRingOuter = document.getElementById('orbRingOuter');
const callTimerEl = document.getElementById('callTimer');

let timerInterval = null;
let callSeconds = 0;
let bargeInFrames = 0;

let ws = null;
let micStream = null;
let micCtx = null;
let processor = null;
let playbackCtx = null;
let nextPlayTime = 0;
let activeSources = [];
let isRunning = false;

function setStatus(status) {
  statusBadge.textContent = status;
  statusBadge.className = `badge ${status}`;
  orb.classList.toggle('speaking', status === 'speaking');
}

function addMessage(role, text) {
  const div = document.createElement('div');
  div.className = `msg ${role}`;
  div.textContent = text;
  transcriptEl.appendChild(div);
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function clearPlayback() {
  for (const src of activeSources) {
    try { src.stop(); } catch {}
  }
  activeSources = [];
  if (playbackCtx) {
    nextPlayTime = playbackCtx.currentTime;
  }
}

function playPcm24k(arrayBuffer) {
  if (!playbackCtx) {
    playbackCtx = new AudioContext({ sampleRate: 24000 });
    nextPlayTime = playbackCtx.currentTime;
  }

  const int16 = new Int16Array(arrayBuffer);
  const float32 = new Float32Array(int16.length);
  let sumSq = 0;
  for (let i = 0; i < int16.length; i++) {
    const sample = int16[i] / 32768;
    float32[i] = sample;
    sumSq += sample * sample;
  }

  // Pulse orb with agent voice energy
  const rms = Math.sqrt(sumSq / float32.length);
  const scale = 1 + Math.min(rms * 3.5, 0.45);
  orb.style.transform = `scale(${scale})`;
  orbRing.style.transform = `scale(${scale * 1.08})`;

  const buffer = playbackCtx.createBuffer(1, float32.length, 24000);
  buffer.copyToChannel(float32, 0);

  const src = playbackCtx.createBufferSource();
  src.buffer = buffer;
  src.connect(playbackCtx.destination);

  const startAt = Math.max(playbackCtx.currentTime, nextPlayTime);
  src.start(startAt);
  nextPlayTime = startAt + buffer.duration;

  activeSources.push(src);
  src.onended = () => {
    activeSources = activeSources.filter((s) => s !== src);
    if (activeSources.length === 0) {
      orb.style.transform = 'scale(1)';
      orbRing.style.transform = 'scale(1)';
    }
  };
}

function floatTo16BitPCM(float32Array) {
  const buffer = new ArrayBuffer(float32Array.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < float32Array.length; i++) {
    const s = Math.max(-1, Math.min(1, float32Array[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buffer;
}

function startTimer() {
  callSeconds = 0;
  callTimerEl.textContent = '00:00';
  timerInterval = setInterval(() => {
    callSeconds++;
    const m = String(Math.floor(callSeconds / 60)).padStart(2, '0');
    const s = String(callSeconds % 60).padStart(2, '0');
    callTimerEl.textContent = `${m}:${s}`;
  }, 1000);
}

function stopTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

async function start() {
  isRunning = true;
  toggleBtn.textContent = 'End Call';
  toggleBtn.className = 'btn stop';
  interimText.textContent = 'Connecting...';
  startTimer();

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}`);
  ws.binaryType = 'arraybuffer';

  ws.onopen = async () => {
    try {
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      micCtx = new AudioContext({ sampleRate: 16000 });
      const source = micCtx.createMediaStreamSource(micStream);
      processor = micCtx.createScriptProcessor(2048, 1, 1);

      processor.onaudioprocess = (e) => {
        if (!ws || ws.readyState !== WebSocket.OPEN) return;
        const input = e.inputBuffer.getChannelData(0);

        let sumSq = 0;
        for (let i = 0; i < input.length; i++) sumSq += input[i] * input[i];
        const rms = Math.sqrt(sumSq / input.length);

        // Instant local barge-in when agent audio is actively playing
        if (activeSources.length > 0) {
          if (rms > 0.06) {
            bargeInFrames++;
            if (bargeInFrames >= 3) {
              bargeInFrames = 0;
              clearPlayback();
              setStatus('listening');
              ws.send(JSON.stringify({ type: 'barge_in' }));
            }
          } else {
            bargeInFrames = 0;
          }
        } else {
          bargeInFrames = 0;
        }

        // Pulse orb gently with mic energy when listening
        if (statusBadge.textContent === 'listening') {
          const scale = 1 + Math.min(rms * 4, 0.35);
          orb.style.transform = `scale(${scale})`;
          orbRing.style.transform = `scale(${scale * 1.06})`;
        }

        ws.send(floatTo16BitPCM(input));
      };

      source.connect(processor);
      processor.connect(micCtx.destination);
      interimText.textContent = 'Listening...';
    } catch (err) {
      interimText.textContent = `Mic error: ${err.message}`;
      stop();
    }
  };

  ws.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) {
      playPcm24k(event.data);
      return;
    }

    const msg = JSON.parse(event.data);
    if (msg.type === 'status') {
      setStatus(msg.status);
    } else if (msg.type === 'interim') {
      interimText.textContent = msg.text;
    } else if (msg.type === 'transcript') {
      interimText.textContent = '';
      addMessage(msg.role, msg.text);
    } else if (msg.type === 'barge_in') {
      clearPlayback();
    } else if (msg.type === 'error') {
      interimText.textContent = `Error: ${msg.message}`;
    }
  };

  ws.onclose = (event) => {
    if (isRunning) {
      stop();
      interimText.textContent = `Call ended (code ${event.code || 'unknown'}). Check server logs if unexpected.`;
    }
  };
}

function stop() {
  isRunning = false;
  stopTimer();
  toggleBtn.textContent = 'Start Call';
  toggleBtn.className = 'btn primary';
  setStatus('idle');
  interimText.textContent = 'Click "Start Call" to connect with Essprom Support';
  orb.style.transform = 'scale(1)';
  orbRing.style.transform = 'scale(1)';
  orbRingOuter.style.transform = 'scale(1)';

  clearPlayback();

  if (processor) {
    processor.disconnect();
    processor = null;
  }
  if (micCtx) {
    micCtx.close();
    micCtx = null;
  }
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
  }
  if (ws) {
    ws.close();
    ws = null;
  }
}

toggleBtn.addEventListener('click', () => {
  if (isRunning) stop();
  else start();
});
