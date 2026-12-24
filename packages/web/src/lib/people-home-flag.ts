/**
 * The PEOPLE_HOME switch on its own, so the screens everyone loads can ask it
 * without loading the People home (lib/people-home.ts, components/people-home/).
 */

import { type ShellV3User, shellV3On } from "./shell-v3";

export interface PeopleHomeUser extends ShellV3User {
  peopleHome?: boolean;
}

/** On only when the server says so on top of SHELL_V3; anything else is off. */
export function peopleHomeOn(user: PeopleHomeUser | null | undefined): boolean {
  return user?.peopleHome === true && shellV3On(user);
}
