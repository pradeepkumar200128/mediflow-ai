# MediFlow AI — Gemini Live API Setup & Configuration Guide

## 1. Obtaining Your Gemini API Key (Google AI Studio)
1. Sign in to **Google AI Studio**: `https://aistudio.google.com/`
2. Open **Get API Key → Create API key**.
3. Copy the generated key and keep it strictly confidential.

## 2. Backend Environment Configuration (`backend/.env`)
Never place `GEMINI_API_KEY` or `SUPABASE_SERVICE_ROLE_KEY` inside the frontend `.env` or any `VITE_` variable.

Edit `backend/.env` (see `backend/.env.example`):

```env
MEDIFLOW_ENV=development
MEDIFLOW_API_PREFIX=/api/v1
MEDIFLOW_CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173

SUPABASE_URL=https://xmxbqjteloypqfzabzmk.supabase.co
SUPABASE_ANON_KEY=<your-publishable-or-anon-key>
SUPABASE_SERVICE_ROLE_KEY=<your-server-only-service-role-key>
SUPABASE_JWT_SECRET=<your-supabase-jwt-secret>

GEMINI_API_KEY=<your-google-ai-studio-api-key>
GEMINI_LIVE_MODEL=gemini-2.5-flash-native-audio-preview-12-2025
```

## 3. Frontend Environment Configuration (`.env`)
```env
VITE_SUPABASE_URL=https://xmxbqjteloypqfzabzmk.supabase.co
VITE_SUPABASE_ANON_KEY=<your-publishable-or-anon-key>
VITE_API_BASE_URL=http://localhost:8000/api/v1
VITE_GEMINI_LIVE_WS_URL=ws://localhost:8000/api/v1/voice/live
```

## 4. Installing & Running
```powershell
# 1. Install Python dependencies (includes google-genai>=1.0.0)
pip install -r backend/requirements.txt

# 2. Start Python FastAPI server
python -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port 8000

# 3. Start React frontend
npm.cmd install
npm.cmd run dev
```

## 5. Verifying Live Audio Readiness
1. Open `http://localhost:5173/app/live-voice`.
2. Verify the header badge shows `Gemini Live · gemini-2.5-flash-native-audio-preview-12-2025`.
3. Select a language (`Auto-Detect`, `English`, `Hindi`, or `Kannada`) and click **Start Live Voice Call**.
4. Allow browser microphone access when prompted.
5. If `GEMINI_API_KEY` is not yet configured or microphone permission is denied, use the **Text Receptionist Fallback** on the same screen to test all backend tools, RAG retrieval, multilingual intent detection, and 112 safety escalation.
