/** The tray's "Model" submenu (pure, so it is testable without Electron): every selectable model from Core's list, the current one checked. */
export interface TrayModelChoice { ref: string; label: string; loaded?: boolean; selectable: boolean }
export interface TrayModelItem { label: string; type: 'radio'; checked: boolean; enabled: boolean; ref: string }

export function trayModelItems(input: { auto: boolean; choices: readonly TrayModelChoice[]; current: string; loading?: string | null }): TrayModelItem[] {
  const items: TrayModelItem[] = [];
  if (input.auto) items.push({ label: 'Auto', type: 'radio', checked: input.current === 'auto', enabled: true, ref: 'auto' });
  for (const c of input.choices) {
    if (!c.selectable) continue;
    const mark = input.loading === c.ref ? ' (loading…)' : c.loaded ? ' (loaded)' : '';
    items.push({ label: `${c.label}${mark}`, type: 'radio', checked: input.current === c.ref, enabled: true, ref: c.ref });
  }
  return items.slice(0, 40);
}
