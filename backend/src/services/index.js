import { createGeminiService } from './gemini.js';
import { createGeoapifyService } from './geoapify.js';
import { createMailer } from './mailer.js';
import { createPageSpeedService } from './pagespeed.js';
import { createSupabaseService } from './supabase.js';
import { createTavilyService } from './tavily.js';
import { createWebFetcher } from './webFetcher.js';

export function createServices(config, logger) {
  return {
    supabase: createSupabaseService(config),
    ai: createGeminiService(config, { logger: logger.child({ service: 'gemini' }) }),
    tavily: createTavilyService(config, { logger: logger.child({ service: 'tavily' }) }),
    places: createGeoapifyService(config, { logger: logger.child({ service: 'geoapify' }) }),
    pageSpeed: createPageSpeedService(config, { logger: logger.child({ service: 'pagespeed' }) }),
    webFetcher: createWebFetcher(config.webFetch),
    mailer: createMailer(config, { logger: logger.child({ service: 'mailer' }) }),
  };
}
