// The AI assistant page: suggested questions, real API call, cited sources, error + retry, clear conversation.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import { UserContext } from '../src/hooks';
import { Assistant } from '../src/pages/Assistant';
import { ToastProvider } from '../src/ui/Toast';
import type { AssistantAnswer } from '../src/types';
import { json, mockFetch } from './helpers';

const answer: AssistantAnswer = {
  answer: 'Hospitalisation is covered [1].\n\n- ICU charges [1]\n- **Day-care** procedures [2]',
  grounded: true,
  model: 'gpt-oss-20b',
  cached: false,
  timings: { embedMs: 10, retrievalMs: 5, generationMs: 900, totalMs: 1000 },
  sources: [
    {
      ref: 1,
      documentId: 'd1',
      title: 'Health Insurance Policy',
      fileName: 'health.pdf',
      category: 'health',
      section: '3. Coverage',
      pageStart: 2,
      pageEnd: 2,
      score: 0.71,
      excerpt: 'Inpatient hospitalisation...',
      cited: true,
    },
    {
      ref: 2,
      documentId: 'd2',
      title: 'Coverage and Exclusions',
      fileName: 'cov.pdf',
      category: 'health',
      section: null,
      pageStart: null,
      pageEnd: null,
      score: 0.55,
      excerpt: 'Day care...',
      cited: true,
    },
  ],
};

function renderPage() {
  return render(
    <MemoryRouter>
      <UserContext.Provider value={{ id: 'c1', role: 'client', email: 'c@x', name: 'Carol Client' }}>
        <ToastProvider>
          <Assistant />
        </ToastProvider>
      </UserContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('Assistant', () => {
  it('[AC-AI-11] sends a suggested question and shows the grounded answer with sources', async () => {
    const fetch = mockFetch(() => json(answer));
    renderPage();
    await userEvent.click(
      screen.getByRole('button', { name: 'What does the sample health insurance policy cover?' }),
    );
    expect(await screen.findByText('Health Insurance Policy')).toBeTruthy();
    const [url, init] = fetch.mock.calls[0]!;
    expect(url).toBe('/api/v1/assistant/ask');
    expect(JSON.parse(init!.body as string)).toMatchObject({
      question: 'What does the sample health insurance policy cover?',
      history: [],
    });
    expect(screen.getByText('Day-care').tagName).toBe('STRONG');
    expect(screen.getByText(/Sources \(2\)/)).toBeTruthy();
    expect(screen.getByText(/gpt-oss-20b/)).toBeTruthy();
  });

  it('[AC-AI-11] sends follow-ups with history, shows errors with retry, and clears the conversation', async () => {
    let fail = true;
    const fetch = mockFetch(() =>
      fail ? json({ detail: 'The AI assistant is temporarily unavailable.' }, 503) : json(answer),
    );
    renderPage();
    const box = screen.getByLabelText('Your question');
    await userEvent.type(box, 'What is excluded?{Enter}');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.getByText(/temporarily unavailable/)).toBeTruthy();

    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /Retry/ }));
    expect(await screen.findByText('Health Insurance Policy')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();

    await userEvent.type(box, 'And for motor?{Enter}');
    await screen.findAllByText('Health Insurance Policy');
    const last = JSON.parse(fetch.mock.calls.at(-1)![1]!.body as string);
    expect(last.history).toEqual([
      { role: 'user', content: 'What is excluded?' },
      { role: 'assistant', content: answer.answer },
    ]);

    await userEvent.click(screen.getByRole('button', { name: /New conversation/ }));
    expect(screen.getByRole('group', { name: 'Suggested questions' })).toBeTruthy();
  });
});
