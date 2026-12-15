import { generateCityImage } from './city-image';
import { getImage } from './image.store';

describe('generateCityImage', () => {
  const realFetch = global.fetch;
  const realKey = process.env.OPENAI_API_KEY;

  afterEach(() => {
    global.fetch = realFetch;
    if (realKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = realKey;
  });

  it('stores the image and returns a URL, not the image data', async () => {
    process.env.OPENAI_API_KEY = 'test-key';
    const png = Buffer.from('fake-png-bytes');
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({ data: [{ b64_json: png.toString('base64') }] }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const out = JSON.parse(await generateCityImage(' Colombo '));

    expect(out.city).toBe('Colombo');
    expect(out.imageUrl).toMatch(/^\/images\/[0-9a-f-]{36}$/);
    expect(getImage(out.imageUrl.split('/').pop())).toEqual(png);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).prompt).toContain(
      'Colombo',
    );
  });

  it('fails clearly when the key is missing', async () => {
    delete process.env.OPENAI_API_KEY;
    await expect(generateCityImage('Paris')).rejects.toThrow(/not configured/);
  });

  it('rejects empty cities and provider errors', async () => {
    process.env.OPENAI_API_KEY = 'test-key';
    await expect(generateCityImage('  ')).rejects.toThrow(/city must be/);
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      json: () =>
        Promise.resolve({
          error: { message: 'You exceeded your current quota' },
        }),
    }) as unknown as typeof fetch;
    await expect(generateCityImage('Paris')).rejects.toThrow(
      /HTTP 429: You exceeded your current quota/,
    );
  });
});
