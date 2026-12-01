import { AppFrame } from '@/components/client';
import { loadSummary } from '@/lib/api';
import { requireSession } from '@/lib/session';

export default async function AppLayout({ children }) {
  const session = await requireSession();
  const summary = (await loadSummary()).data;
  const counts = summary
    ? {
        qualified: summary.leads.by_status.qualified ?? 0,
        pending: summary.outreach?.drafts_by_status?.pending_approval ?? 0,
        approved: summary.outreach?.drafts_by_status?.approved ?? 0,
        failed: summary.agent_runs_7d.by_status.failed ?? 0,
      }
    : null;
  return (
    <AppFrame user={session.name} counts={counts}>
      {children}
    </AppFrame>
  );
}
