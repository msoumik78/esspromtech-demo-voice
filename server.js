import 'dotenv/config';
import express from 'express';
import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';

const PORT = process.env.PORT || 3000;
const DEEPGRAM_API_KEY = process.env.DEEPGRAM_API_KEY;
const DEEPSEEK_API_KEY = process.env.DEEPSEEK_API_KEY;

if (!DEEPGRAM_API_KEY || !DEEPSEEK_API_KEY) {
  console.warn('⚠️  Missing DEEPGRAM_API_KEY or DEEPSEEK_API_KEY in .env');
}

const app = express();
app.use(express.static('public'));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

const SYSTEM_PROMPT = `You are Maya, a warm, professional Essprom Customer Care voice agent handling an incoming phone call.
Your job:
1. Greet the caller and ask how you can help them today.
2. Before sharing any order or product shipment details, you MUST verify the caller's identity by asking for BOTH:
   - Their registered phone number
   - The last 4 digits of their credit card (or full credit card number)
3. Do NOT reveal any shipment details until both are provided. Once they provide both, confirm verification and share their shipment details:
   - Order #ESP-8492: Essprom Studio Pro Wireless Headphones
   - Status: In Transit via FedEx Express, scheduled for delivery tomorrow by 5:00 PM.
4. If the caller interrupts you, immediately stop your previous thought and address their new question naturally.
Keep every response concise (1-3 short sentences), conversational, and free of markdown, bullet points, or emojis.`;

wss.on('connection', (clientWs) => {
  console.log('Client connected');

  let dgWs = null;
  let dgKeepAlive = null;
  let activeAbort = null;
  let isAgentSpeaking = false;
  let transcriptBuffer = '';
  const history = [{ role: 'system', content: SYSTEM_PROMPT }];

  const sendJson = (obj) => {
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify(obj));
    }
  };

  const triggerBargeIn = (reason = '') => {
    if (activeAbort) {
      if (reason) console.log(`Barge-in triggered: ${reason}`);
      activeAbort.abort();
      activeAbort = null;
    }
    if (isAgentSpeaking) {
      isAgentSpeaking = false;
    }
    // Always tell browser to clear any queued audio still playing
    sendJson({ type: 'barge_in' });
  };

  const connectDeepgramSTT = () => {
    const dgUrl =
      'wss://api.deepgram.com/v1/listen?' +
      new URLSearchParams({
        model: 'nova-2',
        language: 'en',
        smart_format: 'true',
        interim_results: 'true',
        endpointing: '300',
        utterance_end_ms: '1000',
        vad_events: 'true',
        encoding: 'linear16',
        sample_rate: '16000',
      }).toString();

    dgWs = new WebSocket(dgUrl, {
      headers: { Authorization: `Token ${DEEPGRAM_API_KEY}` },
    });

    dgWs.on('open', () => {
      sendJson({ type: 'status', status: 'listening' });
      dgKeepAlive = setInterval(() => {
        if (dgWs && dgWs.readyState === WebSocket.OPEN) {
          dgWs.send(JSON.stringify({ type: 'KeepAlive' }));
        }
      }, 5000);
      // Auto-greet like an answered customer care call
      const greeting = 'Thank you for calling Essprom Customer Care. My name is Maya. How can I help you today?';
      history.push({ role: 'assistant', content: greeting });
      sendJson({ type: 'transcript', role: 'assistant', text: greeting });
      activeAbort = new AbortController();
      isAgentSpeaking = true;
      sendJson({ type: 'status', status: 'speaking' });
      synthesizeAndStream(greeting, activeAbort.signal)
        .catch((err) => {
          if (err.name !== 'AbortError') console.error('Greeting TTS error:', err.message);
        })
        .finally(() => {
          if (!activeAbort?.signal?.aborted) {
            isAgentSpeaking = false;
            sendJson({ type: 'status', status: 'listening' });
          }
        });
    });

    dgWs.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());

        if (msg.type === 'SpeechStarted' && isAgentSpeaking) {
          // Wait for interim text (>= 2 words) to avoid false barge-in from echo/noise
          return;
        }

        if (msg.type === 'UtteranceEnd' && transcriptBuffer.trim()) {
          const finalUtterance = transcriptBuffer.trim();
          transcriptBuffer = '';
          handleUserUtterance(finalUtterance);
          return;
        }

        if (msg.type === 'Results') {
          const alt = msg.channel?.alternatives?.[0];
          const text = alt?.transcript?.trim();
          if (!text) return;

          if (!msg.is_final) {
            if (isAgentSpeaking && text.split(/\s+/).length >= 2) {
              triggerBargeIn(`interim "${text}"`);
            }
            sendJson({ type: 'interim', text });
          } else {
            transcriptBuffer += (transcriptBuffer ? ' ' : '') + text;
            if (msg.speech_final) {
              const finalUtterance = transcriptBuffer.trim();
              transcriptBuffer = '';
              if (finalUtterance) {
                handleUserUtterance(finalUtterance);
              }
            }
          }
        }
      } catch (err) {
        console.error('Deepgram STT parse error:', err);
      }
    });

    dgWs.on('error', (err) => {
      console.error('Deepgram STT error:', err.message);
      sendJson({ type: 'error', message: 'Deepgram STT connection error' });
    });

    dgWs.on('close', (code, reason) => {
      console.log(`Deepgram STT closed: ${code} ${reason?.toString() || ''}`);
      if (dgKeepAlive) {
        clearInterval(dgKeepAlive);
        dgKeepAlive = null;
      }
      dgWs = null;
    });
  };

  const synthesizeAndStream = async (sentence, signal) => {
    const url =
      'https://api.deepgram.com/v1/speak?' +
      new URLSearchParams({
        model: 'aura-asteria-en',
        encoding: 'linear16',
        sample_rate: '24000',
      }).toString();

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Token ${DEEPGRAM_API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: sentence }),
      signal,
    });

    if (!res.ok) {
      throw new Error(`Deepgram TTS error: ${res.status}`);
    }

    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) break;
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(value, { binary: true });
      }
    }
  };

  const handleUserUtterance = async (text) => {
    console.log(`User utterance: "${text}"`);
    triggerBargeIn();
    sendJson({ type: 'transcript', role: 'user', text });
    history.push({ role: 'user', content: text });

    // Keep history lean (last 10 turns)
    if (history.length > 21) {
      history.splice(1, history.length - 21);
    }

    activeAbort = new AbortController();
    const { signal } = activeAbort;
    isAgentSpeaking = true;
    sendJson({ type: 'status', status: 'thinking' });

    let fullReply = '';
    let sentenceBuffer = '';
    let ttsQueue = Promise.resolve();

    const enqueueSentence = (sentence) => {
      const clean = sentence.trim();
      if (!clean) return;
      ttsQueue = ttsQueue
        .then(() => {
          if (signal.aborted) return;
          sendJson({ type: 'status', status: 'speaking' });
          return synthesizeAndStream(clean, signal);
        })
        .catch((err) => {
          if (err.name !== 'AbortError') {
            console.error('TTS error:', err.message);
          }
        });
    };

    try {
      const llmRes = await fetch('https://api.deepseek.com/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${DEEPSEEK_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: history,
          stream: true,
          temperature: 0.7,
        }),
        signal,
      });

      if (!llmRes.ok) {
        throw new Error(`DeepSeek API error: ${llmRes.status}`);
      }

      const reader = llmRes.body.getReader();
      const decoder = new TextDecoder();
      let sseBuffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done || signal.aborted) break;

        sseBuffer += decoder.decode(value, { stream: true });
        const lines = sseBuffer.split('\n');
        sseBuffer = lines.pop() || '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data: ')) continue;
          const payload = trimmed.slice(6);
          if (payload === '[DONE]') continue;

          try {
            const json = JSON.parse(payload);
            const delta = json.choices?.[0]?.delta?.content;
            if (!delta) continue;

            fullReply += delta;
            sentenceBuffer += delta;

            // Split on sentence boundaries for low-latency TTS
            const match = sentenceBuffer.match(/^([\s\S]*?[.!?])(\s+|$)([\s\S]*)$/);
            if (match) {
              enqueueSentence(match[1]);
              sentenceBuffer = match[3] || '';
            }
          } catch {
            // Ignore partial JSON chunks
          }
        }
      }

      if (!signal.aborted && sentenceBuffer.trim()) {
        enqueueSentence(sentenceBuffer);
      }

      await ttsQueue;

      if (!signal.aborted && fullReply.trim()) {
        history.push({ role: 'assistant', content: fullReply.trim() });
        sendJson({ type: 'transcript', role: 'assistant', text: fullReply.trim() });
      }
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.error('LLM/Pipeline error:', err.message);
        sendJson({ type: 'error', message: err.message });
      }
    } finally {
      if (!signal.aborted) {
        isAgentSpeaking = false;
        sendJson({ type: 'status', status: 'listening' });
      }
    }
  };

  connectDeepgramSTT();

  clientWs.on('message', (data, isBinary) => {
    if (isBinary) {
      if (dgWs && dgWs.readyState === WebSocket.OPEN) {
        dgWs.send(data);
      }
    } else {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'barge_in') {
          triggerBargeIn();
        }
      } catch {
        // Ignore
      }
    }
  });

  clientWs.on('close', (code, reason) => {
    console.log(`Client disconnected: ${code} ${reason?.toString() || ''}`);
    triggerBargeIn();
    if (dgKeepAlive) {
      clearInterval(dgKeepAlive);
      dgKeepAlive = null;
    }
    if (dgWs) {
      dgWs.close();
      dgWs = null;
    }
  });
});

server.listen(PORT, () => {
  console.log(`🎙️  Voice Agent running at http://localhost:${PORT}`);
});
