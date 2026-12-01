import { z } from 'zod';
import { AppError } from '../utils/AppError.js';
import { countryCodeSchema, idParamsSchema, paginationSchema } from '../utils/validation.js';

export const CAMPAIGN_STATUSES = ['draft', 'active', 'paused', 'completed', 'archived'];

export const CAMPAIGN_ACTIONS = {
  activate: { from: ['draft'], to: 'active' },
  pause: { from: ['active'], to: 'paused' },
  resume: { from: ['paused'], to: 'active' },
  complete: { from: ['active', 'paused'], to: 'completed' },
  archive: { from: ['draft', 'active', 'paused', 'completed'], to: 'archived' },
};

function uniqueCaseInsensitive(values) {
  const seen = new Set();
  return values.filter((value) => {
    const key = value.toLocaleLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const countryCode = countryCodeSchema;

const textList = (maxItems) =>
  z.array(z.string().trim().min(1).max(100)).max(maxItems).transform(uniqueCaseInsensitive);

const fields = {
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).nullable(),
  target_country_code: countryCode,
  target_cities: textList(50),
  target_industries: textList(30),
  lead_limit: z.number().int().min(1).max(1000),
  min_score: z.number().int().min(0).max(100),
  preferred_language: z.enum(['id', 'en']),
};

export const createCampaignSchema = z
  .strictObject({
    name: fields.name,
    description: fields.description.optional(),
    target_country_code: fields.target_country_code,
    target_cities: fields.target_cities.default([]),
    target_industries: fields.target_industries.default([]),
    lead_limit: fields.lead_limit.default(50),
    min_score: fields.min_score.default(60),
    preferred_language: fields.preferred_language.optional(),
  })
  .transform((campaign) => ({
    ...campaign,
    preferred_language: campaign.preferred_language ?? (campaign.target_country_code === 'ID' ? 'id' : 'en'),
  }));

export const updateCampaignSchema = z
  .strictObject(Object.fromEntries(Object.entries(fields).map(([key, schema]) => [key, schema.optional()])))
  .refine((patch) => Object.keys(patch).length > 0, {
    message: 'Provide at least one field to update',
    when: (payload) => payload.issues.length === 0,
  });

export const listCampaignsQuerySchema = z.object({
  status: z.enum(CAMPAIGN_STATUSES).optional(),
  country: countryCode.optional(),
  ...paginationSchema,
});

export function createCampaignsController({ campaigns }) {
  return {
    async create(req, res) {
      const input = createCampaignSchema.parse(req.body ?? {});
      const campaign = await campaigns.create(input);
      res.status(201).location(`/api/campaigns/${campaign.id}`).json({ data: campaign });
    },

    async list(req, res) {
      const { status, country, limit, offset } = listCampaignsQuerySchema.parse(req.query);
      const { rows, total } = await campaigns.list({ status, countryCode: country, limit, offset });
      res.json({ data: rows, pagination: { limit, offset, total } });
    },

    async get(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const campaign = await campaigns.findById(id);
      if (!campaign) throw AppError.notFound('Campaign not found');
      res.json({ data: campaign });
    },

    async update(req, res) {
      const { id } = idParamsSchema.parse(req.params);
      const patch = updateCampaignSchema.parse(req.body ?? {});
      res.json({ data: await campaigns.update(id, patch) });
    },

    transition(action) {
      const rule = CAMPAIGN_ACTIONS[action];
      return async (req, res) => {
        const { id } = idParamsSchema.parse(req.params);
        res.json({ data: await campaigns.transition(id, rule) });
      };
    },
  };
}
