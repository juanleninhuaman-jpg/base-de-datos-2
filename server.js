import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;
const HOST = '0.0.0.0';
const GEMINI_MODEL = 'gemini-4-hydrogen';

app.use(express.json({ limit: '1mb' }));

function getGeminiClient() {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function generateWithRetry(fn, maxRetries = 2) {
  let lastError;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const status = err?.status || err?.code;
      const isTransient = status === 500 || status === 502 || status === 503 || status === 504;
      if (!isTransient || attempt === maxRetries) throw err;
      await new Promise((resolve) => setTimeout(resolve, 400 * Math.pow(2, attempt)));
    }
  }
  throw lastError;
}

app.get('/env-config.js', (_req, res) => {
  const firebaseConfig = {
    apiKey: process.env.FIREBASE_API_KEY || '',
    authDomain: process.env.FIREBASE_AUTH_DOMAIN || '',
    projectId: process.env.FIREBASE_PROJECT_ID || '',
    storageBucket: process.env.FIREBASE_STORAGE_BUCKET || '',
    messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || '',
    appId: process.env.FIREBASE_APP_ID || '',
    measurementId: process.env.FIREBASE_MEASUREMENT_ID || '',
  };

  res.type('application/javascript');
  res.send(`window.__FIREBASE_CONFIG__ = ${JSON.stringify(firebaseConfig)};`);
});

app.post('/api/assistant', async (req, res) => {
  const { message, history, portfolioContext } = req.body || {};

  if (typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'El mensaje no puede estar vacío.' });
  }

  const ai = getGeminiClient();
  if (!ai) {
    return res.status(500).json({
      error: 'No hay una clave GEMINI_API_KEY configurada en el servidor. Configúrala en Settings > Secrets.',
    });
  }

  const safeHistory = Array.isArray(history)
    ? history
        .filter(
          (item) =>
            item &&
            (item.role === 'user' || item.role === 'model') &&
            typeof item.text === 'string' &&
            item.text.trim() !== ''
        )
        .slice(-10)
    : [];

  const contents = [
    ...safeHistory.map((item) => ({
      role: item.role,
      parts: [{ text: item.text }],
    })),
    {
      role: 'user',
      parts: [{ text: message.trim() }],
    },
  ];

  const contextBlock =
    typeof portfolioContext === 'string' && portfolioContext.trim()
      ? `\n\nContexto actual del portafolio del estudiante:\n${portfolioContext.trim()}`
      : '';

  const systemInstruction =
    `Eres R2-D2 Assistant, el asistente de IA del portafolio estudiantil de "Base de Datos II" de Juan Lenin Huaman Quispe (V Ciclo, Ingeniería de Sistemas y Computación - Universidad Peruana Los Andes, UPLA). ` +
    `Responde siempre en español de manera clara, amigable, precisa y concisa (idealmente entre 1 y 4 párrafos cortos o viñetas breves, con un toque sutil de R2-D2 como "Beep-boop! 🤖" cuando venga al caso). ` +
    `Ayudas con conceptos de bases de datos relacionales y NoSQL, arquitectura, modelamiento conceptual/lógico/físico, normalización, Microsoft SQL Server (T-SQL), consultas JOIN/GROUP BY/funciones de ventana, administración/backups, y también respondes preguntas sobre las unidades, semanas, trabajos y scripts SQL del portafolio.${contextBlock}`;

  try {
    const response = await generateWithRetry(() =>
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents,
        config: {
          systemInstruction,
        },
      })
    );

    const reply = (response.text || '').trim();
    if (!reply) {
      return res.status(502).json({ error: 'El modelo devolvió una respuesta vacía. Intenta de nuevo.' });
    }

    return res.json({ reply });
  } catch (err) {
    console.error('Error en /api/assistant:', err);
    const status = Number(err?.status) || 500;
    const rawMsg = String(err?.message || '');

    if (status === 400 || status === 403 || /API_KEY_INVALID|PERMISSION_DENIED/i.test(rawMsg)) {
      return res.status(status).json({
        error: 'La clave GEMINI_API_KEY es inválida o no tiene permisos. Revísala en Settings > Secrets.',
      });
    }
    if (status === 429 || /RESOURCE_EXHAUSTED/i.test(rawMsg)) {
      return res.status(429).json({
        error: 'Se alcanzó el límite temporal de solicitudes de la API. Espera un momento o revisa tu cuota en Settings > Secrets.',
      });
    }
    if (status === 404 || /NOT_FOUND/i.test(rawMsg)) {
      return res.status(404).json({
        error: 'El modelo de Gemini solicitado no está disponible en este momento.',
      });
    }

    return res.status(500).json({
      error: 'Ocurrió un error al consultar la IA. Intenta nuevamente en unos segundos.',
    });
  }
});

app.use(express.static(__dirname));

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Server running at http://${HOST}:${PORT}`);
});
