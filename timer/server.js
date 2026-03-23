// server.js
const express = require("express");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const https = require("https");

const app = express();
const PORT = 5500;

const START_FILE = path.join(__dirname, "start.txt");

// If nircmd.exe isn't in PATH, put the full path here:
const NIRCMD_PATH = "nircmd.exe"; 
// e.g. const NIRCMD_PATH = "C:\\Tools\\nircmd\\nircmd.exe";

// ===== ElevenLabs config (prefer ENV over hardcoded) =====
const ELEVEN_API_KEY = process.env.ELEVEN_API_KEY || "sk_d47af7c27394ec2918ef1a94a955378fd3c776d55dbb7ff1";
const ELEVEN_VOICE_ID = process.env.ELEVEN_VOICE_ID || "9oPKasc15pfAbMr7N6Gs";
// Slightly more expressive/human defaults
const ELEVEN_STABILITY = Number(process.env.ELEVEN_STABILITY ?? 0.45);
const ELEVEN_SIMILARITY = Number(process.env.ELEVEN_SIMILARITY ?? 0.9);
const ELEVEN_STYLE = Number(process.env.ELEVEN_STYLE ?? 0.3);
const ELEVEN_SPEAKER_BOOST = String(process.env.ELEVEN_SPEAKER_BOOST ?? 'false').toLowerCase() !== 'false';

// Simple in-memory TTS cache to ensure consistency and save credits
const ttsCache = new Map(); // key -> Buffer

// Body parsers
app.use(express.text());
app.use(express.json());

let startTriggered = false;

// Serve HTML
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

// ---- start.txt handling (place BEFORE static to override file) ----
app.get("/start.txt", (req, res) => {
  fs.readFile(START_FILE, "utf8", (err, data) => {
    if (err) return res.status(500).send("ERROR");
    const text = (data || "").trim();
    if (text === "START" && !startTriggered) {
      fs.writeFile(START_FILE, "", () => {});
      startTriggered = true;
    }
    res.set("Cache-Control", "no-store");
    res.send(text);
  });
});

app.post("/start.txt", (req, res) => {
  fs.writeFile(START_FILE, req.body || "", (err) => {
    if (err) return res.status(500).send("Failed");
    startTriggered = false;
    res.set("Cache-Control", "no-store");
    res.send("Updated");
  });
});

// ---- ElevenLabs proxy (POST /tts {text}) ----
app.post("/tts", (req, res) => {
  console.log("/tts request received");
  const text = (req.body && req.body.text ? String(req.body.text) : "").trim();
  if (!text) return res.status(400).json({ error: "No text" });

  const payload = JSON.stringify({
    text,
    model_id: "eleven_multilingual_v2",
    voice_settings: {
      stability: ELEVEN_STABILITY,
      similarity_boost: ELEVEN_SIMILARITY,
      style: ELEVEN_STYLE,
      use_speaker_boost: ELEVEN_SPEAKER_BOOST
    }
  });

  // Cache key based on text + core settings
  const cacheKey = `${ELEVEN_VOICE_ID}::${ELEVEN_STABILITY}|${ELEVEN_SIMILARITY}|${ELEVEN_STYLE}|${ELEVEN_SPEAKER_BOOST}::${text}`;
  const cached = ttsCache.get(cacheKey);
  if (cached) {
    console.log(`/tts cache hit (${cached.length} bytes)`);
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Cache-Control", "no-store");
    return res.send(cached);
  }

  const options = {
    hostname: "api.elevenlabs.io",
    path: `/v1/text-to-speech/${ELEVEN_VOICE_ID}`,
    method: "POST",
    headers: {
      "accept": "audio/mpeg",
      "content-type": "application/json",
      "xi-api-key": ELEVEN_API_KEY,
      "content-length": Buffer.byteLength(payload)
    }
  };

  const reqTts = https.request(options, (resp) => {
    const chunks = [];
    resp.on("data", (d) => chunks.push(d));
    resp.on("end", () => {
      const buf = Buffer.concat(chunks);
      if (resp.statusCode >= 200 && resp.statusCode < 300) {
        console.log(`/tts success: ${resp.statusCode}, bytes=${buf.length}`);
        res.setHeader("Content-Type", "audio/mpeg");
        res.setHeader("Cache-Control", "no-store");
        try { ttsCache.set(cacheKey, buf); } catch {}
        res.send(buf);
      } else {
        let msg = buf.toString("utf8");
        console.warn(`/tts failure: ${resp.statusCode} ${msg}`);
        res.status(resp.statusCode || 502).json({ error: "tts_failed", status: resp.statusCode, body: msg });
      }
    });
  });

  reqTts.on("error", (e) => {
    console.error("/tts error:", e);
    res.status(502).json({ error: "tts_error", message: e.message });
  });

  reqTts.write(payload);
  reqTts.end();
});

// ---- volume control via nircmd ----
// GET /volume/:pct  -> sets system volume to pct (0..100)
app.get("/volume/:pct", (req, res) => {
  let pct = parseInt(req.params.pct, 10);
  if (Number.isNaN(pct)) pct = 50;
  pct = Math.max(0, Math.min(100, pct));
  const value = Math.round((pct / 100) * 65535); // 0..65535

  execFile(NIRCMD_PATH, ["setsysvolume", String(value)], (err) => {
    if (err) return res.status(500).send("volume-failed");
    _lastVolumePct = pct;
    persistLastVolume(_lastVolumePct);
    res.send("volume-ok");
  });
});

// Optional helpers
app.get("/volume/mute", (_req, res) => {
  execFile(NIRCMD_PATH, ["mutesysvolume", "1"], (err) => {
    if (err) return res.status(500).send("mute-failed");
    res.send("mute-ok");
  });
});

app.get("/volume/unmute", (_req, res) => {
  execFile(NIRCMD_PATH, ["mutesysvolume", "0"], (err) => {
    if (err) return res.status(500).send("unmute-failed");
    res.send("unmute-ok");
  });
});

// Smooth ramp: GET /volume/ramp/:pct?duration=1500[&from=NN]
let _volRampTimers = [];
let _lastVolumePct = null;
const VOLUME_STATE_FILE = path.join(__dirname, 'volume.state.json');

// Load last volume from disk (best-effort)
try {
  const raw = fs.readFileSync(VOLUME_STATE_FILE, 'utf8');
  const obj = JSON.parse(raw);
  if (typeof obj.lastPct === 'number') _lastVolumePct = obj.lastPct;
} catch {}

function persistLastVolume(pct) {
  try {
    fs.writeFileSync(VOLUME_STATE_FILE, JSON.stringify({ lastPct: pct }), 'utf8');
  } catch {}
}
function _clearRampTimers() {
  try { _volRampTimers.forEach(t => clearTimeout(t)); } catch {}
  _volRampTimers = [];
}

app.get("/volume/ramp/:pct", (req, res) => {
  let targetPct = parseInt(req.params.pct, 10);
  if (Number.isNaN(targetPct)) targetPct = 50;
  targetPct = Math.max(0, Math.min(100, targetPct));
  let duration = parseInt(req.query.duration, 10);
  if (Number.isNaN(duration) || duration < 100) duration = 1200;
  let fromOverride = parseInt(req.query.from, 10);

  let startPct = typeof _lastVolumePct === 'number' ? _lastVolumePct : (Number.isNaN(fromOverride) ? targetPct : Math.max(0, Math.min(100, fromOverride)));
  const steps = Math.max(1, Math.round(duration / 60)); // ~60ms per step
  const start = Date.now();

  _clearRampTimers();

  for (let i = 1; i <= steps; i++) {
    const t = setTimeout(() => {
      const now = Date.now();
      const p = Math.min(1, (now - start) / duration);
      const cur = Math.round(startPct + (targetPct - startPct) * p);
      const value = Math.round((cur / 100) * 65535);
      execFile(NIRCMD_PATH, ["setsysvolume", String(value)], (err) => {
        if (!err) _lastVolumePct = cur;
      });
      if (i === steps) {
        _clearRampTimers();
        _lastVolumePct = targetPct;
        persistLastVolume(_lastVolumePct);
      }
    }, Math.round((i / steps) * duration));
    _volRampTimers.push(t);
  }

  res.set("Cache-Control", "no-store");
  res.send("volume-ramping");
});

// Serve static files after defining API endpoints
app.use(express.static(__dirname));

app.listen(PORT, () => {
  console.log(`⏱ Cyber ritual server running at http://localhost:${PORT}`);
});
