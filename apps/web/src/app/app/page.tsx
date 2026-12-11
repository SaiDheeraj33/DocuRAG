import type { Metadata } from 'next';
import { Suspense } from 'react';
import { Workspace } from '@/components/Workspace';

export const metadata: Metadata = { title: 'Workspace' };

export default function AppPage() {
  return (
    <Suspense>
      <Workspace />
    </Suspense>
  );
}
