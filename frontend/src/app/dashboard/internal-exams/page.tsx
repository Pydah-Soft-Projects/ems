/* eslint-disable react-hooks/set-state-in-effect */

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useToast } from '@/components/ui/Toast';
import { api, ApiError } from '@/lib/api';
import { getStoredUser } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { Regulation } from '@/types/regulation';
import { Exam, ExamStatus } from '@/types/exam';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { LoadingBlock } from '@/components/ui/Spinner';
import { ConfirmDialog, Dialog } from '@/components/ui/Dialog';
import { TextareaField } from '@/components/ui/Field';
import { Badge } from '@/components/ui/Badge';
import { StatusFilter } from '@/components/ui/SoftSearch';
import { Pagination } from '@/components/ui/Pagination';
import { downloadTimetableNotificationPdf } from '@/lib/printExamNotificationPdf';

interface ScopeDisplayRow {
  college?: string | null;
  course: string;
  branch: string;
  section?: string | null;
  batch: string;
  yearOfStudy: number;
  semester: number;
}

interface GroupedScopeDisplay {
  college?: string | null;
  course: string;
  batch: string;
  yearOfStudy: number;
  semester: number;
  branches: string[];
}

type ExamStatusFilter = 'all' | ExamStatus;

const statusTabs: { id: ExamStatusFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'draft', label: 'Draft' },
  { id: 'pending_approval', label: 'Pending approval' },
  { id: 'approved', label: 'Approved' },
  { id: 'published', label: 'Published' },
  { id: 'rejected', label: 'Rejected' },
];

function groupScopeDisplayRows(rows: ScopeDisplayRow[]): GroupedScopeDisplay[] {
  const grouped = new Map<string, GroupedScopeDisplay>();
  for (const row of rows) {
    const common = {
      college: row.college,
      course: row.course,
      batch: row.batch,
      yearOfStudy: row.yearOfStudy,
      semester: row.semester,
    };
    const key = JSON.stringify(common);
    const branch = row.section
      ? `${row.branch} (${row.section})`
      : row.branch;
    const group = grouped.get(key);
    if (group) {
      if (!group.branches.includes(branch)) group.branches.push(branch);
    } else {
      grouped.set(key, { ...common, branches: [branch] });
    }
  }
  return [...grouped.values()];
}

function fmtDate(value: string | null | undefined) {
  if (!value) return '—';
  try {
    const match = String(value).trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      const [, y, m, d] = match;
      const dt = new Date(Number(y), Number(m) - 1, Number(d), 12, 0, 0);
      return dt.toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
    }
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    return d.toLocaleDateString('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    });
  } catch {
    return String(value);
  }
}

export default function InternalExamsPage() {
  const router = useRouter();
  const toast = useToast();
  const user = getStoredUser();
  const canRead = can(user, ['internal_exams:read', 'internal_exams:write']);
  const canWrite = can(user, 'internal_exams:write');
  const canSubmit = can(user, 'exams:submit');
  const canApprove = can(user, 'exams:approve');
  const canPublish = can(user, 'exams:publish');

  const [regulations, setRegulations] = useState<Regulation[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [statusFilter, setStatusFilter] = useState<ExamStatusFilter>('all');
  const [listCollege, setListCollege] = useState('all');
  const [listCourse, setListCourse] = useState('all');
  const [listBranch, setListBranch] = useState('all');
  const [listYear, setListYear] = useState('all');
  const [listSemester, setListSemester] = useState('all');
  const [savingAction, setSavingAction] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectExam, setRejectExam] = useState<Exam | null>(null);
  const [rejectRemarks, setRejectRemarks] = useState('');
  const [viewExam, setViewExam] = useState<Exam | null>(null);
  const [publishExam, setPublishExam] = useState<Exam | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [regulationList, examList] = await Promise.all([
        api.getInternalExamRegulations(),
        api.getInternalExams(),
      ]);
      setRegulations(regulationList.filter((regulation) => regulation.status === 'active'));
      setExams(examList);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to load internal examination notifications.',
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (canRead) void load();
  }, [canRead, load]);

  const listScopeRows = useMemo(
    () =>
      exams.flatMap((exam) =>
        exam.scopes?.length
          ? exam.scopes
          : [
              {
                college: exam.college,
                course: exam.course,
                branch: exam.branch,
                batch: exam.batch,
                yearOfStudy: exam.yearOfStudy,
                semester: exam.semester,
                section: null,
              },
            ],
      ),
    [exams],
  );

  const listColleges = useMemo(
    () => {
      let list = [...new Set(listScopeRows.map((scope) => scope.college).filter((value): value is string => !!value))]
        .sort((a, b) => a.localeCompare(b));
      if (!user?.isSuperAdmin && Array.isArray(user?.collegeNames) && user.collegeNames.length > 0) {
        const allowed = new Set(user.collegeNames);
        list = list.filter((c) => allowed.has(c));
      }
      return list;
    },
    [listScopeRows, user],
  );

  const listCourses = useMemo(
    () => {
      let list = [...new Set(
        listScopeRows
          .filter((scope) => listCollege === 'all' || scope.college === listCollege)
          .map((scope) => scope.course),
      )].sort((a, b) => a.localeCompare(b));
      if (!user?.isSuperAdmin && Array.isArray(user?.courseNames) && user.courseNames.length > 0) {
        const allowed = new Set(user.courseNames);
        list = list.filter((c) => allowed.has(c));
      }
      return list;
    },
    [listCollege, listScopeRows, user],
  );

  const listBranches = useMemo(
    () => {
      let list = [...new Set(
        listScopeRows
          .filter(
            (scope) =>
              (listCollege === 'all' || scope.college === listCollege) &&
              (listCourse === 'all' || scope.course === listCourse),
          )
          .map((scope) => scope.branch),
      )].sort((a, b) => a.localeCompare(b));
      if (!user?.isSuperAdmin && Array.isArray(user?.branchNames) && user.branchNames.length > 0) {
        const allowed = new Set(user.branchNames);
        list = list.filter((b) => allowed.has(b));
      }
      return list;
    },
    [listCollege, listCourse, listScopeRows, user],
  );

  useEffect(() => {
    if (!user?.isSuperAdmin && user?.collegeNames && user.collegeNames.length === 1) {
      setListCollege(user.collegeNames[0]);
    } else if (listColleges.length === 1 && listCollege === 'all') {
      setListCollege(listColleges[0]);
    }
  }, [user, listColleges, listCollege]);

  useEffect(() => {
    if (!user?.isSuperAdmin && user?.courseNames && user.courseNames.length === 1) {
      setListCourse(user.courseNames[0]);
    } else if (listCourses.length === 1 && listCourse === 'all') {
      setListCourse(listCourses[0]);
    }
  }, [user, listCourses, listCourse]);

  useEffect(() => {
    if (!user?.isSuperAdmin && user?.branchNames && user.branchNames.length === 1) {
      setListBranch(user.branchNames[0]);
    } else if (listBranches.length === 1 && listBranch === 'all') {
      setListBranch(listBranches[0]);
    }
  }, [user, listBranches, listBranch]);

  const listYears = useMemo(
    () =>
      [...new Set(
        listScopeRows
          .filter(
            (scope) =>
              (listCollege === 'all' || scope.college === listCollege) &&
              (listCourse === 'all' || scope.course === listCourse) &&
              (listBranch === 'all' || scope.branch === listBranch),
          )
          .map((scope) => scope.yearOfStudy),
      )].sort((a, b) => a - b),
    [listBranch, listCollege, listCourse, listScopeRows],
  );

  const listSemesters = useMemo(
    () =>
      [...new Set(
        listScopeRows
          .filter(
            (scope) =>
              (listCollege === 'all' || scope.college === listCollege) &&
              (listCourse === 'all' || scope.course === listCourse) &&
              (listBranch === 'all' || scope.branch === listBranch) &&
              (listYear === 'all' || String(scope.yearOfStudy) === listYear),
          )
          .map((scope) => scope.semester),
      )].sort((a, b) => a - b),
    [listBranch, listCollege, listCourse, listScopeRows, listYear],
  );

  const filteredExams = useMemo(
    () =>
      exams.filter((exam) => {
        if (statusFilter !== 'all' && exam.status !== statusFilter) return false;
        const savedScopes = exam.scopes ?? [];
        const scopesForExam =
          savedScopes.length > 0
            ? savedScopes
            : [
                {
                  college: exam.college,
                  course: exam.course,
                  branch: exam.branch,
                  yearOfStudy: exam.yearOfStudy,
                  semester: exam.semester,
                  section: null,
                },
              ];
        return scopesForExam.some(
          (scope) =>
            (listCollege === 'all' || scope.college === listCollege) &&
            (listCourse === 'all' || scope.course === listCourse) &&
            (listBranch === 'all' || scope.branch === listBranch) &&
            (listYear === 'all' || String(scope.yearOfStudy) === listYear) &&
            (listSemester === 'all' || String(scope.semester) === listSemester),
        );
      }),
    [exams, listBranch, listCollege, listCourse, listSemester, listYear, statusFilter],
  );

  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  useEffect(() => {
    setCurrentPage(1);
  }, [listCollege, listCourse, listBranch, listYear, listSemester, statusFilter]);

  const paginatedExams = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredExams.slice(start, start + pageSize);
  }, [filteredExams, currentPage, pageSize]);

  async function handleSubmitForApproval(exam: Exam) {
    setSavingAction(true);
    setError('');
    try {
      await api.submitExam(exam.id);
      toast.push('Internal examination submitted for approval.', 'success');
      await load();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to submit the internal examination.',
      );
    } finally {
      setSavingAction(false);
    }
  }

  async function handleApprove(exam: Exam) {
    setSavingAction(true);
    setError('');
    try {
      await api.approveExam(exam.id);
      toast.push('Internal examination approved.', 'success');
      await load();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to approve the internal examination.',
      );
    } finally {
      setSavingAction(false);
    }
  }

  async function handlePublish() {
    if (!publishExam) return;
    setSavingAction(true);
    setError('');
    try {
      await api.publishExam(publishExam.id);
      setPublishExam(null);
      toast.push('Internal examination published.', 'success');
      await load();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to publish the internal examination.',
      );
    } finally {
      setSavingAction(false);
    }
  }

  function openRejectDialog(exam: Exam) {
    setRejectExam(exam);
    setRejectRemarks('');
    setError('');
    setRejectOpen(true);
  }

  async function handleReject() {
    if (!rejectExam) return;
    if (!rejectRemarks.trim()) {
      setError('Rejection remarks are required.');
      return;
    }
    setSavingAction(true);
    setError('');
    try {
      await api.rejectExam(rejectExam.id, rejectRemarks.trim());
      setRejectOpen(false);
      setRejectExam(null);
      toast.push('Internal examination rejected.', 'warning');
      await load();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to reject the internal examination.',
      );
    } finally {
      setSavingAction(false);
    }
  }

  if (!canRead) {
    return (
      <div className="rounded-xl border border-[var(--border)] bg-white p-6 text-sm text-[var(--muted)]">
        You do not have permission to view internal examination notifications.
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Internal Examinations"
        description="Create an internal exam notification from mapped subjects and save it as a draft."
        action={
          canWrite ? (
            <Button
              type="button"
              onClick={() => router.push('/dashboard/internal-exams/new')}
            >
              + New internal examination
            </Button>
          ) : undefined
        }
      />

      {error ? <Alert tone="danger">{error}</Alert> : null}
      {success ? <Alert tone="success">{success}</Alert> : null}

      <StatusFilter
        items={statusTabs.map((item) => ({
          ...item,
          count:
            item.id === 'all'
              ? exams.length
              : exams.filter((exam) => exam.status === item.id).length,
        }))}
        value={statusFilter}
        onChange={setStatusFilter}
      />

      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex items-center gap-2">
          <svg
            className="h-4 w-4 text-[var(--primary)]"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2.586a1 1 0 01-.293.707l-6.414 6.414a1 1 0 00-.293.707V17l-4 4v-6.586a1 1 0 00-.293-.707L3.293 7.293A1 1 0 013 6.586V4z"
            />
          </svg>
          <span className="text-xs font-bold uppercase tracking-wider text-slate-800">
            Academic filters
          </span>
          {filteredExams.length !== exams.length ? (
            <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[10px] font-semibold text-sky-800">
              Filtered: {filteredExams.length} of {exams.length}
            </span>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="space-y-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
            College
            <select
              value={listCollege}
              onChange={(event) => {
                setListCollege(event.target.value);
                setListCourse('all');
                setListBranch('all');
                setListYear('all');
                setListSemester('all');
              }}
              className="h-9 w-full cursor-pointer truncate rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium normal-case tracking-normal text-slate-800"
            >
              <option value="all">All colleges</option>
              {listColleges.map((college) => (
                <option key={college} value={college}>{college}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
            Course
            <select
              value={listCourse}
              onChange={(event) => {
                setListCourse(event.target.value);
                setListBranch('all');
                setListYear('all');
                setListSemester('all');
              }}
              className="h-9 w-full cursor-pointer truncate rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium normal-case tracking-normal text-slate-800"
            >
              <option value="all">All courses</option>
              {listCourses.map((course) => (
                <option key={course} value={course}>{course}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
            Branch
            <select
              value={listBranch}
              onChange={(event) => {
                setListBranch(event.target.value);
                setListYear('all');
                setListSemester('all');
              }}
              className="h-9 w-full cursor-pointer truncate rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium normal-case tracking-normal text-slate-800"
            >
              <option value="all">All branches</option>
              {listBranches.map((branch) => (
                <option key={branch} value={branch}>{branch}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
            Year
            <select
              value={listYear}
              onChange={(event) => {
                setListYear(event.target.value);
                setListSemester('all');
              }}
              className="h-9 w-full cursor-pointer rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium normal-case tracking-normal text-slate-800"
            >
              <option value="all">All years</option>
              {listYears.map((year) => (
                <option key={year} value={year}>Year {year}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
            Semester
            <select
              value={listSemester}
              onChange={(event) => setListSemester(event.target.value)}
              className="h-9 w-full cursor-pointer rounded-lg border border-slate-300 bg-white px-2.5 text-xs font-medium normal-case tracking-normal text-slate-800"
            >
              <option value="all">All semesters</option>
              {listSemesters.map((semester) => (
                <option key={semester} value={semester}>Semester {semester}</option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <Card>
        <CardHeader
          title={statusFilter === 'all' ? 'Internal examinations' : `${statusFilter.replace(/_/g, ' ')} internal examinations`}
          description={`${filteredExams.length} examination${filteredExams.length === 1 ? '' : 's'}`}
          action={
            !loading && filteredExams.length > 0 ? (
              <Pagination
                currentPage={currentPage}
                totalItems={filteredExams.length}
                pageSize={pageSize}
                onPageChange={setCurrentPage}
                onPageSizeChange={setPageSize}
              />
            ) : undefined
          }
        />
        <CardBody className="!p-0">
          {loading ? (
            <LoadingBlock />
          ) : filteredExams.length === 0 ? (
            <p className="py-16 text-center text-sm text-[var(--muted)]">
              No internal examinations match the selected filters.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1050px] text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-slate-50/80 text-left">
                    <th className="px-5 py-3.5 font-semibold text-slate-600">Name</th>
                    <th className="px-5 py-3.5 font-semibold text-slate-600">Regulation</th>
                    <th className="px-5 py-3.5 font-semibold text-slate-600">Scope</th>
                    <th className="px-5 py-3.5 font-semibold text-slate-600">Type</th>
                    <th className="px-5 py-3.5 font-semibold text-slate-600">Subjects</th>
                    <th className="px-5 py-3.5 font-semibold text-slate-600">Status</th>
                    <th className="px-5 py-3.5 text-right font-semibold text-slate-600">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {paginatedExams.map((exam) => (
                    <tr key={exam.id} className="transition hover:bg-slate-50/50">
                      <td className="px-5 py-4">
                        <p className="font-semibold text-slate-900">{exam.name}</p>
                        {exam.rejectionRemarks ? (
                          <p className="mt-0.5 text-xs text-red-600">
                            Rejected: {exam.rejectionRemarks}
                          </p>
                        ) : null}
                      </td>
                      <td className="px-5 py-4 text-slate-600">
                        {regulations.find((regulation) => regulation.id === exam.regulationId)?.code ?? `#${exam.regulationId}`}
                      </td>
                      <td className="px-5 py-4 text-slate-600">
                        {groupScopeDisplayRows(
                          exam.scopes?.length
                            ? exam.scopes
                            : [{
                                college: exam.college,
                                course: exam.course,
                                branch: exam.branch,
                                batch: exam.batch,
                                yearOfStudy: exam.yearOfStudy,
                                semester: exam.semester,
                              }],
                        ).map((scope) => (
                          <p
                            key={JSON.stringify(scope)}
                            className="mb-2 last:mb-0"
                          >
                            <span className="block text-xs font-medium text-slate-700">
                              {scope.college ? `${scope.college} · ` : ''}
                              {scope.course}
                            </span>
                            <span className="block text-xs">
                              {scope.branches.join(' · ')}
                            </span>
                            <span className="block text-xs text-[var(--muted)]">
                              {scope.batch} · Y{scope.yearOfStudy} / S{scope.semester}
                            </span>
                          </p>
                        ))}
                      </td>
                      <td className="px-5 py-4">
                        <Badge variant="default">Internal</Badge>
                      </td>
                      <td className="px-5 py-4 text-slate-600">
                        {exam.examSubjects?.length ?? 0}
                      </td>
                      <td className="px-5 py-4">
                        <Badge
                          variant={
                            exam.status === 'published' || exam.status === 'approved'
                              ? 'success'
                              : exam.status === 'pending_approval'
                                ? 'warning'
                                : exam.status === 'rejected'
                                  ? 'danger'
                                  : 'default'
                          }
                        >
                          {exam.status.replace(/_/g, ' ')}
                        </Badge>
                      </td>
                      <td className="px-5 py-4">
                        <div className="flex flex-wrap justify-end gap-1.5">
                          <Button
                            variant="ghost"
                            className="!px-2.5 !py-1.5 text-xs"
                            disabled={savingAction}
                            onClick={() => setViewExam(exam)}
                          >
                            View
                          </Button>
                          <Button
                            variant="secondary"
                            className="!px-2.5 !py-1.5 text-xs font-medium"
                            disabled={savingAction}
                            onClick={() => downloadTimetableNotificationPdf({ exam, regulations })}
                            title="Download examination timetable notification PDF"
                          >
                            <svg className="mr-1 h-3.5 w-3.5 text-slate-600 inline" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                            </svg>
                            Timetable PDF
                          </Button>
                          {canWrite && (exam.status === 'draft' || exam.status === 'rejected') ? (
                            <Button
                              variant="ghost"
                              className="!px-2.5 !py-1.5 text-xs"
                              disabled={savingAction}
                              onClick={() => router.push(`/dashboard/internal-exams/${exam.id}/edit`)}
                            >
                              Edit
                            </Button>
                          ) : null}
                          {(exam.status === 'draft' || exam.status === 'rejected') && canSubmit ? (
                            <Button
                              variant="ghost"
                              className="!px-2.5 !py-1.5 text-xs"
                              disabled={savingAction}
                              onClick={() => void handleSubmitForApproval(exam)}
                            >
                              Submit
                            </Button>
                          ) : null}
                          {exam.status === 'pending_approval' && canApprove ? (
                            <>
                              <Button
                                variant="ghost"
                                className="!px-2.5 !py-1.5 text-xs !text-[var(--success)]"
                                disabled={savingAction}
                                onClick={() => void handleApprove(exam)}
                              >
                                Approve
                              </Button>
                              <Button
                                variant="ghost"
                                className="!px-2.5 !py-1.5 text-xs !text-red-600"
                                disabled={savingAction}
                                onClick={() => openRejectDialog(exam)}
                              >
                                Reject
                              </Button>
                            </>
                          ) : null}
                          {exam.status === 'approved' && canPublish ? (
                            <Button
                              variant="primary"
                              className="!px-2.5 !py-1.5 text-xs"
                              disabled={savingAction}
                              onClick={() => setPublishExam(exam)}
                            >
                              Publish
                            </Button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>

      <Dialog
        open={viewExam !== null}
        onClose={() => setViewExam(null)}
        title={viewExam?.name ?? 'Internal examination'}
        description="Internal examination notification & timetable details."
        size="lg"
        footer={
          <div className="flex w-full items-center justify-between gap-2">
            <Button
              variant="primary"
              className="!px-3 !py-1.5 text-xs font-medium"
              onClick={() => viewExam && downloadTimetableNotificationPdf({ exam: viewExam, regulations })}
            >
              <svg className="mr-1.5 h-4 w-4 inline" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 10v6m0 0l-3-3m3 3l3-3m2 8H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              Download Timetable PDF
            </Button>
            <Button variant="secondary" onClick={() => setViewExam(null)}>
              Close
            </Button>
          </div>
        }
      >
        {viewExam ? (
          <div className="space-y-5">
            <div className="grid gap-3 sm:grid-cols-3">
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-[var(--muted)]">Status</p>
                <p className="mt-1 capitalize text-sm font-medium text-slate-900">
                  {viewExam.status.replace(/_/g, ' ')}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-[var(--muted)]">Regulation</p>
                <p className="mt-1 text-sm font-medium text-slate-900">
                  {regulations.find((regulation) => regulation.id === viewExam.regulationId)?.code ??
                    `#${viewExam.regulationId}`}
                </p>
              </div>
              <div>
                <p className="text-xs font-medium uppercase tracking-wide text-[var(--muted)]">Examination Window</p>
                <p className="mt-1 text-sm font-medium text-slate-900">
                  {fmtDate(viewExam.examinationStartDate)}
                  {viewExam.examinationEndDate &&
                  viewExam.examinationEndDate !== viewExam.examinationStartDate
                    ? ` → ${fmtDate(viewExam.examinationEndDate)}`
                    : ''}
                </p>
              </div>
            </div>
            {viewExam.rejectionRemarks ? (
              <Alert tone="danger">{viewExam.rejectionRemarks}</Alert>
            ) : null}
            <section>
              <h3 className="mb-2 text-sm font-semibold text-slate-900">Academic Scope</h3>
              <div className="space-y-2">
                {groupScopeDisplayRows(
                  viewExam.scopes?.length
                    ? viewExam.scopes
                    : [{
                        college: viewExam.college,
                        course: viewExam.course,
                        branch: viewExam.branch,
                        batch: viewExam.batch,
                        yearOfStudy: viewExam.yearOfStudy,
                        semester: viewExam.semester,
                        section: null,
                      }],
                ).map((scope) => (
                  <p
                    key={JSON.stringify(scope)}
                    className="rounded-lg border border-[var(--border)] bg-slate-50 px-3 py-2 text-sm text-slate-700"
                  >
                    {scope.college ? `${scope.college} · ` : ''}
                    {scope.course}
                    <span className="block">{scope.branches.join(' · ')}</span>
                    <span className="block text-xs text-[var(--muted)]">
                      {scope.batch} · Y{scope.yearOfStudy} / S{scope.semester}
                    </span>
                  </p>
                ))}
              </div>
            </section>
            <section>
              <h3 className="mb-2 text-sm font-semibold text-slate-900">
                Subject Timetable ({viewExam.examSubjects?.length ?? 0} papers)
              </h3>
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full min-w-[560px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-slate-50/80 text-[10px] font-bold uppercase tracking-wider text-[var(--muted)]">
                      <th className="px-3.5 py-2.5">Code</th>
                      <th className="px-3.5 py-2.5">Subject</th>
                      <th className="px-3.5 py-2.5">Branch</th>
                      <th className="px-3.5 py-2.5">Exam Date</th>
                      <th className="px-3.5 py-2.5">Session</th>
                      <th className="px-3.5 py-2.5">Timing</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {(viewExam.examSubjects ?? []).map((subject) => (
                      <tr key={subject.id} className="hover:bg-slate-50/60 transition">
                        <td className="px-3.5 py-2.5 font-bold text-slate-900">
                          {subject.subject?.code ?? subject.subjectId}
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-700">
                          {subject.subject?.name ?? '—'}
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-600">
                          {subject.branch || 'Common'}
                        </td>
                        <td className="px-3.5 py-2.5 font-medium text-slate-900">
                          {fmtDate(subject.examDate)}
                        </td>
                        <td className="px-3.5 py-2.5">
                          <span className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                            {subject.session || 'FN'}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-600">
                          {subject.startTime && subject.endTime
                            ? `${subject.startTime} – ${subject.endTime}`
                            : '10:00 AM – 12:00 PM'}
                        </td>
                      </tr>
                    ))}
                    {viewExam.examSubjects?.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-3.5 py-4 text-center text-xs text-[var(--muted)]">
                          No subjects are attached.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        ) : null}
      </Dialog>

      <ConfirmDialog
        open={publishExam !== null}
        onClose={() => {
          if (!savingAction) setPublishExam(null);
        }}
        onConfirm={handlePublish}
        title="Publish internal examination"
        description={
          publishExam
            ? `Publish "${publishExam.name}"? This publishes the notification only and does not run external exam enrollment or hall-ticket workflows.`
            : undefined
        }
        confirmLabel={savingAction ? 'Publishing…' : 'Publish'}
        tone="primary"
        loading={savingAction}
      />

      <ConfirmDialog
        open={rejectOpen}
        onClose={() => {
          if (!savingAction) {
            setRejectOpen(false);
            setError('');
          }
        }}
        onConfirm={handleReject}
        title="Reject internal examination"
        description={
          rejectExam ? `Provide remarks for "${rejectExam.name}".` : undefined
        }
        confirmLabel={savingAction ? 'Rejecting…' : 'Reject'}
        tone="danger"
        loading={savingAction}
      >
        <TextareaField
          label="Rejection remarks"
          value={rejectRemarks}
          onChange={(event) => setRejectRemarks(event.target.value)}
          rows={4}
          placeholder="Rejection remarks..."
        />
        {error ? <Alert tone="danger" className="mt-3">{error}</Alert> : null}
      </ConfirmDialog>
    </div>
  );
}
