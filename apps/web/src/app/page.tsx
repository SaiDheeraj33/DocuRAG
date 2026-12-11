import { ArrowRight, BadgeCheck, FileStack, Lock, SearchX, Table2, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { Logo } from '@/components/ui';

const FEATURES = [
  {
    icon: BadgeCheck,
    title: 'Every answer shows its source',
    body: 'Each claim carries the exact words it came from. Our code checks every quote against your document before you see it, and one click opens the page.',
  },
  {
    icon: SearchX,
    title: 'It says “not found” instead of guessing',
    body: 'If your documents do not contain the answer, you are told so and shown the closest passages. A wrong answer is worse than no answer.',
  },
  {
    icon: Lock,
    title: 'Private to you',
    body: 'The database itself blocks one account from reading another. Files are encrypted before they are stored, and nothing is used to train AI models.',
  },
  {
    icon: FileStack,
    title: 'Always the latest version',
    body: 'Upload a newer version and answers switch to it in one step. The old version is purged, so it can never answer again.',
  },
  {
    icon: Table2,
    title: 'Reads long PDFs and tables',
    body: 'Tables are rebuilt from the document’s own text and never cut through a row, so the numbers you get are the numbers on the page.',
  },
  {
    icon: Trash2,
    title: 'Delete means delete',
    body: 'Removing a document removes the file, everything extracted from it, and any past answers that quoted it.',
  },
];

const STEPS = [
  {
    n: '1',
    title: 'Upload',
    body: 'PDF, Word, text or Markdown. Each file gets an overview so you know what is in it.',
  },
  {
    n: '2',
    title: 'Ask',
    body: 'Plain questions, across one document or all of them. Follow-ups work.',
  },
  {
    n: '3',
    title: 'Check',
    body: 'Click any citation to see the quoted passage highlighted on the original page.',
  },
];

export default function Landing() {
  return (
    <div className="bg-surface">
      <header className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5">
        <Logo className="text-[17px]" />
        <nav className="flex items-center gap-1" aria-label="Account">
          <Link
            href="/sign-in"
            className="rounded-lg px-3 py-2 text-sm font-medium text-muted-fg transition-colors hover:bg-muted hover:text-fg"
          >
            Sign in
          </Link>
          <Link
            href="/sign-up"
            className="rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-on-primary transition-colors hover:bg-primary-hover"
          >
            Get started
          </Link>
        </nav>
      </header>

      <main>
        <section className="mx-auto grid max-w-6xl items-center gap-12 px-5 pb-20 pt-14 lg:grid-cols-[1.05fr_1fr] lg:pt-24">
          <div>
            <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-line bg-bg px-3 py-1 text-[13px] text-muted-fg">
              <BadgeCheck className="size-3.5 text-ok" aria-hidden /> Answers you can verify
            </p>
            <h1 className="text-balance text-4xl font-semibold leading-[1.1] tracking-tight sm:text-5xl">
              Ask your documents. Get answers you can check.
            </h1>
            <p className="mt-5 max-w-xl text-pretty text-lg text-muted-fg">
              Upload contracts, policies, manuals and reports. DocuRAG answers only from what they
              say, quotes the exact passage, and tells you when the answer is not there.
            </p>
            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                href="/sign-up"
                className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-5 text-[15px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
              >
                Create a free account <ArrowRight className="size-4" aria-hidden />
              </Link>
              <Link
                href="/sign-in"
                className="inline-flex h-11 items-center rounded-lg border border-line-strong px-5 text-[15px] font-medium transition-colors hover:bg-muted"
              >
                I have an account
              </Link>
            </div>
          </div>

          {/* A static picture of the product, built from the same parts as the real thing. */}
          <div aria-hidden className="rounded-2xl border border-line bg-bg p-4 shadow-card sm:p-5">
            <div className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-md bg-muted px-4 py-2.5 text-sm">
              How much notice do we need to give to end the contract?
            </div>
            <div className="mt-4 text-sm leading-relaxed">
              Either party can end the agreement with 30 days’ written notice
              <span className="mx-1 inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-ok-line bg-ok-soft px-1 align-[1px] text-[11px] font-semibold text-ok">
                1
              </span>
              . If fees are overdue by more than 14 days, the supplier may end it immediately
              <span className="mx-1 inline-flex h-5 min-w-5 items-center justify-center rounded-md border border-ok-line bg-ok-soft px-1 align-[1px] text-[11px] font-semibold text-ok">
                2
              </span>
              .
            </div>
            <div className="mt-4 rounded-xl border border-line bg-surface p-3.5">
              <div className="flex items-center justify-between text-[12px] text-muted-fg">
                <span className="font-medium text-fg">Services Agreement · page 7</span>
                <span className="inline-flex items-center gap-1 text-ok">
                  <BadgeCheck className="size-3.5" /> Quote verified
                </span>
              </div>
              <p className="mt-2 text-[13px] leading-relaxed text-muted-fg">
                12.1{' '}
                <mark>
                  Either party may terminate this Agreement by giving thirty (30) days’ written
                  notice
                </mark>{' '}
                to the other party.
              </p>
            </div>
          </div>
        </section>

        <section className="border-y border-line bg-bg" aria-labelledby="features">
          <div className="mx-auto max-w-6xl px-5 py-16">
            <h2 id="features" className="text-2xl font-semibold tracking-tight">
              Built for decisions, not demos
            </h2>
            <p className="mt-2 max-w-2xl text-muted-fg">
              People act on these answers. So the product is designed around being checkable,
              private and current.
            </p>
            <ul className="mt-10 grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map(({ icon: Icon, title, body }) => (
                <li key={title}>
                  <span className="inline-flex size-9 items-center justify-center rounded-lg bg-primary-soft text-primary">
                    <Icon className="size-[18px]" aria-hidden />
                  </span>
                  <h3 className="mt-3 font-semibold">{title}</h3>
                  <p className="mt-1.5 text-sm text-muted-fg">{body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section className="mx-auto max-w-6xl px-5 py-16" aria-labelledby="how">
          <h2 id="how" className="text-2xl font-semibold tracking-tight">
            How it works
          </h2>
          <ol className="mt-8 grid gap-6 sm:grid-cols-3">
            {STEPS.map((s) => (
              <li key={s.n} className="rounded-xl border border-line p-5">
                <span className="text-sm font-semibold text-primary">Step {s.n}</span>
                <h3 className="mt-1 font-semibold">{s.title}</h3>
                <p className="mt-1.5 text-sm text-muted-fg">{s.body}</p>
              </li>
            ))}
          </ol>
          <div className="mt-12 flex flex-col items-start justify-between gap-4 rounded-2xl bg-primary-soft p-7 sm:flex-row sm:items-center">
            <div>
              <h2 className="text-lg font-semibold">Try it with your own documents</h2>
              <p className="mt-1 text-sm text-muted-fg">
                Free to use. No card. Delete everything whenever you like.
              </p>
            </div>
            <Link
              href="/sign-up"
              className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-5 text-[15px] font-medium text-on-primary transition-colors hover:bg-primary-hover"
            >
              Get started <ArrowRight className="size-4" aria-hidden />
            </Link>
          </div>
        </section>
      </main>

      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-5 py-6 text-[13px] text-muted-fg sm:flex-row sm:items-center sm:justify-between">
          <Logo className="text-sm" />
          <p>
            Your documents are processed only to answer your questions. They are never used to train
            AI models.
          </p>
        </div>
      </footer>
    </div>
  );
}
