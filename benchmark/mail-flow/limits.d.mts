/** Reasons why no free time is offered; [] when `plan.slots` holds two or three that suit both sides. */
export declare function keepLimits(
  plan: Record<string, unknown>,
  reading: Record<string, unknown> | null,
  x: { calendar?: unknown; owner?: string; mail: { from: string; body: string }; mails?: unknown[] },
): string[];
