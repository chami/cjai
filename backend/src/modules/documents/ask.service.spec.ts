import Anthropic from '@anthropic-ai/sdk';
import { ConfigService } from '@nestjs/config';
import { AskService, cosine } from './ask.service';
import { EmbeddingsService } from './embeddings.service';
import { VectorStore } from './vector.store';

const doc = (id: string, name: string, model = 'ollama:m') => ({
  id,
  name,
  mimeType: 'text/plain',
  size: 1,
  status: 'processed' as const,
  charCount: 1,
  wordCount: 1,
  chunkCount: 1,
  embeddingModel: model,
  preview: '',
  uploadedAt: new Date().toISOString(),
});

function setup(reply = 'Answer [1]') {
  const store = new VectorStore({
    get: () => ':memory:',
  } as unknown as ConfigService);
  // query vector points along x; "cats" chunk is on x, "dogs" chunk is on y
  const embeddings = {
    embed: jest.fn(async () => [Float32Array.from([1, 0])]),
  } as unknown as EmbeddingsService;
  const create = jest.fn(async () => ({
    content: [{ type: 'text', text: reply }],
  }));
  const client = { messages: { create } } as unknown as Anthropic;
  const svc = new AskService(store, embeddings, client, {
    get: () => undefined,
  } as unknown as ConfigService);
  return { svc, store, embeddings, create };
}

describe('cosine', () => {
  it('is 1 for identical direction, 0 for orthogonal', () => {
    expect(
      cosine(Float32Array.from([1, 2]), Float32Array.from([2, 4])),
    ).toBeCloseTo(1);
    expect(cosine(Float32Array.from([1, 0]), Float32Array.from([0, 1]))).toBe(
      0,
    );
    expect(cosine(Float32Array.from([0, 0]), Float32Array.from([1, 1]))).toBe(
      0,
    );
  });
});

describe('AskService', () => {
  it('says so, without calling Claude, when nothing is uploaded', async () => {
    const { svc, create } = setup();
    const r = await svc.ask('anything');
    expect(r.sources).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it('ranks chunks by similarity, cites them and sends them to Claude', async () => {
    const { svc, store, create } = setup();
    store.save(doc('1', 'cats.txt'), 'cats', [
      {
        id: 'a',
        index: 0,
        text: 'Cats purr.',
        section: 'Facts',
        embedding: Float32Array.from([1, 0]),
      },
    ]);
    store.save(doc('2', 'dogs.txt'), 'dogs', [
      {
        id: 'b',
        index: 0,
        text: 'Dogs bark.',
        embedding: Float32Array.from([0, 1]),
      },
    ]);
    const r = await svc.ask('Do cats purr?', 2);
    expect(r.answer).toBe('Answer [1]');
    expect(r.sources.map((s) => s.document)).toEqual(['cats.txt', 'dogs.txt']);
    expect(r.sources[0]).toMatchObject({
      section: 'Facts',
      score: 1,
      index: 1,
      cited: true,
    });
    expect(r.sources[1]).toMatchObject({ index: 2, cited: false });
    const prompt = (
      create.mock.calls[0] as unknown as [{ messages: { content: string }[] }]
    )[0].messages[0].content;
    expect(prompt).toContain(
      '<chunk id="1" document="cats.txt" section="Facts">',
    );
  });

  it('only searches chunks that match the filter', async () => {
    const { svc, store, create } = setup();
    const withParticipant = (id: string, name: string, pid: string) => ({
      ...doc(id, name),
      participantId: pid,
      participantName: pid,
      assessment: 'A',
    });
    store.save(withParticipant('1', 'avery.pdf', 'P-1'), 'a', [
      {
        id: 'a',
        index: 0,
        text: 'Avery text.',
        embedding: Float32Array.from([1, 0]),
      },
    ]);
    store.save(withParticipant('2', 'rowan.pdf', 'P-2'), 'r', [
      {
        id: 'b',
        index: 0,
        text: 'Rowan text.',
        embedding: Float32Array.from([1, 0]),
      },
    ]);

    const r = await svc.ask('q', 5, [], { participantIds: ['P-2'] });
    expect(r.sources.map((s) => s.document)).toEqual(['rowan.pdf']);
    const prompt = (
      create.mock.calls[0] as unknown as [{ messages: { content: string }[] }]
    )[0].messages[0].content;
    expect(prompt).not.toContain('Avery text.');
  });

  it('says nothing matched, without calling Claude, when the filter excludes everything', async () => {
    const { svc, store, create } = setup();
    store.save(doc('1', 'cats.txt'), 'cats', [
      {
        id: 'a',
        index: 0,
        text: 'Cats purr.',
        embedding: Float32Array.from([1, 0]),
      },
    ]);
    const r = await svc.ask('q', 5, [], { participantIds: ['nobody'] });
    expect(r.answer).toMatch(/no passages match the selected filters/);
    expect(r.sources).toEqual([]);
    expect(create).not.toHaveBeenCalled();
  });

  it('leaves a duplicate chunk (same file uploaded twice) out of the prompt', async () => {
    const { svc, store, create } = setup('Answer [1]');
    const chunk = (id: string) => ({
      id,
      index: 0,
      text: 'Cats purr when content.',
      embedding: Float32Array.from([1, 0]),
    });
    store.save(doc('1', 'cats.txt'), 'cats', [chunk('a')]);
    store.save(doc('2', 'cats-copy.txt'), 'cats', [chunk('b')]);

    const r = await svc.ask('Do cats purr?');
    expect(r.sources).toHaveLength(1);
    expect(r.context).toMatchObject({
      included: 1,
      dropped: { duplicate: 1 },
    });
    const prompt = (
      create.mock.calls[0] as unknown as [{ messages: { content: string }[] }]
    )[0].messages[0].content;
    expect(prompt.match(/<chunk /g)).toHaveLength(1);
  });

  it('embeds the question once per embedding model in use', async () => {
    const { svc, store, embeddings } = setup();
    const v = Float32Array.from([1, 0]);
    store.save(doc('1', 'a.txt', 'ollama:m'), 'a', [
      { id: 'a', index: 0, text: 'a', embedding: v },
    ]);
    store.save(doc('2', 'b.txt', 'voyage:v'), 'b', [
      { id: 'b', index: 0, text: 'b', embedding: v },
    ]);
    await svc.ask('q');
    expect(embeddings.embed).toHaveBeenCalledTimes(2);
    expect(embeddings.embed).toHaveBeenCalledWith(['q'], 'query', 'voyage:v');
  });

  it('sends earlier turns to Claude and searches with a rewritten standalone question', async () => {
    const { svc, store, embeddings, create } = setup();
    store.save(doc('1', 'a.txt'), 'a', [
      { id: 'a', index: 0, text: 'x', embedding: Float32Array.from([1, 0]) },
    ]);
    create
      .mockResolvedValueOnce({
        content: [
          { type: 'text', text: "Avery Quinlan's Develops Talent score" },
        ],
      })
      .mockResolvedValueOnce({
        content: [{ type: 'text', text: 'It is 3.1 [1]' }],
      });
    const history = [
      { role: 'assistant' as const, content: 'stray leading assistant turn' },
      { role: 'user' as const, content: 'Tell me about Avery Quinlan' },
      {
        role: 'assistant' as const,
        content: 'Avery is a Regional Operations Manager.',
      },
    ];
    const r = await svc.ask('What is her Develops Talent score?', 5, history);
    expect(r.answer).toBe('It is 3.1 [1]');
    // retrieval used the rewritten question
    expect(embeddings.embed).toHaveBeenCalledWith(
      ["Avery Quinlan's Develops Talent score"],
      'query',
      'ollama:m',
    );
    // answer call carries the history (leading assistant turn dropped) then the new question
    const msgs = (
      create.mock.calls[1] as unknown as [
        { messages: { role: string; content: string }[] },
      ]
    )[0].messages;
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(msgs[0].content).toBe('Tell me about Avery Quinlan');
    expect(msgs[2].content).toContain(
      'Question: What is her Develops Talent score?',
    );
  });

  it('skips the rewrite call when there is no history', async () => {
    const { svc, store, create } = setup();
    store.save(doc('1', 'a.txt'), 'a', [
      { id: 'a', index: 0, text: 'x', embedding: Float32Array.from([1, 0]) },
    ]);
    await svc.ask('plain question');
    expect(create).toHaveBeenCalledTimes(1);
  });
});
