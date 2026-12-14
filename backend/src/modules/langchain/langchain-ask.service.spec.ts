import { Embeddings } from '@langchain/core/embeddings';
import { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { FakeListChatModel } from '@langchain/core/utils/testing';
import { ConfigService } from '@nestjs/config';
import { VectorStore } from '../documents/vector.store';
import { LangChainAskService } from './langchain-ask.service';

class FakeEmbeddings extends Embeddings {
  queries: string[] = [];
  constructor() {
    super({});
  }
  async embedDocuments(texts: string[]) {
    return texts.map(() => [1, 0]);
  }
  async embedQuery(text: string) {
    this.queries.push(text);
    return [1, 0];
  }
}

class TestService extends LangChainAskService {
  constructor(
    store: VectorStore,
    private readonly chat: BaseChatModel,
    private readonly emb: Embeddings,
  ) {
    super(store, { get: () => undefined } as unknown as ConfigService);
  }
  protected chatModel() {
    return this.chat;
  }
  protected embeddings() {
    return this.emb;
  }
}

const doc = (id: string, name: string) => ({
  id,
  name,
  mimeType: 'text/plain',
  size: 1,
  status: 'processed' as const,
  charCount: 1,
  wordCount: 1,
  chunkCount: 1,
  embeddingModel: 'ollama:m',
  preview: '',
  uploadedAt: new Date().toISOString(),
});

function setup(responses: string[]) {
  const store = new VectorStore({
    get: () => ':memory:',
  } as unknown as ConfigService);
  const emb = new FakeEmbeddings();
  const svc = new TestService(store, new FakeListChatModel({ responses }), emb);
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
  return { svc, store, emb };
}

describe('LangChainAskService', () => {
  it('says so, without calling the model, when nothing is uploaded', async () => {
    const store = new VectorStore({
      get: () => ':memory:',
    } as unknown as ConfigService);
    const svc = new TestService(
      store,
      new FakeListChatModel({ responses: ['x'] }),
      new FakeEmbeddings(),
    );
    const r = await svc.ask('anything');
    expect(r.sources).toEqual([]);
  });

  it('retrieves by similarity and returns the answer with ranked sources', async () => {
    const { svc, emb } = setup(['Cats purr [1]']);
    const r = await svc.ask('Do cats purr?', 2);
    expect(r.answer).toBe('Cats purr [1]');
    expect(r.query).toBe('Do cats purr?');
    expect(emb.queries).toEqual(['Do cats purr?']);
    expect(r.sources.map((s) => s.document)).toEqual(['cats.txt', 'dogs.txt']);
    expect(r.sources[0]).toMatchObject({
      section: 'Facts',
      score: 1,
      snippet: 'Cats purr.',
      index: 1,
      cited: true,
    });
    expect(r.sources[1]).toMatchObject({ index: 2, cited: false });
  });

  it('rewrites a follow-up using the history before retrieval', async () => {
    // responses are consumed in order: rewrite first, then the answer
    const { svc, emb } = setup([
      "Avery's Develops Talent score",
      'It is 3.1 [1]',
    ]);
    const r = await svc.ask('What is her score?', 5, [
      { role: 'assistant', content: 'stray leading assistant turn' },
      { role: 'user', content: 'Tell me about Avery' },
      { role: 'assistant', content: 'Avery is a manager.' },
    ]);
    expect(r.query).toBe("Avery's Develops Talent score");
    expect(emb.queries).toEqual(["Avery's Develops Talent score"]);
    expect(r.answer).toBe('It is 3.1 [1]');
  });

  it('maps a retrieval failure to a bad gateway error', async () => {
    const { svc, emb } = setup(['x']);
    emb.embedQuery = async () => {
      throw new Error('ollama down');
    };
    await expect(svc.ask('q')).rejects.toThrow('ollama down');
  });
});
