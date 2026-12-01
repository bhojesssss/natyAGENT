const startedAt = Date.now();

export function createHealthController({ config, services, version }) {
  return {
    liveness(_req, res) {
      res.json({
        status: 'ok',
        service: 'naty-acquisition-backend',
        version,
        environment: config.env,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      });
    },

    async integrations(_req, res) {
      const notConfigured = { configured: false, ok: false };
      const [supabase, ai, tavily, geoapify, smtp] = await Promise.all([
        services.supabase.healthCheck(),
        services.ai.healthCheck(),
        services.tavily ? services.tavily.healthCheck() : notConfigured,
        services.places ? services.places.healthCheck() : notConfigured,
        services.mailer ? services.mailer.healthCheck() : notConfigured,
      ]);
      const providers = {
        geoapify,
        tavily,
        smtp,
        pageSpeed: { configured: Boolean(config.pageSpeed.apiKey), checked: false },
      };
      // Discovery providers are optional until the Lead Finder depends on them,
      // but a configured provider that fails degrades the status. SMTP only
      // counts once automatic sending is turned on.
      const smtpOk = !smtp.configured || !smtp.enabled || smtp.ok;
      const ok = supabase.ok && ai.ok && (!tavily.configured || tavily.ok) && (!geoapify.configured || geoapify.ok) && smtpOk;
      res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', supabase, ai, providers });
    },
  };
}
