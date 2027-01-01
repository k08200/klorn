/**
 * The one place where the Free plan's weekly taste applies to the checklist: the
 * promises Klorn read in mail by itself. The list, its reminders and what a person
 * adds are for everybody and never pass through here.
 *
 * No limit yet: the branch that builds the weekly taste fills this in.
 */
export async function withinWeeklyTaste<T>(_userId: string, read: readonly T[]): Promise<T[]> {
  return [...read];
}
