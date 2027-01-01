/** The checklist's page. */
export const CHECKLIST_PATH = "/today/checklist";

/** The page with one item opened: where its notification leads. */
export function itemPath(id: string): string {
  return `${CHECKLIST_PATH}?item=${encodeURIComponent(id)}`;
}
