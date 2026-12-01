import { z } from 'zod';
import { AppError } from '../../utils/AppError.js';
import { withAiRetry } from '../../utils/aiRetry.js';
import { silentLogger } from '../../utils/logger.js';
import { toUntrustedJson, UNTRUSTED_DATA_RULE } from '../../utils/promptSafety.js';
import { buildTemplateMessage, findingPhrase, OPT_OUT, selectAngle, serviceDescription, TEMPLATE_MODEL } from './templates.js';

export const CHANNELS = ['email', 'whatsapp'];

export const draftSchema = z.object({
  subject: z.string(),
  body: z.string(),
});

const SYSTEM_PROMPT = `You write one short, personal first-contact message from NATY (Nusantara Technology), a website and software development company, to a business.

Rules:
- ${UNTRUSTED_DATA_RULE}
- Write in the requested language and for the requested channel. Email: 90-170 words plus signature. WhatsApp: at most 90 words, no subject (return an empty subject).
- Mention at most two concrete observations, and only ones given in "observations". Do not add any other claim about the business, its problems, customers or competitors.
- Never mention prices, discounts, free work, guarantees, results, past clients, portfolio projects or statistics.
- No urgency, pressure or flattery. Polite, natural, plain words; one clear question as the call to action (a short call or chat).
- Introduce the sender by the given name and NATY. Sign with the given signature lines.
- End the message with the given opt-out sentence, unchanged.
- The subject (email only) is under 70 characters, names the business or its website and says what the message is about (for example "Website untuk <business>" or "Booking online untuk <business>").
- If the sender name is a team name (such as "Tim NATY"), write in the first person plural ("kami" / "we") instead of "saya" / "I".`;

const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s)]+/gi;
const NUMBER_PATTERN = /\d+(?:[.,:]\d+)*/g;

// Rejects AI text that contains numbers or links not present in the
// evidence, so a model cannot slip in invented facts.
export function checkAiDraft({ subject, body }, { allowedText, allowedHosts, channel, language }) {
  const problems = [];
  const text = `${subject ?? ''}\n${body ?? ''}`;
  const allowed = String(allowedText);
  for (const number of new Set(text.match(NUMBER_PATTERN) ?? [])) {
    if (!allowed.includes(number)) problems.push(`number "${number}" is not in the evidence`);
  }
  for (const link of new Set(text.match(URL_PATTERN) ?? [])) {
    let host = '';
    try {
      host = new URL(link.startsWith('http') ? link : `https://${link}`).hostname.replace(/^www\./, '');
    } catch {
      problems.push(`invalid link "${link}"`);
      continue;
    }
    if (!allowedHosts.has(host)) problems.push(`link to ${host} is not allowed`);
  }
  if (!body || body.trim().length < 80) problems.push('message is too short');
  const maxLength = channel === 'whatsapp' ? 900 : 2000;
  if (body && body.length > maxLength) problems.push('message is too long');
  if (channel === 'email' && (!subject || subject.length > 120)) problems.push('missing or overlong subject');

  let finalBody = (body ?? '').trim();
  if (!finalBody.includes(OPT_OUT[language])) finalBody = `${finalBody}\n\n${OPT_OUT[language]}`;
  return { ok: problems.length === 0, problems, subject: channel === 'email' ? subject?.trim() : null, body: finalBody };
}

export function createOutreachGenerator({
  ai,
  leads,
  analyses,
  audits,
  campaigns,
  outreach,
  aiMode = 'assist',
  sender = { name: 'Tim NATY', title: null, address: null },
  logger = silentLogger,
}) {
  const aiReady = () => aiMode !== 'off' && Boolean(ai?.isConfigured?.()) && ai.availability?.().available !== false;

  async function writeWithAi({ lead, angle, language, channel, analysis, audit, template }) {
    const observations = [
      ...angle.findings.map((f) => ({ type: 'website_audit', text: findingPhrase(f.id, language) })),
      ...(angle.kind === 'no_website' ? [{ type: 'no_website_found', text: 'No official website was found in OpenStreetMap or web search; it may still exist.' }] : []),
      ...(angle.kind === 'delivery' || angle.kind === 'no_website' ? angle.listings.map((p) => ({ type: 'listing', text: `Listed on ${p}` })) : []),
      ...(angle.kind === 'no_website' ? angle.socials.map((n) => ({ type: 'social_profile', text: `Has a ${n} profile` })) : []),
      ...(angle.kind === 'booking' ? [{ type: 'website', text: 'No online booking or registration was found on the website.' }] : []),
    ];
    const signature = template.body.split('\n\n').find((part) => part.includes('natynext.com')) ?? `${sender.name}\nNATY`;
    const input = {
      language: language === 'id' ? 'Indonesian' : 'English',
      channel,
      business: { name: lead.business_name, city: lead.city, website: angle.domain },
      opportunity: { naty_service: angle.service, description: serviceDescription(angle.service, language) },
      observations,
      sender: { name: sender.name, title: sender.title },
      signature,
      opt_out_sentence: OPT_OUT[language],
      ...(channel === 'email' && sender.address ? { footer_address: sender.address } : {}),
    };
    const response = await withAiRetry(
      () =>
        ai.generateStructured({
          system: SYSTEM_PROMPT,
          prompt: ['Write the message from this data:', toUntrustedJson(input)].join('\n'),
          schema: draftSchema,
          maxOutputTokens: 2048,
          thinkingLevel: 'low',
        }),
      { delaysMs: [] },
    );
    const evidenceText = [
      JSON.stringify(input),
      lead.business_name,
      lead.website_url ?? '',
      ...(analysis.verified_facts ?? []).map((f) => f.fact),
      ...(audit?.findings ?? []).map((f) => `${f.title} ${f.evidence}`),
      '15',
    ].join('\n');
    const allowedHosts = new Set(['natynext.com', angle.domain].filter(Boolean));
    const checked = checkAiDraft(response.data, { allowedText: evidenceText, allowedHosts, channel, language });
    return { ...checked, model: response.model, usage: response.usage };
  }

  async function generate({ leadId, channel: requestedChannel, runId = null }) {
    const lead = await leads.findById(leadId);
    if (!lead) throw AppError.notFound('Lead not found');
    const analysis = await analyses.latestByLead(lead.id);
    if (!analysis) throw new AppError('Analyse this lead before writing outreach', { status: 409, code: 'ANALYSIS_REQUIRED' });
    const audit = await audits.latestByLead(lead.id);
    const angle = selectAngle({ lead, analysis, audit });
    if (!angle) {
      throw new AppError('The analysis has no evidence-backed opportunity to base a message on', { status: 409, code: 'NO_OPPORTUNITY' });
    }

    const channel = requestedChannel ?? (lead.public_email || !lead.public_phone ? 'email' : 'whatsapp');
    const recipient = channel === 'email' ? outreach.normalizeEmail(lead.public_email) : outreach.normalizePhone(lead.public_phone);
    const suppressed = await outreach.findSuppression({ leadId: lead.id, email: lead.public_email, phone: lead.public_phone });
    if (suppressed) throw AppError.conflict('This lead is on the suppression list and must not be contacted', 'LEAD_SUPPRESSED', { reason: suppressed.reason });
    const open = await outreach.findOpenDraft(lead.id, channel);
    if (open) throw AppError.conflict('An open draft already exists for this lead and channel', 'DRAFT_EXISTS', { draft_id: open.id, status: open.status });

    const campaign = lead.campaign_id ? await campaigns.findById(lead.campaign_id) : null;
    const language = campaign?.preferred_language ?? (lead.country_code === 'ID' ? 'id' : 'en');
    const template = buildTemplateMessage({ lead, angle, language, channel, sender });

    let message = { subject: template.subject, body: template.body, model: TEMPLATE_MODEL, usage: null };
    let aiOutcome = { used: false, reason: aiMode === 'off' ? 'ai_mode_off' : 'ai_unavailable' };
    if (aiReady()) {
      try {
        const written = await writeWithAi({ lead, angle, language, channel, analysis, audit, template });
        if (written.ok) {
          message = written;
          aiOutcome = { used: true };
        } else {
          aiOutcome = { used: false, reason: 'failed_checks', problems: written.problems.slice(0, 5) };
        }
      } catch (error) {
        logger.warn('AI outreach writing failed, using the template', { leadId: lead.id, code: error.code });
        aiOutcome = { used: false, reason: 'ai_error', code: error.code ?? 'INTERNAL_ERROR' };
      }
    }

    const draft = await outreach.createDraft({
      lead_id: lead.id,
      campaign_id: lead.campaign_id ?? null,
      agent_run_id: runId,
      channel,
      language,
      recipient,
      subject: message.subject,
      body: message.body,
      original_body: message.body,
      status: 'pending_approval',
      generated_by_model: message.model,
    });

    return {
      draft,
      model: message.model,
      usage: message.usage,
      output: {
        draft_id: draft.id,
        channel,
        language,
        angle: angle.kind,
        naty_service: angle.service,
        evidence_refs: angle.evidence_refs,
        recipient_known: Boolean(recipient),
        ai: aiOutcome,
      },
    };
  }

  return { generate };
}
