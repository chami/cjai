import { randomUUID } from 'crypto';

/**
 * In-memory image store. Generated images are kept here and served by
 * GET /images/:id so that only a short URL (not megabytes of base64) goes
 * back through the model. Oldest images are evicted past MAX_IMAGES, and
 * everything is lost on restart.
 */
const MAX_IMAGES = 50;
const images = new Map<string, Buffer>();

export function saveImage(png: Buffer): string {
  const id = randomUUID();
  images.set(id, png);
  if (images.size > MAX_IMAGES) {
    const oldest = images.keys().next().value;
    if (oldest) images.delete(oldest);
  }
  return id;
}

export function getImage(id: string): Buffer | undefined {
  return images.get(id);
}
