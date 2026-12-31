import Link from "next/link";
import { LessonCard } from "@/components/history/LessonCard";
import { RefreshOnShow } from "@/components/history/RefreshOnShow";
import { SideNav } from "@/components/nav";
import { listHistory } from "@/lib/history/queries";

export const dynamic = "force-dynamic";

function PageLink({ page, children }: { page: number; children: string }) {
  return (
    <Link href={`/history?page=${page}`} className="inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold hover:bg-surface-2">
      {children}
    </Link>
  );
}

/** Past lessons with their summaries. */
export default async function HistoryPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const { lessons, page, pages } = await listHistory(Number((await searchParams).page ?? 1), new Date());
  return (
    <div className="md:flex">
      <SideNav />
      <RefreshOnShow />
      <main className="mx-auto w-full max-w-3xl p-4 pb-24 md:p-6">
        <h1 className="font-display text-2xl font-bold">History</h1>
        {lessons.length === 0 ? (
          <p className="mt-6 text-muted-foreground">No lessons yet. A lesson appears here after its first answer.</p>
        ) : (
          <ul className="mt-6 flex flex-col gap-4">
            {lessons.map((lesson) => (
              <li key={lesson.id}><LessonCard lesson={lesson} /></li>
            ))}
          </ul>
        )}
        {pages > 1 && (
          <nav aria-label="Pages" className="mt-6 flex items-center justify-center gap-4">
            {page > 1 && <PageLink page={page - 1}>Newer</PageLink>}
            <span className="text-sm tabular-nums text-muted-foreground">{`Page ${page} of ${pages}`}</span>
            {page < pages && <PageLink page={page + 1}>Older</PageLink>}
          </nav>
        )}
      </main>
    </div>
  );
}
