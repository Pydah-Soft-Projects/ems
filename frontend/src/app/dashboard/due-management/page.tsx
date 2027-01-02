'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { PageHeader } from '@/components/ui/PageHeader';
import { Button } from '@/components/ui/Button';
import { Card, CardBody } from '@/components/ui/Card';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/components/ui/Toast';
import type {
  CollegeCondonationConfig,
  CondonationSlab,
  SdmsAcademicYear,
  SdmsCollege,
  SdmsStudent,
  SdmsStudentListResponse,
} from '@/types/sdms';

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

function resolveAttendancePolicy(
  student: SdmsStudent,
  configsByCollegeId: Record<number, CollegeCondonationConfig>,
  collegeIdByName: Record<string, number>,
  overridePercentage?: number | null,
): { detained: boolean; belowMin: boolean; matchedSlab: CondonationSlab | null } {
  const cId =
    student.collegeId ??
    (student.college ? collegeIdByName[student.college.trim().toLowerCase()] : undefined);
  const config = cId != null ? configsByCollegeId[cId] : undefined;
  const pct =
    overridePercentage != null && Number.isFinite(Number(overridePercentage))
      ? Number(overridePercentage)
      : student.attendancePercentage;
  if (!config || pct == null || !Number.isFinite(Number(pct))) {
    return { detained: false, belowMin: false, matchedSlab: null };
  }
  const attendance = Number(pct);
  const sortedSlabs = [...(config.slabs || [])].sort(
    (a, b) => b.minPercent - a.minPercent,
  );
  const lowestMin =
    sortedSlabs.length > 0
      ? sortedSlabs[sortedSlabs.length - 1].minPercent
      : null;
  const detainedLimit =
    config.detainedThreshold != null ? config.detainedThreshold : lowestMin;

  if (
    config.markBelowMinAsDetained &&
    detainedLimit != null &&
    attendance < detainedLimit
  ) {
    return { detained: true, belowMin: true, matchedSlab: null };
  }

  for (const slab of sortedSlabs) {
    if (attendance >= slab.minPercent && attendance < slab.maxPercent) {
      return { detained: false, belowMin: false, matchedSlab: slab };
    }
  }

  const belowMin = lowestMin != null && attendance < lowestMin;
  return { detained: false, belowMin, matchedSlab: null };
}

export default function DueManagementPage() {
  const toast = useToast();
  const [activeTab, setActiveTab] = useState<'dues' | 'config'>('dues');
  const [students, setStudents] = useState<SdmsStudent[]>([]);
  const [loading, setLoading] = useState(true);
  const [studentError, setStudentError] = useState('');
  const [attendanceWarning, setAttendanceWarning] = useState('');
  const [academicYears, setAcademicYears] = useState<SdmsAcademicYear[]>([]);
  const [collegesList, setCollegesList] = useState<SdmsCollege[]>([]);
  const [academicYearFilter, setAcademicYearFilter] = useState('');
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
  const [savingRowKey, setSavingRowKey] = useState<string | null>(null);
  const [permitDialogOpen, setPermitDialogOpen] = useState(false);
  const [permitDateInput, setPermitDateInput] = useState('');
  const [permitReasonInput, setPermitReasonInput] = useState('');
  const [feeStatusOverrideMap, setFeeStatusOverrideMap] = useState<
    Record<
      string,
      { feeStatus: 'due' | 'no due' | 'permitted'; permitEndingDate?: string; permitRemarks?: string }
    >
  >({});
  const [restrictionEnabled, setRestrictionEnabled] = useState(true);
  const [manualDueMap, setManualDueMap] = useState<Record<string, boolean>>({});

  const [savedCondonationMap, setSavedCondonationMap] = useState<
    Record<string, { enabled: boolean; amount: string; paid?: boolean; paidAmount?: string; remarks?: string }>
  >({});

  const [condonationMap, setCondonationMap] = useState<
    Record<string, { enabled: boolean; amount: string; paid?: boolean; paidAmount?: string; remarks?: string }>
  >({});

  const [savedDetainedMap, setSavedDetainedMap] = useState<Record<string, boolean>>({});
  const [savedEditedAttendanceMap, setSavedEditedAttendanceMap] = useState<Record<string, string>>({});
  const [editedAttendanceMap, setEditedAttendanceMap] = useState<Record<string, string>>({});
  const [editingAttendanceStudent, setEditingAttendanceStudent] = useState<SdmsStudent | null>(null);
  const [attendanceDraft, setAttendanceDraft] = useState('');
  const [condonationConfigs, setCondonationConfigs] = useState<CollegeCondonationConfig[]>([]);
  const [configAcademicYearId, setConfigAcademicYearId] = useState('');
  const [configCollegeId, setConfigCollegeId] = useState('');
  const [configSlabs, setConfigSlabs] = useState<
    Array<{ minPercent: string; maxPercent: string; amount: string }>
  >([]);
  const [configMarkDetained, setConfigMarkDetained] = useState(false);
  const [configDetainedThreshold, setConfigDetainedThreshold] = useState('');
  const [savingConfig, setSavingConfig] = useState(false);

  const manualCondonationEditsRef = useRef<Set<string>>(new Set());

  const selectedAcademicYear = useMemo(
    () => academicYears.find((y) => String(y.id) === academicYearFilter) || null,
    [academicYears, academicYearFilter],
  );

  const collegeIdByName = useMemo(() => {
    const map: Record<string, number> = {};
    for (const c of collegesList) {
      if (c.name) map[c.name.trim().toLowerCase()] = c.id;
    }
    return map;
  }, [collegesList]);

  const configsByCollegeId = useMemo(() => {
    const map: Record<number, CollegeCondonationConfig> = {};
    const targetAyId = academicYearFilter ? Number(academicYearFilter) : null;
    for (const cfg of condonationConfigs) {
      if (cfg.collegeId == null) continue;
      if (targetAyId != null && cfg.academicYearId !== targetAyId) continue;
      map[cfg.collegeId] = cfg;
    }
    return map;
  }, [academicYearFilter, condonationConfigs]);

  const hasUnsavedCondonation = useMemo(
    () =>
      JSON.stringify(condonationMap) !== JSON.stringify(savedCondonationMap) ||
      JSON.stringify(editedAttendanceMap) !== JSON.stringify(savedEditedAttendanceMap),
    [condonationMap, editedAttendanceMap, savedCondonationMap, savedEditedAttendanceMap],
  );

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
    const loadMasterOptions = async () => {
      try {
        const [yearsRes, collegesRes, configsRes] = await Promise.all([
          api.getSdmsAcademicYears().catch(() => []),
          api.getSdmsColleges().catch(() => []),
          api.getCondonationConfigs().catch(() => []),
        ]);
        if (!mounted) return;
        if (Array.isArray(yearsRes)) {
          setAcademicYears(yearsRes);
          const now = new Date();
          const curYear = now.getFullYear();
          const curMonth = now.getMonth() + 1;
          const expectedStartYear = curMonth >= 6 ? curYear : curYear - 1;
          const defaultYear =
            yearsRes.find((y) => y.isActive && y.yearLabel.startsWith(`${expectedStartYear}-`)) ||
            yearsRes.find((y) => y.isActive) ||
            yearsRes[0];
          if (defaultYear) {
            setAcademicYearFilter((prev) => prev || String(defaultYear.id));
            setConfigAcademicYearId((prev) => prev || String(defaultYear.id));
          }
        }
        if (Array.isArray(collegesRes)) {
          setCollegesList(collegesRes);
        }
        if (Array.isArray(configsRes)) {
          setCondonationConfigs(configsRes);
        }
      } catch {
        // ignore
      }
    };
    void loadMasterOptions();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    const loadServerOverrides = async () => {
      try {
        const ayId = academicYearFilter ? Number(academicYearFilter) : undefined;
        const sem = semesterFilter ? Number(semesterFilter) : undefined;
        const records = await api.getDueOverrides({
          academicYearId: ayId,
          semester: sem,
        });
        if (!mounted || !Array.isArray(records)) return;
        const nextCondonations: Record<
          string,
          { enabled: boolean; amount: string; paid?: boolean; paidAmount?: string; remarks?: string }
        > = {};
        const nextDetained: Record<string, boolean> = {};
        const nextEditedAttendance: Record<string, string> = {};
        for (const rec of records) {
          if (rec.studentId == null) continue;
          const k = String(rec.studentId);
          if (rec.condonationEnabled) {
            nextCondonations[k] = {
              enabled: true,
              amount: rec.condonationAmount != null ? String(rec.condonationAmount) : '',
              paid: Boolean(rec.condonationPaid),
              paidAmount:
                rec.condonationPaidAmount != null
                  ? String(rec.condonationPaidAmount)
                  : rec.condonationAmount != null
                    ? String(rec.condonationAmount)
                    : '',
              remarks: rec.condonationRemarks || '',
            };
          }
          if (rec.editedAttendancePercentage != null && String(rec.editedAttendancePercentage).trim() !== '') {
            nextEditedAttendance[k] = String(rec.editedAttendancePercentage);
          }
          if (rec.eligibilityStatus === 'detained') {
            nextDetained[k] = true;
          }
        }
        manualCondonationEditsRef.current.clear();
        setSavedCondonationMap(nextCondonations);
        setCondonationMap(nextCondonations);
        setSavedDetainedMap(nextDetained);
        setSavedEditedAttendanceMap(nextEditedAttendance);
        setEditedAttendanceMap(nextEditedAttendance);
      } catch {
        // fallback if overrides endpoint unavailable
      }
    };
    void loadServerOverrides();
    return () => {
      mounted = false;
    };
  }, [academicYearFilter, semesterFilter]);

  const studentRequestFilters = useMemo(() => {
    return {
      college: collegeFilter || undefined,
      course: courseFilter || undefined,
      branch: branchFilter || undefined,
      academicYear: selectedAcademicYear?.yearLabel || undefined,
      currentYear: yearFilter ? Number(yearFilter) : undefined,
      currentSemester: semesterFilter ? Number(semesterFilter) : undefined,
      section: sectionFilter || undefined,
      feeStatus: dueStatusFilter !== 'all' ? dueStatusFilter : undefined,
      excludeAdmissionCancelled: true,
      includeAttendance: Boolean(semesterFilter),
      useAcademicYearBatch: Boolean(selectedAcademicYear?.yearLabel),
      search: search || undefined,
      page: 1,
      limit: semesterFilter ? PAGE_SIZE : 1,
    };
  }, [branchFilter, collegeFilter, courseFilter, dueStatusFilter, search, sectionFilter, selectedAcademicYear?.yearLabel, semesterFilter, yearFilter]);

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
          setAttendanceWarning('');
          setServerTotal(0);
          setServerTotalPages(1);
          setFeeSummary({ noDue: 0, permitted: 0, due: 0, pending: 0 });
        } else {
          setStudents(studentRes.items || []);
          setAttendanceWarning(studentRes.attendanceWarning || '');
          setFeeStatusOverrideMap({});
          setManualDueMap({});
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

  // Auto-apply college condonation slabs and clear stale unpaid condonations
  useEffect(() => {
    if (students.length === 0) return;
    setCondonationMap((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const student of students) {
        const key = studentRowKey(student);
        if (manualCondonationEditsRef.current.has(key)) continue;
        const saved = savedCondonationMap[key];
        if (saved?.paid) continue;

        const rawEdited = editedAttendanceMap[key];
        const editedPct =
          rawEdited !== undefined && rawEdited.trim() !== '' && Number.isFinite(Number(rawEdited))
            ? Number(rawEdited)
            : null;
        const policy = resolveAttendancePolicy(student, configsByCollegeId, collegeIdByName, editedPct);

        if (saved) {
          const cId =
            student.collegeId ??
            (student.college ? collegeIdByName[student.college.trim().toLowerCase()] : undefined);
          const hasConfig = cId != null && configsByCollegeId[cId] != null;
          if (hasConfig && !policy.matchedSlab && Object.prototype.hasOwnProperty.call(next, key)) {
            delete next[key];
            changed = true;
          }
          continue;
        }

        if (policy.matchedSlab) {
          const targetAmt = String(policy.matchedSlab.amount);
          const cur = prev[key];
          if (!cur || !cur.enabled || cur.amount !== targetAmt) {
            next[key] = {
              enabled: true,
              amount: targetAmt,
              paid: Boolean(cur?.paid),
            };
            changed = true;
          }
        } else if (Object.prototype.hasOwnProperty.call(prev, key)) {
          delete next[key];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [collegeIdByName, configsByCollegeId, editedAttendanceMap, savedCondonationMap, students]);

  // Sync config editor when selecting a college + academic year in Configuration tab
  useEffect(() => {
    if (!configCollegeId || !configAcademicYearId) {
      setConfigSlabs([]);
      setConfigMarkDetained(false);
      setConfigDetainedThreshold('');
      return;
    }
    const cid = Number(configCollegeId);
    const ayId = Number(configAcademicYearId);
    const existing = condonationConfigs.find(
      (c) => c.collegeId === cid && c.academicYearId === ayId,
    );
    if (existing) {
      setConfigSlabs(
        existing.slabs.map((s) => ({
          minPercent: String(s.minPercent),
          maxPercent: String(s.maxPercent),
          amount: String(s.amount),
        })),
      );
      setConfigMarkDetained(Boolean(existing.markBelowMinAsDetained));
      setConfigDetainedThreshold(
        existing.detainedThreshold != null ? String(existing.detainedThreshold) : '',
      );
    } else {
      setConfigSlabs([{ minPercent: '', maxPercent: '', amount: '' }]);
      setConfigMarkDetained(false);
      setConfigDetainedThreshold('');
    }
  }, [configAcademicYearId, configCollegeId, condonationConfigs]);

  const collegeOptions = availableFilters.colleges;
  const courseOptions = availableFilters.courses;
  const branchOptions = availableFilters.branches;
  const sectionOptions = availableFilters.sections;

  const filteredStudents = useMemo(() => students, [students]);

  const isStudentDetained = useCallback(
    (student: SdmsStudent) => {
      const key = studentRowKey(student);
      const rawEdited = editedAttendanceMap[key];
      const editedPct =
        rawEdited !== undefined && rawEdited.trim() !== '' && Number.isFinite(Number(rawEdited))
          ? Number(rawEdited)
          : null;
      if (editedPct == null && savedDetainedMap[key]) return true;
      return resolveAttendancePolicy(student, configsByCollegeId, collegeIdByName, editedPct).detained;
    },
    [collegeIdByName, configsByCollegeId, editedAttendanceMap, savedDetainedMap],
  );

  const getEffectiveDueState = useCallback(
    (student: SdmsStudent) => {
      const key = studentRowKey(student);
      if (isStudentDetained(student)) return true;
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
    [condonationMap, feeStatusOverrideMap, isStudentDetained, manualDueMap, restrictionEnabled],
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
        academicYearId: selectedAcademicYear?.id ?? null,
        academicYearLabel: selectedAcademicYear?.yearLabel ?? null,
        semester: semesterFilter ? Number(semesterFilter) : null,
        pinNo: student.pinNo,
        admissionNumber: student.admissionNumber,
        feeStatus: mode,
        permitEndingDate: null,
        permitRemarks: null,
      })
      .then(() => {
        setStudents((prev) =>
          prev.map((s) =>
            s.id === student.id
              ? { ...s, feeStatus: mode, permitEndingDate: null, permitRemarks: null }
              : s,
          ),
        );
        setSelectedStudent((prev) =>
          prev && prev.id === student.id
            ? { ...prev, feeStatus: mode, permitEndingDate: null, permitRemarks: null }
            : prev,
        );
        toast.push(
          `Updated SDMS fee status to ${mode === 'no due' ? 'No Due' : 'Due'}.`,
          'success',
        );
      })
      .catch(() => {
        toast.push('Saved locally; failed to update SDMS fee status.', 'danger');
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
      setStudents((prev) =>
        prev.map((s) =>
          s.id === selectedStudent.id
            ? {
                ...s,
                feeStatus: 'permitted',
                permitEndingDate: permitDateInput.trim(),
                permitRemarks: permitReasonInput.trim(),
              }
            : s,
        ),
      );
      setSelectedStudent((prev) =>
        prev && prev.id === selectedStudent.id
          ? {
              ...prev,
              feeStatus: 'permitted',
              permitEndingDate: permitDateInput.trim(),
              permitRemarks: permitReasonInput.trim(),
            }
          : prev,
      );
      setPermitDialogOpen(false);
      toast.push('Permit date and reason updated in SDMS.', 'success');
    } catch {
      setPermitDialogOpen(false);
      toast.push('Saved locally; failed to update SDMS permit.', 'danger');
    }
  }

  function setCondonationPaid(student: SdmsStudent, paid: boolean) {
    const key = studentRowKey(student);
    manualCondonationEditsRef.current.add(key);
    setCondonationMap((prev) => {
      const current = prev[key] || { enabled: true, amount: '', paid: false };
      return {
        ...prev,
        [key]: {
          ...current,
          paid,
          paidAmount: current.paidAmount ?? current.amount,
        },
      };
    });
  }

  function updateCondonationPaidAmount(student: SdmsStudent, paidAmount: string) {
    const key = studentRowKey(student);
    manualCondonationEditsRef.current.add(key);
    setCondonationMap((prev) => {
      const current = prev[key] || { enabled: true, amount: '', paid: false };
      return {
        ...prev,
        [key]: {
          ...current,
          paidAmount,
        },
      };
    });
  }

  function updateCondonationRemarks(student: SdmsStudent, remarks: string) {
    const key = studentRowKey(student);
    manualCondonationEditsRef.current.add(key);
    setCondonationMap((prev) => {
      const current = prev[key] || { enabled: true, amount: '', paid: false };
      return {
        ...prev,
        [key]: {
          ...current,
          remarks,
        },
      };
    });
  }

  function applyEditedAttendance(student: SdmsStudent, rawValue: string) {
    const key = studentRowKey(student);
    const trimmed = rawValue.trim();
    if (trimmed !== '') {
      const num = Number(trimmed);
      if (!Number.isFinite(num) || num < 0 || num > 100) {
        toast.push('Attendance percentage must be between 0 and 100.', 'danger');
        return;
      }
    }
    const nextPct = trimmed !== '' ? Math.round(Number(trimmed) * 10) / 10 : null;
    setEditedAttendanceMap((prev) => {
      const next = { ...prev };
      if (nextPct == null) {
        delete next[key];
      } else {
        next[key] = String(nextPct);
      }
      return next;
    });
    const policy = resolveAttendancePolicy(student, configsByCollegeId, collegeIdByName, nextPct);
    setCondonationMap((prev) => {
      const cur = prev[key];
      const next = { ...prev };
      if (policy.matchedSlab) {
        const amt = String(policy.matchedSlab.amount);
        next[key] = {
          enabled: true,
          amount: amt,
          paid: Boolean(cur?.paid),
          paidAmount: cur?.paid ? (cur.paidAmount ?? amt) : amt,
          remarks: cur?.remarks ?? '',
        };
      } else {
        delete next[key];
      }
      return next;
    });
    setEditingAttendanceStudent(null);
    setAttendanceDraft('');
  }

  async function handleSaveCondonation() {
    if (students.length === 0) return;

    for (const student of students) {
      const key = studentRowKey(student);
      const condonation = condonationMap[key];
      if (!condonation?.enabled || !condonation.paid || condonation.amount.trim() === '') {
        continue;
      }
      const slabAmt = Number(condonation.amount);
      const rawPaid = (condonation.paidAmount ?? condonation.amount).trim();
      const paidAmt = rawPaid === '' ? slabAmt : Number(rawPaid);
      if (!Number.isFinite(paidAmt) || paidAmt < 0) {
        toast.push(
          `Invalid paid amount for ${student.studentName} (${student.pinNo || student.admissionNumber || ''}).`,
          'danger',
        );
        return;
      }
      if (paidAmt < slabAmt && !(condonation.remarks || '').trim()) {
        toast.push(
          `Remarks are mandatory for ${student.studentName} (${student.pinNo || student.admissionNumber || ''}) because paid ₹${paidAmt} is less than ₹${slabAmt}.`,
          'danger',
        );
        return;
      }
    }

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
        academicYearId: selectedAcademicYear?.id ?? null,
        academicYearLabel: selectedAcademicYear?.yearLabel ?? null,
        semester: semesterFilter ? Number(semesterFilter) : null,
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
        condonationPaidAmount:
          condonation?.enabled &&
          (condonation.paidAmount ?? condonation.amount ?? '').trim() !== ''
            ? Number(condonation.paidAmount ?? condonation.amount)
            : null,
        condonationRemarks:
          condonation?.enabled && condonation.remarks?.trim()
            ? condonation.remarks.trim()
            : null,
        editedAttendancePercentage:
          editedAttendanceMap[key] !== undefined && editedAttendanceMap[key].trim() !== ''
            ? Number(editedAttendanceMap[key])
            : null,
        isDetained: isStudentDetained(student),
      };
    });

    if (typeof window !== 'undefined') {
      window.localStorage.setItem(CONDONATION_STORAGE_KEY, JSON.stringify(condonationMap));
    }

    try {
      await api.saveDueOverridesBulk(itemsToSave);
      manualCondonationEditsRef.current.clear();
      setSavedCondonationMap(condonationMap);
      setSavedEditedAttendanceMap(editedAttendanceMap);
      const nextDetained: Record<string, boolean> = {};
      for (const s of students) {
        if (isStudentDetained(s)) {
          nextDetained[studentRowKey(s)] = true;
        }
      }
      setSavedDetainedMap(nextDetained);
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

  async function handleSaveSingleStudentCondonation(student: SdmsStudent) {
    const key = studentRowKey(student);
    const condonation = condonationMap[key];
    if (!condonation?.enabled || condonation.amount.trim() === '') return;

    if (condonation.paid) {
      const slabAmt = Number(condonation.amount);
      const rawPaid = (condonation.paidAmount ?? condonation.amount).trim();
      const paidAmt = rawPaid === '' ? slabAmt : Number(rawPaid);
      if (!Number.isFinite(paidAmt) || paidAmt < 0) {
        toast.push(
          `Invalid paid amount for ${student.studentName} (${student.pinNo || student.admissionNumber || ''}).`,
          'danger',
        );
        return;
      }
      if (paidAmt < slabAmt && !(condonation.remarks || '').trim()) {
        toast.push(
          `Remarks are mandatory for ${student.studentName} (${student.pinNo || student.admissionNumber || ''}) because paid ₹${paidAmt} is less than ₹${slabAmt}.`,
          'danger',
        );
        return;
      }
    }

    const feeOverride = feeStatusOverrideMap[key];
    const effectiveFeeStatus =
      feeOverride?.feeStatus ??
      (student.feeStatus ? String(student.feeStatus).trim().toLowerCase() : null);
    const effectivePermitDate =
      feeOverride?.permitEndingDate ?? student.permitEndingDate ?? null;
    const effectivePermitRemarks =
      feeOverride?.permitRemarks ?? student.permitRemarks ?? null;

    setSavingRowKey(key);
    try {
      await api.saveDueOverride({
        studentId: student.id,
        academicYearId: selectedAcademicYear?.id ?? null,
        academicYearLabel: selectedAcademicYear?.yearLabel ?? null,
        semester: semesterFilter ? Number(semesterFilter) : null,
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
        condonationPaidAmount:
          condonation?.enabled &&
          (condonation.paidAmount ?? condonation.amount ?? '').trim() !== ''
            ? Number(condonation.paidAmount ?? condonation.amount)
            : null,
        condonationRemarks:
          condonation?.enabled && condonation.remarks?.trim()
            ? condonation.remarks.trim()
            : null,
        editedAttendancePercentage:
          editedAttendanceMap[key] !== undefined && editedAttendanceMap[key].trim() !== ''
            ? Number(editedAttendanceMap[key])
            : null,
        isDetained: isStudentDetained(student),
      });

      manualCondonationEditsRef.current.delete(key);
      setSavedCondonationMap((prev) => ({
        ...prev,
        [key]: { ...condonation },
      }));
      setSavedEditedAttendanceMap((prev) => {
        const next = { ...prev };
        if (editedAttendanceMap[key] !== undefined) {
          next[key] = editedAttendanceMap[key];
        } else {
          delete next[key];
        }
        return next;
      });
      toast.push(`Saved condonation for ${student.studentName}.`, 'success');
    } catch {
      toast.push(`Failed to save condonation for ${student.studentName}.`, 'danger');
    } finally {
      setSavingRowKey(null);
    }
  }

  function addConfigSlab() {
    setConfigSlabs((prev) => [...prev, { minPercent: '', maxPercent: '', amount: '' }]);
  }

  function removeConfigSlab(index: number) {
    setConfigSlabs((prev) => prev.filter((_, idx) => idx !== index));
  }

  function updateConfigSlab(
    index: number,
    field: 'minPercent' | 'maxPercent' | 'amount',
    value: string,
  ) {
    setConfigSlabs((prev) =>
      prev.map((slab, idx) => (idx === index ? { ...slab, [field]: value } : slab)),
    );
  }

  async function handleSaveCondonationConfig() {
    if (!configAcademicYearId) {
      toast.push('Please select an academic year.', 'danger');
      return;
    }
    if (!configCollegeId) {
      toast.push('Please select a college.', 'danger');
      return;
    }
    const parsedSlabs: CondonationSlab[] = [];
    for (let i = 0; i < configSlabs.length; i++) {
      const row = configSlabs[i];
      if (
        row.minPercent.trim() === '' &&
        row.maxPercent.trim() === '' &&
        row.amount.trim() === ''
      ) {
        continue;
      }
      const minPercent = Number(row.minPercent);
      const maxPercent = Number(row.maxPercent);
      const amount = Number(row.amount);
      if (!Number.isFinite(minPercent) || minPercent < 0 || minPercent > 100) {
        toast.push(`Slab #${i + 1}: Min % must be between 0 and 100.`, 'danger');
        return;
      }
      if (!Number.isFinite(maxPercent) || maxPercent <= minPercent || maxPercent > 100) {
        toast.push(`Slab #${i + 1}: Max % must be greater than Min % and at most 100.`, 'danger');
        return;
      }
      if (!Number.isFinite(amount) || amount < 0) {
        toast.push(`Slab #${i + 1}: Amount must be 0 or greater.`, 'danger');
        return;
      }
      parsedSlabs.push({ minPercent, maxPercent, amount });
    }

    let detainedThreshold: number | null = null;
    if (configDetainedThreshold.trim() !== '') {
      const val = Number(configDetainedThreshold);
      if (!Number.isFinite(val) || val < 0 || val > 100) {
        toast.push('Detained threshold % must be between 0 and 100.', 'danger');
        return;
      }
      detainedThreshold = val;
    }

    const cid = Number(configCollegeId);
    const ayId = Number(configAcademicYearId);
    const collegeObj = collegesList.find((c) => c.id === cid);
    const ayObj = academicYears.find((y) => y.id === ayId);

    setSavingConfig(true);
    try {
      const saved = await api.saveCondonationConfig({
        collegeId: cid,
        collegeName: collegeObj?.name,
        academicYearId: ayId,
        academicYearLabel: ayObj?.yearLabel,
        slabs: parsedSlabs,
        markBelowMinAsDetained: configMarkDetained,
        detainedThreshold,
      });
      setCondonationConfigs((prev) => {
        const filtered = prev.filter(
          (c) => !(c.collegeId === cid && c.academicYearId === ayId),
        );
        return [...filtered, saved].sort((a, b) =>
          a.collegeName.localeCompare(b.collegeName),
        );
      });
      toast.push(
        `Saved condonation configuration for ${collegeObj?.name || 'college'} (${ayObj?.yearLabel || ''}).`,
        'success',
      );
    } catch (err) {
      toast.push(
        err instanceof Error ? err.message : 'Failed to save condonation configuration.',
        'danger',
      );
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleDeleteCondonationConfig(collegeId: number, academicYearId: number) {
    try {
      await api.deleteCondonationConfig(collegeId, academicYearId);
      setCondonationConfigs((prev) =>
        prev.filter((c) => !(c.collegeId === collegeId && c.academicYearId === academicYearId)),
      );
      if (Number(configCollegeId) === collegeId && Number(configAcademicYearId) === academicYearId) {
        setConfigSlabs([{ minPercent: '', maxPercent: '', amount: '' }]);
        setConfigMarkDetained(false);
        setConfigDetainedThreshold('');
      }
      toast.push('Removed condonation configuration.', 'success');
    } catch (err) {
      toast.push(
        err instanceof Error ? err.message : 'Failed to remove configuration.',
        'danger',
      );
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
        title="Dues and Condonations"
        description="Review student fee dues, semester attendance percentages, and college-wise condonation slabs for examination eligibility."
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <div className="inline-flex rounded-[var(--radius)] border border-[var(--border)] bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setActiveTab('dues')}
                className={`rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition ${
                  activeTab === 'dues'
                    ? 'bg-[var(--primary)] text-white shadow-sm'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
              >
                Dues & Condonations
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('config')}
                className={`rounded-[var(--radius-sm)] px-3 py-1.5 text-xs font-semibold transition ${
                  activeTab === 'config'
                    ? 'bg-[var(--primary)] text-white shadow-sm'
                    : 'text-slate-700 hover:text-slate-900'
                }`}
              >
                Condonation Configuration
              </button>
            </div>
            {activeTab === 'dues' ? (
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
            ) : null}
          </div>
        }
      />

      {activeTab === 'config' ? (
        <div className="space-y-6">
          <Card>
            <CardBody className="space-y-5">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  College-wise Condonation & Detained Configuration
                </h2>
                <p className="mt-1 text-xs text-[var(--muted)]">
                  Configure attendance percentage slabs and condonation fee amounts per college. Students falling into a slab will automatically have condonation enabled with that amount.
                </p>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-600">Academic Year *</span>
                  <select
                    className={selectClass}
                    value={configAcademicYearId}
                    onChange={(e) => setConfigAcademicYearId(e.target.value)}
                  >
                    <option value="">Choose an academic year...</option>
                    {academicYears.map((ay) => (
                      <option key={ay.id} value={String(ay.id)}>
                        {ay.yearLabel}{ay.isActive ? ' (Active)' : ''}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1.5">
                  <span className="text-xs font-medium text-slate-600">Select College *</span>
                  <select
                    className={selectClass}
                    value={configCollegeId}
                    onChange={(e) => setConfigCollegeId(e.target.value)}
                  >
                    <option value="">Choose a college...</option>
                    {collegesList.map((college) => (
                      <option key={college.id} value={String(college.id)}>
                        {college.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {configCollegeId && configAcademicYearId ? (
                <div className="space-y-5 border-t border-[var(--border)] pt-5">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        Attendance Percentage Slabs
                      </h3>
                      <p className="text-xs text-[var(--muted)]">
                        Example: 65% to 70% → ₹2000, 55% to 65% → ₹3000.
                      </p>
                    </div>
                    <Button type="button" size="sm" variant="secondary" onClick={addConfigSlab}>
                      + Add Slab
                    </Button>
                  </div>

                  {configSlabs.length === 0 ? (
                    <p className="text-xs text-[var(--muted)]">
                      No slabs added yet. Click &quot;+ Add Slab&quot; to add an attendance range.
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {configSlabs.map((slab, index) => (
                        <div
                          key={index}
                          className="grid items-end gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-slate-50/70 p-3 sm:grid-cols-4"
                        >
                          <label className="block space-y-1">
                            <span className="text-xs font-medium text-slate-600">Min Attendance (%)</span>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step="0.1"
                              value={slab.minPercent}
                              onChange={(e) => updateConfigSlab(index, 'minPercent', e.target.value)}
                              placeholder="e.g. 65"
                              className={selectClass}
                            />
                          </label>
                          <label className="block space-y-1">
                            <span className="text-xs font-medium text-slate-600">Max Attendance (%)</span>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              step="0.1"
                              value={slab.maxPercent}
                              onChange={(e) => updateConfigSlab(index, 'maxPercent', e.target.value)}
                              placeholder="e.g. 70"
                              className={selectClass}
                            />
                          </label>
                          <label className="block space-y-1">
                            <span className="text-xs font-medium text-slate-600">Condonation Amount (₹)</span>
                            <input
                              type="number"
                              min={0}
                              step="1"
                              value={slab.amount}
                              onChange={(e) => updateConfigSlab(index, 'amount', e.target.value)}
                              placeholder="e.g. 2000"
                              className={selectClass}
                            />
                          </label>
                          <div className="flex justify-end">
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              onClick={() => removeConfigSlab(index)}
                            >
                              Remove
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="space-y-3 rounded-[var(--radius)] border border-[var(--border)] bg-rose-50/40 p-4">
                    <label className="flex cursor-pointer items-center gap-2.5 text-sm font-semibold text-slate-900">
                      <input
                        type="checkbox"
                        checked={configMarkDetained}
                        onChange={(e) => setConfigMarkDetained(e.target.checked)}
                        className="h-4 w-4 rounded border-slate-300 text-[var(--primary)] focus:ring-[var(--ring)]"
                      />
                      Mark students below minimum attendance as Detained
                    </label>
                    {configMarkDetained ? (
                      <div className="max-w-xs space-y-1 pl-6">
                        <label className="block text-xs font-medium text-slate-600">
                          Detained below (%)
                        </label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          step="0.1"
                          value={configDetainedThreshold}
                          onChange={(e) => setConfigDetainedThreshold(e.target.value)}
                          placeholder="Defaults to lowest slab Min %"
                          className={selectClass}
                        />
                        <p className="text-[11px] text-[var(--muted)]">
                          Students strictly below this percentage will be marked Detained and blocked from applying.
                        </p>
                      </div>
                    ) : null}
                  </div>

                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      onClick={handleSaveCondonationConfig}
                      disabled={savingConfig}
                    >
                      {savingConfig ? 'Saving...' : 'Save Configuration'}
                    </Button>
                  </div>
                </div>
              ) : null}
            </CardBody>
          </Card>

          {condonationConfigs.length > 0 ? (
            <Card>
              <CardBody className="space-y-3">
                <h3 className="text-sm font-semibold text-slate-900">
                  Saved College Configurations
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-slate-50 text-[0.6875rem] uppercase tracking-wide text-[var(--muted)]">
                        <th className="px-4 py-2.5 font-semibold">College</th>
                        <th className="px-4 py-2.5 font-semibold">Academic Year</th>
                        <th className="px-4 py-2.5 font-semibold">Slabs</th>
                        <th className="px-4 py-2.5 font-semibold">Detained Rule</th>
                        <th className="px-4 py-2.5 font-semibold text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {condonationConfigs.map((cfg) => (
                        <tr
                          key={`${cfg.collegeId ?? cfg.collegeName}-${cfg.academicYearId ?? 'all'}`}
                          className="border-b border-[var(--border)] last:border-b-0"
                        >
                          <td className="px-4 py-3 font-semibold text-slate-900">
                            {cfg.collegeName}
                          </td>
                          <td className="px-4 py-3 text-xs font-medium text-slate-700">
                            {cfg.academicYearLabel || '—'}
                          </td>
                          <td className="px-4 py-3 text-xs text-slate-700">
                            {cfg.slabs.length === 0 ? (
                              <span className="text-[var(--muted)]">No slabs</span>
                            ) : (
                              <div className="flex flex-wrap gap-1.5">
                                {cfg.slabs.map((s, idx) => (
                                  <span
                                    key={idx}
                                    className="inline-flex rounded-full bg-slate-100 px-2.5 py-0.5 font-medium text-slate-800"
                                  >
                                    {s.minPercent}% – {s.maxPercent}%: ₹{s.amount.toLocaleString('en-IN')}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-3 text-xs">
                            {cfg.markBelowMinAsDetained ? (
                              <span className="inline-flex rounded-full bg-rose-100 px-2.5 py-0.5 font-semibold text-rose-700">
                                Detained &lt;{' '}
                                {cfg.detainedThreshold != null
                                  ? `${cfg.detainedThreshold}%`
                                  : cfg.slabs.length > 0
                                    ? `${cfg.slabs[cfg.slabs.length - 1].minPercent}%`
                                    : '—'}
                              </span>
                            ) : (
                              <span className="text-[var(--muted)]">Off</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex gap-2">
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  if (cfg.collegeId != null) setConfigCollegeId(String(cfg.collegeId));
                                  if (cfg.academicYearId != null) setConfigAcademicYearId(String(cfg.academicYearId));
                                }}
                              >
                                Edit
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  if (cfg.collegeId != null && cfg.academicYearId != null) {
                                    void handleDeleteCondonationConfig(cfg.collegeId, cfg.academicYearId);
                                  }
                                }}
                              >
                                Delete
                              </Button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </CardBody>
            </Card>
          ) : null}
        </div>
      ) : (
        <>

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
          <div className="grid gap-3 xl:grid-cols-7">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-600">Academic Year</span>
              <select
                className={selectClass}
                value={academicYearFilter}
                onChange={(event) => {
                  setAcademicYearFilter(event.target.value);
                  setCurrentPage(1);
                }}
              >
                <option value="">All academic years</option>
                {academicYears.map((ay) => (
                  <option key={ay.id} value={String(ay.id)}>
                    {ay.yearLabel}{ay.isActive ? ' (Active)' : ''}
                  </option>
                ))}
              </select>
            </label>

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
          {attendanceWarning ? (
            <div className="border-b border-amber-200 bg-amber-50 px-6 py-3 text-xs text-amber-800">
              Attendance notice: {attendanceWarning}
            </div>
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
                    <th className="px-5 py-3 font-semibold">Attendance</th>
                    <th className="px-5 py-3 font-semibold">SDMS Fee Status</th>
                    <th className="px-5 py-3 font-semibold">Condonation</th>
                    <th className="px-5 py-3 font-semibold">Permitted or Not</th>
                    <th className="px-5 py-3 font-semibold">Eligibility</th>
                  </tr>
                </thead>
                <tbody>
                  {paginatedStudents.map((student) => {
                    const key = studentRowKey(student);
                    const detained = isStudentDetained(student);
                    const hasDue = detained || (restrictionEnabled ? getEffectiveDueState(student) : false);
                    const condonation = condonationMap[key] || { enabled: false, amount: '' };
                    const rawEditedAtt = editedAttendanceMap[key];
                    const hasEditedAtt =
                      rawEditedAtt !== undefined &&
                      rawEditedAtt.trim() !== '' &&
                      Number.isFinite(Number(rawEditedAtt));
                    const editedAttNum = hasEditedAtt ? Number(rawEditedAtt) : null;
                    const policy = resolveAttendancePolicy(
                      student,
                      configsByCollegeId,
                      collegeIdByName,
                      editedAttNum,
                    );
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
                          {(() => {
                            const ayMatch = selectedAcademicYear?.yearLabel?.match(/^(\d{4})/);
                            const ayStart = ayMatch ? Number(ayMatch[1]) : null;
                            const batchNum = student.batch ? Number(student.batch) : null;
                            const displayYear =
                              ayStart && batchNum && Number.isFinite(batchNum)
                                ? ayStart - batchNum + 1
                                : student.currentYear;
                            const displaySem = semesterFilter || student.currentSemester;
                            return (
                              <p className="mt-0.5 text-[0.6875rem] text-[var(--muted)]">
                                Y{displayYear || '—'} / S{displaySem || '—'}
                                {student.batch ? ` • Batch: ${student.batch}` : ''}
                              </p>
                            );
                          })()}
                        </td>
                        <td className="px-5 py-4 align-top">
                          <div className="space-y-1">
                            <div className="flex items-center gap-1.5">
                              {hasEditedAtt ? (
                                <span
                                  className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                                    detained || policy.belowMin
                                      ? 'bg-rose-100 text-rose-700'
                                      : policy.matchedSlab
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-emerald-100 text-emerald-700'
                                  }`}
                                >
                                  {editedAttNum}%
                                </span>
                              ) : student.attendancePercentage != null ? (
                                <span
                                  className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                                    detained || policy.belowMin
                                      ? 'bg-rose-100 text-rose-700'
                                      : policy.matchedSlab
                                        ? 'bg-amber-100 text-amber-800'
                                        : 'bg-emerald-100 text-emerald-700'
                                  }`}
                                >
                                  {student.attendancePercentage}%
                                </span>
                              ) : (
                                <span className="text-xs text-[var(--muted)]">—</span>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingAttendanceStudent(student);
                                  setAttendanceDraft(
                                    hasEditedAtt
                                      ? String(editedAttNum)
                                      : student.attendancePercentage != null
                                        ? String(student.attendancePercentage)
                                        : '',
                                  );
                                }}
                                title="Edit attendance percentage"
                                aria-label={`Edit attendance for ${student.studentName}`}
                                className="inline-flex h-6 w-6 items-center justify-center rounded-md text-slate-400 transition hover:bg-slate-100 hover:text-[var(--primary)]"
                              >
                                <svg
                                  xmlns="http://www.w3.org/2000/svg"
                                  viewBox="0 0 20 20"
                                  fill="currentColor"
                                  className="h-3.5 w-3.5"
                                >
                                  <path d="m5.433 13.917 1.262-3.155A4 4 0 0 1 7.58 9.42l6.92-6.918a2.121 2.121 0 0 1 3 3l-6.92 6.918c-.383.383-.84.685-1.343.886l-3.154 1.262a.5.5 0 0 1-.65-.65Z" />
                                  <path d="M3.5 5.75c0-.69.56-1.25 1.25-1.25H10A.75.75 0 0 0 10 3H4.75A2.75 2.75 0 0 0 2 5.75v9.5A2.75 2.75 0 0 0 4.75 18h9.5A2.75 2.75 0 0 0 17 15.25V10a.75.75 0 0 0-1.5 0v5.25c0 .69-.56 1.25-1.25 1.25h-9.5c-.69 0-1.25-.56-1.25-1.25v-9.5Z" />
                                </svg>
                              </button>
                            </div>
                            {hasEditedAtt ? (
                              <p className="text-[11px] text-[var(--muted)]">
                                Original:{' '}
                                {student.attendancePercentage != null
                                  ? `${student.attendancePercentage}%`
                                  : '—'}
                                {student.attendancePresent != null && student.attendanceTotal != null
                                  ? ` (${student.attendancePresent}/${student.attendanceTotal})`
                                  : ''}
                              </p>
                            ) : student.attendancePresent != null && student.attendanceTotal != null ? (
                              <p className="text-[0.6875rem] text-[var(--muted)]">
                                {student.attendancePresent} / {student.attendanceTotal}
                              </p>
                            ) : null}
                          </div>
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
                          {condonation.enabled && condonation.amount.trim() !== '' ? (
                            <span className="inline-flex rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800 border border-amber-200">
                              ₹{Number(condonation.amount).toLocaleString('en-IN')}
                            </span>
                          ) : (
                            <span className="text-xs text-[var(--muted)]">—</span>
                          )}
                        </td>
                        <td className="px-5 py-4 align-top">
                          {condonation.enabled && condonation.amount.trim() !== '' ? (
                            <div className="flex flex-col gap-1.5">
                              <input
                                type="checkbox"
                                checked={Boolean(condonation.paid)}
                                onChange={(e) => setCondonationPaid(student, e.target.checked)}
                                aria-label={`Permitted or paid for ${student.studentName}`}
                                className="h-4 w-4 cursor-pointer rounded border-slate-300 text-emerald-600 focus:ring-[var(--ring)]"
                              />
                              {condonation.paid ? (
                                (() => {
                                  const slabAmt = Number(condonation.amount);
                                  const rawPaid = (condonation.paidAmount ?? condonation.amount).trim();
                                  const paidAmt = rawPaid === '' ? slabAmt : Number(rawPaid);
                                  const remarksRequired =
                                    Number.isFinite(paidAmt) && paidAmt < slabAmt;
                                  const remarksMissing =
                                    remarksRequired && !(condonation.remarks || '').trim();
                                  return (
                                    <div className="flex flex-col gap-1.5">
                                      <input
                                        type="number"
                                        min={0}
                                        step="1"
                                        value={condonation.paidAmount ?? condonation.amount}
                                        onChange={(e) =>
                                          updateCondonationPaidAmount(student, e.target.value)
                                        }
                                        placeholder="Paid ₹"
                                        title="Actual paid amount (e.g. after Principal concession)"
                                        aria-label={`Paid amount for ${student.studentName}`}
                                        className="h-8 w-28 rounded-[var(--radius-sm)] border border-[var(--border)] bg-white px-2 text-xs font-semibold text-slate-900 outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--ring)]"
                                      />
                                      <input
                                        type="text"
                                        value={condonation.remarks ?? ''}
                                        onChange={(e) =>
                                          updateCondonationRemarks(student, e.target.value)
                                        }
                                        required={remarksRequired}
                                        placeholder={
                                          remarksRequired
                                            ? 'Remarks * (required for concession)'
                                            : 'Remarks (optional)'
                                        }
                                        aria-label={`Payment remarks for ${student.studentName}`}
                                        className={`h-7 w-full min-w-[180px] rounded-[var(--radius-sm)] border bg-white px-2 text-[11px] text-slate-700 outline-none focus:ring-2 focus:ring-[var(--ring)] ${
                                          remarksMissing
                                            ? 'border-rose-400 focus:border-rose-500'
                                            : 'border-[var(--border)] focus:border-[var(--primary)]'
                                        }`}
                                      />
                                      <button
                                        type="button"
                                        disabled={savingRowKey === key || savingAll}
                                        onClick={() => handleSaveSingleStudentCondonation(student)}
                                        className="self-start rounded-[var(--radius-sm)] bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-50"
                                      >
                                        {savingRowKey === key ? 'Saving...' : 'Save'}
                                      </button>
                                    </div>
                                  );
                                })()
                              ) : null}
                            </div>
                          ) : (
                            <span className="text-xs text-[var(--muted)]">—</span>
                          )}
                        </td>
                        <td className="px-5 py-4 align-top">
                          <span
                            className={`inline-flex rounded-full px-2.5 py-1 text-[0.6875rem] font-semibold ${
                              detained
                                ? 'bg-rose-600 text-white'
                                : hasDue
                                  ? 'bg-rose-100 text-rose-700'
                                  : 'bg-emerald-100 text-emerald-700'
                            }`}
                          >
                            {detained ? 'Detained' : hasDue ? 'Blocked' : 'Eligible'}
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
      <Dialog
        open={Boolean(editingAttendanceStudent)}
        onClose={() => {
          setEditingAttendanceStudent(null);
          setAttendanceDraft('');
        }}
        size="sm"
        title="Edit Attendance Percentage"
        description={
          editingAttendanceStudent
            ? `${editingAttendanceStudent.studentName} (${editingAttendanceStudent.pinNo || editingAttendanceStudent.admissionNumber || ''})`
            : ''
        }
      >
        {editingAttendanceStudent ? (
          <div className="space-y-4">
            <div className="rounded-[var(--radius)] border border-[var(--border)] bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700">
              <span className="font-medium text-slate-500">Original Attendance: </span>
              <span className="font-semibold text-slate-900">
                {editingAttendanceStudent.attendancePercentage != null
                  ? `${editingAttendanceStudent.attendancePercentage}%`
                  : '—'}
              </span>
              {editingAttendanceStudent.attendancePresent != null &&
              editingAttendanceStudent.attendanceTotal != null ? (
                <span className="ml-1 text-[var(--muted)]">
                  ({editingAttendanceStudent.attendancePresent} /{' '}
                  {editingAttendanceStudent.attendanceTotal})
                </span>
              ) : null}
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-600">
                Edited Attendance (%)
              </span>
              <input
                type="number"
                min={0}
                max={100}
                step="0.1"
                value={attendanceDraft}
                onChange={(e) => setAttendanceDraft(e.target.value)}
                placeholder="e.g. 68.5"
                className={selectClass}
                autoFocus
              />
              <p className="text-[11px] text-[var(--muted)]">
                Condonation slab and eligibility will be calculated using this edited percentage.
              </p>
            </label>

            <div className="flex items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
              <div>
                {editedAttendanceMap[studentRowKey(editingAttendanceStudent)] ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => applyEditedAttendance(editingAttendanceStudent, '')}
                  >
                    Reset to Original
                  </Button>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setEditingAttendanceStudent(null);
                    setAttendanceDraft('');
                  }}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={() => applyEditedAttendance(editingAttendanceStudent, attendanceDraft)}
                >
                  Apply
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </Dialog>
        </>
      )}
    </div>
  );
}
