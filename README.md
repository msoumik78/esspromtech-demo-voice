# Essprom Customer Care — Minimal Voice Agent

A lean, low-latency English voice agent built with **Deepgram** (Live STT `nova-2` + Aura TTS `aura-asteria-en`) and **DeepSeek** (`deepseek-chat`), featuring real-time streaming and instant barge-in (interruption) support.

---

## Prerequisites

- **Node.js** v18+ (tested on v26)
- **Deepgram API Key** ([console.deepgram.com](https://console.deepgram.com/))
- **DeepSeek API Key** ([platform.deepseek.com](https://platform.deepseek.com/))
- **Headphones** (recommended during testing to prevent speaker echo from triggering barge-in)

---

## Installation & Setup

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Open `.env` and add your keys:
   ```env
   DEEPGRAM_API_KEY=your_deepgram_api_key_here
   DEEPSEEK_API_KEY=your_deepseek_api_key_here
   PORT=3000
   ```

3. **Start the server:**
   ```bash
   npm start
   ```
   You should see:
   ```text
   🎙️  Voice Agent running at http://localhost:3000
   ```

---

## How to Test

1. Open **`http://localhost:3000`** in Chrome or Edge.
2. Click **Start Call** and allow microphone access when prompted.
3. **Auto-Greeting:** Maya (Essprom Customer Care) will greet you automatically.
4. **Verification Flow:**
   - Ask about your order or shipment (e.g., *"Where is my order?"*).
   - Maya will ask for **both** your **phone number** and **credit card number (or last 4 digits)** before sharing any details.
   - Provide both (e.g., *"My phone is 555-0192 and card ends in 4242"*).
   - Once verified, Maya will share your shipment details (`Order #ESP-8492`, FedEx Express).
5. **Test Interruption (Barge-In):**
   - While Maya is speaking, start talking (e.g., *"Wait, hold on, what's the tracking status?"*).
   - Maya will immediately stop speaking and respond to your new question.
6. Click **End Call** when finished.

---

## Demoing Over Google Meet or Zoom

- **Google Meet:** Open `http://localhost:3000` in a Chrome tab → click **Present now → A tab** → select the Voice Agent tab and toggle **"Also share tab audio"** ON.
- **Zoom:** Click **Share Screen** → select the browser window and check **"Share sound"** at the bottom-left.
