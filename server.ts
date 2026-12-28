import 'dotenv/config';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT || 3000);

app.use(express.json({ limit: '15mb' }));

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

const QUESTION_LIST_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['mc', 'tf', 'sa'] },
      difficulty: { type: 'string', enum: ['nhan_biet', 'thong_hieu', 'van_dung'] },
      stem: { type: 'string', description: 'Nội dung câu hỏi tiếng Việt, có thể dùng **in đậm**, *in nghiêng*, ^số mũ^, ~chỉ số dưới~.' },
      options: {
        type: 'array',
        items: { type: 'string' },
        description: 'Đúng 4 phương án A, B, C, D nếu type là mc.',
      },
      correctOption: { type: 'string', enum: ['A', 'B', 'C', 'D'] },
      tfStatements: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            key: { type: 'string', enum: ['a', 'b', 'c', 'd'] },
            text: { type: 'string' },
            isTrue: { type: 'boolean' },
          },
          required: ['key', 'text', 'isTrue'],
        },
        description: 'Đúng 4 mệnh đề a, b, c, d nếu type là tf.',
      },
      shortAnswer: { type: 'string', description: 'Đáp án số hoặc ký tự ngắn nếu type là sa.' },
      explanation: { type: 'string' },
      points: { type: 'number' },
    },
    required: ['type', 'difficulty', 'stem', 'points'],
  },
};

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, aiConfigured: Boolean(getGeminiClient()) });
});

app.post('/api/ai/generate-questions', async (req, res) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error: 'GEMINI_API_KEY chưa được cấu hình trên máy chủ. Vui lòng kiểm tra mục Settings > Secrets.',
    });
    return;
  }

  const { subject, grade, topic, difficulty, questionType, count } = req.body || {};
  const safeCount = Math.max(1, Math.min(10, Number(count) || 3));
  const safeType = ['mc', 'tf', 'sa'].includes(questionType) ? questionType : 'mc';
  const safeDiff = ['nhan_biet', 'thong_hieu', 'van_dung'].includes(difficulty) ? difficulty : 'thong_hieu';

  const typeLabel =
    safeType === 'mc'
      ? 'trắc nghiệm 4 lựa chọn (A, B, C, D)'
      : safeType === 'tf'
      ? 'trắc nghiệm Đúng/Sai gồm đúng 4 mệnh đề a, b, c, d'
      : 'trả lời ngắn (đáp án số hoặc ký tự ngắn gọn)';
  const diffLabel =
    safeDiff === 'nhan_biet' ? 'Nhận biết' : safeDiff === 'thong_hieu' ? 'Thông hiểu' : 'Vận dụng';

  try {
    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction:
        'Bạn là chuyên gia biên soạn đề thi THPT chuẩn chương trình GDPT 2018 của Việt Nam. Luôn trả về JSON mảng các câu hỏi chính xác, rõ ràng, không trùng lặp, công thức rõ ràng (dùng ^mũ^ và ~chỉ số dưới~ khi cần).',
      input: `Hãy tạo đúng ${safeCount} câu hỏi${subject ? ` môn ${subject}` : ''}${grade ? ` lớp ${grade}` : ''}, chủ đề "${topic || 'kiến thức trọng tâm'}", mức độ ${diffLabel}, dạng câu hỏi ${typeLabel}. Với câu mc phải có đúng 4 options và correctOption thuộc A/B/C/D. Với câu tf phải có đúng 4 tfStatements (a, b, c, d) kèm isTrue. Điểm gợi ý: mc = 0.25, tf = 1.0, sa = 0.5. Nếu có shortAnswer phải ngắn gọn dưới 60 ký tự.`,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: QUESTION_LIST_SCHEMA,
      },
    });

    const raw = interaction.output_text?.trim() || '[]';
    const parsed = JSON.parse(raw);
    const questions = Array.isArray(parsed)
      ? parsed.map((q) => ({
          ...q,
          type: ['mc', 'tf', 'sa'].includes(q?.type) ? q.type : safeType,
          difficulty: ['nhan_biet', 'thong_hieu', 'van_dung'].includes(q?.difficulty) ? q.difficulty : safeDiff,
          stem: String(q?.stem ?? '').trim().slice(0, 8000),
          shortAnswer: q?.shortAnswer ? String(q.shortAnswer).trim().slice(0, 120) : undefined,
          explanation: q?.explanation ? String(q.explanation).trim().slice(0, 4000) : undefined,
          points: Number.isFinite(Number(q?.points)) ? Math.max(0, Math.min(20, Number(q.points))) : safeType === 'tf' ? 1 : safeType === 'sa' ? 0.5 : 0.25,
        })).filter((q) => q.stem.length > 0)
      : [];
    res.json({ questions });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi không xác định khi gọi Gemini API';
    console.error('AI generate error:', msg);
    res.status(500).json({ error: msg });
  }
});

app.post('/api/ai/parse-exam', async (req, res) => {
  const ai = getGeminiClient();
  if (!ai) {
    res.status(503).json({
      error: 'GEMINI_API_KEY chưa được cấu hình trên máy chủ. Vui lòng kiểm tra mục Settings > Secrets.',
    });
    return;
  }

  const { text, fileBase64, mimeType, fileName } = req.body || {};
  if (!text && !fileBase64) {
    res.status(400).json({ error: 'Vui lòng cung cấp nội dung văn bản hoặc tệp đề thi.' });
    return;
  }

  try {
    const inputBlocks: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; mime_type: string; data: string }
      | { type: 'document'; mime_type: string; data: string }
    > = [];

    if (fileBase64 && mimeType) {
      const cleanBase64 = String(fileBase64).replace(/^data:[^;]+;base64,/, '');
      if (String(mimeType).startsWith('image/')) {
        inputBlocks.push({ type: 'image', mime_type: String(mimeType), data: cleanBase64 });
      } else {
        inputBlocks.push({ type: 'document', mime_type: String(mimeType), data: cleanBase64 });
      }
    }

    inputBlocks.push({
      type: 'text',
      text: `Hãy bóc tách toàn bộ câu hỏi trắc nghiệm từ tài liệu "${fileName || 'de_thi'}" sau đây sang cấu trúc JSON chuẩn. Nhận diện đúng loại câu (mc = 4 lựa chọn A/B/C/D, tf = Đúng/Sai 4 ý a/b/c/d, sa = trả lời ngắn) và tự động nhận diện đáp án đúng nếu có dấu gạch chân, tô đậm hoặc bảng đáp án cuối bài. Giữ nguyên định dạng quan trọng (**đậm**, *nghiêng*, ^số mũ^, ~chỉ số dưới~).\n\n${text ? String(text).slice(0, 30000) : ''}`,
    });

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      system_instruction:
        'Bạn là hệ thống OCR & bóc tách đề thi học thuật Việt Nam. Trả về JSON mảng các câu hỏi chuẩn xác theo schema.',
      input: inputBlocks,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: QUESTION_LIST_SCHEMA,
      },
    });

    const raw = interaction.output_text?.trim() || '[]';
    const parsed = JSON.parse(raw);
    const questions = Array.isArray(parsed)
      ? parsed.map((q) => ({
          ...q,
          type: ['mc', 'tf', 'sa'].includes(q?.type) ? q.type : 'mc',
          difficulty: ['nhan_biet', 'thong_hieu', 'van_dung'].includes(q?.difficulty) ? q.difficulty : 'thong_hieu',
          stem: String(q?.stem ?? '').trim().slice(0, 8000),
          shortAnswer: q?.shortAnswer ? String(q.shortAnswer).trim().slice(0, 120) : undefined,
          explanation: q?.explanation ? String(q.explanation).trim().slice(0, 4000) : undefined,
          points: Number.isFinite(Number(q?.points)) ? Math.max(0, Math.min(20, Number(q.points))) : 0.25,
        })).filter((q) => q.stem.length > 0)
      : [];
    res.json({ questions });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Lỗi khi bóc tách đề thi bằng AI';
    console.error('AI parse error:', msg);
    res.status(500).json({ error: msg });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`KhảoThí AI server running on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
