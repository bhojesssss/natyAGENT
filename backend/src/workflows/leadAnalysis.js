import { AppError } from '../utils/AppError.js';
import { silentLogger } from '../utils/logger.js';
import { normalizeDomain } from '../utils/normalize.js';
import { serializeError } from './agentRunner.js';

// Ordered pipeline for one lead. Each step is recorded as its own agent run
// (linked to the pipeline run) so the activity log shows every agent.
export const ANALYSIS_STEPS = {
  website_analysis: { agentName: 'website_analyzer', required: false },
  business_research: { agentName: 'business_researcher', required: true },
  lead_scoring: { agentName: 'lead_scoring', required: true },
};
export const ANALYSIS_STEP_IDS = Object.keys(ANALYSIS_STEPS);
export const AI_MODES = ['off', 'assist', 'full'];

// How research and scoring use the AI (AI_MODE):
//   off    - rules only;
//   assist - rules for every lead, then an AI pass when the rule score reaches
//            assistMinScore and the AI is available (failures keep the rule result);
//   full   - AI first, falling back to rules for the rest of the pipeline as
//            soon as an AI step fails or the AI is unavailable.
export function createLeadAnalysisWorkflow({ agents, repositories, ai = null, aiMode = 'full', assistMinScore = 50, logger = silentLogger }) {
  const { agentRuns, leads } = repositories;

  const executors = {
    website_analysis: ({ lead, runId }) => agents.websiteAnalyzer.analyze({ lead, runId }),
    business_research: ({ lead, runId, mode, search, retryDelaysMs }) =>
      agents.businessResearcher.research({ lead, runId, mode, search, ...(retryDelaysMs ? { retryDelaysMs } : {}) }),
    lead_scoring: ({ lead, runId, mode, retryDelaysMs }) => agents.leadScorer.score({ lead, runId, mode, ...(retryDelaysMs ? { retryDelaysMs } : {}) }),
  };
  // The assist pass is optional: one attempt through the model chain, no
  // waiting and retrying while the rule result is already saved.
  const ASSIST_RETRY_DELAYS_MS = [];

  const aiReady = () => Boolean(ai?.isConfigured?.()) && ai.availability?.().available !== false;

  async function runStep(step, { lead, parentRun, reason, mode, search, retryDelaysMs }) {
    const { agentName } = ANALYSIS_STEPS[step];
    const stepRun = await agentRuns.create({
      agent_name: agentName,
      campaign_id: lead.campaign_id ?? null,
      lead_id: lead.id,
      status: 'running',
      input: { parent_run_id: parentRun.id, step, ...(mode ? { mode } : {}), ...(reason ? { reason } : {}) },
    });
    const started = Date.now();
    const finish = (patch) =>
      agentRuns
        .update(stepRun.id, { ...patch, finished_at: new Date().toISOString(), duration_ms: Date.now() - started })
        .catch((error) => logger.error('Could not record step result', { runId: stepRun.id, error }));

    try {
      const result = await executors[step]({ lead, runId: stepRun.id, mode, search, retryDelaysMs });
      await finish({
        status: 'succeeded',
        output: result.output ?? null,
        model: result.model ?? null,
        input_tokens: result.usage?.inputTokens ?? null,
        output_tokens: result.usage?.outputTokens ?? null,
      });
      return { step, mode, agent: agentName, run_id: stepRun.id, status: 'succeeded', result };
    } catch (error) {
      logger.error('Lead analysis step failed', { step, mode, leadId: lead.id, error });
      await finish({ status: 'failed', error: serializeError(error) });
      return { step, mode, agent: agentName, run_id: stepRun.id, status: 'failed', error };
    }
  }

  // A website found by research is stored on the lead (when it has none and
  // no other lead owns that domain) so it can be audited before scoring.
  async function adoptDiscoveredWebsite(lead, analysis) {
    const url = analysis?.digital_presence?.website_url;
    if (lead.website_url || !url) return null;
    const domain = normalizeDomain(url);
    const owners = (await leads.findByWebsiteDomain(domain)).filter((row) => row.id !== lead.id);
    if (owners.length) {
      return { url, applied: false, reason: 'domain_used_by_other_lead', other_lead_ids: owners.map((row) => row.id) };
    }
    const updated = await leads.setWebsiteIfMissing(lead.id, { website_url: url, website_domain: domain });
    return updated ? { url, applied: true, lead: updated } : { url, applied: false, reason: 'website_already_set' };
  }

  async function run({ lead: initialLead, parentRun, steps }) {
    let lead = initialLead;
    const researching = steps.includes('business_research');
    if (researching) await leads.updateStatus(lead.id, 'researching', { from: ['new'] });

    const summary = [];
    const usage = { inputTokens: 0, outputTokens: 0 };
    const models = new Set();
    let researchDone = false;
    let websiteDiscovery = null;
    let search = null;
    let lastScore = null;
    let aiFailed = null;
    let aiAssist = null;

    const record = (outcome) => {
      summary.push({
        step: outcome.step,
        ...(outcome.mode ? { mode: outcome.mode } : {}),
        agent: outcome.agent,
        run_id: outcome.run_id,
        status: outcome.status,
        ...(outcome.status === 'succeeded' ? { output: outcome.result.output } : { error: serializeError(outcome.error) }),
      });
      if (outcome.result?.model) models.add(outcome.result.model);
      usage.inputTokens += outcome.result?.usage?.inputTokens ?? 0;
      usage.outputTokens += outcome.result?.usage?.outputTokens ?? 0;
    };

    const fail = async (outcome) => {
      if (researching) {
        await leads.updateStatus(lead.id, researchDone ? 'analyzed' : 'new', { from: ['researching'] });
      }
      const failure = new AppError(`Lead analysis failed at step "${outcome.step}"`, {
        status: 502,
        code: 'ANALYSIS_FAILED',
        details: { step: outcome.step, cause: serializeError(outcome.error) },
      });
      failure.partialOutput = { steps: summary, website_discovery: websiteDiscovery, ai_mode: aiMode };
      throw failure;
    };

    const afterStep = async (step, outcome) => {
      if (step === 'business_research') {
        researchDone = true;
        search = outcome.result.search ?? search;
        const discovery = await adoptDiscoveredWebsite(lead, outcome.result.analysis);
        if (discovery) websiteDiscovery = discovery;
        if (discovery?.applied) {
          lead = { ...lead, ...discovery.lead, sources: lead.sources };
          record(await runStep('website_analysis', { lead, parentRun, reason: 'website_found_by_research' }));
          // Rules research is cheap: redo it so it covers the new audit.
          if (outcome.mode === 'rules') {
            const redo = await runStep('business_research', { lead, parentRun, mode: 'rules', search, reason: 'website_found_by_research' });
            record(redo);
          }
        }
      }
      if (step === 'lead_scoring') lastScore = outcome.result.output?.total_score ?? lastScore;
    };

    // Runs one research or scoring step: with the AI when the mode allows it,
    // otherwise (or after an AI failure) with rules.
    async function runJudgedStep(step) {
      if (aiMode === 'full' && !aiFailed && aiReady()) {
        const outcome = await runStep(step, { lead, parentRun, mode: 'ai', search });
        record(outcome);
        if (outcome.status === 'succeeded') return outcome;
        aiFailed = { step, code: outcome.error?.code ?? 'INTERNAL_ERROR' };
      }
      const reason = aiMode === 'full' ? 'ai_unavailable' : undefined;
      const outcome = await runStep(step, { lead, parentRun, mode: 'rules', search, reason });
      record(outcome);
      return outcome;
    }

    for (const step of steps) {
      if (step === 'website_analysis') {
        record(await runStep(step, { lead, parentRun }));
        continue;
      }
      const outcome = await runJudgedStep(step);
      if (outcome.status === 'failed') await fail(outcome);
      await afterStep(step, outcome);
    }

    // assist: a second, AI-judged pass for leads the rules rate as promising.
    const fullPipeline = steps.includes('business_research') && steps.includes('lead_scoring');
    if (aiMode === 'assist' && fullPipeline && lastScore !== null) {
      if (lastScore < assistMinScore) {
        aiAssist = { status: 'skipped', reason: 'below_threshold', rule_score: lastScore, threshold: assistMinScore };
      } else if (!aiReady()) {
        aiAssist = { status: 'skipped', reason: 'ai_unavailable', rule_score: lastScore, threshold: assistMinScore };
      } else {
        const ruleScore = lastScore;
        const research = await runStep('business_research', { lead, parentRun, mode: 'ai', search, reason: 'ai_assist', retryDelaysMs: ASSIST_RETRY_DELAYS_MS });
        record(research);
        if (research.status === 'failed') {
          aiAssist = { status: 'failed', step: 'business_research', code: research.error?.code ?? 'INTERNAL_ERROR', rule_score: ruleScore };
        } else {
          await afterStep('business_research', research);
          const scoring = await runStep('lead_scoring', { lead, parentRun, mode: 'ai', reason: 'ai_assist', retryDelaysMs: ASSIST_RETRY_DELAYS_MS });
          record(scoring);
          if (scoring.status === 'succeeded') {
            await afterStep('lead_scoring', scoring);
            aiAssist = { status: 'succeeded', rule_score: ruleScore, ai_score: lastScore };
          } else {
            // Keep score and analysis consistent: score the AI research by rules.
            const fallback = await runStep('lead_scoring', { lead, parentRun, mode: 'rules', reason: 'ai_unavailable' });
            record(fallback);
            if (fallback.status === 'succeeded') await afterStep('lead_scoring', fallback);
            aiAssist = { status: 'failed', step: 'lead_scoring', code: scoring.error?.code ?? 'INTERNAL_ERROR', rule_score: ruleScore };
          }
        }
      }
    }

    if (researching) await leads.updateStatus(lead.id, 'analyzed', { from: ['new', 'researching'] });
    const { lead: _omit, ...discovery } = websiteDiscovery ?? {};
    return {
      output: {
        steps: summary,
        website_discovery: websiteDiscovery ? discovery : null,
        ai_mode: aiMode,
        ...(aiFailed ? { ai_fallback: aiFailed } : {}),
        ...(aiAssist ? { ai_assist: aiAssist } : {}),
      },
      model: [...models].join(',') || null,
      usage,
    };
  }

  return { run };
}
