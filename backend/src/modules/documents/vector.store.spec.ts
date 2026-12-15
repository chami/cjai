import { ConfigService } from '@nestjs/config';
import { VectorStore } from './vector.store';

const doc = (id: string, name: string, extra: Record<string, string> = {}) => ({
  id,
  name,
  mimeType: 'application/pdf',
  size: 1,
  status: 'processed' as const,
  charCount: 1,
  wordCount: 1,
  chunkCount: 1,
  embeddingModel: 'ollama:m',
  chunkStrategy: 'sections' as const,
  preview: '',
  uploadedAt: new Date().toISOString(),
  ...extra,
});

const chunk = (id: string, section: string) => ({
  id,
  index: 0,
  text: `${id} text`,
  section,
  embedding: Float32Array.from([1, 0]),
});

function setup() {
  const store = new VectorStore({
    get: () => ':memory:',
  } as unknown as ConfigService);
  const avery = {
    participantId: 'P-1',
    participantName: 'Avery Quinlan',
    assessment: 'Leadership 360',
  };
  const rowan = {
    participantId: 'P-2',
    participantName: 'Rowan Feld',
    assessment: 'Leadership 360',
  };
  store.save(doc('d1', 'avery.pdf', avery), 'a', [
    chunk('a1', 'Strengths'),
    chunk('a2', 'Development Areas'),
  ]);
  store.save(doc('d2', 'rowan.pdf', rowan), 'r', [
    chunk('r1', 'Strengths'),
    chunk('r2', 'Development Areas'),
  ]);
  store.save(
    doc('d3', 'policy.txt', { chunkStrategy: undefined as never }),
    'p',
    [{ ...chunk('p1', ''), section: undefined }],
  );
  return store;
}

const ids = (
  store: VectorStore,
  filter?: Parameters<VectorStore['searchableChunks']>[0],
) =>
  store
    .searchableChunks(filter)
    .map((c) => c.id)
    .sort();

describe('VectorStore filtering', () => {
  it('returns every chunk without a filter, or with an empty one', () => {
    const store = setup();
    expect(ids(store)).toEqual(['a1', 'a2', 'p1', 'r1', 'r2']);
    expect(ids(store, {})).toEqual(['a1', 'a2', 'p1', 'r1', 'r2']);
    expect(ids(store, { participantIds: [], sections: [] })).toHaveLength(5);
  });

  it('filters by participant, document, assessment and section', () => {
    const store = setup();
    expect(ids(store, { participantIds: ['P-1'] })).toEqual(['a1', 'a2']);
    expect(ids(store, { documentIds: ['d3'] })).toEqual(['p1']);
    expect(ids(store, { assessments: ['Leadership 360'] })).toEqual([
      'a1',
      'a2',
      'r1',
      'r2',
    ]);
    expect(ids(store, { sections: ['Development Areas'] })).toEqual([
      'a2',
      'r2',
    ]);
  });

  it('ANDs different fields and ORs values within one field', () => {
    const store = setup();
    expect(
      ids(store, { participantIds: ['P-1'], sections: ['Development Areas'] }),
    ).toEqual(['a2']);
    expect(ids(store, { participantIds: ['P-1', 'P-2'] })).toEqual([
      'a1',
      'a2',
      'r1',
      'r2',
    ]);
    expect(
      ids(store, { participantIds: ['P-1'], documentIds: ['d2'] }),
    ).toEqual([]);
  });

  it('does not let values act as SQL', () => {
    const store = setup();
    expect(ids(store, { participantIds: ["x' OR '1'='1"] })).toEqual([]);
  });

  it('exposes the participant fields on chunks and in the options list', () => {
    const store = setup();
    const [c] = store.searchableChunks({ documentIds: ['d1'] });
    expect(c).toMatchObject({
      participantId: 'P-1',
      participantName: 'Avery Quinlan',
      assessment: 'Leadership 360',
    });
    expect(store.filterOptions()).toEqual({
      documents: [
        { id: 'd1', name: 'avery.pdf' },
        { id: 'd3', name: 'policy.txt' },
        { id: 'd2', name: 'rowan.pdf' },
      ],
      participants: [
        { id: 'P-1', name: 'Avery Quinlan' },
        { id: 'P-2', name: 'Rowan Feld' },
      ],
      assessments: ['Leadership 360'],
      sections: ['Development Areas', 'Strengths'],
    });
  });

  it('finds reports saved without participant details, and can fill them in', () => {
    const store = setup();
    store.save(doc('d4', 'old.pdf'), 'old report text', [
      chunk('o1', 'Overview'),
    ]);
    expect(store.documentsMissingParticipant()).toEqual([
      { id: 'd4', text: 'old report text' },
    ]);
    store.setParticipant('d4', {
      participantId: 'P-9',
      participantName: 'Old Person',
      assessment: 'Leadership 360',
    });
    expect(store.documentsMissingParticipant()).toEqual([]);
    expect(ids(store, { participantIds: ['P-9'] })).toEqual(['o1']);
  });
});
