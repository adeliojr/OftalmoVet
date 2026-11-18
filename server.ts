import express from 'express';
import { createServer as createViteServer } from 'vite';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

import transcribeHandler from './api/gemini/transcribe';
import summarizeHandler from './api/gemini/summarize';
import extractPatientHandler from './api/gemini/extract-patient';
import statusHandler from './api/gemini/status';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;
  app.use(express.json({ limit: '50mb' }));

  // Enable CORS so standalone HTML can call endpoints from anywhere
  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-goog-api-key, x-api-key');
    if (req.method === 'OPTIONS') return res.sendStatus(200);
    next();
  });

  // Gemini Vercel serverless handlers integration
  app.all('/api/gemini/transcribe', (req, res) => transcribeHandler(req, res));
  app.all('/api/gemini/summarize', (req, res) => summarizeHandler(req, res));
  app.all('/api/gemini/extract-patient', (req, res) => extractPatientHandler(req, res));
  app.all('/api/gemini/status', (req, res) => statusHandler(req, res));

  // Store for cross-device photo sync (Dr. Adélio taking photos with a second mobile phone)
  interface PhotoItem {
    id: string;
    dataUrl: string;
    target: string;
    timestamp: number;
  }
  interface PhotoSession {
    id: string;
    patientName: string;
    createdAt: number;
    photos: PhotoItem[];
  }
  const photoSessions = new Map<string, PhotoSession>();

  // Create photo session
  app.post('/api/sync/session', (req, res) => {
    const { patientName } = req.body;
    const sessionId = Math.random().toString(36).substring(2, 8).toUpperCase();
    photoSessions.set(sessionId, {
      id: sessionId,
      patientName: patientName || 'Paciente',
      createdAt: Date.now(),
      photos: [],
    });
    res.json({ sessionId });
  });

  // Upload photo from second phone
  app.post('/api/sync/:sessionId/upload', (req, res) => {
    const { sessionId } = req.params;
    const session = photoSessions.get(sessionId.toUpperCase());
    if (!session) {
      return res.status(404).json({ error: 'Sessão de fotos não encontrada ou expirada.' });
    }
    const { dataUrl, target } = req.body;
    if (!dataUrl) {
      return res.status(400).json({ error: 'Nenhuma foto enviada.' });
    }
    const photo: PhotoItem = {
      id: 'p_' + Date.now().toString(36) + Math.random().toString(36).substring(2, 5),
      dataUrl,
      target: target || 'geral',
      timestamp: Date.now(),
    };
    session.photos.push(photo);
    res.json({ success: true, count: session.photos.length, photoId: photo.id });
  });

  // Poll photos on desktop/tablet
  app.get('/api/sync/:sessionId/photos', (req, res) => {
    const { sessionId } = req.params;
    const session = photoSessions.get(sessionId.toUpperCase());
    if (!session) {
      return res.status(404).json({ error: 'Sessão não encontrada.' });
    }
    const photos = [...session.photos];
    session.photos = [];
    res.json({ photos });
  });

  // Mobile webpage served to the second phone
  app.get('/sync/:sessionId', (req, res) => {
    const { sessionId } = req.params;
    const session = photoSessions.get(sessionId.toUpperCase());
    const patientName = session ? session.patientName : 'Paciente';

    res.send(`<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <title>Câmera Oftalmo HVA</title>
  <script src="https://cdn.tailwindcss.com"></script>
</head>
<body class="bg-slate-900 text-white min-h-screen p-4 flex flex-col items-center justify-between font-sans">
  <div class="w-full max-w-md">
    <div class="bg-slate-800 border border-slate-700 rounded-2xl p-4 mb-4 text-center">
      <div class="w-12 h-12 bg-blue-600 rounded-2xl flex items-center justify-center mx-auto mb-2 text-2xl">📸</div>
      <h1 class="text-lg font-bold text-blue-400">Envio de Fotos Oftalmológicas</h1>
      <p class="text-xs text-slate-300">Paciente: <strong class="text-white text-sm">${patientName}</strong></p>
      <div class="mt-2 inline-block bg-slate-700/80 px-2.5 py-1 rounded-md text-[11px] font-mono text-slate-300">
        Sessão Conectada: ${sessionId.toUpperCase()}
      </div>
    </div>

    <div class="bg-slate-800 border border-slate-700 rounded-2xl p-4 mb-4 space-y-3">
      <label class="block text-xs font-bold text-slate-300">Destino da Foto no Prontuário:</label>
      <div class="grid grid-cols-2 gap-2 text-xs font-semibold">
        <label class="flex items-center gap-2 p-2.5 bg-slate-700/80 rounded-xl cursor-pointer hover:bg-slate-700 border border-blue-500/40">
          <input type="radio" name="target" value="OD" checked class="text-blue-500 focus:ring-0">
          <span>Olho Direito (OD)</span>
        </label>
        <label class="flex items-center gap-2 p-2.5 bg-slate-700/80 rounded-xl cursor-pointer hover:bg-slate-700 border border-indigo-500/40">
          <input type="radio" name="target" value="OE" class="text-indigo-500 focus:ring-0">
          <span>Olho Esquerdo (OE)</span>
        </label>
        <label class="flex items-center gap-2 p-2.5 bg-slate-700/80 rounded-xl cursor-pointer hover:bg-slate-700 border border-slate-600">
          <input type="radio" name="target" value="OD_cornea" class="text-blue-500 focus:ring-0">
          <span>Córnea OD</span>
        </label>
        <label class="flex items-center gap-2 p-2.5 bg-slate-700/80 rounded-xl cursor-pointer hover:bg-slate-700 border border-slate-600">
          <input type="radio" name="target" value="OE_cornea" class="text-indigo-500 focus:ring-0">
          <span>Córnea OE</span>
        </label>
        <label class="flex items-center gap-2 p-2.5 bg-slate-700/80 rounded-xl cursor-pointer hover:bg-slate-700 border border-slate-600 col-span-2">
          <input type="radio" name="target" value="ultrassom" class="text-emerald-500 focus:ring-0">
          <span>Ultrassom Ocular / Geral</span>
        </label>
      </div>
    </div>

    <div class="space-y-3 mb-4">
      <label class="w-full flex items-center justify-center gap-2 p-4 bg-blue-600 hover:bg-blue-700 active:scale-95 text-white font-bold text-base rounded-2xl cursor-pointer shadow-lg transition-all text-center">
        <span>📷 Tirar Foto Agora (Câmera)</span>
        <input type="file" id="cameraInput" accept="image/*" capture="environment" class="hidden">
      </label>

      <label class="w-full flex items-center justify-center gap-2 p-3 bg-slate-800 hover:bg-slate-700 active:scale-95 text-slate-300 font-semibold text-xs rounded-xl border border-slate-700 cursor-pointer transition-all text-center">
        <span>📁 Escolher da Galeria deste celular</span>
        <input type="file" id="galleryInput" accept="image/*" multiple class="hidden">
      </label>
    </div>

    <div id="statusDiv" class="hidden rounded-xl p-3 text-center text-xs font-semibold mb-4"></div>

    <div id="previewContainer" class="hidden bg-slate-800 border border-slate-700 rounded-2xl p-3 mb-4">
      <p class="text-xs text-slate-400 mb-2">Última foto enviada:</p>
      <img id="previewImg" class="w-full h-44 object-contain rounded-xl bg-black/40">
    </div>
  </div>

  <div class="text-[11px] text-slate-500 text-center pb-2">
    Dr. Adélio Gurgel do Amaral Jr. · Hospital Veterinário de Araçatuba
  </div>

  <script>
    const sessionId = "${sessionId.toUpperCase()}";
    const statusDiv = document.getElementById('statusDiv');
    const previewContainer = document.getElementById('previewContainer');
    const previewImg = document.getElementById('previewImg');

    function getSelectedTarget() {
      const radio = document.querySelector('input[name="target"]:checked');
      return radio ? radio.value : 'OD';
    }

    function showStatus(text, isError) {
      statusDiv.className = isError 
        ? 'rounded-xl p-3 text-center text-xs font-semibold mb-4 bg-red-900/60 border border-red-700 text-red-200 block'
        : 'rounded-xl p-3 text-center text-xs font-semibold mb-4 bg-emerald-900/60 border border-emerald-700 text-emerald-200 block';
      statusDiv.textContent = text;
    }

    async function processAndSendFile(file) {
      if (!file) return;
      showStatus('Comprimindo e enviando foto para o prontuário...', false);

      const reader = new FileReader();
      reader.onload = (e) => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 1600;
          let w = img.width, h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
            else { w = Math.round((w * maxDim) / h); h = maxDim; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);

          fetch('/api/sync/' + sessionId + '/upload', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dataUrl, target: getSelectedTarget() })
          })
          .then(res => res.json())
          .then(data => {
            if (data.success) {
              showStatus('✅ Foto enviada com sucesso! Já está visível na ficha.', false);
              previewImg.src = dataUrl;
              previewContainer.classList.remove('hidden');
            } else {
              showStatus('Erro ao enviar: ' + (data.error || 'Tente novamente'), true);
            }
          })
          .catch(err => {
            showStatus('Erro de conexão: ' + err.message, true);
          });
        };
        img.src = e.target.result;
      };
      reader.readAsDataURL(file);
    }

    document.getElementById('cameraInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) processAndSendFile(file);
      e.target.value = '';
    });

    document.getElementById('galleryInput').addEventListener('change', (e) => {
      const files = e.target.files;
      if (files && files.length > 0) {
        for (let i = 0; i < files.length; i++) {
          processAndSendFile(files[i]);
        }
      }
      e.target.value = '';
    });
  </script>
</body>
</html>`);
  });

  // Endpoint to download standalone single-file HTML version
  app.get('/api/download-html', (req, res) => {
    const filePath = path.join(__dirname, 'public', 'ficha-oftalmo-hva.html');
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.download(filePath, 'ficha-oftalmo-hva.html');
  });

  app.get('/api/html-content', (req, res) => {
    const filePath = path.join(__dirname, 'public', 'ficha-oftalmo-hva.html');
    res.sendFile(filePath);
  });

  // Serve static in production or use Vite middleware in dev
  if (process.env.NODE_ENV === 'production') {
    app.use(express.static(path.join(__dirname, 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.join(__dirname, 'dist', 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Servidor HVA OftalmoVet iniciado na porta ${PORT}`);
  });
}

startServer();
