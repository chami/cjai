import { saveImage } from './image.store';

const OPENAI_IMAGES_URL = 'https://api.openai.com/v1/images/generations';
const IMAGE_MODEL = 'gpt-image-1';

/**
 * Generates an image of a city with OpenAI and returns JSON containing a
 * relative URL (`/images/<id>`, relative to the API base). Throws on bad input
 * or provider failure; the tool loop reports the error back to the model.
 */
export async function generateCityImage(city: string): Promise<string> {
  const name = city.trim();
  if (!name || name.length > 100) {
    throw new Error('city must be 1-100 characters');
  }
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error('image generation is not configured (OPENAI_API_KEY)');
  }

  const res = await fetch(OPENAI_IMAGES_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: IMAGE_MODEL,
      prompt: `A beautiful photorealistic image of the city of ${name}, showing its skyline and best-known landmarks.`,
      size: '1024x1024',
      n: 1,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    // OpenAI explains the cause (e.g. rate limit vs. insufficient_quota) in the body.
    const detail = await res
      .json()
      .then((b: { error?: { message?: string } }) => b?.error?.message)
      .catch(() => undefined);
    throw new Error(
      `image provider returned HTTP ${res.status}${detail ? `: ${detail}` : ''}`,
    );
  }
  const body = (await res.json()) as { data?: { b64_json?: string }[] };
  const b64 = body.data?.[0]?.b64_json;
  if (!b64) throw new Error('image provider returned no image');

  const id = saveImage(Buffer.from(b64, 'base64'));
  return JSON.stringify({ city: name, imageUrl: `/images/${id}` });
}
