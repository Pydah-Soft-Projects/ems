'use client';

import { useParams, useRouter } from 'next/navigation';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/Button';
import { PermissionGate } from '@/components/auth/PermissionGate';
import { AccessDenied } from '@/components/auth/AccessDenied';
import { getStoredUser } from '@/lib/auth';
import { InternalExamForm } from '@/components/internal-exams/InternalExamForm';

export default function EditInternalExamPage() {
  const params = useParams<{ examId: string }>();
  const examId = Number(params.examId);
  const router = useRouter();
  const user = getStoredUser();

  return (
    <PermissionGate
      user={user}
      privilege="internal_exams:write"
      fallback={
        <AccessDenied description="You need Create internal examinations privilege to edit notifications." />
      }
    >
      <div className="space-y-6">
        <PageHeader
          title="Edit internal examination"
          description="Scope → mapped subjects → dates → review."
          action={
            <Button
              variant="secondary"
              onClick={() => router.push('/dashboard/internal-exams')}
            >
              Back to list
            </Button>
          }
        />
        <InternalExamForm
          examId={examId}
          onSuccess={() => router.push('/dashboard/internal-exams')}
          onCancel={() => router.push('/dashboard/internal-exams')}
        />
      </div>
    </PermissionGate>
  );
}
