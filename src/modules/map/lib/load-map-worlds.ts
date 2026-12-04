import { z } from '@/shared/lib/zod';
import type { MapWorld } from '@/modules/map/model/map-world';
import { mapWorldsSchema } from '@/modules/map/model/map-world';
import { withRequestTimeout } from '@/shared/lib/request-timeout';

const responseSchema = z.object({ worlds: mapWorldsSchema });
const CACHE_MAX_AGE_MS = 300_000;
let cached: { worlds: MapWorld[]; expiresAt: number } | null = null;
let request: Promise<MapWorld[]> | null = null;

/** Menus share in-flight requests and a five-minute catalog; failures remain retryable. */
export function loadMapWorlds() {
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.worlds);
  request ??= withRequestTimeout(10_000, async (signal) => {
    const response = await fetch('/api/map/worlds', { signal });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error('map_unavailable');
    }
    const { worlds } = responseSchema.parse(await response.json());
    cached = { worlds, expiresAt: Date.now() + CACHE_MAX_AGE_MS };
    return worlds;
  }).finally(() => {
    request = null;
  });
  return request;
}
