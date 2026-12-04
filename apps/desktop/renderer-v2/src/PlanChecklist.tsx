import type { PlanStep } from './runModel';

/** Harness slice (Build 257): the assistant's step list for the running request, ticked off live. */
export function PlanChecklist({ plan }: { plan: PlanStep[] | undefined }) {
  if (!plan?.length) return null;
  const done = plan.filter((p) => p.status === 'completed').length;
  return (
    <ol className="plan-checklist" aria-label={`Plan: ${done} of ${plan.length} steps done`} style={{ listStyle: 'none', margin: '8px 0 0', padding: 0, display: 'grid', gap: 4, fontSize: 14 }}>
      {plan.map((p, i) => (
        <li key={`${i}-${p.content}`} aria-current={p.status === 'in_progress' ? 'step' : undefined}
          aria-label={`${p.content} (${p.status === 'completed' ? 'done' : p.status === 'in_progress' ? 'in progress' : 'not started'})`}
          style={{ display: 'flex', gap: 8, alignItems: 'baseline', color: p.status === 'pending' ? 'var(--muted)' : undefined, fontWeight: p.status === 'in_progress' ? 500 : undefined }}>
          <span aria-hidden="true" style={{ width: 16, flex: 'none', textAlign: 'center', color: p.status === 'completed' ? 'var(--ok, #2e7d32)' : undefined }}>
            {p.status === 'completed' ? '✓' : p.status === 'in_progress' ? '›' : '○'}
          </span>
          <span style={{ textDecoration: p.status === 'completed' ? 'line-through' : undefined, textDecorationColor: 'var(--muted)' }}>{p.content}</span>        </li>
      ))}
    </ol>
  );
}
