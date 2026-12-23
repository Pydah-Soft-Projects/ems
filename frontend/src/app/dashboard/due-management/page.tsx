'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/Button';
import { Card, CardBody } from '@/components/ui/Card';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/components/ui/Toast';
import type { SdmsStudent, SdmsStudentListResponse } from '@/types/sdms';

const STORAGE_KEY = 'ems_due_management_overrides_v1';
const CONDONATION_STORAGE_KEY = 'ems_due_condonation_v1';
const FEE_STATUS_OVERRIDE_KEY = 'ems_due_fee_status_overrides_v1';
const PAGE_SIZE = 5000;
const selectClass =
  'h-10 w-full rounded-[var(--radius)] border border-[var(--border)] bg-white px-3 text-sm text-slate-900 outline-none transition focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--ring)] disabled:cursor-not-allowed disabled:bg-[var(--surface-muted)] disabled:text-[var(--muted)]';

function studentRowKey(student: SdmsStudent) {
  const uniqueId = student.id != null ? String(student.id) : null;
  const pin = String(student.pinNo || '').trim();
  const admission = String(student.admissionNumber || '').trim();
  const composite = [student.studentName, student.college, student.course, student.branch, student.batch, student.section, pin, admission]
    .filter(Boolean)
    .join('|');
  return uniqueId || composite || `fallback-${Math.random().toString(36).slice(2)}`;
}

function DueToggle({ checked, onChange }: { checked: boolean; onChange: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onChange}
      className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-1.5 text-[0.6875rem] font-semibold transition ${
        checked
          ? 'border-amber-200 bg-amber-50 text-amber-700'
          : 'border-emerald-200 bg-emerald-50 text-emerald-700'
      }`}
    >
      <span
        className={`h-4 w-7 rounded-full p-0.5 transition ${
          checked ? 'bg-amber-400' : 'bg-emerald-400'
        }`}
      >
        <span
          className={`block h-3 w-3 rounded-full bg-white transition ${
            checked ? 'translate-x-3' : 'translate-x-0'
          }`}
        />
      </span>
      {checked ? 'Has due' : 'Clear'}
    </button>
  );
}

export default function DueManagementPage() {
  const toast = useToast();
  const [students, setStudents] = useState<SdmsStudent[]>([]);
  const [loading, setLoading] = useState(true);
  const [studentError, setStudentError] = useState('');
  const [collegeFilter, setCollegeFilter] = useState('');
  const [courseFilter, setCourseFilter] = useState('');
  const [branchFilter, setBranchFilter] = useState('');
  const [yearFilter, setYearFilter] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('');
  const [sectionFilter, setSectionFilter] = useState('');
  const [search, setSearch] = useState('');
  const [dueStatusFilter, setDueStatusFilter] = useState<'all' | 'no due' | 'permitted' | 'due' | 'pending'>('all');
  const [currentPage, setCurrentPage] = useState(1);
  const [serverTotalPages, setServerTotalPages] = useState(1);
  const [serverTotal, setServerTotal] = useState(0);
  const [feeSummary, setFeeSummary] = useState<NonNullable<SdmsStudentListResponse['feeStatusSummary']>>({
    noDue: 0,
    permitted: 0,
    due: 0,
    pending: 0,
  });
  const [availableFilters, setAvailableFilters] = useState<NonNullable<SdmsStudentListResponse['availableFilters']>>({
    colleges: [],
    courses: [],
    branches: [],
    sections: [],
  });
  const [selectedStudent, setSelectedStudent] = useState<SdmsStudent | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [permitDialogOpen, setPermitDialogOpen] = useState(false);
  const [permitDateInput, setPermitDateInput] = useState('');
  const [permitReasonInput, setPermitReasonInput] = useState('');
  const [feeStatusOverrideMap, setFeeStatusOverrideMap] = useState<
    Record<
      string,
      { feeStatus: 'due' | 'no due' | 'permitted'; permitEndingDate?: string; permitRemarks?: string }
    >
  >(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem(FEE_STATUS_OVERRIDE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<
        string,
        { feeStatus: 'due' | 'no due' | 'permitted'; permitEndingDate?: string; permitRemarks?: string }
      >;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });
  const [restrictionEnabled, setRestrictionEnabled] = useState(true);
  const [manualDueMap, setManualDueMap] = useState<Record<string, boolean>>(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<string, boolean>;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });

  const [savedCondonationMap, setSavedCondonationMap] = useState<
    Record<string, { enabled: boolean; amount: string; paid?: boolean }>
  >(() => {
    if (typeof window === 'undefined') return {};
    try {
      const raw = window.localStorage.getItem(CONDONATION_STORAGE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as Record<
        string,
        { enabled: boolean; amount: string; paid?: boolean }
      >;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  });

  const [condonationMap, setCondonationMap] = useState<
    Record<string, { enabled: boolean; amount: string; paid?: boolean }>
  >(() => savedCondonationMap);

  const hasUnsavedCondonation = useMemo(
    () => JSON.stringify(condonationMap) !== JSON.stringify(savedCondonationMap),
    [condonationMap, savedCondonationMap],
  );

  useEffect(() => {
    if (Object.keys(manualDueMap).length) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(manualDueMap));
    }
  }, [manualDueMap]);

  useEffect(() => {
    let mounted = true;

    const loadSettings = async () => {
      try {
        const settings = await api.getPaymentSettings();
        if (!mounted) return;
        setRestrictionEnabled(settings.restrictExamApplyOnFeeDues !== false);
      } catch {
        if (!mounted) return;
        setRestrictionEnabled(true);
      }
    };

    void loadSettings();

    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    const loadServerOverrides = async () => {
      try {
        const records = await api.getDueOverrides();
        if (!mounted || !Array.isArray(records)) return;
        const nextFeeOverrides: Record<
          string,
          { feeStatus: 'due' | 'no due' | 'permitted'; permitEndingDate?: string; permitRemarks?: string }
        > = {};
        const nextCondonations: Record<
          string,
          { enabled: boolean; amount: string; paid?: boolean }
        > = {};
        for (const rec of records) {
          if (rec.studentId == null) continue;
          const k = String(rec.studentId);
          if (rec.feeStatus === 'due' || rec.feeStatus === 'no due' || rec.feeStatus === 'permitted') {
            nextFeeOverrides[k] = {
              feeStatus: rec.feeStatus,
              permitEndingDate: rec.permitEndingDate || undefined,
              permitRemarks: rec.permitRemarks || undefined,
            };
          }
          if (rec.condonationEnabled) {
            nextCondonations[k] = {
              enabled: true,
              amount: rec.condonationAmount != null ? String(rec.condonationAmount) : '',
              paid: Boolean(rec.condonationPaid),
            };
          }
        }
        setFeeStatusOverrideMap((prev) => ({ ...prev, ...nextFeeOverrides }));
        setSavedCondonationMap((prev) => ({ ...prev, ...nextCondonations }));
        setCondonationMap((prev) => ({ ...prev, ...nextCondonations }));
      } catch {
        // fallback to localStorage state if overrides endpoint unavailable
      }
    };
    void loadServerOverrides();
    return () => {
      mounted = false;
    };
  }, []);

  const studentRequestFilters = useMemo(() => {
    return {
      college: collegeFilter || undefined,
      course: courseFilter || undefined,
      branch: branchFilter || undefined,
      currentYear: yearFilter ? Number(yearFilter) : undefined,
      currentSemester: semesterFilter ? Number(semesterFilter) : undefined,
      section: sectionFilter || undefined,
      feeStatus: dueStatusFilter !== 'all' ? dueStatusFilter : undefined,
      excludeAdmissionCancelled: true,
      search: search || undefined,
      page: 1,
      limit: semesterFilter ? PAGE_SIZE : 1,
    };
  }, [branchFilter, collegeFilter, courseFilter, dueStatusFilter, search, sectionFilter, semesterFilter, yearFilter]);

  useEffect(() => {
    let mounted = true;

    const loadData = async () => {
      setLoading(true);
      setStudentError('');

      try {
        const studentRes = await api.getSdmsStudents(studentRequestFilters);

        if (!mounted) return;
        if (!semesterFilter) {
          setStudents([]);
          setServerTotal(0);
          setServerTotalPages(1);
          setFeeSummary({ noDue: 0, permitted: 0, due: 0, pending: 0 });
        } else {
          setStudents(studentRes.items || []);
          setServerTotal(studentRes.total || 0);
          setServerTotalPages(Math.max(1, studentRes.totalPages || 1));
          setFeeSummary(
            studentRes.feeStatusSummary || {
              noDue: 0,
              permitted: 0,
              due: 0,
              pending: 0,
            },
          );
        }
        if (studentRes.availableFilters) {
          setAvailableFilters(studentRes.availableFilters);
        }
      } catch (error: unknown) {
        if (!mounted) return;
        setStudents([]);
        setServerTotal(0);
        setServerTotalPages(1);
        setFeeSummary({ noDue: 0, permitted: 0, due: 0, pending: 0 });
        setStudentError(
          error instanceof Error ? error.message : 'Failed to load student due data.',
        );
      } finally {
        if (mounted) setLoading(false);
      }
    };

    void loadData();

    return () => {
      mounted = false;
    };
  }, [studentRequestFilters]);

  const collegeOptions = availableFilters.colleges;
  const courseOptions = availableFilters.courses;
  const branchOptions = availableFilters.branches;
  const sectionOptions = availableFilters.sections;

  const filteredStudents = useMemo(() => students, [students]);

  const getEffectiveDueState = useCallback(
    (student: SdmsStudent) => {
      const key = studentRowKey(student);
      if (!restrictionEnabled) return false;
      const condonation = condonationMap[key];
      if (condonation?.enabled && condonation.amount.trim() !== '') {
        if (!condonation.paid) return true;
      }
      const override = feeStatusOverrideMap[key];
      const status = String(override?.feeStatus ?? student.feeStatus ?? '').trim().toLowerCase();
      const permitDate = override?.permitEndingDate ?? student.permitEndingDate;
      if (Object.prototype.hasOwnProperty.call(manualDueMap, key)) {
        return Boolean(manualDueMap[key]);
      }
      if (status === 'no due') return false;
      if (status === 'permitted') {
        if (!permitDate) return false;
        const today = new Date().toISOString().slice(0, 10);
        return permitDate < today;
      }
      return true;
    },
    [condonationMap, feeStatusOverrideMap, manualDueMap, restrictionEnabled],
  );

  const filteredByStatus = filteredStudents;

  const totalPages = serverTotalPages;
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const startIndex = (safePage - 1) * PAGE_SIZE;
  const paginatedStudents = filteredByStatus;

  const summary = useMemo(() => {
    const total = serverTotal;
    const permittedCount = feeSummary.permitted;
    const eligibleCount = restrictionEnabled
      ? feeSummary.noDue + feeSummary.permitted
      : total;
    const blockedCount = restrictionEnabled
      ? feeSummary.due + feeSummary.pending
      : 0;
    return {
      total,
      permittedCount,
      eligibleCount,
      blockedCount,
    };
  }, [feeSummary, restrictionEnabled, serverTotal]);

  function toggleDue(student: SdmsStudent) {
    const key = studentRowKey(student);
    const nextValue = !getEffectiveDueState(student);
    setManualDueMap((prev) => ({
      ...prev,
      [key]: nextValue,
    }));
  }

  function setOverrideMode(student: SdmsStudent, mode: 'no due' | 'due' | 'permitted') {
    const key = studentRowKey(student);
    if (mode === 'permitted') {
      const existing = feeStatusOverrideMap[key];
      setPermitDateInput(
        existing?.permitEndingDate || student.permitEndingDate || new Date().toISOString().slice(0, 10),
      );
      setPermitReasonInput(existing?.permitRemarks || student.permitRemarks || '');
      setPermitDialogOpen(true);
      return;
    }

    const sdmsStatus = String(student.feeStatus || '').trim().toLowerCase();
    setFeeStatusOverrideMap((prev) => {
      const next = { ...prev };
      if (mode === sdmsStatus) {
        delete next[key];
      } else {
        next[key] = { feeStatus: mode };
      }
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(FEE_STATUS_OVERRIDE_KEY, JSON.stringify(next));
      }
      return next;
    });

    setManualDueMap((prev) => {
      const next = { ...prev };
      if (mode === sdmsStatus) {
        delete next[key];
      } else {
        next[key] = mode === 'due';
      }
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      }
      return next;
    });

    void api
      .saveDueOverride({
        studentId: student.id,
        pinNo: student.pinNo,
        admissionNumber: student.admissionNumber,
        feeStatus: mode,
        permitEndingDate: null,
        permitRemarks: null,
      })
      .then(() => {
        toast.push(`Updated fee status to ${mode === 'no due' ? 'No Due' : 'Due'}.`, 'success');
      })
      .catch(() => {
        toast.push('Saved locally; failed to sync to server.', 'danger');
      });
  }

  async function handleSavePermit() {
    if (!selectedStudent) return;
    if (!permitDateInput.trim()) {
      toast.push('Please select a permit ending date.', 'danger');
      return;
    }
    if (!permitReasonInput.trim()) {
      toast.push('Please enter a permit reason.', 'danger');
      return;
    }

    const key = studentRowKey(selectedStudent);
    const today = new Date().toISOString().slice(0, 10);
    const isExpired = permitDateInput.trim() < today;

    setFeeStatusOverrideMap((prev) => {
      const next = {
        ...prev,
        [key]: {
          feeStatus: 'permitted' as const,
          permitEndingDate: permitDateInput.trim(),
          permitRemarks: permitReasonInput.trim(),
        },
      };
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(FEE_STATUS_OVERRIDE_KEY, JSON.stringify(next));
      }
      return next;
    });

    setManualDueMap((prev) => {
      const next = { ...prev, [key]: isExpired };
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      }
      return next;
    });

    try {
      await api.saveDueOverride({
        studentId: selectedStudent.id,
        pinNo: selectedStudent.pinNo,
        admissionNumber: selectedStudent.admissionNumber,
        feeStatus: 'permitted',
        permitEndingDate: permitDateInput.trim(),
        permitRemarks: permitReasonInput.trim(),
      });
      setPermitDialogOpen(false);
      toast.push('Permit date and reason saved.', 'success');
    } catch {
      setPermitDialogOpen(false);
      toast.push('Saved locally; failed to sync permit to server.', 'danger');
    }
  }

  function toggleCondonation(student: SdmsStudent, checked: boolean) {
    const key = studentRowKey(student);
    setCondonationMap((prev) => {
      const current = prev[key] || { enabled: false, amount: '', paid: false };
      if (!checked) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return {
        ...prev,
        [key]: {
          enabled: true,
          amount: current.amount,
          paid: Boolean(current.paid),
        },
      };
    });
  }

  function updateCondonationAmount(student: SdmsStudent, amount: string) {
    const key = studentRowKey(student);
    setCondonationMap((prev) => {
      const current = prev[key] || { enabled: true, amount: '', paid: false };
      return {
        ...prev,
        [key]: {
          enabled: true,
          amount,
          paid: Boolean(current.paid),
        },
      };
    });
  }

  function setCondonationPaid(student: SdmsStudent, paid: boolean) {
    const key = studentRowKey(student);
    setCondonationMap((prev) => {
      const current = prev[key] || { enabled: true, amount: '', paid: false };
      return {
        ...prev,
        [key]: {
          ...current,
          paid,
        },
      };
    });
  }

  async function handleSaveCondonation() {
    if (students.length === 0) return;
    setSavingAll(true);

    const itemsToSave = students.map((student) => {
      const key = studentRowKey(student);
      const feeOverride = feeStatusOverrideMap[key];
      const condonation = condonationMap[key];
      const effectiveFeeStatus =
        feeOverride?.feeStatus ??
        (student.feeStatus ? String(student.feeStatus).trim().toLowerCase() : null);
      const effectivePermitDate =
        feeOverride?.permitEndingDate ?? student.permitEndingDate ?? null;
      const effectivePermitRemarks =
        feeOverride?.permitRemarks ?? student.permitRemarks ?? null;

      return {
        studentId: student.id,
        pinNo: student.pinNo ?? null,
        admissionNumber: student.admissionNumber ?? null,
        feeStatus: effectiveFeeStatus,
        permitEndingDate: effectivePermitDate,
        permitRemarks: effectivePermitRemarks,
        condonationEnabled: Boolean(condonation?.enabled),
        condonationAmount:
          condonation?.enabled && condonation.amount.trim() !== ''
            ? Number(condonation.amount)
            : null,
        condonationPaid: Boolean(condonation?.enabled && condonation.paid),
      };
    });

    if (typeof window !== 'undefined') {
      window.localStorage.setItem(CONDONATION_STORAGE_KEY, JSON.stringify(condonationMap));
    }

    try {
      await api.saveDueOverridesBulk(itemsToSave);
      setSavedCondonationMap(condonationMap);
      toast.push(
        `Saved due & eligibility status for ${itemsToSave.length} student(s) to database.`,
        'success',
      );
    } catch {
      setSavedCondonationMap(condonationMap);
      toast.push('Saved locally; failed to sync to database.', 'danger');
    } finally {
      setSavingAll(false);
    }
  }

  function clearFilters() {
    setCollegeFilter('');
    setCourseFilter('');
    setBranchFilter('');
    setYearFilter('');
    setSemesterFilter('');
    setSectionFilter('');
    setSearch('');
    setDueStatusFilter('all');
    setCurrentPage(1);
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Due Management"
        description="Review student fee dues, filter by exam and academic scope, and set whether a student is currently due-blocked for examination eligibility."
        action={
          <Button
            type="button"
            onClick={handleSaveCondonation}
            disabled={students.length === 0 || savingAll}
          >
            {savingAll
              ? 'Saving...'
              : hasUnsavedCondonation
                ? `Save Changes (${students.length})`
                : `Save (${students.length})`}
          </Button>
        }
      />

      <div className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-white px-4 py-3 text-sm text-slate-700 shadow-[var(--shadow-sm)]">
        {restrictionEnabled ? (
          <span>
            <strong>Restriction is ON:</strong> all students default to <span className="font-semibold text-amber-700">due</span> unless explicitly marked clear.
          </span>
        ) : (
          <span>
            <strong>Restriction is OFF:</strong> due status is ignored and students are treated as eligible regardless of fee dues.
          </span>
        )}
      </div>

      <Card>
        <CardBody className="space-y-5">
          <div className="grid gap-3 xl:grid-cols-6">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-600">College</span>
              <select
                className={selectClass}
                value={collegeFilter}
                onChange={(event) => {
                  setCollegeFilter(event.target.value);
                  setCourseFilter('');
                  setBranchFilter('');
                  setSectionFilter('');
                  setCurrentPage(1);
                }}
              >
                <option value="">All colleges</option>
                {collegeOptions.map((college) => (
                  <option key={college} value={college}>
                    {college}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-600">Course</span>
              <select
                className={selectClass}
                value={courseFilter}
                onChange={(event) => {
                  setCourseFilter(event.target.value);
                  setBranchFilter('');
                  setSectionFilter('');
                  setCurrentPage(1);
                }}
                disabled={!collegeOptions.length}
              >
                <option value="">All courses</option>
                {courseOptions.map((course) => (
                  <option key={course} value={course}>
                    {course}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-600">Branch</span>
              <select
                className={selectClass}
                value={branchFilter}
                onChange={(event) => {
                  setBranchFilter(event.target.value);
                  setSectionFilter('');
                  setCurrentPage(1);
                }}
                disabled={!courseOptions.length}
              >
                <option value="">All branches</option>
                {branchOptions.map((branch) => (
                  <option key={branch} value={branch}>
                    {branch}
                  </option>
                ))}
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-600">Year</span>
              <select
                className={selectClass}
                value={yearFilter}
                onChange={(event) => {
                  setYearFilter(event.target.value);
                  setCurrentPage(1);
                }}
              >
                <option value="">All years</option>
                <option value="1">Year 1</option>
                <option value="2">Year 2</option>
                <option value="3">Year 3</option>
                <option value="4">Year 4</option>
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-600">
                Semester <span className="text-rose-600">*</span>
              </span>
              <select
                className={`${selectClass} ${!semesterFilter ? 'border-amber-400 bg-amber-50/30' : ''}`}
                value={semesterFilter}
                required
                onChange={(event) => {
                  setSemesterFilter(event.target.value);
                  setCurrentPage(1);
                }}
              >
                <option value="">Select semester (Required)</option>
                <option value="1">Semester 1</option>
                <option value="2">Semester 2</option>
              </select>
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-600">Section</span>
              <select
                className={selectClass}
                value={sectionFilter}
                onChange={(event) => {
                  setSectionFilter(event.target.value);
                  setCurrentPage(1);
                }}
              >
                <option value="">All sections</option>
                {sectionOptions.map((section) => (
                  <option key={section} value={section}>
                    {section}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="grid gap-3 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,0.8fr)_auto]">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-600">Search</span>
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className={selectClass}
                placeholder="Student name, PIN, admission, or branch"
              />
            </label>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-600">SDMS Fee Status</span>
              <select
                className={selectClass}
                value={dueStatusFilter}
                onChange={(event) => {
                  setDueStatusFilter(
                    event.target.value as 'all' | 'no due' | 'permitted' | 'due' | 'pending',
                  );
                  setCurrentPage(1);
                }}
              >
                <option value="all">All students</option>
                <option value="no due">No Due</option>
                <option value="permitted">Permitted</option>
                <option value="due">Due</option>
                <option value="pending">Pending</option>
              </select>
            </label>

            <div className="flex items-end">
              <Button type="button" variant="secondary" onClick={clearFilters}>
                Clear filters
              </Button>
            </div>
          </div>
        </CardBody>
      </Card>

      <div className="grid gap-4 md:grid-cols-4">
        <div className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-white p-4 shadow-[var(--shadow-sm)]">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--muted)]">Total shown</p>
          <p className="mt-2 text-2xl font-bold text-slate-900">{summary.total}</p>
        </div>
        <div className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-white p-4 shadow-[var(--shadow-sm)]">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--muted)]">Eligible (No Due + Permitted)</p>
          <p className="mt-2 text-2xl font-bold text-emerald-600">{summary.eligibleCount}</p>
        </div>
        <div className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-white p-4 shadow-[var(--shadow-sm)]">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--muted)]">Permitted</p>
          <p className="mt-2 text-2xl font-bold text-blue-600">{summary.permittedCount}</p>
        </div>
        <div className="rounded-[var(--radius-lg)] border border-[var(--border)] bg-white p-4 shadow-[var(--shadow-sm)]">
          <p className="text-[0.6875rem] font-semibold uppercase tracking-wider text-[var(--muted)]">Blocked (Due + Pending)</p>
          <p className="mt-2 text-2xl font-bold text-amber-600">{summary.blockedCount}</p>
        </div>
      </div>

      <Card>
        <CardBody className="!p-0">
          {studentError ? (
            <div className="border-b border-[var(--border)] px-6 py-4 text-sm text-red-700">{studentError}</div>
          ) : null}

          {!semesterFilter ? (
            <div className="flex min-h-[220px] flex-col items-center justify-center gap-1 px-6 text-center">
              <p className="text-sm font-semibold text-slate-800">
                Semester selection is required
              </p>
              <p className="text-xs text-[var(--muted)]">
                Please select a Semester above to load student due management records.
              </p>
            </div>
          ) : loading ? (
            <div className="flex min-h-[220px] items-center justify-center text-sm text-[var(--muted)]">
              Loading student due data…
            </div>
          ) : filteredByStatus.length === 0 ? (
            <div className="flex min-h-[220px] items-center justify-center px-6 text-center text-sm text-[var(--muted)]">
              No students match the selected filters.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-col gap-3 px-5 pt-4 pb-0 sm:flex-row sm:items-center sm:justify-between">
                <p className="text-xs text-[var(--muted)]">
                  Showing {paginatedStudents.length} of {serverTotal} students
                </p>
                <Button
                  type="button"
                  size="sm"
                  onClick={handleSaveCondonation}
                  disabled={students.length === 0 || savingAll}
                >
                  {savingAll
                    ? 'Saving...'
                    : hasUnsavedCondonation
                      ? `Save Changes (${students.length})`
                      : `Save (${students.length})`}
                </Button>
              </div>

              <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-slate-50 text-[0.6875rem] uppercase tracking-wide text-[var(--muted)]">
                    <th className="px-5 py-3 font-semibold">PIN Number</th>
                    <th className="px-5 py-3 font-semibold">Admission Number</th>
                    <th className="px-5 py-3 font-semibold">Student</th>
                    <th className="px-5 py-3 font-semibold">Year / Sem</th>
                    <th className="px-5 py-3 font-semibold">SDMS Fee Status</th>
                    <th className="px-5 py-3 font-semibold">Condonation</th>
                    <th className="px-5 py-3 font-semibold">Paid</th>
                    <th className="px-5 py-3 font-semibold">Eligibility</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedStudents.map((student) => {
                    const key = studentRowKey(student);
                    const hasDue = restrictionEnabled ? getEffectiveDueState(student) : false;
                    const condonation = condonationMap[key] || { enabled: false, amount: '' };
                    const feeOverride = feeStatusOverrideMap[key];
                    const rawFeeStatus = String(
                      feeOverride?.feeStatus ?? student.feeStatus ?? '',
                    )
                      .trim()
                      .toLowerCase();
                    const feeStatusBadgeClass =
                      rawFeeStatus === 'no due'
                        ? 'bg-emerald-100 text-emerald-700 hover:bg-emerald-200/80'
                        : rawFeeStatus === 'permitted'
                          ? 'bg-blue-100 text-blue-700 hover:bg-blue-200/80'
                          : rawFeeStatus === 'due'
                            ? 'bg-amber-100 text-amber-700 hover:bg-amber-200/80'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200/80';
                    const feeStatusLabel =
                      rawFeeStatus === 'no due'
                        ? 'No Due'
                        : rawFeeStatus === 'permitted'
                          ? 'Permitted'
                          : rawFeeStatus === 'due'
                            ? 'Due'
                            : rawFeeStatus === 'pending'
                              ? 'Pending'
                              : student.feeStatus || '—';

                    return (
                      <tr key={key} className="border-b border-[var(--border)] last:border-b-0">
                        <td className="px-5 py-4 align-top font-mono text-xs font-semibold text-slate-900">
                          {student.pinNo || '—'}
                        </td>
                        <td className="px-5 py-4 align-top font-mono text-xs text-slate-700">
                          {student.admissionNumber || '—'}
                        </td>
                        <td className="px-5 py-4 align-top">
                          <p className="font-semibold text-slate-900">{student.studentName}</p>
                          {student.section ? (
                            <p className="mt-1 text-[0.6875rem] text-[var(--muted)]">
                              Section: {student.section}
                            </p>
                          ) : null}
                        </td>
                        <td className="px-5 py-4 align-top">
                          <p className="font-medium text-slate-800">
                            Y{student.currentYear || '—'} / S{student.currentSemester || '—'}
                          </p>
                        </td>
                        <td className="px-5 py-4 align-top">
                          <button
                            type="button"
                            onClick={() => setSelectedStudent(student)}
                            title="Click to view SDMS fee & permit details"
                            className={`inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[0.6875rem] font-semibold transition ${feeStatusBadgeClass}`}
                          >
                            {feeStatusLabel}
                          </button>
                        </td>
                        <td className="px-5 py-4 align-top">
                          <div className="flex items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={condonation.enabled}
                              onChange={(e) => toggleCondonation(student, e.target.checked)}
                              aria-label={`Condonation for ${student.studentName}`}
                              className="h-4 w-4 cursor-pointer rounded border-slate-300 text-[var(--primary)] focus:ring-[var(--ring)]"
                            />
                            {condonation.enabled ? (
                              <input
                                type="number"
                                min={0}
                                step="1"
                                value={condonation.amount}
                                onChange={(e) => updateCondonationAmount(student, e.target.value)}
                                placeholder="Amount ₹"
                                aria-label={`Condonation amount for ${student.studentName}`}
                                className="h-8 w-28 rounded-[var(--radius-sm)] border border-[var(--border)] bg-white px-2.5 text-xs font-semibold text-slate-900 outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--ring)]"
                              />
                            ) : null}
                          </div>
                        </td>
                        <td className="px-5 py-4 align-top">
                          {condonation.enabled && condonation.amount.trim() !== '' ? (
                            <select
                              value={condonation.paid ? 'paid' : 'not_paid'}
                              onChange={(e) =>
                                setCondonationPaid(student, e.target.value === 'paid')
                              }
                              aria-label={`Condonation payment status for ${student.studentName}`}
                              className={`h-8 cursor-pointer rounded-[var(--radius-sm)] border px-2.5 text-xs font-semibold outline-none transition focus:ring-2 focus:ring-[var(--ring)] ${
                                condonation.paid
                                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                                  : 'border-rose-300 bg-rose-50 text-rose-700'
                              }`}
                            >
                              <option value="not_paid">Not Paid</option>
                              <option value="paid">Paid</option>
                            </select>
                          ) : (
                            <span className="text-xs text-[var(--muted)]">—</span>
                          )}
                        </td>
                        <td className="px-5 py-4 align-top">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-1 text-[0.6875rem] font-semibold ${
                              hasDue
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-emerald-100 text-emerald-700'
                            }`}
                          >
                            {hasDue ? 'Blocked' : 'Eligible'}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          )}
        </CardBody>
      </Card>

      <Dialog
        open={Boolean(selectedStudent)}
        onClose={() => setSelectedStudent(null)}
        size="lg"
        title={selectedStudent ? selectedStudent.studentName : 'Student Fee Details'}
        description={
          selectedStudent
            ? `PIN: ${selectedStudent.pinNo || '—'} • Admission No: ${selectedStudent.admissionNumber || '—'}`
            : ''
        }
      >
        {selectedStudent ? (
          <div className="space-y-4 text-sm">
            {/* Concise Fee Status Dropdown */}
            <div className="rounded-[var(--radius)] border border-[var(--border)] bg-slate-50/70 p-3.5">
              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-slate-600">
                  Fee Status
                </span>
                <select
                  className={selectClass}
                  value={(() => {
                    const key = studentRowKey(selectedStudent);
                    const feeOverride = feeStatusOverrideMap[key];
                    if (feeOverride?.feeStatus) return feeOverride.feeStatus;
                    if (Object.prototype.hasOwnProperty.call(manualDueMap, key)) {
                      return manualDueMap[key] ? 'due' : 'no due';
                    }
                    const s = String(selectedStudent.feeStatus || '').trim().toLowerCase();
                    if (s === 'no due' || s === 'due' || s === 'permitted') return s;
                    return 'due';
                  })()}
                  onChange={(e) =>
                    setOverrideMode(
                      selectedStudent,
                      e.target.value as 'no due' | 'due' | 'permitted',
                    )
                  }
                >
                  <option value="due">Due</option>
                  <option value="no due">No Due</option>
                  <option value="permitted">Permitted</option>
                </select>
              </label>
            </div>

            <div className="grid gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-slate-50/70 p-4 sm:grid-cols-2">
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">
                  College
                </p>
                <p className="mt-0.5 font-semibold text-slate-900">
                  {selectedStudent.college || '—'}
                </p>
              </div>
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">
                  Course / Branch
                </p>
                <p className="mt-0.5 font-semibold text-slate-900">
                  {selectedStudent.course || '—'} • {selectedStudent.branch || '—'}
                </p>
              </div>
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">
                  Year / Semester / Section
                </p>
                <p className="mt-0.5 font-semibold text-slate-900">
                  Year {selectedStudent.currentYear || '—'} / Sem{' '}
                  {selectedStudent.currentSemester || '—'}
                  {selectedStudent.section ? ` • Section ${selectedStudent.section}` : ''}
                </p>
              </div>
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">
                  Batch & Student Status
                </p>
                <p className="mt-0.5 font-semibold text-slate-900">
                  {selectedStudent.batch || '—'} • {selectedStudent.studentStatus || '—'}
                </p>
              </div>
            </div>

            <div className="grid gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-white p-4 sm:grid-cols-3">
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">
                  SDMS Fee Status
                </p>
                <p className="mt-1 font-semibold capitalize text-slate-900">
                  {feeStatusOverrideMap[studentRowKey(selectedStudent)]?.feeStatus ||
                    selectedStudent.feeStatus ||
                    '—'}
                </p>
              </div>
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">
                  Permit Ending Date
                </p>
                <p className="mt-1 font-semibold text-slate-900">
                  {feeStatusOverrideMap[studentRowKey(selectedStudent)]?.permitEndingDate ||
                    selectedStudent.permitEndingDate ||
                    '—'}
                </p>
              </div>
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--muted)]">
                  Permit Reason
                </p>
                <p className="mt-1 font-semibold text-slate-900">
                  {feeStatusOverrideMap[studentRowKey(selectedStudent)]?.permitRemarks ||
                    selectedStudent.permitRemarks ||
                    '—'}
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end border-t border-[var(--border)] pt-3">
              <Button variant="secondary" onClick={() => setSelectedStudent(null)}>
                Close
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>

      <Dialog
        open={permitDialogOpen}
        onClose={() => setPermitDialogOpen(false)}
        size="md"
        title="Permit Details"
        description={
          selectedStudent
            ? `Enter permit ending date and reason for ${selectedStudent.studentName} (${selectedStudent.pinNo || selectedStudent.admissionNumber || ''}).`
            : ''
        }
      >
        <div className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-600">Permit Ending Date *</span>
            <input
              type="date"
              value={permitDateInput}
              onChange={(e) => setPermitDateInput(e.target.value)}
              className={selectClass}
              required
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-xs font-medium text-slate-600">Permit Reason *</span>
            <textarea
              rows={3}
              value={permitReasonInput}
              onChange={(e) => setPermitReasonInput(e.target.value)}
              placeholder="e.g. Approved by VP / Dean until date..."
              className="w-full rounded-[var(--radius)] border border-[var(--border)] bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--ring)]"
              required
            />
          </label>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] pt-3">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setPermitDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button type="button" onClick={handleSavePermit}>
              Save Permit
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
