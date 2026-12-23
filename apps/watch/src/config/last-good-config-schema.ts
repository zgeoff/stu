import { WATCH_CONFIG_SCHEMA } from '@stu/model';
import type { z } from 'zod';

// What a run needs from the last config that loaded to tell stu that the present one doesn't. It
// leaves out the checks, whose params can hold a token.
export const LAST_GOOD_CONFIG_SCHEMA = WATCH_CONFIG_SCHEMA.pick({ notify: true, statePath: true });

export type LastGoodConfig = z.output<typeof LAST_GOOD_CONFIG_SCHEMA>;
