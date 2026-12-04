import { z } from 'zod';

// Configure Zod before constructing schemas so browser and worker CSP never sees an eval probe.
z.config({ jitless: true });

export { z };
