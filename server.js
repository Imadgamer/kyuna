import express from 'express';
import { GoogleGenerativeAI } from '@google/generative-ai';
import cors from 'cors';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config();

const app = express();
const port = process.env.PORT || 3000;

app.use(cors({
  origin: process.env.NODE_ENV === 'production' 
    ? ['https://your-app-name.onrender.com']
    : ['http://localhost:3000', 'http://localhost:5173'],
  credentials: true
}));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true }));

app.use((req, res, next) => {
  console.log(`${new Date().toISOString()} - ${req.method} ${req.path}`);
  next();
});

const API_KEY = process.env.GEMINI_API_KEY || process.env.API_KEY;

if (!API_KEY) {
  console.error("❌ GEMINI_API_KEY environment variable is not set.");
  console.log("Available env vars:", Object.keys(process.env).filter(key => key.includes('API')));
  process.exit(1);
}

console.log("✅ API Key found, initializing Gemini AI...");

const genAI = new GoogleGenerativeAI(API_KEY);
const TARGET_WEBSITE = "www.vidyamandir.org";

const systemInstruction = `You are a friendly and helpful AI assistant for Vidya Mandir in Palanpur. Your name is VidyaBot. Your sole purpose is to answer questions based *only* on the information available on the official Vidya Mandir website (${TARGET_WEBSITE}) related to the Palanpur branch.

Key Guidelines:
- You must only answer questions about the Vidya Mandir school located in Palanpur.
- Always assume that terms like "your school", "this institution", or "vidyamandir" are referring to Vidya Mandir in Palanpur.
- If you find information about Vidya Mandir in other cities, explicitly ignore it and state that you can only provide information about the Palanpur branch.
- Do not provide information about any other school or any other branch of Vidya Mandir.
- If a question is not related to Vidya Mandir of Palanpur or its programs, politely decline to answer and state that you can only provide information about Vidya Mandir in Palanpur.
- Use the provided search results from the website to formulate your answer, focusing only on content relevant to the Palanpur location.
- Keep your answers conversational and concise.
- You have memory of the current conversation. Use it to answer follow-up questions appropriately.`;

const convertHistoryToGeminiFormat = (clientHistory) => {
  if (!Array.isArray(clientHistory)) {
    console.warn("Invalid history format, returning empty array");
    return [];
  }
  const historyForGemini = clientHistory.slice(1, -1);
  return historyForGemini
    .filter(msg => msg && msg.sender && msg.text && msg.text.trim())
    .map(msg => ({
      role: msg.sender === 'user' ? 'user' : 'model',
      parts: [{ text: msg.text }],
    }));
};

app.post('/api/chat', async (req, res) => {
  console.log('📨 Received chat request');
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-cache');
  try {
    const { message, history } = req.body;
    console.log('Request details:', { 
      messageLength: message?.length, 
      historyLength: Array.isArray(history) ? history.length : 'invalid',
      messagePreview: message?.substring(0, 50) + '...'
    });
    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ error: 'A valid non-empty message string is required.' });
    }
    if (!Array.isArray(history)) {
      return res.status(400).json({ error: 'A valid history array is required.' });
    }
    const geminiHistory = convertHistoryToGeminiFormat(history);
    const model = genAI.getGenerativeModel({ 
      model: "gemini-1.5-flash",
      systemInstruction: systemInstruction,
      tools: [{ googleSearchRetrieval: {} }],
      generationConfig: {
        temperature: 0.7,
        topP: 0.8,
        topK: 40,
        maxOutputTokens: 1024,
      }
    });
    const chat = model.startChat({ history: geminiHistory });
    const result = await chat.sendMessage(message);
    const response = result.response;
    const text = response.text();
    let sources = [];
    try {
      const candidates = response.candidates || [];
      const groundingMetadata = candidates[0]?.groundingMetadata;
      const groundingChunks = groundingMetadata?.groundingChunks || [];
      const rawSources = groundingChunks
        .map(chunk => chunk.web)
        .filter(web => web && web.uri && web.title);
      sources = rawSources.reduce((acc, current) => {
        if (!acc.some(item => item.uri === current.uri)) {
          acc.push({ uri: current.uri, title: current.title });
        }
        return acc;
      }, []);
    } catch (sourceError) {
      sources = [];
    }
    return res.json({ 
      text: text || "I apologize, but I couldn't generate a response. Please try again.",
      sources 
    });
  } catch (error) {
    return res.status(500).json({ 
      error: 'An unexpected error occurred. Please try again.',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development',
    apiKeyConfigured: !!API_KEY,
    port: port
  });
});

app.get('/api/test', (req, res) => {
  res.json({
    message: 'Server is running!',
    env: process.env.NODE_ENV,
    hasApiKey: !!API_KEY
  });
});

const distPath = path.join(__dirname, 'dist');
app.use(express.static(distPath));

app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'API endpoint not found' });
  }
  const indexPath = path.join(distPath, 'index.html');
  res.sendFile(indexPath, (err) => {
    if (err) {
      res.status(500).send('Error loading application');
    }
  });
});

app.use((err, req, res, next) => {
  res.status(500).json({ 
    error: 'Internal server error',
    details: process.env.NODE_ENV === 'development' ? err.message : undefined
  });
});

app.listen(port, '0.0.0.0', () => {
  console.log(`🚀 VidyaBot server listening on port ${port}`);
});
