'use client';

import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/ui/PageHeader';
import { DataTable } from '@/components/ui/DataTable';
import { EmptyState } from '@/components/ui/EmptyState';
import jsPDF from 'jspdf';
import type { Exam, ExamSubject } from '@/types/exam';
import type { ExamFeeRecord, Payment } from '@/types/fee';

function dateOnly(value?: string | null) {
  return value ? value.slice(0, 10) : '';
}

function isPaid(payment: Payment) {
  const paymentStatus = String(payment.status || '').toLowerCase().trim();
  // Cancelled, voided, failed, expired, or refunded payments must NEVER be shown as paid in reports
  if (['cancelled', 'voided', 'failed', 'expired', 'refunded'].includes(paymentStatus)) {
    return false;
  }
  const feeStatus = String(payment.feeRecord?.status || '').toLowerCase().trim();
  if (['cancelled', 'voided', 'failed'].includes(feeStatus)) {
    return false;
  }
  return ['success', 'paid'].includes(paymentStatus) || (!paymentStatus && feeStatus === 'paid');
}

function branchMatches(subject: ExamSubject, branch: string) {
  return !subject.branch || subject.branch.toLowerCase() === branch.toLowerCase();
}

function splitCommaValues(value?: string | null): string[] {
  return String(value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function examMatchesBatch(exam: Exam, batch: string) {
  if (!batch) return true;
  const target = batch.trim().toLowerCase();
  if (splitCommaValues(exam.batch).some((b) => b.toLowerCase() === target)) return true;
  return (exam.scopes || []).some((s) => String(s.batch || '').trim().toLowerCase() === target);
}

function examMatchesCourse(exam: Exam, course: string) {
  if (!course) return true;
  const target = course.trim().toLowerCase();
  if (splitCommaValues(exam.course).some((c) => c.toLowerCase() === target)) return true;
  return (exam.scopes || []).some((s) => String(s.course || '').trim().toLowerCase() === target);
}

function examMatchesYear(exam: Exam, yearStr: string) {
  if (!yearStr) return true;
  const target = Number(yearStr);
  if (Number(exam.yearOfStudy) === target) return true;
  return (exam.scopes || []).some((s) => Number(s.yearOfStudy) === target);
}

function examMatchesSemester(exam: Exam, semStr: string) {
  if (!semStr) return true;
  const target = Number(semStr);
  if (Number(exam.semester) === target) return true;
  return (exam.scopes || []).some((s) => Number(s.semester) === target);
}

export default function SubjectWiseReportsPage() {
  const [exams, setExams] = useState<Exam[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [selectedBatch, setSelectedBatch] = useState('');
  const [selectedCourse, setSelectedCourse] = useState('');
  const [selectedYear, setSelectedYear] = useState('');
  const [selectedSemester, setSelectedSemester] = useState('');
  const [selectedExam, setSelectedExam] = useState<number | null>(null);
  const [branch, setBranch] = useState('');
  const [subjectId, setSubjectId] = useState<number | null>(null);
  const [examDate, setExamDate] = useState('');
  const [activeTab, setActiveTab] = useState<'stats' | 'students'>('stats');
  const [loading, setLoading] = useState(true);
  const [paymentsLoading, setPaymentsLoading] = useState(true);

  useEffect(() => {
    let mounted = true;
    api
      .getExams()
      .then((examRows) => {
        if (!mounted) return;
        setExams(examRows || []);
      })
      .catch(() => {
        if (!mounted) return;
        setExams([]);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    api
      .getPayments(undefined, undefined, 'active')
      .then((paymentRows) => {
        if (!mounted) return;
        setPayments((paymentRows || []).filter(isPaid));
      })
      .catch(() => {
        if (!mounted) return;
        setPayments([]);
      })
      .finally(() => {
        if (mounted) setPaymentsLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, []);

  const batchOptions = useMemo(() => {
    const set = new Set<string>();
    for (const e of exams) {
      if (e.examCategory === 'INTERNAL') continue;
      for (const b of splitCommaValues(e.batch)) set.add(b);
      for (const sc of e.scopes || []) {
        if (sc.batch) set.add(String(sc.batch).trim());
      }
    }
    return [...set].sort((a, b) => b.localeCompare(a));
  }, [exams]);

  const courseOptions = useMemo(() => {
    const set = new Set<string>();
    for (const e of exams) {
      if (e.examCategory === 'INTERNAL') continue;
      if (!examMatchesBatch(e, selectedBatch)) continue;
      for (const c of splitCommaValues(e.course)) set.add(c);
      for (const sc of e.scopes || []) {
        if (sc.course && (!selectedBatch || String(sc.batch || '').trim().toLowerCase() === selectedBatch.toLowerCase())) {
          set.add(String(sc.course).trim());
        }
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [exams, selectedBatch]);

  const yearOptions = useMemo(() => {
    const set = new Set<number>();
    for (const e of exams) {
      if (e.examCategory === 'INTERNAL') continue;
      if (!examMatchesBatch(e, selectedBatch) || !examMatchesCourse(e, selectedCourse)) continue;
      if (e.yearOfStudy) set.add(Number(e.yearOfStudy));
      for (const sc of e.scopes || []) {
        if (sc.yearOfStudy) set.add(Number(sc.yearOfStudy));
      }
    }
    return [...set].sort((a, b) => a - b);
  }, [exams, selectedBatch, selectedCourse]);

  const semesterOptions = useMemo(() => {
    const set = new Set<number>();
    for (const e of exams) {
      if (e.examCategory === 'INTERNAL') continue;
      if (
        !examMatchesBatch(e, selectedBatch) ||
        !examMatchesCourse(e, selectedCourse) ||
        !examMatchesYear(e, selectedYear)
      ) {
        continue;
      }
      if (e.semester) set.add(Number(e.semester));
      for (const sc of e.scopes || []) {
        if (sc.semester && (!selectedYear || Number(sc.yearOfStudy) === Number(selectedYear))) {
          set.add(Number(sc.semester));
        }
      }
    }
    return [...set].sort((a, b) => a - b);
  }, [exams, selectedBatch, selectedCourse, selectedYear]);

  const filteredExams = useMemo(() => {
    return exams.filter(
      (e) =>
        e.examCategory !== 'INTERNAL' &&
        examMatchesBatch(e, selectedBatch) &&
        examMatchesCourse(e, selectedCourse) &&
        examMatchesYear(e, selectedYear) &&
        examMatchesSemester(e, selectedSemester),
    );
  }, [exams, selectedBatch, selectedCourse, selectedYear, selectedSemester]);

  const exam = useMemo(
    () => filteredExams.find((item) => item.id === selectedExam) ?? null,
    [filteredExams, selectedExam],
  );

  const branches = useMemo(() => {
    if (!exam) return [];
    const values = new Set<string>();
    if (exam.branch) values.add(exam.branch);
    for (const scope of exam.scopes || []) {
      if (scope.branch) values.add(scope.branch);
    }
    for (const paper of exam.examSubjects || []) {
      if (paper.branch) values.add(paper.branch);
    }
    return [...values].sort();
  }, [exam]);

  const subjects = useMemo(() => {
    if (!exam) return [];
    const unique = new Map<number, ExamSubject>();
    for (const paper of exam.examSubjects || []) {
      if ((!branch || branchMatches(paper, branch)) && paper.subject?.id != null) {
        unique.set(paper.subjectId, paper);
      }
    }
    return [...unique.values()].sort((a, b) =>
      `${a.subject?.code || ''} ${a.subject?.name || ''}`.localeCompare(
        `${b.subject?.code || ''} ${b.subject?.name || ''}`,
      ),
    );
  }, [exam, branch]);

  const selectedSubject = useMemo(
    () => subjects.find((paper) => paper.subjectId === subjectId) ?? null,
    [subjects, subjectId],
  );

  const availableDates = useMemo(() => {
    const dates = new Set(subjects.map((paper) => dateOnly(paper.examDate)).filter(Boolean));
    return [...dates].sort();
  }, [subjects]);

  const reportRows = useMemo(() => {
    if (!selectedExam) return [];
    const rows = new Map<string, {
      id: string;
      subject: string;
      subjectName: string;
      pin: string;
      branch: string;
    }>();
    const reportSubjects = subjects.filter((paper) =>
      (!subjectId || paper.subjectId === subjectId) &&
      (!examDate || dateOnly(paper.examDate) === examDate),
    );
    for (const payment of payments) {
      const record = payment.feeRecord;
      const paymentExamId = record?.exam?.id ?? record?.examId;
      const paymentBranch = record?.exam?.branch;
      const selectedSubjects = record?.selectedSubjectIds || [];
      if (paymentExamId !== selectedExam ||
        (branch && String(paymentBranch || '').toLowerCase() !== branch.toLowerCase()) ||
        !record?.studentRollNumber) continue;
      for (const paper of reportSubjects) {
        if (!selectedSubjects.map(Number).includes(Number(paper.subjectId))) continue;
        const pin = record.studentRollNumber.trim();
        const id = `${paper.subjectId}-${pin.toLowerCase()}`;
        rows.set(id, {
          id,
          subject: paper.subject?.code || String(paper.subjectId),
          subjectName: paper.subject?.name || 'Subject',
          pin,
          branch: record.exam?.branch || branch || '-',
        });
      }
    }
    return [...rows.values()].sort((a, b) =>
      `${a.subject} ${a.pin}`.localeCompare(`${b.subject} ${b.pin}`),
    );
  }, [payments, selectedExam, branch, subjectId, examDate, subjects, exam]);

  const subjectStatsRows = useMemo(() => {
    if (!selectedExam) return [];
    const filteredSubjects = subjects.filter((paper) =>
      (!subjectId || paper.subjectId === subjectId) &&
      (!examDate || dateOnly(paper.examDate) === examDate),
    );
    const statsMap = new Map<
      number,
      {
        subjectId: number;
        code: string;
        name: string;
        examDate: string;
        branches: Set<string>;
        pins: Set<string>;
      }
    >();

    for (const paper of filteredSubjects) {
      statsMap.set(paper.subjectId, {
        subjectId: paper.subjectId,
        code: paper.subject?.code || String(paper.subjectId),
        name: paper.subject?.name || 'Subject',
        examDate: dateOnly(paper.examDate),
        branches: new Set(paper.branch ? [paper.branch] : []),
        pins: new Set(),
      });
    }

    for (const row of reportRows) {
      const matched = [...statsMap.values()].find((s) => s.code === row.subject);
      if (matched) {
        matched.pins.add(row.pin.toLowerCase());
        if (row.branch && row.branch !== '-') matched.branches.add(row.branch);
      }
    }

    return [...statsMap.values()]
      .map((s) => ({
        subjectId: s.subjectId,
        code: s.code,
        name: s.name,
        examDate: s.examDate || '—',
        branches: [...s.branches].sort().join(', ') || 'All',
        paidCount: s.pins.size,
      }))
      .sort((a, b) => b.paidCount - a.paidCount || a.code.localeCompare(b.code));
  }, [selectedExam, subjects, subjectId, examDate, reportRows]);

  const uniquePaidStudentsCount = useMemo(
    () => new Set(reportRows.map((r) => r.pin.toLowerCase())).size,
    [reportRows],
  );

  function handleBatchChange(value: string) {
    setSelectedBatch(value);
    setSelectedCourse('');
    setSelectedYear('');
    setSelectedSemester('');
    setSelectedExam(null);
    setBranch('');
    setSubjectId(null);
    setExamDate('');
  }

  function handleCourseChange(value: string) {
    setSelectedCourse(value);
    setSelectedYear('');
    setSelectedSemester('');
    setSelectedExam(null);
    setBranch('');
    setSubjectId(null);
    setExamDate('');
  }

  function handleYearChange(value: string) {
    setSelectedYear(value);
    setSelectedSemester('');
    setSelectedExam(null);
    setBranch('');
    setSubjectId(null);
    setExamDate('');
  }

  function handleSemesterChange(value: string) {
    setSelectedSemester(value);
    setSelectedExam(null);
    setBranch('');
    setSubjectId(null);
    setExamDate('');
  }

  function handleExamChange(value: string) {
    setSelectedExam(value ? Number(value) : null);
    setBranch('');
    setSubjectId(null);
    setExamDate('');
  }

  function handleBranchChange(value: string) {
    setBranch(value);
    setSubjectId(null);
    setExamDate('');
  }

  function handleSubjectChange(value: string) {
    const nextSubjectId = value ? Number(value) : null;
    setSubjectId(nextSubjectId);
  }

  function handleDownloadPdf() {
    if (!selectedExam) return;
    const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'portrait' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const margin = 28;
    const tableWidth = pageWidth - margin * 2;
    const columns = [
      { label: 'PIN number', width: 92 },
      { label: 'Subject code', width: 96 },
      { label: 'Subject name', width: 232 },
      { label: 'Branch', width: tableWidth - 420 },
    ];
    const filterText = `Branch: ${branch || 'All branches'}  |  Date: ${examDate || 'All dates'}  |  ${subjectId ? `Subject: ${selectedSubject?.subject?.code || ''}` : 'All subjects'}`;

    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(17);
    doc.text(`${exam?.name || 'Subject-wise'} - Paid Students`, pageWidth / 2, 31, { align: 'center' });
    doc.setFontSize(9);
    doc.setFont('helvetica', 'normal');
    doc.text('Subject-wise fee collection report', pageWidth / 2, 47, { align: 'center' });
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(9);
    doc.text(filterText, margin, 91);

    const drawHeader = () => {
      const headerTop = 108;
      const headerHeight = 26;
      let x = margin;
      doc.setDrawColor(0, 0, 0);
      doc.setLineWidth(0.7);
      columns.forEach((column) => {
        doc.rect(x, headerTop, column.width, headerHeight, 'S');
        doc.setTextColor(0, 0, 0);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        doc.text(column.label, x + column.width / 2, headerTop + 16, { align: 'center' });
        x += column.width;
      });
      return headerTop + headerHeight;
    };

    let y = drawHeader();
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(0, 0, 0);
    reportRows.forEach((row) => {
      const values = [row.pin, row.subject, row.subjectName, row.branch];
      const wrapped = values.map((value, index) => doc.splitTextToSize(value, columns[index].width - 10));
      const rowHeight = Math.max(24, Math.max(...wrapped.map((lines) => lines.length)) * 11 + 9);
      if (y + rowHeight > pageHeight - margin) {
        doc.addPage();
        y = 28;
        y = drawHeader();
      }
      let x = margin;
      columns.forEach((column, index) => {
        doc.setDrawColor(0, 0, 0);
        doc.rect(x, y, column.width, rowHeight, 'S');
        doc.setTextColor(0, 0, 0);
        doc.text(wrapped[index], x + 5, y + 15);
        x += column.width;
      });
      y += rowHeight;
    });
    doc.setTextColor(0, 0, 0);
    doc.setFontSize(8);
    doc.text(`Total paid entries: ${reportRows.length}`, margin, pageHeight - 18);
    doc.save(`subject-wise-report-${examDate}.pdf`);
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Subject-wise Reports"
        description="View PIN numbers of students who paid for a selected timetable subject."
        action={<div />}
      />

      <div className="rounded border border-[var(--border)] bg-white p-4 space-y-3">
        {loading ? (
          <div className="flex items-center gap-2 text-xs font-medium text-[var(--muted)]">
            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-300 border-t-[var(--primary)]" />
            <span>Loading filters &amp; exam notifications…</span>
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="text-sm font-medium">
          Batch
          <select
            className="mt-1 w-full rounded border px-3 py-2 text-sm font-normal disabled:bg-slate-50 disabled:text-slate-400"
            value={selectedBatch}
            onChange={(event) => handleBatchChange(event.target.value)}
            disabled={loading}
          >
            <option value="">{loading ? 'Loading batches…' : 'All batches'}</option>
            {batchOptions.map((b) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
        </label>

        <label className="text-sm font-medium">
          Course
          <select
            className="mt-1 w-full rounded border px-3 py-2 text-sm font-normal disabled:bg-slate-50 disabled:text-slate-400"
            value={selectedCourse}
            onChange={(event) => handleCourseChange(event.target.value)}
            disabled={loading}
          >
            <option value="">{loading ? 'Loading courses…' : 'All courses'}</option>
            {courseOptions.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </label>

        <label className="text-sm font-medium">
          Year
          <select
            className="mt-1 w-full rounded border px-3 py-2 text-sm font-normal disabled:bg-slate-50 disabled:text-slate-400"
            value={selectedYear}
            onChange={(event) => handleYearChange(event.target.value)}
            disabled={loading}
          >
            <option value="">{loading ? 'Loading years…' : 'All years'}</option>
            {yearOptions.map((y) => (
              <option key={y} value={y}>Year {y}</option>
            ))}
          </select>
        </label>

        <label className="text-sm font-medium">
          Semester
          <select
            className="mt-1 w-full rounded border px-3 py-2 text-sm font-normal disabled:bg-slate-50 disabled:text-slate-400"
            value={selectedSemester}
            onChange={(event) => handleSemesterChange(event.target.value)}
            disabled={loading}
          >
            <option value="">{loading ? 'Loading semesters…' : 'All semesters'}</option>
            {semesterOptions.map((s) => (
              <option key={s} value={s}>Semester {s}</option>
            ))}
          </select>
        </label>

        <label className="text-sm font-medium">
          Exam Notification
          <select
            className="mt-1 w-full rounded border px-3 py-2 text-sm font-normal disabled:bg-slate-50 disabled:text-slate-400"
            value={selectedExam ?? ''}
            onChange={(event) => handleExamChange(event.target.value)}
            disabled={loading}
          >
            <option value="">
              {loading
                ? 'Loading notifications…'
                : `Select exam notification (${filteredExams.length})`}
            </option>
            {filteredExams.map((item) => (
              <option key={item.id} value={item.id}>{item.name}</option>
            ))}
          </select>
        </label>

        <label className="text-sm font-medium">
          Branch
          <select
            className="mt-1 w-full rounded border px-3 py-2 text-sm font-normal"
            value={branch}
            onChange={(event) => handleBranchChange(event.target.value)}
            disabled={!selectedExam}
          >
            <option value="">Select branch</option>
            {branches.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>

        <label className="text-sm font-medium">
          Subject
          <select
            className="mt-1 w-full rounded border px-3 py-2 text-sm font-normal"
            value={subjectId ?? ''}
            onChange={(event) => handleSubjectChange(event.target.value)}
            disabled={!selectedExam}
          >
            <option value="">All subjects</option>
            {subjects.map((paper) => (
              <option key={paper.subjectId} value={paper.subjectId}>
                {paper.subject?.code || paper.subjectId} - {paper.subject?.name || 'Subject'}
              </option>
            ))}
          </select>
        </label>

        <label className="text-sm font-medium">
          Exam date
          <select
            className="mt-1 w-full rounded border px-3 py-2 text-sm font-normal"
            value={examDate}
            onChange={(event) => setExamDate(event.target.value)}
            disabled={!selectedExam}
          >
            <option value="">Select date</option>
            {availableDates.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        </label>
        </div>
      </div>

      {/* Tabs: 1. Stats, 2. Students List */}
      <div className="flex items-center gap-2 border-b border-[var(--border)] pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('stats')}
          className={`rounded-lg px-4 py-2 text-xs font-bold transition-colors cursor-pointer ${
            activeTab === 'stats'
              ? 'bg-[var(--primary)] text-white shadow-xs'
              : 'bg-white text-slate-700 border border-[var(--border)] hover:bg-slate-50'
          }`}
        >
          1. Subject-wise Stats ({subjectStatsRows.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('students')}
          className={`rounded-lg px-4 py-2 text-xs font-bold transition-colors cursor-pointer ${
            activeTab === 'students'
              ? 'bg-[var(--primary)] text-white shadow-xs'
              : 'bg-white text-slate-700 border border-[var(--border)] hover:bg-slate-50'
          }`}
        >
          2. Paid Students List ({reportRows.length})
        </button>
      </div>

      {activeTab === 'stats' ? (
        <div className="space-y-4">
          {selectedExam ? (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="rounded border border-[var(--border)] bg-white p-4">
                <p className="text-xs font-medium text-[var(--muted)]">Subjects in Scope</p>
                <p className="mt-1 text-2xl font-bold text-slate-900">{subjectStatsRows.length}</p>
              </div>
              <div className="rounded border border-[var(--border)] bg-white p-4">
                <p className="text-xs font-medium text-[var(--muted)]">Unique Paid Students</p>
                <p className="mt-1 text-2xl font-bold text-emerald-700">{uniquePaidStudentsCount}</p>
              </div>
              <div className="rounded border border-[var(--border)] bg-white p-4">
                <p className="text-xs font-medium text-[var(--muted)]">Total Subject Registrations Paid</p>
                <p className="mt-1 text-2xl font-bold text-slate-900">{reportRows.length}</p>
              </div>
            </div>
          ) : null}

          <div className="rounded border border-[var(--border)] bg-white p-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">Subject-wise Payment Stats</h2>
                <p className="text-xs text-[var(--muted)]">
                  Click &quot;View Students&quot; on any subject to inspect its paid student PIN list.
                </p>
              </div>
            </div>
            {!selectedExam ? (
              <EmptyState
                title="Set filters to show the stats"
                description="Select Batch, Course, Year, Semester, and an Exam Notification to view subject-wise stats."
              />
            ) : (
              <DataTable
                columns={[
                  { key: 'code', header: 'Subject code', render: (row: typeof subjectStatsRows[number]) => <span className="font-semibold text-slate-900">{row.code}</span> },
                  { key: 'name', header: 'Subject name', render: (row: typeof subjectStatsRows[number]) => row.name },
                  { key: 'examDate', header: 'Exam date', render: (row: typeof subjectStatsRows[number]) => row.examDate },
                  { key: 'branches', header: 'Branch', render: (row: typeof subjectStatsRows[number]) => row.branches },
                  {
                    key: 'paidCount',
                    header: 'Paid students',
                    render: (row: typeof subjectStatsRows[number]) => (
                      <span className="inline-flex items-center rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-bold text-emerald-800 border border-emerald-200">
                        {row.paidCount} paid
                      </span>
                    ),
                  },
                  {
                    key: 'action',
                    header: 'Action',
                    render: (row: typeof subjectStatsRows[number]) => (
                      <button
                        type="button"
                        onClick={() => {
                          setSubjectId(row.subjectId);
                          setActiveTab('students');
                        }}
                        className="text-xs font-semibold text-[var(--primary)] hover:underline cursor-pointer"
                      >
                        View Students →
                      </button>
                    ),
                  },
                ]}
                rows={subjectStatsRows}
                rowKey={(row) => String(row.subjectId)}
                loading={paymentsLoading}
              />
            )}
          </div>
        </div>
      ) : (
        <div className="rounded border border-[var(--border)] bg-white p-4">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">Paid student PIN numbers</h2>
              <p className="text-xs text-[var(--muted)]">
                {selectedSubject?.subject?.code
                  ? `${selectedSubject.subject.code} - ${selectedSubject.subject.name || 'Subject'}`
                  : 'All subjects'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold">{reportRows.length} paid</span>
              <button
                type="button"
                className="rounded border px-3 py-1.5 text-xs font-semibold"
                onClick={handleDownloadPdf}
                disabled={!selectedExam || paymentsLoading}
              >
                Download PDF
              </button>
            </div>
          </div>
          {!selectedExam ? (
            <EmptyState
              title="Set filters to show the data"
              description="Select an exam. Branch, subject, and exam date are optional filters."
            />
          ) : (
            <DataTable
              columns={[
                { key: 'pin', header: 'PIN number', render: (row: typeof reportRows[number]) => row.pin },
                { key: 'subject', header: 'Subject code', render: (row: typeof reportRows[number]) => row.subject },
                { key: 'subjectName', header: 'Subject name', render: (row: typeof reportRows[number]) => row.subjectName },
                { key: 'branch', header: 'Branch', render: (row: typeof reportRows[number]) => row.branch },
              ]}
              rows={reportRows}
              rowKey={(row) => String(row.id)}
              loading={paymentsLoading}
            />
          )}
        </div>
      )}
    </div>
  );
}
