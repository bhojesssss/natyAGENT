import { AppError } from '../utils/AppError.js';
import { silentLogger } from '../utils/logger.js';

export function serializeError(error) {
  if (error instanceof AppError) {
    return { code: error.code, message: error.message, ...(error.details ? { details: error.details } : {}) };
  }
  return { code: 'INTERNAL_ERROR', message: 'Unexpected error during the agent run' };
}

// Runs agent work in the background of this process and records the outcome
// in agent_runs. `lockKey` prevents two runs of the same job at once.
// `keepAlive` receives each background promise: on Vercel it is waitUntil,
// which keeps the function running after the response until the work ends.
export function createAgentRunner({ agentRuns, logger = silentLogger, keepAlive }) {
  const inFlight = new Set();
  const locks = new Set();

  async function execute(run, task) {
    const started = Date.now();
    let patch;
    try {
      const result = await task(run);
      patch = {
        status: 'succeeded',
        output: result.output ?? null,
        model: result.model ?? null,
        input_tokens: result.usage?.inputTokens ?? null,
        output_tokens: result.usage?.outputTokens ?? null,
      };
    } catch (error) {
      logger.error('Agent run failed', { runId: run.id, agent: run.agent_name, error });
      patch = { status: 'failed', error: serializeError(error), output: error.partialOutput ?? null };
    }
    patch.finished_at = new Date().toISOString();
    patch.duration_ms = Date.now() - started;
    try {
      await agentRuns.update(run.id, patch);
    } catch (error) {
      logger.error('Could not record the agent run result', { runId: run.id, error });
    }
  }

  async function start({ agentName, campaignId = null, leadId = null, input, lockKey, task }) {
    if (lockKey && locks.has(lockKey)) {
      throw AppError.conflict('A run for this job is already in progress', 'RUN_IN_PROGRESS');
    }
    if (lockKey) locks.add(lockKey);

    let run;
    try {
      run = await agentRuns.create({
        agent_name: agentName,
        campaign_id: campaignId,
        lead_id: leadId,
        status: 'running',
        input,
      });
    } catch (error) {
      if (lockKey) locks.delete(lockKey);
      throw error;
    }

    const promise = execute(run, task).finally(() => {
      inFlight.delete(promise);
      if (lockKey) locks.delete(lockKey);
    });
    inFlight.add(promise);
    keepAlive?.(promise);
    return run;
  }

  return {
    start,
    isLocked: (lockKey) => locks.has(lockKey),
    whenIdle: () => Promise.allSettled([...inFlight]),
  };
}
