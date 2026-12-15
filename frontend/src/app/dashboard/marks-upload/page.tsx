'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import {
  CourseCategoryType,
  MarksNotificationResponse,
  MarksTabType,
  NotificationStudentItem,
  NotificationSubjectItem,
  ParsedMarkRow,
  SemesterSubjectDetail,
  SemesterTotalMarksResponse,
} from '@/types/marks-upload';
import { Regulation } from '@/types/regulation';
import { SdmsBranch, SdmsCollege, SdmsCourse } from '@/types/sdms';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadingBlock } from '@/components/ui/Spinner';
import { FileUploadZone } from '@/components/marks-upload/FileUploadZone';
import { MarksPreviewGrid } from '@/components/marks-upload/MarksPreviewGrid';
import { useToast } from '@/components/ui/Toast';
import { getStoredUser } from '@/lib/auth';
import { can } from '@/lib/permissions';

type SubjectTypeFilter = '' | 'THEORY' | 'LAB' | 'ALL';

interface EditableBreakdownRow {
  rollNumber: string;
  studentName: string;
  components: Record<string, string>; // assessmentId -> string value
  internalMarks: string;
  externalMarks: string;
  isAbsent: boolean;
  internalSource?: string | null;
}

function isSubjectLab(sub: { type?: string; code?: string }): boolean {
  const t = String(sub.type || '').toUpperCase();
  const c = String(sub.code || '').toUpperCase();
  return t.includes('LAB') || t.includes('PRACTICAL') || t === 'P' || c.endsWith('L') || c.endsWith('P');
}

export default function MarksUploadPage() {
  const toast = useToast();
  const user = getStoredUser();
  const canUpload = can(user, ['marks:upload', 'exams:results', 'exams:write']);

  // Master Data
  const [regulations, setRegulations] = useState<Regulation[]>([]);
  const [colleges, setColleges] = useState<SdmsCollege[]>([]);
  const [courses, setCourses] = useState<SdmsCourse[]>([]);
  const [branches, setBranches] = useState<SdmsBranch[]>([]);
  const [notifications, setNotifications] = useState<MarksNotificationResponse>({ exams: [], revaluations: [] });
  const [loadingMaster, setLoadingMaster] = useState(true);

  // Cascading Scope Filters (All start unselected; data loads only when all 7 are selected)
  const [selectedRegulationId, setSelectedRegulationId] = useState<number | null>(null);
  const [selectedBatch, setSelectedBatch] = useState<string>('');
  const [selectedCollege, setSelectedCollege] = useState<string>('Pydah College of Engineering');
  const [selectedCourse, setSelectedCourse] = useState<string>('');
  const [selectedBranch, setSelectedBranch] = useState<string>('');
  const [selectedYearOfStudy, setSelectedYearOfStudy] = useState<number | ''>('');
  const [selectedSemester, setSelectedSemester] = useState<number | ''>('');
  const [selectedSubjectType, setSelectedSubjectType] = useState<SubjectTypeFilter>('');

  const isScopeComplete = Boolean(
    selectedRegulationId &&
      selectedBatch &&
      selectedCourse &&
      selectedBranch &&
      selectedYearOfStudy &&
      selectedSemester &&
      selectedSubjectType
  );

  // Ledger & Subject State
  const [ledgerData, setLedgerData] = useState<SemesterTotalMarksResponse | null>(null);
  const [loadingLedger, setLoadingLedger] = useState(false);
  const [selectedSubjectCode, setSelectedSubjectCode] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');

  // Editable Component & Marks State keyed by `${rollNumber}` for the active subject
  const [editedRows, setEditedRows] = useState<Record<string, EditableBreakdownRow>>({});
  const [isSaving, setIsSaving] = useState(false);

  // Excel / PDF Upload Panel State
  const [showUploadPanel, setShowUploadPanel] = useState(false);
  const [uploadTab, setUploadTab] = useState<MarksTabType>('RESULT');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parsedRows, setParsedRows] = useState<ParsedMarkRow[]>([]);

  // 1. Load Master Data (Regulations, Colleges, Notifications)
  useEffect(() => {
    let mounted = true;
    async function loadMaster() {
      setLoadingMaster(true);
      try {
        const [regData, examData, collegeList] = await Promise.all([
          api.getRegulations().catch(() => []),
          api.getMarksNotifications().catch(() => ({ exams: [], revaluations: [] })),
          api.getSdmsColleges(false).catch(() => []),
        ]);
        if (!mounted) return;
        setRegulations(regData || []);
        setNotifications(examData || { exams: [], revaluations: [] });
        if (collegeList && collegeList.length > 0) {
          setColleges(collegeList);
          setSelectedCollege(collegeList[0].name);
        }
      } catch (err) {
        if (mounted) {
          setErrorMsg(err instanceof ApiError ? err.message : 'Failed to load master configuration.');
        }
      } finally {
        if (mounted) setLoadingMaster(false);
      }
    }
    void loadMaster();
    return () => {
      mounted = false;
    };
  }, []);

  // 2. Load Courses for College
  useEffect(() => {
    let mounted = true;
    async function loadCourses() {
      const activeCol = colleges.find(
        (c) => c.name.toLowerCase() === selectedCollege.toLowerCase() || String(c.id) === selectedCollege
      );
      if (activeCol?.id) {
        try {
          const list = await api.getSdmsCourses(activeCol.id, false).catch(() => []);
          if (mounted && list && list.length > 0) {
            setCourses(list);
            return;
          }
        } catch {}
      }
      const fallbackCourses = new Set<string>();
      regulations.forEach((r) => (r.scopes || []).forEach((sc) => sc.courseName && fallbackCourses.add(sc.courseName)));
      if (mounted && fallbackCourses.size > 0) {
        setCourses(
          Array.from(fallbackCourses).map((name, idx) => ({
            id: idx + 1,
            collegeId: activeCol?.id || 1,
            name,
            code: null,
            level: 'UG',
            totalYears: 4,
            semestersPerYear: 2,
            isActive: true,
          }))
        );
      }
    }
    void loadCourses();
    return () => {
      mounted = false;
    };
  }, [selectedCollege, colleges, regulations]);

  // 3. Load Branches for Selected Course
  useEffect(() => {
    let mounted = true;
    async function loadBranches() {
      if (!selectedCourse) {
        if (mounted) setBranches([]);
        return;
      }
      const activeCourse = courses.find((c) => c.name.toLowerCase() === selectedCourse.toLowerCase());
      if (activeCourse?.id) {
        try {
          const list = await api.getSdmsBranches(activeCourse.id, false).catch(() => []);
          if (mounted && list && list.length > 0) {
            setBranches(list);
            return;
          }
        } catch {}
      }
      if (mounted) {
        setBranches([
          { id: 1, courseId: 1, name: 'CSE', code: '05', isActive: true },
          { id: 2, courseId: 1, name: 'ECE', code: '04', isActive: true },
          { id: 3, courseId: 1, name: 'EEE', code: '02', isActive: true },
          { id: 4, courseId: 1, name: 'MECH', code: '03', isActive: true },
          { id: 5, courseId: 1, name: 'CIVIL', code: '01', isActive: true },
        ]);
      }
    }
    void loadBranches();
    return () => {
      mounted = false;
    };
  }, [selectedCourse, courses]);

  const currentRegulation = useMemo(
    () => regulations.find((r) => r.id === selectedRegulationId) || null,
    [regulations, selectedRegulationId]
  );

  // Linked Batches for Selected Regulation
  const availableBatches = useMemo(() => {
    const batches = new Set<string>();
    (currentRegulation?.scopes || []).forEach((sc) => sc.batch && batches.add(sc.batch));
    if (batches.size === 0 && currentRegulation) {
      notifications.exams
        .filter((e) => e.regulationId === currentRegulation.id || e.regulationCode === currentRegulation.code)
        .forEach((e) => e.batch && batches.add(e.batch));
    }
    if (batches.size === 0) ['2026', '2025', '2024'].forEach((b) => batches.add(b));
    return Array.from(batches).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  }, [currentRegulation, notifications]);

  // Linked Courses for Selected Regulation & Batch
  const availableCourses = useMemo(() => {
    const scopeCourses = new Set<string>();
    (currentRegulation?.scopes || []).forEach((sc) => {
      if (sc.courseName && (!selectedBatch || !sc.batch || sc.batch === selectedBatch)) {
        scopeCourses.add(sc.courseName);
      }
    });
    if (scopeCourses.size > 0) {
      const matched = courses.filter((c) =>
        Array.from(scopeCourses).some((n) => n.toLowerCase() === c.name.toLowerCase())
      );
      if (matched.length > 0) return matched;
      return Array.from(scopeCourses).map((name, idx) => ({
        id: idx + 1,
        collegeId: 1,
        name,
        code: null,
        level: 'UG',
        totalYears: 4,
        semestersPerYear: 2,
        isActive: true,
      }));
    }
    return courses;
  }, [currentRegulation, selectedBatch, courses]);

  // Filter Cascading Handlers
  const handleRegulationChange = (val: string) => {
    const regId = val ? Number(val) : null;
    setSelectedRegulationId(regId);
    setSelectedBatch('');
    setSelectedCourse('');
    setSelectedBranch('');
    setSelectedSubjectCode('');
    const reg = regulations.find((r) => r.id === regId);
    const firstCollege = (reg?.scopes || []).find((s) => s.collegeName)?.collegeName;
    if (firstCollege) setSelectedCollege(firstCollege);
  };

  const handleBatchChange = (batch: string) => {
    setSelectedBatch(batch);
    setSelectedCourse('');
    setSelectedBranch('');
    setSelectedSubjectCode('');
  };

  const handleCourseChange = (course: string) => {
    setSelectedCourse(course);
    setSelectedBranch('');
    setSelectedSubjectCode('');
  };

  // Fetch Ledger Data when all 7 filters are selected
  const loadLedger = useCallback(async () => {
    if (!isScopeComplete || !selectedRegulationId) {
      setLedgerData(null);
      setSelectedSubjectCode('');
      return;
    }
    setLoadingLedger(true);
    setErrorMsg('');
    try {
      const res = await api.getSemesterTotalMarks({
        regulationId: selectedRegulationId,
        college: selectedCollege,
        course: selectedCourse,
        branch: selectedBranch,
        batch: selectedBatch,
        yearOfStudy: Number(selectedYearOfStudy),
        semester: Number(selectedSemester),
      });
      setLedgerData(res);
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Failed to load scope marks & subjects.');
      setLedgerData(null);
    } finally {
      setLoadingLedger(false);
    }
  }, [
    isScopeComplete,
    selectedRegulationId,
    selectedCollege,
    selectedCourse,
    selectedBranch,
    selectedBatch,
    selectedYearOfStudy,
    selectedSemester,
  ]);

  useEffect(() => {
    void loadLedger();
  }, [loadLedger]);

  // Filter Subjects by Subject Type (THEORY / LAB / ALL)
  const filteredSubjects: SemesterSubjectDetail[] = useMemo(() => {
    const all = ledgerData?.semesterSubjects || [];
    if (!selectedSubjectType || selectedSubjectType === 'ALL') return all;
    return all.filter((s) => (selectedSubjectType === 'LAB' ? isSubjectLab(s) : !isSubjectLab(s)));
  }, [ledgerData, selectedSubjectType]);

  // Auto-pick first subject in filteredSubjects when scope loads or subject type changes
  useEffect(() => {
    if (filteredSubjects.length === 0) {
      setSelectedSubjectCode('');
      return;
    }
    if (!filteredSubjects.some((s) => s.code === selectedSubjectCode)) {
      setSelectedSubjectCode(filteredSubjects[0].code);
    }
  }, [filteredSubjects, selectedSubjectCode]);

  const activeSubject = useMemo(
    () => filteredSubjects.find((s) => s.code === selectedSubjectCode) || null,
    [filteredSubjects, selectedSubjectCode]
  );

  // Active Internal Profile matching selected Subject Type (or activeSubject type)
  const activeProfile = useMemo(() => {
    const profiles = ledgerData?.internalConfig?.profiles || [];
    if (profiles.length === 0) return null;

    const targetType = activeSubject
      ? isSubjectLab(activeSubject)
        ? 'practical'
        : 'theory'
      : selectedSubjectType === 'LAB'
      ? 'practical'
      : selectedSubjectType === 'THEORY'
      ? 'theory'
      : null;

    if (targetType) {
      const exact = profiles.find((p) => String(p.subjectType || '').toLowerCase() === targetType);
      if (exact) return exact;
    }
    return profiles[0];
  }, [ledgerData, activeSubject, selectedSubjectType]);

  // Flatten Cycles & Assessments for Table Header and Inputs
  const activeCycles = useMemo(() => {
    return activeProfile?.evaluationComponents?.cycles || [];
  }, [activeProfile]);

  // Initialize Editable Rows when activeSubject or ledgerData changes
  useEffect(() => {
    if (!ledgerData || !activeSubject) {
      setEditedRows({});
      return;
    }
    const next: Record<string, EditableBreakdownRow> = {};
    for (const st of ledgerData.students) {
      const sm = st.subjectMarks.find((m) => m.subjectCode.toUpperCase() === activeSubject.code.toUpperCase());
      const compMap: Record<string, string> = {};
      const existingComps = sm?.componentMarks || {};
      activeCycles.forEach((c) => {
        (c.assessments || []).forEach((a) => {
          const valByCode = a.code ? existingComps[a.code] : undefined;
          const valById = existingComps[a.id];
          const resolved = valByCode !== undefined ? valByCode : valById;
          compMap[a.id] = resolved !== undefined && resolved !== null ? String(resolved) : '';
        });
      });
      next[st.rollNumber] = {
        rollNumber: st.rollNumber,
        studentName: st.studentName || '',
        components: compMap,
        internalMarks: sm?.internalMarks != null ? String(sm.internalMarks) : '',
        externalMarks: sm?.externalMarks != null ? String(sm.externalMarks) : '',
        isAbsent: Boolean(sm?.isAbsent),
        internalSource: sm?.internalSource ?? null,
      };
    }
    setEditedRows(next);
  }, [ledgerData, activeSubject, activeCycles]);

  // Compute weighted/scaled internal total from individual component inputs
  const computeInternalFromComponents = useCallback(
    (compValues: Record<string, string>, maxIntTarget: number): string => {
      if (activeCycles.length === 0) return '';
      const cycleScores: number[] = [];
      let anyEntered = false;

      for (const cycle of activeCycles) {
        const assessments = cycle.assessments || [];
        let cSum = 0;
        let cMax = 0;
        let cHasVal = false;
        for (const a of assessments) {
          cMax += Number(a.maxMarks || 0);
          const raw = compValues[a.id];
          if (raw !== undefined && raw !== '') {
            const num = Number(raw);
            if (!Number.isNaN(num)) {
              cSum += num;
              cHasVal = true;
              anyEntered = true;
            }
          }
        }
        if (cHasVal && cMax > 0) {
          // Scale cycle score to target maxInternalMarks if cycleAggregation is WEIGHTED_80_20, else keep raw
          const rule = activeProfile?.evaluationComponents?.cycleAggregation?.rule;
          if (rule === 'WEIGHTED_80_20') {
            cycleScores.push((cSum / cMax) * maxIntTarget);
          } else {
            cycleScores.push(cSum);
          }
        } else {
          cycleScores.push(0);
        }
      }

      if (!anyEntered) return '';

      const aggRule = activeProfile?.evaluationComponents?.cycleAggregation?.rule;
      let total = 0;
      if (aggRule === 'WEIGHTED_80_20' && cycleScores.length >= 2) {
        const sorted = [...cycleScores].sort((a, b) => b - a);
        total = sorted[0] * 0.8 + sorted[1] * 0.2;
      } else if (aggRule === 'SCALED_SUM') {
        const rawSum = cycleScores.reduce((acc, v) => acc + v, 0);
        const totalAssessmentMax = activeCycles.reduce(
          (acc, c) => acc + (c.assessments || []).reduce((s, a) => s + Number(a.maxMarks || 0), 0),
          0
        );
        total = totalAssessmentMax > 0 ? (rawSum / totalAssessmentMax) * maxIntTarget : rawSum;
      } else {
        total = cycleScores.reduce((acc, v) => acc + v, 0);
      }

      return String(Math.round(total * 100) / 100);
    },
    [activeCycles, activeProfile]
  );

  const handleComponentChange = (rollNumber: string, assessmentId: string, val: string) => {
    const maxInt = activeSubject?.maxInternalMarks ?? activeProfile?.maxInternalMarks ?? 30;
    setEditedRows((prev) => {
      const row = prev[rollNumber];
      if (!row) return prev;
      const nextComps = { ...row.components, [assessmentId]: val };
      const computedInt = computeInternalFromComponents(nextComps, maxInt);
      return {
        ...prev,
        [rollNumber]: {
          ...row,
          components: nextComps,
          internalMarks: computedInt !== '' ? computedInt : row.internalMarks,
        },
      };
    });
  };

  const handleFieldChange = (
    rollNumber: string,
    field: 'internalMarks' | 'externalMarks' | 'isAbsent',
    val: string | boolean
  ) => {
    setEditedRows((prev) => {
      const row = prev[rollNumber];
      if (!row) return prev;
      return {
        ...prev,
        [rollNumber]: {
          ...row,
          [field]: val,
        },
      };
    });
  };

  // Save Component + External Marks for Active Subject
  const handleSaveSubjectMarks = async () => {
    if (!canUpload) {
      toast.push('You do not have permission to save marks.', 'danger');
      return;
    }
    if (!activeSubject) return;

    const maxInt = activeSubject.maxInternalMarks;
    const maxExt = activeSubject.maxExternalMarks;
    const maxTot = activeSubject.maxTotalMarks;

    const rowsToSave: ParsedMarkRow[] = [];
    for (const row of Object.values(editedRows)) {
      const componentMarksObj: Record<string, number> = {};
      activeCycles.forEach((c) => {
        (c.assessments || []).forEach((a) => {
          const raw = row.components[a.id];
          if (raw !== undefined && raw !== '') {
            const num = Number(raw);
            if (!Number.isNaN(num)) {
              componentMarksObj[a.code || a.id] = num;
            }
          }
        });
      });
      const hasComps = Object.keys(componentMarksObj).length > 0;
      const hasInt = row.internalMarks !== '';
      const hasExt = row.externalMarks !== '';
      if (!hasComps && !hasInt && !hasExt && !row.isAbsent) continue;

      const intVal = hasInt ? Number(row.internalMarks) : undefined;
      const extVal = hasExt ? Number(row.externalMarks) : undefined;
      if ((intVal !== undefined && Number.isNaN(intVal)) || (extVal !== undefined && Number.isNaN(extVal))) {
        toast.push(`Invalid numeric marks for ${row.rollNumber}`, 'danger');
        return;
      }

      const totVal =
        !row.isAbsent && intVal !== undefined && extVal !== undefined
          ? Number((intVal + extVal).toFixed(2))
          : undefined;

      rowsToSave.push({
        rollNumber: row.rollNumber,
        studentName: row.studentName,
        subjectCode: activeSubject.code,
        subjectName: activeSubject.name,
        internalMarks: intVal,
        maxInternalMarks: maxInt,
        componentMarks: hasComps ? componentMarksObj : undefined,
        externalMarks: extVal,
        maxExternalMarks: maxExt,
        totalMarks: totVal,
        maxTotalMarks: maxTot,
        credits: activeSubject.credits,
        isAbsent: row.isAbsent,
      });
    }

    if (rowsToSave.length === 0) {
      toast.push('Enter marks for at least one student before saving.', 'warning');
      return;
    }

    setIsSaving(true);
    try {
      const academicScope = {
        regulationId: selectedRegulationId,
        college: selectedCollege,
        course: selectedCourse,
        branch: selectedBranch,
        batch: selectedBatch,
        yearOfStudy: Number(selectedYearOfStudy),
        semester: Number(selectedSemester),
      };
      const examId = ledgerData?.notification?.id || null;
      const res = await api.saveSemesterMarks(examId, rowsToSave, academicScope);
      toast.push(
        res.message || `Saved ${activeSubject.code} marks (${res.count || rowsToSave.length} records).`,
        'success'
      );
      await loadLedger();
    } catch (err) {
      toast.push(err instanceof ApiError ? err.message : 'Failed to save marks.', 'danger');
    } finally {
      setIsSaving(false);
    }
  };

  // Excel / PDF File Parsing
  const handleFileSelect = async (file: File) => {
    if (!canUpload) {
      toast.push('You do not have permission to upload marks files.', 'danger');
      return;
    }
    setSelectedFile(file);
    setIsParsing(true);
    setErrorMsg('');
    try {
      const formData = new FormData();
      formData.append('file', file);
      if (ledgerData?.notification?.id) {
        formData.append('notificationId', String(ledgerData.notification.id));
        formData.append('notificationType', 'EXAM');
      }
      if (selectedBranch) formData.append('branch', selectedBranch);
      if (selectedSubjectCode) formData.append('subjectCode', selectedSubjectCode);
      formData.append('activeTab', uploadTab);
      formData.append('courseCategory', selectedSubjectType === 'LAB' ? 'LAB' : 'THEORY');

      const result = await api.parseMarksFile(formData);
      if (result.success) {
        setParsedRows(result.rows || []);
        toast.push(`Parsed ${result.rows.length} rows successfully.`, 'success');
      } else {
        setErrorMsg('Failed to parse file content.');
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiError ? err.message : 'Error parsing uploaded file.');
      toast.push('Failed to parse file.', 'danger');
    } finally {
      setIsParsing(false);
    }
  };

  const handleImportParsed = async () => {
    if (!parsedRows.length) return;
    setIsSaving(true);
    try {
      const academicScope = {
        regulationId: selectedRegulationId,
        college: selectedCollege,
        course: selectedCourse,
        branch: selectedBranch,
        batch: selectedBatch,
        yearOfStudy: Number(selectedYearOfStudy),
        semester: Number(selectedSemester),
      };
      const rows = activeSubject
        ? parsedRows.map((r) => ({
            ...r,
            subjectCode: r.subjectCode || activeSubject.code,
            subjectName: r.subjectName || activeSubject.name,
          }))
        : parsedRows;
      const res = await api.saveSemesterMarks(ledgerData?.notification?.id || null, rows, academicScope);
      toast.push(
        res.message || `Imported marks (${res.count || rows.length} records).`,
        'success'
      );
      setParsedRows([]);
      setSelectedFile(null);
      await loadLedger();
    } catch (err) {
      toast.push(err instanceof ApiError ? err.message : 'Failed to import marks.', 'danger');
    } finally {
      setIsSaving(false);
    }
  };

  const filteredStudents = useMemo(() => {
    const list = ledgerData?.students || [];
    if (!searchQuery.trim()) return list;
    const q = searchQuery.trim().toLowerCase();
    return list.filter(
      (s) => s.rollNumber.toLowerCase().includes(q) || (s.studentName && s.studentName.toLowerCase().includes(q))
    );
  }, [ledgerData, searchQuery]);

  const previewSubjects: NotificationSubjectItem[] = useMemo(
    () =>
      filteredSubjects.map((s) => ({
        id: s.id,
        code: s.code,
        name: s.name,
        type: s.type,
        internalMarks: s.maxInternalMarks,
        externalMarks: s.maxExternalMarks,
        totalMarks: s.maxTotalMarks,
      })),
    [filteredSubjects]
  );

  const previewStudents: NotificationStudentItem[] = useMemo(
    () =>
      (ledgerData?.students || []).map((st) => ({
        rollNumber: st.rollNumber,
        name: st.studentName,
        examType: 'REGULAR',
        branch: st.branch || selectedBranch,
        feeStatus: 'paid',
      })),
    [ledgerData, selectedBranch]
  );

  const courseCatForGrid: CourseCategoryType = selectedSubjectType === 'LAB' ? 'LAB' : 'THEORY';

  return (
    <div className="space-y-6 pb-14">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <PageHeader
          title="Marks Uploading & Component Breakdown"
          description="Select Regulation, Batch, Course, Branch, Year, Semester, and Subject Type to view internal cycle components, external marks, and upload or enter marks."
        />

        {canUpload && isScopeComplete && (
          <Button
            variant={showUploadPanel ? 'secondary' : 'primary'}
            onClick={() => setShowUploadPanel((prev) => !prev)}
          >
            {showUploadPanel ? 'Hide Excel / PDF Upload' : 'Upload Excel / PDF'}
          </Button>
        )}
      </div>

      {errorMsg && <Alert tone="danger">{errorMsg}</Alert>}

      {/* SCOPE SELECTOR: Regulation -> Batch -> Course -> Branch -> Year -> Sem -> Subject Type */}
      <Card className="border-indigo-100 shadow-sm">
        <CardHeader
          title="Academic Scope & Subject Type Selection"
          description="Select all 7 filters to load mapped subjects, internal assessment components, and students."
        />
        <CardBody className="space-y-4">
          {loadingMaster ? (
            <LoadingBlock label="Loading regulations and academic options..." />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3">
              {/* 1. Regulation */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  1. Regulation
                </label>
                <select
                  value={selectedRegulationId || ''}
                  onChange={(e) => handleRegulationChange(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-bold text-indigo-700 rounded-lg border border-indigo-300 bg-indigo-50/30 focus:outline-hidden focus:border-[var(--primary)]"
                >
                  <option value="">-- Regulation --</option>
                  {regulations.map((reg) => (
                    <option key={reg.id} value={reg.id}>
                      {reg.code} - {reg.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* 2. Linked Batch */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  2. Batch
                </label>
                <select
                  value={selectedBatch}
                  disabled={!selectedRegulationId}
                  onChange={(e) => handleBatchChange(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white disabled:bg-slate-100 disabled:text-slate-400 focus:outline-hidden focus:border-[var(--primary)]"
                >
                  <option value="">-- Batch --</option>
                  {availableBatches.map((b) => (
                    <option key={b} value={b}>
                      {b}
                    </option>
                  ))}
                </select>
              </div>

              {/* 3. Course */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  3. Course
                </label>
                <select
                  value={selectedCourse}
                  disabled={!selectedBatch}
                  onChange={(e) => handleCourseChange(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white disabled:bg-slate-100 disabled:text-slate-400 focus:outline-hidden focus:border-[var(--primary)]"
                >
                  <option value="">-- Course --</option>
                  {availableCourses.map((crs) => (
                    <option key={crs.id} value={crs.name}>
                      {crs.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* 4. Branch */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  4. Branch
                </label>
                <select
                  value={selectedBranch}
                  disabled={!selectedCourse}
                  onChange={(e) => {
                    setSelectedBranch(e.target.value);
                    setSelectedSubjectCode('');
                  }}
                  className="w-full px-2.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white disabled:bg-slate-100 disabled:text-slate-400 focus:outline-hidden focus:border-[var(--primary)]"
                >
                  <option value="">-- Branch --</option>
                  {branches.map((br) => (
                    <option key={br.id} value={br.name}>
                      {br.name} {br.code ? `(${br.code})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* 5. Year */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  5. Year
                </label>
                <select
                  value={selectedYearOfStudy}
                  onChange={(e) => setSelectedYearOfStudy(e.target.value ? Number(e.target.value) : '')}
                  className="w-full px-2.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white focus:outline-hidden focus:border-[var(--primary)]"
                >
                  <option value="">-- Year --</option>
                  <option value={1}>Year 1</option>
                  <option value={2}>Year 2</option>
                  <option value={3}>Year 3</option>
                  <option value={4}>Year 4</option>
                </select>
              </div>

              {/* 6. Semester */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  6. Semester
                </label>
                <select
                  value={selectedSemester}
                  onChange={(e) => setSelectedSemester(e.target.value ? Number(e.target.value) : '')}
                  className="w-full px-2.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white focus:outline-hidden focus:border-[var(--primary)]"
                >
                  <option value="">-- Sem --</option>
                  <option value={1}>Sem 1</option>
                  <option value={2}>Sem 2</option>
                </select>
              </div>

              {/* 7. Subject Type */}
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                  7. Subject Type
                </label>
                <select
                  value={selectedSubjectType}
                  onChange={(e) => setSelectedSubjectType(e.target.value as SubjectTypeFilter)}
                  className="w-full px-2.5 py-2 text-xs font-bold text-sky-800 rounded-lg border border-sky-300 bg-sky-50/40 focus:outline-hidden focus:border-[var(--primary)]"
                >
                  <option value="">-- Subject Type --</option>
                  <option value="THEORY">Theory</option>
                  <option value="LAB">Lab / Practical</option>
                  <option value="ALL">All Subjects</option>
                </select>
              </div>
            </div>
          )}
        </CardBody>
      </Card>

      {!isScopeComplete ? (
        <Card className="border-dashed border-slate-300 bg-slate-50/50">
          <CardBody className="py-12">
            <EmptyState
              title="Select Scope & Subject Type to Load Marks"
              description="Choose Regulation, Batch, Course, Branch, Year, Semester, and Subject Type above to view internal cycle components and student marks."
            />
          </CardBody>
        </Card>
      ) : loadingLedger ? (
        <Card>
          <CardBody className="py-12">
            <LoadingBlock label="Loading regulation components, subjects, and student marks..." />
          </CardBody>
        </Card>
      ) : (
        <>
          {/* INTERNAL & EXTERNAL COMPONENT STRUCTURE FOR SELECTED REGULATION + SUBJECT TYPE */}
          {activeProfile && (
            <Card className="border-slate-200 shadow-2xs">
              <CardHeader
                title={`Assessment Breakdown (${currentRegulation?.code || ''} • ${
                  activeProfile.subjectType && activeProfile.subjectType !== 'ALL'
                    ? activeProfile.subjectType.toUpperCase()
                    : selectedSubjectType
                })`}
                description={
                  activeProfile.customFormula ||
                  `Internal: ${activeProfile.maxInternalMarks}M • External: ${activeProfile.maxExternalMarks}M • Total: ${activeProfile.maxTotalMarks}M`
                }
              />
              <CardBody className="pt-0">
                <div className="flex flex-wrap gap-3">
                  {activeCycles.map((cycle) => (
                    <div
                      key={cycle.id}
                      className="flex-1 min-w-[210px] p-3 rounded-xl bg-slate-50 border border-slate-200"
                    >
                      <div className="text-[11px] font-bold text-slate-800 uppercase tracking-wider mb-1.5">
                        {cycle.name}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {(cycle.assessments || []).map((a) => (
                          <span
                            key={a.id}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium bg-sky-50 text-sky-800 border border-sky-200"
                          >
                            <span>{a.name}</span>
                            <strong className="text-sky-950">({a.maxMarks}M)</strong>
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                  <div className="min-w-[180px] p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 flex flex-col justify-center">
                    <div className="text-[11px] font-bold text-indigo-900 uppercase tracking-wider">
                      Total Split
                    </div>
                    <div className="text-xs font-semibold text-indigo-800 mt-1">
                      Int: {activeProfile.maxInternalMarks}M + Ext: {activeProfile.maxExternalMarks}M ={' '}
                      {activeProfile.maxTotalMarks}M
                    </div>
                  </div>
                </div>
              </CardBody>
            </Card>
          )}

          {/* OPTIONAL EXCEL / PDF UPLOAD PANEL */}
          {canUpload && showUploadPanel && (
            <Card className="border-2 border-indigo-200 bg-indigo-50/20">
              <CardHeader
                title="Excel / PDF Marksheet Upload"
                description="Upload an Excel or PDF marksheet for the selected scope and subject."
                action={
                  <div className="flex items-center gap-2">
                    <select
                      value={uploadTab}
                      onChange={(e) => setUploadTab(e.target.value as MarksTabType)}
                      className="px-2.5 py-1 text-xs font-semibold rounded-md border border-slate-300 bg-white"
                    >
                      <option value="INTERNAL">Internal Marks</option>
                      <option value="EXTERNAL">External Marks</option>
                      <option value="RESULT">Exam Results (Int + Ext)</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => setShowUploadPanel(false)}
                      className="text-xs font-bold text-slate-500 hover:text-slate-800"
                    >
                      ✕ Close
                    </button>
                  </div>
                }
              />
              <CardBody className="space-y-4">
                <FileUploadZone
                  activeTab={uploadTab}
                  onFileSelect={handleFileSelect}
                  isLoading={isParsing}
                  selectedFile={selectedFile}
                  onClearFile={() => {
                    setSelectedFile(null);
                    setParsedRows([]);
                  }}
                  subjects={previewSubjects}
                  selectedSubjectCode={selectedSubjectCode || 'ALL'}
                />
                {parsedRows.length > 0 && (
                  <MarksPreviewGrid
                    activeTab={uploadTab}
                    courseCategory={courseCatForGrid}
                    subjects={previewSubjects}
                    rows={parsedRows}
                    students={previewStudents}
                    selectedBranch={selectedBranch}
                    selectedSubjectCode={selectedSubjectCode || 'ALL'}
                    onUpdateRow={(idx, updated) =>
                      setParsedRows((prev) => prev.map((r, i) => (i === idx ? updated : r)))
                    }
                    onRemoveRow={(idx) => setParsedRows((prev) => prev.filter((_, i) => i !== idx))}
                    onImport={handleImportParsed}
                    isImporting={isSaving}
                    onClear={() => {
                      setSelectedFile(null);
                      setParsedRows([]);
                    }}
                  />
                )}
              </CardBody>
            </Card>
          )}

          {/* SUBJECT SELECTOR + STUDENT COMPONENT BREAKDOWN TABLE */}
          <Card>
            <CardHeader
              title={
                activeSubject
                  ? `${activeSubject.code} — ${activeSubject.name}`
                  : `Subjects (${filteredSubjects.length})`
              }
              description={
                activeSubject
                  ? `Type: ${activeSubject.type} • Internal Max: ${activeSubject.maxInternalMarks}M • External Max: ${activeSubject.maxExternalMarks}M • Total: ${activeSubject.maxTotalMarks}M • Credits: ${activeSubject.credits}`
                  : 'Select a subject below to view or enter component-wise internal and external marks.'
              }
              action={
                canUpload && activeSubject ? (
                  <Button onClick={handleSaveSubjectMarks} disabled={isSaving}>
                    {isSaving ? 'Saving...' : `Save ${activeSubject.code} Marks`}
                  </Button>
                ) : null
              }
            />
            <CardBody className="space-y-4">
              {/* Subject Pills + Search */}
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap gap-1.5">
                  {filteredSubjects.length === 0 ? (
                    <span className="text-xs text-slate-500">
                      No {selectedSubjectType === 'ALL' ? '' : selectedSubjectType} subjects mapped for this scope.
                    </span>
                  ) : (
                    filteredSubjects.map((sub) => {
                      const isActive = sub.code === selectedSubjectCode;
                      return (
                        <button
                          key={sub.code}
                          type="button"
                          onClick={() => setSelectedSubjectCode(sub.code)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all border cursor-pointer ${
                            isActive
                              ? 'bg-[var(--primary)] text-white border-[var(--primary)] shadow-2xs'
                              : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                          }`}
                          title={sub.name}
                        >
                          {sub.code}
                        </button>
                      );
                    })
                  )}
                </div>

                <input
                  type="text"
                  placeholder="Search Roll No / Name..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full lg:w-64 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white focus:outline-hidden focus:border-[var(--primary)]"
                />
              </div>

              {/* Student Breakdown Table */}
              {!activeSubject ? (
                <EmptyState
                  title="No matching subjects"
                  description="No subjects found for the selected Subject Type in this scope."
                />
              ) : filteredStudents.length === 0 ? (
                <EmptyState
                  title="No students found"
                  description={`No active students found for ${selectedCourse} ${selectedBranch} (${selectedBatch}).`}
                />
              ) : (
                <div className="border border-slate-200 rounded-xl overflow-hidden bg-white">
                  <div className="max-h-[620px] overflow-x-auto overflow-y-auto">
                    <table className="w-full text-left text-xs whitespace-nowrap">
                      <thead className="sticky top-0 bg-slate-100 text-slate-700 font-bold border-b border-slate-300 z-10">
                        {/* Group Row: Cycles */}
                        <tr>
                          <th rowSpan={2} className="py-2 px-3 border-r border-slate-200">
                            #
                          </th>
                          <th rowSpan={2} className="py-2 px-3 border-r border-slate-200">
                            Roll / PIN
                          </th>
                          <th rowSpan={2} className="py-2 px-3 border-r border-slate-200">
                            Student Name
                          </th>

                          {activeCycles.map((cycle) => (
                            <th
                              key={cycle.id}
                              colSpan={Math.max(1, (cycle.assessments || []).length)}
                              className="py-1.5 px-3 text-center border-r border-b border-slate-200 bg-sky-50/80 text-sky-900"
                            >
                              {cycle.name}
                            </th>
                          ))}

                          <th
                            rowSpan={2}
                            className="py-2 px-3 text-center border-r border-slate-200 bg-indigo-50 text-indigo-900"
                          >
                            Total Int
                            <div className="text-[10px] font-normal text-indigo-600">
                              /{activeSubject.maxInternalMarks}
                            </div>
                          </th>
                          <th
                            rowSpan={2}
                            className="py-2 px-3 text-center border-r border-slate-200 bg-amber-50 text-amber-900"
                          >
                            External
                            <div className="text-[10px] font-normal text-amber-700">
                              /{activeSubject.maxExternalMarks}
                            </div>
                          </th>
                          <th rowSpan={2} className="py-2 px-3 text-center border-r border-slate-200">
                            AB
                          </th>
                          <th
                            rowSpan={2}
                            className="py-2 px-3 text-center border-r border-slate-200 bg-emerald-50 text-emerald-900"
                          >
                            Total
                            <div className="text-[10px] font-normal text-emerald-700">
                              /{activeSubject.maxTotalMarks}
                            </div>
                          </th>
                          <th rowSpan={2} className="py-2 px-3 text-center">
                            Status
                          </th>
                        </tr>

                        {/* Component Row: Individual Assessments */}
                        <tr>
                          {activeCycles.map((cycle) =>
                            (cycle.assessments || []).map((a) => (
                              <th
                                key={a.id}
                                className="py-1.5 px-2.5 text-center border-r border-slate-200 bg-white text-[11px] font-semibold text-slate-700"
                              >
                                <div>{a.name}</div>
                                <div className="text-[10px] font-normal text-slate-400">/{a.maxMarks}</div>
                              </th>
                            ))
                          )}
                        </tr>
                      </thead>

                      <tbody className="divide-y divide-slate-200">
                        {filteredStudents.map((st, idx) => {
                          const row = editedRows[st.rollNumber] || {
                            rollNumber: st.rollNumber,
                            studentName: st.studentName || '',
                            components: {},
                            internalMarks: '',
                            externalMarks: '',
                            isAbsent: false,
                            internalSource: null,
                          };

                          const intNum = row.internalMarks !== '' ? Number(row.internalMarks) : null;
                          const extNum = row.externalMarks !== '' ? Number(row.externalMarks) : null;
                          const totNum =
                            !row.isAbsent && intNum !== null && extNum !== null
                              ? Number((intNum + extNum).toFixed(2))
                              : null;

                          const minExtPass = activeProfile?.minExternalPassMarks ?? 0;
                          const minTotPass = activeProfile?.minTotalPassMarks ?? activeSubject.maxTotalMarks * 0.4;
                          let statusLabel = 'PENDING';
                          let statusCls = 'bg-slate-100 text-slate-600';
                          if (row.isAbsent) {
                            statusLabel = 'ABSENT';
                            statusCls = 'bg-rose-100 text-rose-800';
                          } else if (totNum !== null) {
                            const passed =
                              (extNum === null || extNum >= minExtPass) && totNum >= minTotPass;
                            statusLabel = passed ? 'PASS' : 'FAIL';
                            statusCls = passed
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-rose-100 text-rose-800';
                          } else if (intNum !== null) {
                            statusLabel = 'INT ONLY';
                            statusCls = 'bg-sky-100 text-sky-800';
                          }

                          return (
                            <tr key={st.rollNumber} className="hover:bg-slate-50/80">
                              <td className="py-2 px-3 border-r border-slate-200 text-slate-400 font-mono text-[11px]">
                                {idx + 1}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-mono font-bold text-slate-900">
                                {st.rollNumber}
                              </td>
                              <td className="py-2 px-3 border-r border-slate-200 font-medium text-slate-800">
                                {st.studentName || '-'}
                              </td>

                              {/* Individual Internal Component Inputs */}
                              {activeCycles.map((cycle) =>
                                (cycle.assessments || []).map((a) => (
                                  <td key={a.id} className="py-1.5 px-2 border-r border-slate-200 text-center">
                                    <input
                                      type="number"
                                      min={0}
                                      max={a.maxMarks}
                                      step="0.5"
                                      disabled={!canUpload || row.isAbsent}
                                      value={row.components[a.id] ?? ''}
                                      onChange={(e) => handleComponentChange(st.rollNumber, a.id, e.target.value)}
                                      placeholder="-"
                                      className="w-14 px-1.5 py-1 text-center text-xs font-semibold rounded border border-slate-200 bg-white disabled:bg-slate-100 focus:outline-hidden focus:border-sky-500"
                                    />
                                  </td>
                                ))
                              )}

                              {/* Total Internal */}
                              <td className="py-1.5 px-2 border-r border-slate-200 text-center bg-indigo-50/30">
                                <div className="inline-flex items-center gap-1">
                                  <input
                                    type="number"
                                    min={0}
                                    max={activeSubject.maxInternalMarks}
                                    step="0.5"
                                    disabled={!canUpload || row.isAbsent}
                                    value={row.internalMarks}
                                    onChange={(e) =>
                                      handleFieldChange(st.rollNumber, 'internalMarks', e.target.value)
                                    }
                                    placeholder="-"
                                    className="w-16 px-1.5 py-1 text-center text-xs font-bold text-indigo-800 rounded border border-indigo-200 bg-white disabled:bg-slate-100 focus:outline-hidden focus:border-indigo-500"
                                  />
                                  {row.internalSource === 'Academic' && (
                                    <span
                                      className="px-1 py-0.5 rounded text-[9px] font-bold bg-emerald-100 text-emerald-800"
                                      title="Synced from Academic Portal"
                                    >
                                      Acad
                                    </span>
                                  )}
                                </div>
                              </td>

                              {/* External Marks */}
                              <td className="py-1.5 px-2 border-r border-slate-200 text-center bg-amber-50/30">
                                <input
                                  type="number"
                                  min={0}
                                  max={activeSubject.maxExternalMarks}
                                  step="0.5"
                                  disabled={!canUpload || row.isAbsent}
                                  value={row.externalMarks}
                                  onChange={(e) =>
                                    handleFieldChange(st.rollNumber, 'externalMarks', e.target.value)
                                  }
                                  placeholder="-"
                                  className="w-16 px-1.5 py-1 text-center text-xs font-bold text-amber-900 rounded border border-amber-200 bg-white disabled:bg-slate-100 focus:outline-hidden focus:border-amber-500"
                                />
                              </td>

                              {/* Absent */}
                              <td className="py-1.5 px-2 border-r border-slate-200 text-center">
                                <input
                                  type="checkbox"
                                  disabled={!canUpload}
                                  checked={row.isAbsent}
                                  onChange={(e) =>
                                    handleFieldChange(st.rollNumber, 'isAbsent', e.target.checked)
                                  }
                                  className="w-4 h-4 accent-rose-600 cursor-pointer"
                                />
                              </td>

                              {/* Grand Total */}
                              <td className="py-2 px-3 border-r border-slate-200 text-center font-bold text-emerald-800 bg-emerald-50/30">
                                {row.isAbsent ? 'AB' : totNum !== null ? totNum : '-'}
                              </td>

                              {/* Status */}
                              <td className="py-2 px-3 text-center">
                                <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${statusCls}`}>
                                  {statusLabel}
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
        </>
      )}
    </div>
  );
}
