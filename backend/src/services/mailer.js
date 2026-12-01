import nodemailer from 'nodemailer';

// Errors after which the message certainly did not leave: the server refused
// it with a reply code, or the session never got far enough to send data.
const NOT_SENT_CODES = new Set(['EAUTH', 'ENOAUTH', 'EOAUTH2', 'EDNS', 'ETLS', 'EREQUIRETLS', 'ECONFIG', 'EENVELOPE', 'EPROXY', 'EMAXRECIPIENTS']);
const NOT_SENT_SYSTEM_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE']);
const NOT_SENT_TIMEOUTS = new Set(['CONNECT_TIMEOUT', 'GREETING_TIMEOUT', 'UPGRADE_TIMEOUT']);

// `delivered` is "no" when the message certainly was not sent and "unknown"
// when the connection dropped mid-session: the server may have accepted it,
// so a retry could send it twice.
export function classifySendError(error) {
  const definite =
    Number.isInteger(error?.responseCode) ||
    NOT_SENT_CODES.has(error?.code) ||
    NOT_SENT_SYSTEM_CODES.has(error?.originalCode) ||
    NOT_SENT_SYSTEM_CODES.has(error?.code) ||
    NOT_SENT_TIMEOUTS.has(error?.timeoutType);
  return {
    delivered: definite ? 'no' : 'unknown',
    code: typeof error?.code === 'string' ? error.code : 'SMTP_ERROR',
    smtp_code: Number.isInteger(error?.responseCode) ? error.responseCode : null,
    permanent: error?.permanent === true,
    command: typeof error?.command === 'string' ? error.command : null,
    message: String(error?.message ?? 'Unknown e-mail error').replace(/\s+/g, ' ').slice(0, 300),
  };
}

// A mail catcher on this machine (Mailpit, MailHog) usually has no TLS.
const isLocalHost = (host) => ['localhost', '127.0.0.1', '::1'].includes(String(host ?? '').toLowerCase());

export function createMailer(config, { logger, transport } = {}) {
  const { sending, sender } = config.outreach;
  const smtp = config.smtp;
  const configured = Boolean(sending.fromEmail && (transport || smtp.host));
  let transporter = transport ?? null;

  function getTransport() {
    transporter ??= nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      requireTLS: !smtp.secure && !isLocalHost(smtp.host),
      auth: smtp.user ? { user: smtp.user, pass: smtp.password ?? '' } : undefined,
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    return transporter;
  }

  // Plain text only: no tracking pixels, links rewritten or attachments.
  // List-Unsubscribe lets mail clients offer an opt-out that reaches a person.
  function buildMessage({ to, subject, text }) {
    const replyAddress = sending.replyTo ?? sending.fromEmail;
    return {
      from: { name: sender.name, address: sending.fromEmail },
      to,
      subject,
      text,
      ...(sending.replyTo ? { replyTo: sending.replyTo } : {}),
      headers: { 'List-Unsubscribe': `<mailto:${replyAddress}?subject=STOP>` },
      disableFileAccess: true,
      disableUrlAccess: true,
    };
  }

  return {
    isConfigured: () => configured,

    status() {
      const warnings = [];
      if (!sender.address) warnings.push('company_address_missing');
      if (/^tim naty$/i.test(sender.name.trim())) warnings.push('generic_sender_name');
      return {
        enabled: sending.enabled,
        configured,
        from: sending.fromEmail,
        reply_to: sending.replyTo,
        sender_name: sender.name,
        daily_limit: sending.dailyLimit,
        min_days_between_messages: sending.minDaysBetweenMessages,
        warnings,
      };
    },

    buildMessage,

    async send({ to, subject, text }) {
      const info = await getTransport().sendMail(buildMessage({ to, subject, text }));
      logger?.info?.('Outreach e-mail accepted by the SMTP server', { messageId: info.messageId });
      return {
        messageId: info.messageId ?? null,
        accepted: (info.accepted ?? []).map(String),
        rejected: (info.rejected ?? []).map(String),
        response: typeof info.response === 'string' ? info.response.slice(0, 200) : null,
      };
    },

    // Connects and authenticates without sending anything.
    async healthCheck() {
      if (!configured) return { configured: false, ok: false, enabled: sending.enabled };
      try {
        await getTransport().verify();
        return { configured: true, ok: true, enabled: sending.enabled };
      } catch (error) {
        const failure = classifySendError(error);
        return { configured: true, ok: false, enabled: sending.enabled, error: { code: failure.code, message: failure.message } };
      }
    },
  };
}
