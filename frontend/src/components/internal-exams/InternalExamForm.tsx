/* eslint-disable react-hooks/set-state-in-effect */

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useToast } from '@/components/ui/Toast';
import { api, ApiError } from '@/lib/api';
import { getStoredUser } from '@/lib/auth';
import { Regulation } from '@/types/regulation';
import { EvaluationCycle, RegulationInternalSetting } from '@/types/regulation-internals';
import { Exam, CreateExamInput } from '@/types/exam';
import { SubjectMappingEntry } from '@/types/subject';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { LoadingBlock } from '@/components/ui/Spinner';

interface InternalScopeOption {
  key: string;
  collegeId: number;
  college: string;
  courseId: number;
  course: string;
  branchId: number;
  branch: string;
  batch: string;
  yearOfStudy: number;
  semester: number;
  mappings: SubjectMappingEntry[];
}

interface BranchSubjectsGroup {
  branchId: number;
  branchName: string;
  courseName?: string;
  scopes: InternalScopeOption[];
  subjects: SubjectMappingEntry['subject'][];
}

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

const creationSteps = ['Scope', 'Subjects & Dates', 'Review'];

function addDaysToIsoDate(isoDate: string, days: number): string {
  const match = String(isoDate).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return '';
  const [, y, m, d] = match;
  const dt = new Date(Number(y), Number(m) - 1, Number(d), 12, 0, 0);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function diffDaysIso(startIso: string, endIso: string): number {
  const m1 = String(startIso).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const m2 = String(endIso).trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m1 || !m2) return 7;
  const d1 = Date.UTC(Number(m1[1]), Number(m1[2]) - 1, Number(m1[3]));
  const d2 = Date.UTC(Number(m2[1]), Number(m2[2]) - 1, Number(m2[3]));
  return Math.max(0, Math.round((d2 - d1) / (1000 * 60 * 60 * 24)));
}

interface FilterOption {
  value: string;
  label: string;
}

function MultiSelectFilter({
  label,
  options,
  values,
  onChange,
  disabled,
  emptyMessage,
}: {
  label: string;
  options: FilterOption[];
  values: string[];
  onChange: (values: string[]) => void;
  disabled: boolean;
  emptyMessage: string;
}) {
  const allSelected = options.length > 0 && values.length === options.length;

  function toggle(value: string) {
    onChange(
      values.includes(value)
        ? values.filter((selected) => selected !== value)
        : [...values, value],
    );
  }

  return (
    <section className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-slate-700">
          {label}
          {values.length > 0 ? ` (${values.length} selected)` : ''}
        </h3>
        {options.length > 0 ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange(allSelected ? [] : options.map((option) => option.value))}
            className="text-xs font-medium text-[var(--primary)] hover:underline disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
          >
            {allSelected ? 'Deselect all' : 'Select all'}
          </button>
        ) : null}
      </div>
      {options.length === 0 ? (
        <p className="rounded-lg border border-dashed border-[var(--border)] bg-slate-50 p-3 text-xs text-[var(--muted)]">
          {emptyMessage}
        </p>
      ) : (
        <div className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-[var(--border)] bg-white p-2">
          {options.map((option) => (
            <label
              key={option.value}
              className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
            >
              <input
                type="checkbox"
                checked={values.includes(option.value)}
                disabled={disabled}
                onChange={() => toggle(option.value)}
              />
              <span>{option.label}</span>
            </label>
          ))}
        </div>
      )}
    </section>
  );
}

function groupMappings(mappings: SubjectMappingEntry[]): InternalScopeOption[] {
  const grouped = new Map<string, InternalScopeOption>();
  for (const mapping of mappings) {
    const parts = [
      mapping.collegeId,
      mapping.courseId,
      mapping.branchId,
      mapping.batch,
      mapping.yearOfStudy,
      mapping.semester,
    ];
    const key = JSON.stringify(parts);
    const scope = grouped.get(key);
    if (scope) {
      scope.mappings.push(mapping);
    } else {
      grouped.set(key, {
        key,
        collegeId: mapping.collegeId,
        college: mapping.collegeName,
        courseId: mapping.courseId,
        course: mapping.courseName,
        branchId: mapping.branchId,
        branch: mapping.branchName,
        batch: mapping.batch,
        yearOfStudy: mapping.yearOfStudy,
        semester: mapping.semester,
        mappings: [mapping],
      });
    }
  }
  return [...grouped.values()].sort((a, b) =>
    `${a.college} ${a.course} ${a.branch} ${a.batch} ${a.yearOfStudy} ${a.semester}`
      .localeCompare(
        `${b.college} ${b.course} ${b.branch} ${b.batch} ${b.yearOfStudy} ${b.semester}`,
      ),
  );
}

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

function formatTypeName(type: string | undefined | null): string {
  if (!type || type.toLowerCase() === 'other') return 'Other';
  const lower = type.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

export interface InternalExamFormProps {
  examId?: number;
  initialExam?: Exam | null;
  onSuccess?: (exam: Exam) => void;
  onCancel?: () => void;
}

export function InternalExamForm({
  examId,
  initialExam,
  onSuccess,
  onCancel,
}: InternalExamFormProps) {
  const toast = useToast();
  const user = getStoredUser();

  const [regulations, setRegulations] = useState<Regulation[]>([]);
  const [existingInternalExams, setExistingInternalExams] = useState<Exam[]>([]);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [mappings, setMappings] = useState<SubjectMappingEntry[]>([]);
  const [regulationId, setRegulationId] = useState('');
  const [regulationSetting, setRegulationSetting] = useState<RegulationInternalSetting | null>(null);
  const [regulationSubjectTypeSettings, setRegulationSubjectTypeSettings] = useState<RegulationInternalSetting[]>([]);
  const [selectedCycleId, setSelectedCycleId] = useState<string | null>(null);
  const [selectedCycleSubjectType, setSelectedCycleSubjectType] = useState<string | null>(null);
  const [isAutoGeneratedName, setIsAutoGeneratedName] = useState(false);
  const [collegeIds, setCollegeIds] = useState<string[]>([]);
  const [courseIds, setCourseIds] = useState<string[]>([]);
  const [branchIds, setBranchIds] = useState<string[]>([]);
  const [batches, setBatches] = useState<string[]>([]);
  const [yearOfStudies, setYearOfStudies] = useState<string[]>([]);
  const [semesters, setSemesters] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [examDates, setExamDates] = useState<Record<number, string>>({});
  const [uploadDaysBySubject, setUploadDaysBySubject] = useState<Record<number, number>>({});
  const [examsPerDayByBranch, setExamsPerDayByBranch] = useState<Record<string, number>>({});
  const [selectedSubjects, setSelectedSubjects] = useState<Set<number>>(new Set());
  const [selectedTypeFilter, setSelectedTypeFilter] = useState('all');
  const [editingExamId, setEditingExamId] = useState<number | null>(examId ?? initialExam?.id ?? null);
  const [creationStep, setCreationStep] = useState(1);
  const [loadingMappings, setLoadingMappings] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const loadData = useCallback(async () => {
    setLoadingInitial(true);
    setError('');
    try {
      const [regulationList, internalExamList] = await Promise.all([
        api.getInternalExamRegulations(),
        api.getInternalExams().catch(() => [] as Exam[]),
      ]);
      const activeRegs = regulationList.filter((r) => r.status === 'active');
      setRegulations(activeRegs);
      setExistingInternalExams(Array.isArray(internalExamList) ? internalExamList : []);

      const targetExam = initialExam ?? (examId ? await api.getExam(examId) : null);
      if (!targetExam && activeRegs.length === 1) {
        setRegulationId(String(activeRegs[0].id));
      }
      if (targetExam) {
        setEditingExamId(targetExam.id);
        setName(targetExam.name);
        setRegulationId(String(targetExam.regulationId));

        const entries = await api.getInternalExamSubjectMappings(targetExam.regulationId);
        setMappings(entries);

        const availableScopes = groupMappings(entries);
        const matchingScopes = availableScopes.filter((scope) =>
          targetExam.scopes?.some(
            (savedScope) =>
              savedScope.college === scope.college &&
              savedScope.course === scope.course &&
              savedScope.branch === scope.branch &&
              savedScope.batch === scope.batch &&
              Number(savedScope.yearOfStudy) === scope.yearOfStudy &&
              Number(savedScope.semester) === scope.semester,
          ),
        );

        if (matchingScopes.length > 0) {
          setCollegeIds([...new Set(matchingScopes.map((scope) => String(scope.collegeId)))]);
          setCourseIds([...new Set(matchingScopes.map((scope) => String(scope.courseId)))]);
          setBranchIds([...new Set(matchingScopes.map((scope) => String(scope.branchId)))]);
          setBatches([...new Set(matchingScopes.map((scope) => scope.batch))]);
          setYearOfStudies([...new Set(matchingScopes.map((scope) => String(scope.yearOfStudy)))]);
          setSemesters([...new Set(matchingScopes.map((scope) => String(scope.semester)))]);
        }

        setSelectedSubjects(
          new Set((targetExam.examSubjects ?? []).map((subject) => subject.subjectId)),
        );
        setExamDates(
          Object.fromEntries(
            (targetExam.examSubjects ?? [])
              .filter((subject) => subject.examDate)
              .map((subject) => [
                subject.subjectId,
                String(subject.examDate).slice(0, 10),
              ]),
          ),
        );
        setUploadDaysBySubject(
          Object.fromEntries(
            (targetExam.examSubjects ?? [])
              .filter((subject) => subject.examDate)
              .map((subject) => [
                subject.subjectId,
                subject.marksEntryDeadline && subject.examDate
                  ? diffDaysIso(
                      String(subject.examDate).slice(0, 10),
                      String(subject.marksEntryDeadline).slice(0, 10),
                    )
                  : 7,
              ]),
          ),
        );
      }
    } catch (err) {
      setError(
        err instanceof ApiError || err instanceof Error
          ? err.message
          : 'Failed to load examination data.',
      );
    } finally {
      setLoadingInitial(false);
    }
  }, [examId, initialExam]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!regulationId) {
      setRegulationSetting(null);
      setRegulationSubjectTypeSettings([]);
      setMappings([]);
      setCollegeIds([]);
      setCourseIds([]);
      setBranchIds([]);
      setBatches([]);
      setYearOfStudies([]);
      setSemesters([]);
      return;
    }
    if (editingExamId !== null && mappings.length > 0) {
      return;
    }
    let cancelled = false;
    Promise.all([
      api.getRegulationInternalSetting(Number(regulationId)),
      api.getRegulationInternalSettings().catch(() => null),
    ])
      .then(([cfg, overview]) => {
        if (cancelled) return;
        setRegulationSetting(cfg);
        const regOverview = overview?.regulations?.find(
          (r) => Number(r.regulationId) === Number(regulationId),
        );
        setRegulationSubjectTypeSettings(
          Array.isArray(regOverview?.subjectTypeSettings) ? regOverview.subjectTypeSettings : [],
        );
      })
      .catch(() => {
        if (!cancelled) {
          setRegulationSetting(null);
          setRegulationSubjectTypeSettings([]);
        }
      });
    setLoadingMappings(true);
    setError('');
    api
      .getInternalExamSubjectMappings(Number(regulationId))
      .then((entries) => {
        if (!cancelled) setMappings(entries);
      })
      .catch((err) => {
        if (!cancelled) {
          setMappings([]);
          setError(
            err instanceof ApiError
              ? err.message
              : 'Failed to load mapped subjects.',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingMappings(false);
      });
    return () => {
      cancelled = true;
    };
  }, [regulationId, editingExamId, mappings.length]);

  const scopes = useMemo(() => groupMappings(mappings), [mappings]);
  const courseScoped = useMemo(
    () =>
      scopes.filter((scope) => collegeIds.includes(String(scope.collegeId))),
    [collegeIds, scopes],
  );
  const branchScoped = useMemo(
    () =>
      courseScoped.filter((scope) =>
        courseIds.includes(String(scope.courseId)),
      ),
    [courseIds, courseScoped],
  );
  const batchScoped = useMemo(
    () =>
      branchScoped.filter((scope) =>
        branchIds.includes(String(scope.branchId)),
      ),
    [branchIds, branchScoped],
  );
  const yearScoped = useMemo(
    () => batchScoped.filter((scope) => batches.includes(scope.batch)),
    [batches, batchScoped],
  );
  const semesterScoped = useMemo(
    () =>
      yearScoped.filter((scope) =>
        yearOfStudies.includes(String(scope.yearOfStudy)),
      ),
    [yearOfStudies, yearScoped],
  );

  const collegeOptions = useMemo(() => {
    let opts = [
      ...new Map(
        scopes.map((scope) => [
          String(scope.collegeId),
          { value: String(scope.collegeId), label: scope.college },
        ]),
      ).values(),
    ];
    if (!user?.isSuperAdmin && Array.isArray(user?.collegeIds) && user.collegeIds.length > 0) {
      const allowed = new Set(user.collegeIds.map(String));
      opts = opts.filter((o) => allowed.has(o.value));
    }
    return opts;
  }, [scopes, user]);

  const courseOptions = useMemo(() => {
    let opts = [
      ...new Map(
        courseScoped.map((scope) => [
          String(scope.courseId),
          { value: String(scope.courseId), label: scope.course },
        ]),
      ).values(),
    ];
    if (!user?.isSuperAdmin && Array.isArray(user?.courseIds) && user.courseIds.length > 0) {
      const allowed = new Set(user.courseIds.map(String));
      opts = opts.filter((o) => allowed.has(o.value));
    }
    return opts;
  }, [courseScoped, user]);

  const branchOptions = useMemo(() => {
    let opts = [
      ...new Map(
        branchScoped.map((scope) => [
          String(scope.branchId),
          { value: String(scope.branchId), label: scope.branch },
        ]),
      ).values(),
    ];
    if (!user?.isSuperAdmin && Array.isArray(user?.branchIds) && user.branchIds.length > 0) {
      const allowed = new Set(user.branchIds.map(String));
      opts = opts.filter((o) => allowed.has(o.value));
    }
    return opts;
  }, [branchScoped, user]);

  useEffect(() => {
    if (collegeOptions.length === 1 && collegeIds.length === 0) {
      setCollegeIds([collegeOptions[0].value]);
    }
  }, [collegeOptions, collegeIds.length]);

  useEffect(() => {
    if (courseOptions.length === 1 && courseIds.length === 0) {
      setCourseIds([courseOptions[0].value]);
    }
  }, [courseOptions, courseIds.length]);

  useEffect(() => {
    if (branchOptions.length === 1 && branchIds.length === 0) {
      setBranchIds([branchOptions[0].value]);
    }
  }, [branchOptions, branchIds.length]);

  const batchOptions = useMemo(
    () =>
      [...new Set(batchScoped.map((scope) => scope.batch))]
        .sort()
        .map((value) => ({ value, label: value })),
    [batchScoped],
  );
  const yearOptions = useMemo(
    () =>
      [...new Set(yearScoped.map((scope) => scope.yearOfStudy))]
        .sort((a, b) => a - b)
        .map((value) => ({ value: String(value), label: `Year ${value}` })),
    [yearScoped],
  );
  const semesterOptions = useMemo(
    () =>
      [...new Set(semesterScoped.map((scope) => scope.semester))]
        .sort((a, b) => a - b)
        .map((value) => ({ value: String(value), label: `Semester ${value}` })),
    [semesterScoped],
  );

  const selectedScopes = useMemo(
    () =>
      scopes.filter(
        (scope) =>
          collegeIds.includes(String(scope.collegeId)) &&
          courseIds.includes(String(scope.courseId)) &&
          branchIds.includes(String(scope.branchId)) &&
          batches.includes(scope.batch) &&
          yearOfStudies.includes(String(scope.yearOfStudy)) &&
          semesters.includes(String(scope.semester)),
      ),
    [batches, branchIds, collegeIds, courseIds, scopes, semesters, yearOfStudies],
  );

  const selectedMappings = useMemo(
    () => selectedScopes.flatMap((scope) => scope.mappings),
    [selectedScopes],
  );

  const subjects = useMemo(() => {
    if (selectedScopes.length === 0) return [];
    const unique = new Map<number, SubjectMappingEntry['subject']>();
    selectedMappings.forEach((mapping) => {
      if (mapping.subject) unique.set(mapping.subjectId, mapping.subject);
    });
    return [...unique.values()].sort((a, b) => a.code.localeCompare(b.code));
  }, [selectedScopes.length, selectedMappings]);

  const branchSubjectGroups = useMemo<BranchSubjectsGroup[]>(() => {
    if (selectedScopes.length === 0) return [];

    const map = new Map<
      string,
      {
        branchId: number;
        branchName: string;
        courseName?: string;
        scopes: InternalScopeOption[];
        subjectsMap: Map<number, SubjectMappingEntry['subject']>;
      }
    >();

    for (const scope of selectedScopes) {
      const key = `${scope.courseId}_${scope.branchId}`;
      let group = map.get(key);
      if (!group) {
        group = {
          branchId: scope.branchId,
          branchName: scope.branch,
          courseName: scope.course,
          scopes: [],
          subjectsMap: new Map(),
        };
        map.set(key, group);
      }
      group.scopes.push(scope);
      for (const mapping of scope.mappings) {
        if (mapping.subject && !group.subjectsMap.has(mapping.subjectId)) {
          group.subjectsMap.set(mapping.subjectId, mapping.subject);
        }
      }
    }

    return [...map.values()]
      .map((g) => ({
        branchId: g.branchId,
        branchName: g.branchName,
        courseName: g.courseName,
        scopes: g.scopes,
        subjects: [...g.subjectsMap.values()].sort((a, b) =>
          a.code.localeCompare(b.code),
        ),
      }))
      .sort((a, b) =>
        `${a.courseName ?? ''} ${a.branchName}`.localeCompare(
          `${b.courseName ?? ''} ${b.branchName}`,
        ),
      );
  }, [selectedScopes]);

  const availableSubjectTypes = useMemo(() => {
    const types = new Set<string>();
    let hasOther = false;
    subjects.forEach((s) => {
      const type = (s.type || '').trim();
      if (type) {
        types.add(type.toLowerCase());
      } else {
        hasOther = true;
      }
    });
    const sorted = [...types].sort((a, b) => a.localeCompare(b));
    if (hasOther) sorted.push('other');
    return sorted;
  }, [subjects]);

  const subjectTypeCounts = useMemo(() => {
    const total: Record<string, number> = {};
    const selected: Record<string, number> = {};
    for (const s of subjects) {
      const type = (s.type || '').trim().toLowerCase() || 'other';
      total[type] = (total[type] ?? 0) + 1;
      if (selectedSubjects.has(s.id)) {
        selected[type] = (selected[type] ?? 0) + 1;
      }
    }
    return { total, selected };
  }, [subjects, selectedSubjects]);

  const filteredBranchGroups = useMemo(() => {
    if (selectedTypeFilter === 'all') {
      return branchSubjectGroups;
    }
    const target = selectedTypeFilter.toLowerCase();
    return branchSubjectGroups.map((group) => ({
      ...group,
      subjects: group.subjects.filter(
        (s) => ((s.type || '').trim().toLowerCase() || 'other') === target,
      ),
    }));
  }, [branchSubjectGroups, selectedTypeFilter]);

  const selectedRegulationObj = useMemo(
    () => regulations.find((r) => String(r.id) === regulationId) ?? null,
    [regulations, regulationId],
  );

  const cycleGroups = useMemo(() => {
    const regIdNum = Number(regulationId);
    const currentYearStr = String(new Date().getFullYear());

    const regExams = existingInternalExams.filter(
      (ex) => ex.id !== editingExamId && Number(ex.regulationId) === regIdNum,
    );

    const hasScopeFilter =
      batches.length > 0 || yearOfStudies.length > 0 || semesters.length > 0;

    const matchingExams = regExams.filter((ex) => {
      if (!hasScopeFilter) {
        const exBatch = String(ex.batch || '');
        const exScopes = ex.scopes || [];
        return (
          exBatch.includes(currentYearStr) ||
          exScopes.some((s) => String(s.batch || '').includes(currentYearStr)) ||
          exScopes.length === 0
        );
      }
      const exScopes = ex.scopes || [];
      if (exScopes.length === 0) {
        const batchOk = batches.length === 0 || batches.includes(String(ex.batch || ''));
        const yearOk = yearOfStudies.length === 0 || yearOfStudies.includes(String(ex.yearOfStudy || ''));
        const semOk = semesters.length === 0 || semesters.includes(String(ex.semester || ''));
        return batchOk && yearOk && semOk;
      }
      return exScopes.some((s) => {
        const batchOk = batches.length === 0 || batches.includes(String(s.batch || ''));
        const yearOk = yearOfStudies.length === 0 || yearOfStudies.includes(String(s.yearOfStudy || ''));
        const semOk = semesters.length === 0 || semesters.includes(String(s.semester || ''));
        return batchOk && yearOk && semOk;
      });
    });

    const formatTypeLabel = (code: string) =>
      code.charAt(0).toUpperCase() + code.slice(1).toLowerCase();

    const buildGroup = (
      subjectTypeCode: string | null,
      subjectTypeLabel: string,
      setting: RegulationInternalSetting | null | undefined,
    ) => {
      if (
        setting?.evaluationComponents?.architecture !== 'CYCLE_BASED' ||
        !Array.isArray(setting.evaluationComponents.cycles)
      ) {
        return null;
      }
      const mandatoryCycles = (setting.evaluationComponents.cycles as EvaluationCycle[]).filter(
        (c) => c.mandatory !== false,
      );
      if (mandatoryCycles.length === 0) return null;

      const availableMandatoryCycles = mandatoryCycles.filter((cycle) => {
        const cName = (cycle.name || '').trim().toLowerCase();
        const cCode = (cycle.code || '').trim().toLowerCase();
        const stLower = subjectTypeCode ? subjectTypeCode.toLowerCase() : '';
        const alreadyExists = matchingExams.some((ex) => {
          const exName = (ex.name || '').trim().toLowerCase();
          const nameMatches = (cName && exName.includes(cName)) || (cCode && exName.includes(cCode));
          if (!nameMatches) return false;
          if (!stLower) return true;
          return exName.includes(stLower) || !regulationSubjectTypeSettings.some((s) => s.subjectType && exName.includes(s.subjectType.toLowerCase()));
        });
        return !alreadyExists;
      });

      return {
        subjectTypeCode,
        subjectTypeLabel,
        mandatoryCycles,
        availableMandatoryCycles,
        hiddenCount: mandatoryCycles.length - availableMandatoryCycles.length,
      };
    };

    const groups: Array<{
      subjectTypeCode: string | null;
      subjectTypeLabel: string;
      mandatoryCycles: EvaluationCycle[];
      availableMandatoryCycles: EvaluationCycle[];
      hiddenCount: number;
    }> = [];

    // Prefer regulation-level subject-type-specific setups when configured
    const seenTypes = new Set<string>();
    for (const stSetting of regulationSubjectTypeSettings) {
      const stCode = stSetting.subjectType ? stSetting.subjectType.trim().toLowerCase() : '';
      if (!stCode || seenTypes.has(stCode)) continue;
      // Pick the most relevant setting (regulation-level first, or first matching)
      const regLevelSt =
        regulationSubjectTypeSettings.find(
          (s) => (s.subjectType || '').toLowerCase() === stCode && !s.courseId && !s.yearOfStudy,
        ) || stSetting;
      const grp = buildGroup(stCode, formatTypeLabel(stCode), regLevelSt);
      if (grp) {
        groups.push(grp);
        seenTypes.add(stCode);
      }
    }

    // Fallback to base regulation setting if no subject-type-specific groups exist
    if (groups.length === 0) {
      const baseGrp = buildGroup(null, 'General', regulationSetting);
      if (baseGrp) groups.push(baseGrp);
    }

    const totalMandatory = groups.reduce((s, g) => s + g.mandatoryCycles.length, 0);
    const totalHidden = groups.reduce((s, g) => s + g.hiddenCount, 0);
    const totalAvailable = groups.reduce((s, g) => s + g.availableMandatoryCycles.length, 0);

    return {
      groups,
      totalMandatory,
      totalHidden,
      totalAvailable,
    };
  }, [
    regulationSetting,
    regulationSubjectTypeSettings,
    regulationId,
    existingInternalExams,
    editingExamId,
    batches,
    yearOfStudies,
    semesters,
  ]);

  const buildCycleNotificationName = useCallback(
    (cycle: EvaluationCycle, subjectTypeCode: string | null) => {
      const regCode = selectedRegulationObj?.code || regulationSetting?.regulationCode || '';
      const typeLabel = subjectTypeCode
        ? subjectTypeCode.charAt(0).toUpperCase() + subjectTypeCode.slice(1).toLowerCase()
        : '';
      const selectedCourses = courseOptions
        .filter((opt) => courseIds.includes(opt.value))
        .map((opt) => opt.label);
      const coursePart = selectedCourses.length === 1 ? selectedCourses[0] : '';
      const yearPart = yearOfStudies.length === 1 ? `Year ${yearOfStudies[0]}` : '';
      const semPart = semesters.length === 1 ? `Sem ${semesters[0]}` : '';
      const yearSemPart = [yearPart, semPart].filter(Boolean).join(' ');
      const batchPart =
        batches.length === 1
          ? batches[0]
          : String(new Date().getFullYear());

      return [regCode, typeLabel, coursePart, yearSemPart, batchPart, cycle.name]
        .filter(Boolean)
        .join(' - ');
    },
    [
      selectedRegulationObj?.code,
      regulationSetting?.regulationCode,
      courseOptions,
      courseIds,
      yearOfStudies,
      semesters,
      batches,
    ],
  );

  useEffect(() => {
    if (!selectedCycleId || !isAutoGeneratedName) return;
    const grp = cycleGroups.groups.find(
      (g) => (g.subjectTypeCode || null) === (selectedCycleSubjectType || null),
    );
    const cycle = grp?.mandatoryCycles.find((c) => c.id === selectedCycleId);
    if (!cycle) return;
    setName(buildCycleNotificationName(cycle, selectedCycleSubjectType));
  }, [
    selectedCycleId,
    selectedCycleSubjectType,
    isAutoGeneratedName,
    cycleGroups.groups,
    buildCycleNotificationName,
  ]);

  function handleSelectCycle(cycle: EvaluationCycle, subjectTypeCode: string | null) {
    setSelectedCycleId(cycle.id);
    setSelectedCycleSubjectType(subjectTypeCode);
    setIsAutoGeneratedName(true);
    setName(buildCycleNotificationName(cycle, subjectTypeCode));
    if (subjectTypeCode) {
      setSelectedTypeFilter(subjectTypeCode.toLowerCase());
    }
  }

  function changeRegulation(value: string) {
    setRegulationId(value);
    setSelectedCycleId(null);
    setSelectedCycleSubjectType(null);
    if (isAutoGeneratedName) {
      setName('');
      setIsAutoGeneratedName(false);
    }
    setCollegeIds([]);
    setCourseIds([]);
    setBranchIds([]);
    setBatches([]);
    setYearOfStudies([]);
    setSemesters([]);
    setSelectedSubjects(new Set());
    setSelectedTypeFilter('all');
    setExamDates({});
    setUploadDaysBySubject({});
  }

  function changeCollege(values: string[]) {
    setCollegeIds(values);
    setCourseIds([]);
    setBranchIds([]);
    setBatches([]);
    setYearOfStudies([]);
    setSemesters([]);
    setSelectedSubjects(new Set());
    setExamDates({});
  }

  function changeCourse(values: string[]) {
    setCourseIds(values);
    setBranchIds([]);
    setBatches([]);
    setYearOfStudies([]);
    setSemesters([]);
    setSelectedSubjects(new Set());
    setExamDates({});
  }

  function changeBranch(values: string[]) {
    setBranchIds(values);
    setBatches([]);
    setYearOfStudies([]);
    setSemesters([]);
    setSelectedSubjects(new Set());
    setExamDates({});
  }

  function changeBatch(values: string[]) {
    setBatches(values);
    setYearOfStudies([]);
    setSemesters([]);
    setSelectedSubjects(new Set());
    setExamDates({});
  }

  function changeYear(values: string[]) {
    setYearOfStudies(values);
    setSemesters([]);
    setSelectedSubjects(new Set());
    setExamDates({});
  }

  function changeSemester(values: string[]) {
    setSemesters(values);
    setSelectedSubjects(new Set());
    setExamDates({});
  }

  function handleBranchSubjectDateChange(
    branchKey: string,
    branchSubjects: SubjectMappingEntry['subject'][],
    subjectId: number,
    newDate: string,
    forceCascade = false,
    overridePerDay?: number,
  ) {
    const selectedInBranch = branchSubjects.filter((s) => selectedSubjects.has(s.id));
    const idx = selectedInBranch.findIndex((s) => s.id === subjectId);
    const perDay = Math.max(1, overridePerDay ?? examsPerDayByBranch[branchKey] ?? 1);

    setExamDates((previous) => {
      const next = { ...previous, [subjectId]: newDate };
      if (!newDate || idx === -1) return next;

      const isFirstInBranch = idx === 0;
      for (let i = idx + 1; i < selectedInBranch.length; i++) {
        const targetSub = selectedInBranch[i];
        if (forceCascade || isFirstInBranch || !next[targetSub.id]) {
          const dayOffset = Math.floor((i - idx) / perDay);
          next[targetSub.id] = addDaysToIsoDate(newDate, dayOffset);
        }
      }
      return next;
    });
  }

  function handleBranchExamsPerDayChange(
    branchKey: string,
    branchSubjects: SubjectMappingEntry['subject'][],
    nextCount: number,
  ) {
    const clamped = Math.max(1, Math.min(10, nextCount));
    setExamsPerDayByBranch((prev) => ({ ...prev, [branchKey]: clamped }));

    const selectedInBranch = branchSubjects.filter((s) => selectedSubjects.has(s.id));
    if (selectedInBranch.length > 0) {
      const firstSub = selectedInBranch[0];
      const firstDate = examDates[firstSub.id];
      if (firstDate) {
        handleBranchSubjectDateChange(
          branchKey,
          branchSubjects,
          firstSub.id,
          firstDate,
          true,
          clamped,
        );
      }
    }
  }

  function toggleSubject(subjectId: number, checked: boolean) {
    setSelectedSubjects((previous) => {
      const next = new Set(previous);
      if (checked) next.add(subjectId);
      else next.delete(subjectId);
      return next;
    });
  }

  function toggleBranchSubjects(
    subjectsToToggle: SubjectMappingEntry['subject'][],
    selectAll: boolean,
  ) {
    setSelectedSubjects((previous) => {
      const next = new Set(previous);
      for (const subject of subjectsToToggle) {
        if (selectAll) {
          next.add(subject.id);
        } else {
          next.delete(subject.id);
        }
      }
      return next;
    });
  }

  function toggleSubjectsByType(typeCode: string, selectAll: boolean) {
    const target = typeCode.toLowerCase();
    const matchingSubjectIds = subjects
      .filter((s) => ((s.type || '').trim().toLowerCase() || 'other') === target)
      .map((s) => s.id);

    setSelectedSubjects((previous) => {
      const next = new Set(previous);
      for (const id of matchingSubjectIds) {
        if (selectAll) {
          next.add(id);
        } else {
          next.delete(id);
        }
      }
      return next;
    });
  }

  function toggleAllSubjects(selectAll: boolean) {
    if (selectAll) {
      setSelectedSubjects(new Set(subjects.map((s) => s.id)));
    } else {
      setSelectedSubjects(new Set());
    }
  }

  function continueCreation() {
    setError('');
    if (creationStep === 1) {
      if (!name.trim()) {
        setError('Enter an internal examination notification name.');
        return;
      }
      if (!regulationId || selectedScopes.length === 0) {
        setError('Select a regulation and at least one complete academic scope.');
        return;
      }
    }
    if (creationStep === 2) {
      if (selectedSubjects.size === 0) {
        setError('Select at least one subject.');
        return;
      }
      const missingBranchGroups = branchSubjectGroups.filter(
        (group) =>
          group.subjects.length > 0 &&
          !group.subjects.some((s) => selectedSubjects.has(s.id)),
      );
      if (missingBranchGroups.length > 0) {
        const missingBranches = missingBranchGroups.map((g) => g.branchName);
        setError(
          `Select at least one mapped subject for each branch in scope (missing subjects for: ${missingBranches.join(', ')}).`,
        );
        return;
      }
      if ([...selectedSubjects].some((subjectId) => !examDates[subjectId])) {
        setError('Set an examination date for every selected subject (setting the first subject date in a branch auto-fills the rest).');
        return;
      }
    }
    setCreationStep((step) => Math.min(step + 1, creationSteps.length));
  }

  async function createNotification() {
    if (!selectedScopes.length || !regulationId) {
      setError('Select a regulation and at least one complete academic scope.');
      return;
    }
    if (!name.trim()) {
      setError('Enter an internal examination notification name.');
      return;
    }
    if (selectedSubjects.size === 0) {
      setError('Select at least one subject.');
      return;
    }
    const missingDate = [...selectedSubjects].some(
      (subjectId) => !examDates[subjectId],
    );
    if (missingDate) {
      setError('Set an examination date for every selected subject.');
      return;
    }

    const chosenMappings = selectedMappings.filter((mapping) =>
      selectedSubjects.has(mapping.subjectId),
    );

    const missingBranchGroups = branchSubjectGroups.filter(
      (group) =>
        group.subjects.length > 0 &&
        !group.subjects.some((s) => selectedSubjects.has(s.id)),
    );
    if (missingBranchGroups.length > 0) {
      const missingBranches = missingBranchGroups.map((g) => g.branchName);
      setError(
        `Select at least one mapped subject for each branch in scope (missing subjects for: ${missingBranches.join(', ')}).`,
      );
      return;
    }

    const activeScopes = selectedScopes.filter((scope) =>
      scope.mappings.some((mapping) => selectedSubjects.has(mapping.subjectId)),
    );
    const scopesToUse = activeScopes.length > 0 ? activeScopes : selectedScopes;

    const subjectsByScope = new Map<
      string,
      CreateExamInput['subjects'][number]
    >();
    chosenMappings.forEach((mapping) => {
      const mappedSections =
        mapping.sectionMode === 'selected' && mapping.sections?.length
          ? mapping.sections
          : [null];
      mappedSections.forEach((section) => {
        const key = `${mapping.branchName}|${section ?? ''}|${mapping.subjectId}`;
        subjectsByScope.set(key, {
          subjectId: mapping.subjectId,
          branch: mapping.branchName,
          ...(section ? { section } : {}),
          fee: 0,
          examDate: examDates[mapping.subjectId],
          marksEntryDeadline:
            addDaysToIsoDate(
              examDates[mapping.subjectId],
              uploadDaysBySubject[mapping.subjectId] ?? 7,
            ) || null,
        });
      });
    });
    const subjectsList = [...subjectsByScope.values()];
    const dates = subjectsList
      .map((subject) => subject.examDate)
      .filter((d): d is string => Boolean(d))
      .sort();
    const uniqueBy = <T,>(values: T[]) => [...new Set(values)];
    const payload: CreateExamInput = {
      name: name.trim(),
      examCategory: 'INTERNAL',
      type: 'regular',
      types: ['regular'],
      regulationId: Number(regulationId),
      college: uniqueBy(scopesToUse.map((scope) => scope.college))
        .join(', ')
        .slice(0, 150),
      course: uniqueBy(scopesToUse.map((scope) => scope.course)).join(', '),
      courses: uniqueBy(scopesToUse.map((scope) => scope.course)),
      batch: uniqueBy(scopesToUse.map((scope) => scope.batch)).join(', '),
      batches: uniqueBy(scopesToUse.map((scope) => scope.batch)),
      yearOfStudy: scopesToUse[0].yearOfStudy,
      yearOfStudies: uniqueBy(scopesToUse.map((scope) => scope.yearOfStudy)),
      semester: scopesToUse[0].semester,
      semesters: uniqueBy(scopesToUse.map((scope) => scope.semester)),
      scopes: scopesToUse.map((scope) => {
        const scopeMappings = scope.mappings.filter((mapping) =>
          selectedSubjects.has(mapping.subjectId),
        );
        const sections = uniqueBy(
          scopeMappings.flatMap((mapping) =>
            mapping.sectionMode === 'selected' ? mapping.sections ?? [] : [],
          ),
        );
        return {
          college: scope.college,
          branch: scope.branch,
          branchId: scope.branchId,
          course: scope.course,
          courseId: scope.courseId,
          batch: scope.batch,
          yearOfStudy: scope.yearOfStudy,
          semester: scope.semester,
          sections,
        };
      }),
      subjects: subjectsList,
      examinationStartDate: dates[0] ?? undefined,
      examinationEndDate: dates[dates.length - 1] ?? undefined,
    };

    const isEditing = editingExamId !== null;
    setSaving(true);
    setError('');
    try {
      let savedExam: Exam;
      if (isEditing) {
        savedExam = await api.updateInternalExam(editingExamId, payload);
        toast.push('Internal examination notification updated.', 'success');
      } else {
        savedExam = await api.createInternalExam(payload);
        toast.push('Internal examination notification created as draft.', 'success');
      }
      onSuccess?.(savedExam);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : isEditing
          ? 'Failed to update internal examination.'
          : 'Failed to create internal examination.',
      );
    } finally {
      setSaving(false);
    }
  }

  if (loadingInitial) {
    return <LoadingBlock />;
  }

  return (
    <Card>
      <CardHeader
        title={editingExamId == null ? 'Create internal examination' : 'Edit internal examination'}
        description={
          editingExamId == null
            ? 'Scope → mapped subjects → dates → review.'
            : 'Update the notification scope, subjects and examination dates.'
        }
      />
      <CardBody className="space-y-6">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] pb-4 text-xs font-medium text-slate-500">
          {creationSteps.map((step, index) => {
            const stepNumber = index + 1;
            const isCurrent = creationStep === stepNumber;
            const isDone = creationStep > stepNumber;
            return (
              <div key={step} className="flex items-center gap-2">
                <span
                  className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
                    isCurrent
                      ? 'bg-[var(--primary)] text-white'
                      : isDone
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {stepNumber}
                </span>
                <span className={isCurrent ? 'font-semibold text-slate-900' : ''}>
                  {step}
                </span>
                {stepNumber < creationSteps.length ? (
                  <span className="text-slate-300">/</span>
                ) : null}
              </div>
            );
          })}
        </div>

        {error ? <Alert tone="danger">{error}</Alert> : null}

        {creationStep === 1 ? (
          <div className="grid gap-4 md:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span className="font-medium text-slate-700">Regulation</span>
              <select
                className="w-full rounded-lg border border-[var(--border)] bg-white px-3 py-2"
                value={regulationId}
                onChange={(event) => changeRegulation(event.target.value)}
              >
                <option value="">Select regulation</option>
                {regulations.map((regulation) => (
                  <option key={regulation.id} value={regulation.id}>
                    {regulation.code}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-sm">
              <span className="font-medium text-slate-700">Internal examination name</span>
              <input
                className="w-full rounded-lg border border-[var(--border)] px-3 py-2"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setIsAutoGeneratedName(false);
                }}
                placeholder="Select a mandatory cycle below or enter name"
                maxLength={200}
              />
            </label>
            {cycleGroups.totalMandatory > 0 && (
              <div className="md:col-span-2 rounded-lg border border-indigo-200 bg-indigo-50/50 p-3 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-indigo-950">
                    Regulation Cycle Notification Rules ({regulationSetting?.regulationCode})
                  </span>
                  {cycleGroups.totalHidden > 0 && !selectedCycleId && (
                    <span className="text-[11px] font-medium text-slate-600">
                      {cycleGroups.totalHidden} cycle{cycleGroups.totalHidden > 1 ? 's' : ''} already created for this scope
                    </span>
                  )}
                </div>

                {/* Clickable Mandatory Cycles grouped by Subject Type — hidden once a cycle is selected & name auto-generated */}
                {selectedCycleId && isAutoGeneratedName ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-indigo-200 bg-white px-3 py-2">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 font-bold text-[10px] uppercase">
                        Selected Cycle
                      </span>
                      {selectedCycleSubjectType && (
                        <span className="px-2 py-0.5 rounded bg-sky-100 text-sky-800 font-bold text-[10px] uppercase">
                          {selectedCycleSubjectType}
                        </span>
                      )}
                      <span className="font-bold text-slate-900">
                        {cycleGroups.groups
                          .find((g) => (g.subjectTypeCode || null) === (selectedCycleSubjectType || null))
                          ?.mandatoryCycles.find((c) => c.id === selectedCycleId)?.name || name}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCycleId(null);
                        setSelectedCycleSubjectType(null);
                        setIsAutoGeneratedName(false);
                        setName('');
                      }}
                      className="text-[11px] font-semibold text-indigo-700 hover:underline cursor-pointer"
                    >
                      Change cycle
                    </button>
                  </div>
                ) : cycleGroups.totalAvailable > 0 ? (
                  <div className="space-y-2">
                    <div className="text-[11px] text-slate-600 font-medium">
                      Click a mandatory cycle to auto-generate the internal notification name:
                    </div>
                    <div className="space-y-2">
                      {cycleGroups.groups
                        .filter((g) => g.availableMandatoryCycles.length > 0)
                        .map((group) => (
                          <div key={group.subjectTypeCode || 'general'} className="flex flex-wrap items-center gap-2">
                            {group.subjectTypeCode && (
                              <span className="px-2 py-0.5 rounded bg-slate-200/80 text-slate-800 font-bold text-[10px] uppercase">
                                {group.subjectTypeLabel}
                              </span>
                            )}
                            {group.availableMandatoryCycles.map((cycle, idx) => (
                              <button
                                key={`${group.subjectTypeCode || 'gen'}_${cycle.id || idx}`}
                                type="button"
                                onClick={() => handleSelectCycle(cycle, group.subjectTypeCode)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-950 text-[11px] font-bold transition-colors cursor-pointer shadow-2xs"
                              >
                                <span>{cycle.name}</span>
                                <span className="opacity-60">•</span>
                                <span className="text-[10px] font-semibold text-amber-800">
                                  Mandatory (Click to Auto-Name)
                                </span>
                              </button>
                            ))}
                          </div>
                        ))}
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-2.5 py-1.5">
                    All mandatory internal cycles already have notifications for the current scope.
                  </div>
                )}
              </div>
            )}
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 md:col-span-2">
              <MultiSelectFilter
                label="College"
                options={collegeOptions}
                values={collegeIds}
                onChange={changeCollege}
                disabled={!regulationId || loadingMappings}
                emptyMessage="Select a regulation to load colleges."
              />
              <MultiSelectFilter
                label="Programme"
                options={courseOptions}
                values={courseIds}
                onChange={changeCourse}
                disabled={collegeIds.length === 0 || loadingMappings}
                emptyMessage="Select at least one college to load programmes."
              />
              <MultiSelectFilter
                label="Branch"
                options={branchOptions}
                values={branchIds}
                onChange={changeBranch}
                disabled={courseIds.length === 0 || loadingMappings}
                emptyMessage="Select at least one programme to load branches."
              />
              <MultiSelectFilter
                label="Batch"
                options={batchOptions}
                values={batches}
                onChange={changeBatch}
                disabled={branchIds.length === 0 || loadingMappings}
                emptyMessage="Select at least one branch to load batches."
              />
              <MultiSelectFilter
                label="Program year"
                options={yearOptions}
                values={yearOfStudies}
                onChange={changeYear}
                disabled={batches.length === 0 || loadingMappings}
                emptyMessage="Select at least one batch to load program years."
              />
              <MultiSelectFilter
                label="Semester"
                options={semesterOptions}
                values={semesters}
                onChange={changeSemester}
                disabled={yearOfStudies.length === 0 || loadingMappings}
                emptyMessage="Select at least one program year to load semesters."
              />
              {regulationId && !loadingMappings && scopes.length === 0 ? (
                <p className="text-sm text-[var(--muted)] sm:col-span-2 lg:col-span-3">
                  No mapped academic scopes exist for this regulation.
                </p>
              ) : null}
            </div>
          </div>
        ) : null}

        {creationStep === 2 ? (
          <section className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Select mapped subjects &amp; examination dates
                </h3>
                <p className="mt-0.5 text-xs text-[var(--muted)]">
                  {selectedScopes.length > 0
                    ? `${selectedScopes.length} academic scope${selectedScopes.length === 1 ? '' : 's'} across ${branchSubjectGroups.length} branch${branchSubjectGroups.length === 1 ? '' : 'es'}. Setting the first date in a branch auto-fills subsequent subjects (+7 days marks upload window).`
                    : 'Choose subjects and examination dates for the selected academic scope.'}
                </p>
              </div>
              {subjects.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-slate-600 font-medium">
                    {selectedSubjects.size} / {subjects.length} selected
                  </span>
                  {selectedTypeFilter === 'all' ? (
                    <Button
                      type="button"
                      variant="secondary"
                      className="!py-1 !px-2.5 !text-xs"
                      onClick={() =>
                        toggleAllSubjects(
                          selectedSubjects.size !== subjects.length,
                        )
                      }
                    >
                      {selectedSubjects.size === subjects.length
                        ? 'Deselect all'
                        : 'Select all across all branches'}
                    </Button>
                  ) : (
                    (() => {
                      const filterTotal =
                        subjectTypeCounts.total[selectedTypeFilter] ?? 0;
                      const filterSelected =
                        subjectTypeCounts.selected[selectedTypeFilter] ?? 0;
                      const isAllFilterSelected =
                        filterTotal > 0 && filterSelected === filterTotal;
                      return (
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            className="!py-1 !px-2.5 !text-xs"
                            onClick={() =>
                              toggleSubjectsByType(
                                selectedTypeFilter,
                                !isAllFilterSelected,
                              )
                            }
                          >
                            {isAllFilterSelected
                              ? `Deselect all ${formatTypeName(selectedTypeFilter)}`
                              : `Select all ${formatTypeName(selectedTypeFilter)} (${filterTotal})`}
                          </Button>
                          <button
                            type="button"
                            onClick={() => setSelectedTypeFilter('all')}
                            className="text-xs text-[var(--muted)] hover:text-slate-800 underline cursor-pointer"
                          >
                            Show all types
                          </button>
                        </div>
                      );
                    })()
                  )}
                </div>
              ) : null}
            </div>

            {availableSubjectTypes.length > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-slate-50/70 p-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-slate-700 uppercase tracking-wide mr-1">
                    Filter by type:
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedTypeFilter('all')}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                      selectedTypeFilter === 'all'
                        ? 'bg-[var(--primary)] text-white shadow-sm font-semibold'
                        : 'bg-white text-slate-700 border border-[var(--border)] hover:bg-slate-100/70'
                    }`}
                  >
                    All ({selectedSubjects.size}/{subjects.length})
                  </button>
                  {availableSubjectTypes.map((typeCode) => {
                    const total = subjectTypeCounts.total[typeCode] ?? 0;
                    const sel = subjectTypeCounts.selected[typeCode] ?? 0;
                    const isActive = selectedTypeFilter === typeCode;
                    return (
                      <button
                        key={typeCode}
                        type="button"
                        onClick={() => setSelectedTypeFilter(typeCode)}
                        className={`rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer flex items-center gap-1.5 ${
                          isActive
                            ? 'bg-[var(--primary)] text-white shadow-sm font-semibold'
                            : 'bg-white text-slate-700 border border-[var(--border)] hover:bg-slate-100/70'
                        }`}
                      >
                        <span>{formatTypeName(typeCode)}</span>
                        <span
                          className={`rounded px-1.5 py-0.2 text-[10px] ${
                            isActive
                              ? 'bg-white/20 text-white font-semibold'
                              : sel > 0
                              ? 'bg-emerald-100 text-emerald-800 font-semibold'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {sel}/{total}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-slate-500 font-medium">Quick Select:</span>
                  {availableSubjectTypes.map((typeCode) => {
                    const total = subjectTypeCounts.total[typeCode] ?? 0;
                    const sel = subjectTypeCounts.selected[typeCode] ?? 0;
                    const isAllSel = total > 0 && sel === total;
                    return (
                      <button
                        key={`quick_${typeCode}`}
                        type="button"
                        onClick={() => toggleSubjectsByType(typeCode, !isAllSel)}
                        className={`rounded border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                          isAllSel
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                            : 'border-[var(--border)] bg-white text-slate-700 hover:bg-slate-100'
                        }`}
                        title={isAllSel ? `Deselect all ${formatTypeName(typeCode)}` : `Select all ${formatTypeName(typeCode)}`}
                      >
                        {isAllSel ? `✓ ${formatTypeName(typeCode)}` : `+ ${formatTypeName(typeCode)}`}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {filteredBranchGroups.length === 0 ? (
              <p className="rounded-lg border border-dashed border-[var(--border)] p-4 text-sm text-[var(--muted)]">
                No mapped subjects are available for this scope.
              </p>
            ) : (
              <div className="space-y-4">
                {filteredBranchGroups.map((group) => {
                  const branchSelectedCount = group.subjects.filter((s) =>
                    selectedSubjects.has(s.id),
                  ).length;
                  const isBranchAllSelected =
                    group.subjects.length > 0 &&
                    branchSelectedCount === group.subjects.length;
                  const hasNoneSelected = branchSelectedCount === 0;

                  const branchKey = `${group.branchId}_${group.courseName ?? ''}`;
                  const branchExamsPerDay = examsPerDayByBranch[branchKey] ?? 1;

                  return (
                    <div
                      key={branchKey}
                      className="rounded-lg border border-[var(--border)] bg-white overflow-hidden shadow-sm"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] bg-slate-50/90 px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sm text-slate-900">
                            {group.branchName}
                          </span>
                          {group.courseName ? (
                            <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                              {group.courseName}
                            </span>
                          ) : null}
                          {selectedTypeFilter !== 'all' ? (
                            <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 uppercase tracking-wide">
                              {formatTypeName(selectedTypeFilter)}
                            </span>
                          ) : null}
                          <span
                            className={`rounded-full px-2 py-0.5 text-xs font-medium border ${
                              hasNoneSelected
                                ? 'bg-amber-50 text-amber-800 border-amber-200'
                                : isBranchAllSelected
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : 'bg-sky-50 text-sky-800 border-sky-200'
                            }`}
                          >
                            {hasNoneSelected
                              ? `0 / ${group.subjects.length} selected`
                              : isBranchAllSelected
                              ? `All ${group.subjects.length} selected`
                              : `${branchSelectedCount} / ${group.subjects.length} selected`}
                          </span>
                        </div>
                        {group.subjects.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-3">
                            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                              <span className="font-semibold">Exams / day:</span>
                              <input
                                type="number"
                                min={1}
                                max={10}
                                aria-label={`Exams per day for ${group.branchName}`}
                                value={branchExamsPerDay}
                                onChange={(event) => {
                                  const parsed = parseInt(event.target.value, 10);
                                  handleBranchExamsPerDayChange(
                                    branchKey,
                                    group.subjects,
                                    Number.isNaN(parsed) ? 1 : parsed,
                                  );
                                }}
                                className="w-14 rounded-md border border-[var(--border)] bg-white px-2 py-0.5 text-xs font-bold text-slate-900 text-center"
                              />
                            </label>
                            <button
                              type="button"
                              className="text-xs font-medium text-[var(--primary)] hover:underline cursor-pointer"
                              onClick={() =>
                                toggleBranchSubjects(group.subjects, !isBranchAllSelected)
                              }
                            >
                              {isBranchAllSelected
                                ? `Deselect ${selectedTypeFilter === 'all' ? 'branch' : formatTypeName(selectedTypeFilter)}`
                                : `Select all ${selectedTypeFilter === 'all' ? 'for branch' : formatTypeName(selectedTypeFilter)}`}
                            </button>
                          </div>
                        ) : null}
                      </div>

                      {group.subjects.length === 0 ? (
                        <p className="p-4 text-xs text-[var(--muted)] italic">
                          {selectedTypeFilter === 'all'
                            ? 'No mapped subjects available for this branch.'
                            : `No ${formatTypeName(selectedTypeFilter)} subjects mapped for this branch.`}
                        </p>
                      ) : (
                        <div className="grid gap-2 p-3 sm:grid-cols-2">
                          {group.subjects.map((subject) => {
                            const isChecked = selectedSubjects.has(subject.id);
                            const typeLower = (subject.type || '').toLowerCase();
                            const typeBadgeClass =
                              typeLower.includes('lab') || typeLower.includes('practical')
                                ? 'bg-purple-100 text-purple-800 border border-purple-200'
                                : typeLower.includes('theory')
                                ? 'bg-blue-100 text-blue-800 border border-blue-200'
                                : 'bg-slate-100 text-slate-700 border border-slate-200';

                            const currentDate = examDates[subject.id] ?? '';
                            const uploadDays = uploadDaysBySubject[subject.id] ?? 7;
                            const deadlineDate = currentDate
                              ? addDaysToIsoDate(currentDate, uploadDays)
                              : '';

                            return (
                              <div
                                key={subject.id}
                                className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 text-sm transition ${
                                  isChecked
                                    ? 'border-emerald-300 bg-emerald-50/30'
                                    : 'border-[var(--border)] bg-white hover:bg-slate-50/70'
                                }`}
                              >
                                <label className="flex items-start gap-3 min-w-0 flex-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                                    checked={isChecked}
                                    onChange={(event) =>
                                      toggleSubject(subject.id, event.target.checked)
                                    }
                                  />
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <span className="font-semibold text-slate-900">
                                        {subject.code}
                                      </span>
                                      {subject.type ? (
                                        <span
                                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${typeBadgeClass}`}
                                        >
                                          {formatTypeName(subject.type)}
                                        </span>
                                      ) : null}
                                    </div>
                                    <p className="mt-0.5 text-xs text-slate-600 truncate">
                                      {subject.name}
                                    </p>
                                  </div>
                                </label>
                                {isChecked && (
                                  <div className="flex flex-wrap items-end gap-2 shrink-0">
                                    <div className="flex flex-col gap-0.5">
                                      <span className="text-[10px] font-semibold text-slate-500 uppercase">
                                        Exam Date
                                      </span>
                                      <input
                                        type="date"
                                        aria-label={`Exam date for ${subject.code}`}
                                        className="rounded-md border border-[var(--border)] bg-white px-2 py-1 text-xs font-medium text-slate-800"
                                        value={currentDate}
                                        onChange={(event) =>
                                          handleBranchSubjectDateChange(
                                            branchKey,
                                            group.subjects,
                                            subject.id,
                                            event.target.value,
                                          )
                                        }
                                      />
                                    </div>
                                    <div className="flex flex-col gap-0.5">
                                      <span className="text-[10px] font-semibold text-emerald-700 uppercase">
                                        Upload Days
                                      </span>
                                      <div className="flex items-center gap-1.5">
                                        <input
                                          type="number"
                                          min={0}
                                          max={90}
                                          aria-label={`Marks upload days for ${subject.code}`}
                                          className="w-16 rounded-md border border-emerald-300 bg-white px-2 py-1 text-xs font-bold text-emerald-900 text-center"
                                          value={uploadDays}
                                          onChange={(event) => {
                                            const parsed = parseInt(event.target.value, 10);
                                            const val = Number.isNaN(parsed) ? 0 : Math.max(0, Math.min(90, parsed));
                                            setUploadDaysBySubject((prev) => ({
                                              ...prev,
                                              [subject.id]: val,
                                            }));
                                          }}
                                        />
                                        {deadlineDate && (
                                          <span className="text-[10px] font-medium text-emerald-700 whitespace-nowrap">
                                            Due: {fmtDate(deadlineDate)}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        ) : null}

        {creationStep === 3 ? (
          <section className="space-y-4">
            <div>
              <h3 className="text-sm font-semibold text-slate-800">
                Review internal examination
              </h3>
              <p className="mt-1 text-sm text-[var(--muted)]">
                Confirm the notification details before saving it as a draft.
              </p>
            </div>
            <dl className="grid gap-3 rounded-lg bg-slate-50 p-4 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-[var(--muted)]">Examination name</dt>
                <dd className="font-medium text-slate-900">{name}</dd>
              </div>
              <div>
                <dt className="text-[var(--muted)]">Regulation</dt>
                <dd className="font-medium text-slate-900">
                  {regulations.find(
                    (regulation) => String(regulation.id) === regulationId,
                  )?.code ?? '—'}
                </dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-[var(--muted)]">Academic scope</dt>
                {selectedScopes.length > 0 ? (
                  <dd className="mt-2 grid gap-2 sm:grid-cols-2">
                    {groupScopeDisplayRows(
                      selectedScopes.filter((scope) =>
                        scope.mappings.some((m) =>
                          selectedSubjects.has(m.subjectId),
                        ),
                      ).length > 0
                        ? selectedScopes.filter((scope) =>
                            scope.mappings.some((m) =>
                              selectedSubjects.has(m.subjectId),
                            ),
                          )
                        : selectedScopes,
                    ).map((scope) => (
                      <div
                        key={JSON.stringify(scope)}
                        className="rounded-lg border border-[var(--border)] bg-white p-3 font-medium text-slate-900"
                      >
                        <p>
                          {scope.college ? `${scope.college} · ` : ''}
                          {scope.course}
                        </p>
                        <p className="mt-1 text-xs font-normal text-slate-700">
                          {scope.branches.join(' · ')}
                        </p>
                        <p className="mt-1 text-xs font-normal text-[var(--muted)]">
                          {scope.batch} · Y{scope.yearOfStudy} / S{scope.semester}
                        </p>
                      </div>
                    ))}
                  </dd>
                ) : (
                  <dd className="font-medium text-slate-900">—</dd>
                )}
              </div>
              <div className="sm:col-span-2">
                <dt className="mb-2 font-medium text-slate-700 text-xs uppercase tracking-wide">
                  Examination Timetable Preview (Date × Branch)
                </dt>
                <dd>
                  {(() => {
                    const activeGroups = branchSubjectGroups.filter((group) =>
                      group.subjects.some((s) => selectedSubjects.has(s.id)),
                    );
                    const uniqueDates = [
                      ...new Set(
                        activeGroups.flatMap((group) =>
                          group.subjects
                            .filter((s) => selectedSubjects.has(s.id) && examDates[s.id])
                            .map((s) => examDates[s.id]),
                        ),
                      ),
                    ].sort();

                    if (activeGroups.length === 0 || uniqueDates.length === 0) {
                      return (
                        <div className="rounded-lg border border-dashed border-[var(--border)] bg-white p-4 text-xs text-[var(--muted)]">
                          No subjects and dates selected yet.
                        </div>
                      );
                    }

                    return (
                      <div className="overflow-x-auto rounded-lg border border-[var(--border)] bg-white shadow-2xs">
                        <table className="w-full border-collapse text-left text-xs">
                          <thead>
                            <tr className="bg-slate-100/90 border-b border-[var(--border)] text-slate-800">
                              <th className="px-3 py-2 font-bold whitespace-nowrap border-r border-[var(--border)]">
                                Exam Date
                              </th>
                              {activeGroups.map((group) => (
                                <th
                                  key={`th_${group.branchId}_${group.courseName ?? ''}`}
                                  className="px-3 py-2 font-bold border-r last:border-r-0 border-[var(--border)] min-w-[160px]"
                                >
                                  <div>{group.branchName}</div>
                                  {group.courseName && (
                                    <div className="text-[10px] font-normal text-slate-500">
                                      {group.courseName}
                                    </div>
                                  )}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border)]">
                            {uniqueDates.flatMap((dateStr) => {
                              const branchCells = activeGroups.map((group) =>
                                group.subjects.filter(
                                  (s) =>
                                    selectedSubjects.has(s.id) &&
                                    examDates[s.id] === dateStr,
                                ),
                              );
                              const maxSlots = Math.max(
                                1,
                                ...branchCells.map((list) => list.length),
                              );

                              return Array.from({ length: maxSlots }, (_, slotIdx) => (
                                <tr
                                  key={`${dateStr}_slot_${slotIdx}`}
                                  className="hover:bg-slate-50/50 align-top"
                                >
                                  {slotIdx === 0 && (
                                    <td
                                      rowSpan={maxSlots}
                                      className="px-3 py-2 font-semibold text-slate-900 whitespace-nowrap border-r border-[var(--border)] bg-slate-50/40 align-middle"
                                    >
                                      <div>{fmtDate(dateStr)}</div>
                                      {maxSlots > 1 && (
                                        <div className="text-[10px] font-medium text-slate-500 mt-0.5">
                                          {maxSlots} slots
                                        </div>
                                      )}
                                    </td>
                                  )}
                                  {activeGroups.map((group, gIdx) => {
                                    const sub = branchCells[gIdx][slotIdx];
                                    return (
                                      <td
                                        key={`td_${dateStr}_${slotIdx}_${group.branchId}_${group.courseName ?? ''}`}
                                        className="px-3 py-2 border-r last:border-r-0 border-[var(--border)]"
                                      >
                                        {!sub ? (
                                          <span className="text-slate-300">—</span>
                                        ) : (
                                          <div className="leading-snug">
                                            <div className="font-semibold text-slate-900">
                                              {sub.code}
                                              <span className="ml-1.5 font-normal text-slate-600">
                                                {sub.name}
                                              </span>
                                            </div>
                                            <div className="text-[10px] font-medium text-emerald-700 mt-0.5">
                                              Upload: {uploadDaysBySubject[sub.id] ?? 7}d (Due{' '}
                                              {fmtDate(
                                                addDaysToIsoDate(
                                                  dateStr,
                                                  uploadDaysBySubject[sub.id] ?? 7,
                                                ),
                                              )}
                                              )
                                            </div>
                                          </div>
                                        )}
                                      </td>
                                    );
                                  })}
                                </tr>
                              ));
                            })}
                          </tbody>
                        </table>
                      </div>
                    );
                  })()}
                </dd>
              </div>
            </dl>
          </section>
        ) : null}

        <div className="flex flex-wrap justify-between gap-3 border-t border-[var(--border)] pt-4">
          <Button
            type="button"
            variant="secondary"
            onClick={onCancel}
            disabled={saving}
          >
            Cancel
          </Button>
          <div className="flex gap-2">
            {creationStep > 1 ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setError('');
                  setCreationStep((step) => Math.max(step - 1, 1));
                }}
                disabled={saving}
              >
                Back
              </Button>
            ) : null}
            {creationStep < creationSteps.length ? (
              <Button
                type="button"
                onClick={continueCreation}
                disabled={saving}
              >
                Next
              </Button>
            ) : (
              <Button
                type="button"
                onClick={() => void createNotification()}
                disabled={saving}
              >
                {saving
                  ? 'Saving...'
                  : editingExamId == null
                  ? 'Create draft notification'
                  : 'Update notification'}
              </Button>
            )}
          </div>
        </div>
      </CardBody>
    </Card>
  );
}
