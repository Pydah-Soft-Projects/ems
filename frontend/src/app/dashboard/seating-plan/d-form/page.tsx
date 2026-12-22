'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { Exam, HallTicket } from '@/types/exam';
import { Regulation } from '@/types/regulation';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { SelectField } from '@/components/ui/Field';
import { Alert } from '@/components/ui/Alert';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadingBlock } from '@/components/ui/Spinner';
import { KpiTile } from '@/components/ui/SoftSearch';
import { useToast } from '@/components/ui/Toast';
import { CheckSquare, Printer, Square } from 'lucide-react';

interface DFormStudentRow {
  key: string;
  applicationId: number;
  pin: string;
  studentName: string;
  branch: string;
  course: string;
  college: string;
  center: string;
  subjectCodes: string[];
  subjectNames: string[];
}

export default function DFormPage() {
  const toast = useToast();

  const [regulations, setRegulations] = useState<Regulation[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [tickets, setTickets] = useState<HallTicket[]>([]);

  const [selectedRegulationId, setSelectedRegulationId] = useState<string>('ALL');
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [selectedDate, setSelectedDate] = useState<string>('ALL');
  const [selectedBranch, setSelectedBranch] = useState<string>('ALL');
  const [selectedSubjectCode, setSelectedSubjectCode] = useState<string>('ALL');

  const [checkedKeys, setCheckedKeys] = useState<Record<string, boolean>>({});

  const [loadingInit, setLoadingInit] = useState(true);
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [error, setError] = useState('');

  const loadInitial = useCallback(async () => {
    setLoadingInit(true);
    setError('');
    try {
      const [regList, examList] = await Promise.all([
        api.getRegulations(),
        api.getExams(),
      ]);
      setRegulations(regList);
      setExams(examList);
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Failed to load regulations and exam notifications.';
      setError(message);
    } finally {
      setLoadingInit(false);
    }
  }, []);

  useEffect(() => {
    loadInitial();
  }, [loadInitial]);

  const regulationCodeById = useMemo(() => {
    const map = new Map<number, string>();
    for (const r of regulations) {
      map.set(r.id, r.code);
    }
    return map;
  }, [regulations]);

  const filteredExams = useMemo(() => {
    if (selectedRegulationId === 'ALL') return exams;
    const regId = Number(selectedRegulationId);
    return exams.filter((e) => e.regulationId === regId);
  }, [exams, selectedRegulationId]);

  const activeExam = useMemo(
    () => exams.find((e) => String(e.id) === selectedExamId) || null,
    [exams, selectedExamId],
  );

  const loadExamStudents = useCallback(
    async (examIdStr: string) => {
      if (!examIdStr) {
        setTickets([]);
        return;
      }
      setLoadingTickets(true);
      setError('');
      try {
        const res = await api.getExamHallTickets(Number(examIdStr));
        setTickets(res.tickets || []);
      } catch (err) {
        const message =
          err instanceof ApiError
            ? err.message
            : 'Failed to load students for the selected exam notification.';
        setError(message);
        setTickets([]);
        toast.push(message, 'danger');
      } finally {
        setLoadingTickets(false);
      }
    },
    [toast],
  );

  const handleRegulationChange = (value: string) => {
    setSelectedRegulationId(value);
    setSelectedExamId('');
    setSelectedDate('ALL');
    setSelectedBranch('ALL');
    setSelectedSubjectCode('ALL');
    setTickets([]);
    setCheckedKeys({});
  };

  const handleExamChange = (value: string) => {
    setSelectedExamId(value);
    setSelectedDate('ALL');
    setSelectedBranch('ALL');
    setSelectedSubjectCode('ALL');
    setCheckedKeys({});
    loadExamStudents(value);
  };

  const availableDates = useMemo(() => {
    const set = new Set<string>();
    for (const t of tickets) {
      for (const p of t.papers || []) {
        if (p.examDate) set.add(p.examDate);
      }
    }
    return Array.from(set).sort();
  }, [tickets]);

  const availableBranches = useMemo(() => {
    const set = new Set<string>();
    for (const t of tickets) {
      if (t.branch) set.add(t.branch);
    }
    return Array.from(set).sort();
  }, [tickets]);

  const availableSubjects = useMemo(() => {
    const map = new Map<string, string>();
    for (const t of tickets) {
      if (selectedBranch !== 'ALL' && t.branch !== selectedBranch) continue;
      for (const p of t.papers || []) {
        if (selectedDate !== 'ALL' && p.examDate !== selectedDate) continue;
        if (!map.has(p.code)) {
          map.set(p.code, p.name);
        }
      }
    }
    return Array.from(map.entries())
      .map(([code, name]) => ({ code, name }))
      .sort((a, b) => a.code.localeCompare(b.code));
  }, [tickets, selectedBranch, selectedDate]);

  const filteredStudents = useMemo<DFormStudentRow[]>(() => {
    const rows: DFormStudentRow[] = [];
    for (const t of tickets) {
      if (selectedBranch !== 'ALL' && t.branch !== selectedBranch) continue;

      const matchingPapers = (t.papers || []).filter((p) => {
        if (selectedDate !== 'ALL' && p.examDate !== selectedDate) return false;
        if (selectedSubjectCode !== 'ALL' && p.code !== selectedSubjectCode) return false;
        return true;
      });

      if (matchingPapers.length === 0) continue;

      rows.push({
        key: `${t.applicationId}-${t.studentRollNumber}`,
        applicationId: t.applicationId,
        pin: t.studentRollNumber,
        studentName: t.studentName,
        branch: t.branch,
        course: t.course,
        college: t.college || '',
        center: t.center || '',
        subjectCodes: matchingPapers.map((p) => p.code),
        subjectNames: matchingPapers.map((p) => p.name),
      });
    }

    return rows.sort((a, b) => a.pin.localeCompare(b.pin));
  }, [tickets, selectedBranch, selectedDate, selectedSubjectCode]);

  // Default all filtered students to checked whenever filters/students change
  useEffect(() => {
    const next: Record<string, boolean> = {};
    for (const s of filteredStudents) {
      next[s.key] = true;
    }
    setCheckedKeys(next);
  }, [filteredStudents]);

  const checkedStudents = useMemo(
    () => filteredStudents.filter((s) => checkedKeys[s.key]),
    [filteredStudents, checkedKeys],
  );

  const toggleStudent = (key: string) => {
    setCheckedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSelectAll = () => {
    const next: Record<string, boolean> = {};
    for (const s of filteredStudents) next[s.key] = true;
    setCheckedKeys(next);
  };

  const handleUnselectAll = () => {
    const next: Record<string, boolean> = {};
    for (const s of filteredStudents) next[s.key] = false;
    setCheckedKeys(next);
  };

  const handlePrint = () => {
    if (checkedStudents.length === 0) {
      toast.push('Select at least one student to print the D-Form.', 'danger');
      return;
    }
    window.print();
  };

  if (loadingInit) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="D-Form"
          description="Filter by regulation, exam notification, date, and branch to view and print the 4-column D-Form."
        />
        <LoadingBlock label="Loading regulations and exam notifications..." />
      </div>
    );
  }

  const printSubjectSummary =
    selectedSubjectCode !== 'ALL'
      ? availableSubjects.find((s) => s.code === selectedSubjectCode)
        ? `${selectedSubjectCode} — ${availableSubjects.find((s) => s.code === selectedSubjectCode)!.name}`
        : selectedSubjectCode
      : availableSubjects.map((s) => s.code).join(', ') || 'All Subjects';

  return (
    <div className="space-y-6">
      {/* Screen Header & Controls (hidden on print) */}
      <div className="space-y-6 print:hidden">
        <PageHeader
          title="D-Form"
          description="Select Regulation, Exam Notification, Exam Date, and Branch to list appearing students in 4 columns with checkboxes and print."
          action={
            <Button onClick={handlePrint} disabled={checkedStudents.length === 0}>
              <Printer className="mr-1.5 h-4 w-4" />
              Print D-Form ({checkedStudents.length})
            </Button>
          }
        />

        {error ? <Alert tone="danger">{error}</Alert> : null}

        {/* Filters */}
        <Card>
          <CardHeader
            title="D-Form Filters"
            description="Choose Regulation, Exam Notification, Date, Branch, and Subject."
          />
          <CardBody>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              <SelectField
                label="Regulation"
                value={selectedRegulationId}
                onChange={(e) => handleRegulationChange(e.target.value)}
              >
                <option value="ALL">All Regulations</option>
                {regulations.map((reg) => (
                  <option key={reg.id} value={String(reg.id)}>
                    {reg.code} — {reg.name}
                  </option>
                ))}
              </SelectField>

              <SelectField
                label="Exam Notification *"
                value={selectedExamId}
                onChange={(e) => handleExamChange(e.target.value)}
              >
                <option value="">Select exam notification</option>
                {filteredExams.map((exam) => (
                  <option key={exam.id} value={String(exam.id)}>
                    {exam.name} ({regulationCodeById.get(exam.regulationId) || exam.regulationId})
                  </option>
                ))}
              </SelectField>

              <SelectField
                label="Exam Date"
                value={selectedDate}
                onChange={(e) => {
                  setSelectedDate(e.target.value);
                  setSelectedSubjectCode('ALL');
                }}
                disabled={!selectedExamId}
              >
                <option value="ALL">All Dates ({availableDates.length})</option>
                {availableDates.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </SelectField>

              <SelectField
                label="Branch"
                value={selectedBranch}
                onChange={(e) => {
                  setSelectedBranch(e.target.value);
                  setSelectedSubjectCode('ALL');
                }}
                disabled={!selectedExamId}
              >
                <option value="ALL">All Branches ({availableBranches.length})</option>
                {availableBranches.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </SelectField>

              <SelectField
                label="Subject"
                value={selectedSubjectCode}
                onChange={(e) => setSelectedSubjectCode(e.target.value)}
                disabled={!selectedExamId}
              >
                <option value="ALL">All Subjects ({availableSubjects.length})</option>
                {availableSubjects.map((s) => (
                  <option key={s.code} value={s.code}>
                    {s.code} — {s.name}
                  </option>
                ))}
              </SelectField>
            </div>
          </CardBody>
        </Card>

        {/* KPIs */}
        {selectedExamId ? (
          <div className="grid gap-4 sm:grid-cols-3">
            <KpiTile label="Total Appearing Students" value={String(filteredStudents.length)} />
            <KpiTile label="Checked for D-Form" value={String(checkedStudents.length)} />
            <KpiTile label="Unchecked" value={String(filteredStudents.length - checkedStudents.length)} />
          </div>
        ) : null}

        {/* 4-Column Students List with Checkboxes */}
        <Card>
          <CardHeader
            title="Appearing Students List (4 Columns)"
            description="Check or uncheck students to include them in the printed D-Form."
            action={
              filteredStudents.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="secondary" size="sm" onClick={handleSelectAll}>
                    <CheckSquare className="mr-1.5 h-3.5 w-3.5" />
                    Select All
                  </Button>
                  <Button variant="ghost" size="sm" onClick={handleUnselectAll}>
                    <Square className="mr-1.5 h-3.5 w-3.5" />
                    Unselect All
                  </Button>
                  <Button size="sm" onClick={handlePrint} disabled={checkedStudents.length === 0}>
                    <Printer className="mr-1.5 h-3.5 w-3.5" />
                    Print D-Form
                  </Button>
                </div>
              ) : null
            }
          />
          <CardBody>
            {!selectedExamId ? (
              <EmptyState
                title="Select an exam notification"
                description="Choose a Regulation and Exam Notification above to load appearing students."
              />
            ) : loadingTickets ? (
              <LoadingBlock label="Loading students for D-Form..." />
            ) : filteredStudents.length === 0 ? (
              <EmptyState
                title="No students found"
                description="No appearing students match the selected date, branch, and subject filters."
              />
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {filteredStudents.map((student, idx) => {
                  const isChecked = Boolean(checkedKeys[student.key]);
                  return (
                    <label
                      key={student.key}
                      className={`flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-sm)] border px-3 py-2 text-xs transition ${
                        isChecked
                          ? 'border-[var(--primary)]/50 bg-[var(--primary)]/5'
                          : 'border-[var(--border)] bg-white opacity-60 hover:opacity-100'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleStudent(student.key)}
                        className="h-4 w-4 shrink-0 rounded border-slate-300 text-[var(--primary)] focus:ring-[var(--ring)]"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-bold text-slate-900">{student.pin}</span>
                          <span className="text-[10px] text-[var(--muted)]">#{idx + 1}</span>
                        </div>
                        <p className="truncate text-[11px] text-slate-600">
                          {student.studentName}
                        </p>
                        <p className="truncate text-[10px] text-[var(--muted)]">
                          {student.branch} • {student.subjectCodes.join(', ')}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>
            )}
          </CardBody>
        </Card>
      </div>

      {/* Print-Only D-Form Layout */}
      <div className="hidden print:block print:text-black">
        <div className="border-b-2 border-black pb-3 text-center">
          <h1 className="text-lg font-bold uppercase tracking-wide">
            D-FORM (ATTENDANCE / APPEARING STUDENTS STATEMENT)
          </h1>
          <p className="mt-1 text-xs font-semibold">
            {activeExam
              ? `${activeExam.name} (${regulationCodeById.get(activeExam.regulationId) || activeExam.regulationId})`
              : 'Examination'}
          </p>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 border border-black p-2.5 text-xs">
          <div>
            <span className="font-semibold">Regulation:</span>{' '}
            {activeExam
              ? regulationCodeById.get(activeExam.regulationId) || activeExam.regulationId
              : 'All'}
          </div>
          <div>
            <span className="font-semibold">Exam Date:</span>{' '}
            {selectedDate === 'ALL' ? 'All Dates' : selectedDate}
          </div>
          <div>
            <span className="font-semibold">Branch:</span>{' '}
            {selectedBranch === 'ALL' ? 'All Branches' : selectedBranch}
          </div>
          <div>
            <span className="font-semibold">Total Present / Listed:</span>{' '}
            {checkedStudents.length}
          </div>
          <div className="col-span-2">
            <span className="font-semibold">Subject(s):</span> {printSubjectSummary}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-4 gap-2">
          {checkedStudents.map((student, idx) => (
            <div
              key={student.key}
              className="flex items-center gap-2 border border-black/70 px-2 py-1.5 text-xs"
            >
              <span className="inline-block h-3.5 w-3.5 shrink-0 border border-black" />
              <div className="min-w-0">
                <div className="font-bold leading-tight">{student.pin}</div>
                <div className="truncate text-[9px] leading-tight text-slate-700">
                  {idx + 1}. {student.branch}
                </div>
              </div>
            </div>
          ))}
        </div>

        <div className="mt-10 flex items-end justify-between text-xs font-semibold">
          <div className="text-center">
            <div className="mb-1 border-t border-black px-8 pt-1">
              Invigilator Signature
            </div>
          </div>
          <div className="text-center">
            <div className="mb-1 border-t border-black px-8 pt-1">
              Chief Superintendent / Controller of Examinations
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
