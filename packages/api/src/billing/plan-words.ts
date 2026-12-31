/** "Klorn Pro" in a finished sentence, for the plan that was bought. */
export function forPlan(sentence: string, plan: string): string {
  return plan === "MAX" ? sentence.replace(/\bPro\b/g, "Max") : sentence;
}
