// AI assistant endpoint: grounded answers from the documents the caller may read. Read-only by design.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { parse, requirePrincipal } from '@insurance/service-kit';
import { KB_CATEGORIES } from '../domain/kb-files.js';
import { MAX_QUESTION_CHARS } from '../domain/rag.js';
import type { Assistant } from '../knowledge/assistant.js';

const askBody = z
  .object({
    question: z.string().trim().min(2).max(MAX_QUESTION_CHARS),
    history: z
      .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(8000) }).strict())
      .max(20)
      .default([]),
    categories: z.array(z.enum(KB_CATEGORIES)).max(4).optional(),
  })
  .strict();

export function registerAssistantRoutes(app: FastifyInstance, assistant: Assistant) {
  app.post('/v1/assistant/ask', async (req) => {
    const user = requirePrincipal(req);
    const input = parse(askBody, req.body);
    return assistant.ask(user, input);
  });
}
