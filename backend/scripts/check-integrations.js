import { z } from 'zod';
import { ALL_PLACE_CATEGORIES } from '../src/agents/lead-finder/categories.js';
import { ConfigError, loadConfig, loadEnvFile } from '../src/config/env.js';
import { createServices } from '../src/services/index.js';
import { createLogger } from '../src/utils/logger.js';

const runLiveAiTest = process.argv.includes('--live-ai');
const runLiveSearchTest = process.argv.includes('--live-search');
const runLivePlacesTest = process.argv.includes('--live-places');

loadEnvFile();

let config;
try {
  config = loadConfig();
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(error.message);
    process.exit(1);
  }
  throw error;
}

const services = createServices(config, createLogger({ level: 'warn' }));
const print = (label, value) => console.log(`\n== ${label} ==\n${JSON.stringify(value, null, 2)}`);
const failure = (error) => ({ code: error.code, message: error.message, details: error.details });

const supabase = await services.supabase.healthCheck();
print('Supabase', supabase);

const ai = await services.ai.healthCheck();
print('Gemini (model verification)', ai);

let liveOk = true;
if (runLiveAiTest && ai.ok) {
  liveOk = false;
  try {
    const result = await services.ai.generateStructured({
      system: 'You are a connectivity test. Reply only with the requested JSON.',
      prompt: 'Return status "ok" and the ISO 3166-1 alpha-2 country code for Indonesia.',
      schema: z.object({ status: z.literal('ok'), countryCode: z.string().length(2) }),
      maxOutputTokens: 2048,
      thinkingLevel: 'low',
    });
    print('Gemini (live structured output)', result);
    liveOk = true;
  } catch (error) {
    print('Gemini (live structured output) FAILED', failure(error));
  }
} else if (runLiveAiTest) {
  console.log('\nSkipping live Gemini test: model verification did not pass.');
}

const tavily = await services.tavily.healthCheck();
print('Tavily (API key + credits)', tavily);

if (runLiveSearchTest && tavily.ok) {
  liveOk = false;
  try {
    const result = await services.tavily.search({
      query: 'dental clinic Jakarta',
      countryCode: 'ID',
      maxResults: 5,
    });
    print('Tavily (live search, 1 credit)', {
      query: result.query,
      country: result.country,
      credits: result.credits,
      durationMs: result.durationMs,
      results: result.results.map(({ title, domain, url, score }) => ({ title, domain, url, score })),
    });
    liveOk = result.results.length > 0;
  } catch (error) {
    print('Tavily (live search) FAILED', failure(error));
  }
} else if (runLiveSearchTest) {
  console.log('\nSkipping live Tavily search: the API key check did not pass.');
}

const geoapify = await services.places.healthCheck();
print('Geoapify (API key, 1 credit)', geoapify);

// Sends every mapped category in one request (a few credits). If Geoapify
// rejects the set, each category is checked on its own to find the bad ones.
if (runLivePlacesTest && geoapify.ok) {
  liveOk = false;
  try {
    const area = await services.places.findArea({ name: 'Bandung', countryCode: 'ID' });
    const search = (categories, limit) => services.places.searchPlaces({ categories, placeId: area.placeId, limit, lang: 'id' });
    let result;
    try {
      result = await search(ALL_PLACE_CATEGORIES, 20);
    } catch (error) {
      if (error.code !== 'GEOAPIFY_BAD_REQUEST') throw error;
      const rejected = [];
      for (const category of ALL_PLACE_CATEGORIES) {
        await search([category], 1).catch((e) => rejected.push({ category, reason: e.details?.reason ?? e.code }));
      }
      print('Geoapify categories REJECTED', rejected);
      throw error;
    }
    print('Geoapify (live places search)', {
      area: { name: area.name, type: area.resultType, confidence: area.confidence },
      categoriesChecked: ALL_PLACE_CATEGORIES.length,
      results: result.places.length,
      withRawTags: result.places.filter((p) => p.hasRawTags).length,
      withWebsite: result.places.filter((p) => p.website).length,
      withPhone: result.places.filter((p) => p.phone).length,
      sample: result.places.slice(0, 5).map(({ name, categories, website, osm }) => ({ name, categories, website, osm })),
    });
    liveOk = result.places.length > 0;
  } catch (error) {
    print('Geoapify (live places search) FAILED', failure(error));
  }
} else if (runLivePlacesTest) {
  console.log('\nSkipping live Geoapify search: the API key check did not pass.');
}

// Connects and logs in to the SMTP server; nothing is sent.
const smtp = await services.mailer.healthCheck();
print('SMTP (connection + login, nothing sent)', { ...services.mailer.status(), ...smtp });

print('Not yet integrated', {
  googlePlaces: Boolean(config.googlePlaces.apiKey),
  pageSpeed: Boolean(config.pageSpeed.apiKey),
});

const tavilyOk = !tavily.configured || tavily.ok;
const geoapifyOk = !geoapify.configured || geoapify.ok;
const smtpOk = !smtp.configured || smtp.ok;
process.exit(supabase.ok && ai.ok && tavilyOk && geoapifyOk && smtpOk && liveOk ? 0 : 1);
