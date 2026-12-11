import { handle } from '@astrojs/cloudflare/handler';
import { purgeExpiredData } from './utils/data-retention';

export default {
  fetch: handle,
  async scheduled(_event: ScheduledController, env: { DB: D1Database }) {
    await purgeExpiredData(env.DB);
  },
};
