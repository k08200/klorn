export interface PersonEvent {
  at: number;
  address: string;
  kind: string;
  did: string;
}
export interface Person {
  start: "alone" | "ask";
  words: { key: string; may: boolean }[];
  events: PersonEvent[];
}
export interface PersonStore {
  start?: "alone" | "ask";
  accounts?: Record<string, Partial<Person>>;
}
export declare function personOf(
  store: PersonStore | null,
  account: string,
  start?: "alone" | "ask",
): Person;
export declare function decide(x: {
  why: string[];
  person: Person;
  address: string;
  kind: string;
  now: number;
}): { send: boolean; why: string[]; by: "standard" | "person"; because?: string };
