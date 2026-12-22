/** Page heading of one settings section — the route's single `h1`. */
export function SectionHeader({ title }: { title: string }) {
  return (
    <header className="mb-6">
      <h1 className="text-role-page text-ink [word-break:keep-all]">{title}</h1>
    </header>
  );
}
