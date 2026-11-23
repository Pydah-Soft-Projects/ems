/* eslint-disable react-hooks/set-state-in-effect */

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useToast } from '@/components/ui/Toast';
import { api, ApiError } from '@/lib/api';
import { getStoredUser } from '@/lib/auth';
import { Regulation } from '@/types/regulation';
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

const creationSteps = ['Scope', 'Subjects', 'Dates', 'Review'];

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
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [mappings, setMappings] = useState<SubjectMappingEntry[]>([]);
  const [regulationId, setRegulationId] = useState('');
  const [collegeIds, setCollegeIds] = useState<string[]>([]);
  const [courseIds, setCourseIds] = useState<string[]>([]);
  const [branchIds, setBranchIds] = useState<string[]>([]);
  const [batches, setBatches] = useState<string[]>([]);
  const [yearOfStudies, setYearOfStudies] = useState<string[]>([]);
  const [semesters, setSemesters] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [examDates, setExamDates] = useState<Record<number, string>>({});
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
      const regulationList = await api.getInternalExamRegulations();
      setRegulations(regulationList.filter((r) => r.status === 'active'));

      const targetExam = initialExam ?? (examId ? await api.getExam(examId) : null);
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

  function changeRegulation(value: string) {
    setRegulationId(value);
    setCollegeIds([]);
    setCourseIds([]);
    setBranchIds([]);
    setBatches([]);
    setYearOfStudies([]);
    setSemesters([]);
    setSelectedSubjects(new Set());
    setSelectedTypeFilter('all');
    setExamDates({});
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
    }
    if (
      creationStep === 3 &&
      [...selectedSubjects].some((subjectId) => !examDates[subjectId])
    ) {
      setError('Set an examination date for every selected subject.');
      return;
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
              <span className="font-medium text-slate-700">Internal examination name</span>
              <input
                className="w-full rounded-lg border border-[var(--border)] px-3 py-2"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. Internal Examination - Semester 1"
                maxLength={200}
              />
            </label>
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
                    {regulation.code} — {regulation.name}
                  </option>
                ))}
              </select>
            </label>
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
                  Select mapped subjects
                </h3>
                <p className="mt-0.5 text-xs text-[var(--muted)]">
                  {selectedScopes.length > 0
                    ? `${selectedScopes.length} academic scope${selectedScopes.length === 1 ? '' : 's'} across ${branchSubjectGroups.length} branch${branchSubjectGroups.length === 1 ? '' : 'es'}`
                    : 'Choose subjects for the selected academic scope.'}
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

                  return (
                    <div
                      key={`${group.branchId}_${group.courseName ?? ''}`}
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

                            return (
                              <label
                                key={subject.id}
                                className={`flex items-start gap-3 rounded-lg border p-3 text-sm cursor-pointer transition ${
                                  isChecked
                                    ? 'border-emerald-300 bg-emerald-50/30'
                                    : 'border-[var(--border)] bg-white hover:bg-slate-50/70'
                                }`}
                              >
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
                                  <p className="mt-0.5 text-xs text-slate-600">
                                    {subject.name}
                                  </p>
                                </div>
                              </label>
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
              <h3 className="text-base font-semibold text-slate-900">
                Examination dates
              </h3>
              <p className="mt-0.5 text-xs text-[var(--muted)]">
                Choose an examination date for each selected subject across mapped branches.
              </p>
            </div>
            <div className="space-y-4">
              {branchSubjectGroups
                .filter((group) =>
                  group.subjects.some((s) => selectedSubjects.has(s.id)),
                )
                .map((group) => {
                  const branchSelected = group.subjects.filter((s) =>
                    selectedSubjects.has(s.id),
                  );
                  return (
                    <div
                      key={`date_${group.branchId}_${group.courseName ?? ''}`}
                      className="rounded-lg border border-[var(--border)] bg-white overflow-hidden shadow-sm"
                    >
                      <div className="flex items-center justify-between border-b border-[var(--border)] bg-slate-50/90 px-4 py-2 text-xs font-semibold text-slate-800">
                        <span>
                          {group.branchName}
                          {group.courseName ? ` · ${group.courseName}` : ''}
                        </span>
                        <span className="text-slate-500 font-normal">
                          {branchSelected.length} subject{branchSelected.length === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="grid gap-2 p-3 sm:grid-cols-2">
                        {branchSelected.map((subject) => (
                          <label
                            key={`date_${group.branchId}_${subject.id}`}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-white p-3 text-sm hover:border-slate-300"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-slate-900">
                                  {subject.code}
                                </span>
                                {subject.type ? (
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 uppercase">
                                    {formatTypeName(subject.type)}
                                  </span>
                                ) : null}
                              </div>
                              <p className="text-xs text-[var(--muted)] truncate">
                                {subject.name}
                              </p>
                            </div>
                            <input
                              type="date"
                              aria-label={`Exam date for ${subject.code}`}
                              className="rounded-md border border-[var(--border)] px-2.5 py-1.5 text-sm"
                              value={examDates[subject.id] ?? ''}
                              onChange={(event) =>
                                setExamDates((previous) => ({
                                  ...previous,
                                  [subject.id]: event.target.value,
                                }))
                              }
                            />
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}
            </div>
          </section>
        ) : null}

        {creationStep === 4 ? (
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
                  Subjects and dates by mapped branch
                </dt>
                <dd className="space-y-3">
                  {branchSubjectGroups
                    .filter((group) =>
                      group.subjects.some((s) => selectedSubjects.has(s.id)),
                    )
                    .map((group) => {
                      const branchSelected = group.subjects.filter((s) =>
                        selectedSubjects.has(s.id),
                      );
                      return (
                        <div
                          key={`review_${group.branchId}_${group.courseName ?? ''}`}
                          className="rounded-lg border border-[var(--border)] bg-white p-3"
                        >
                          <div className="border-b border-slate-100 pb-1.5 mb-2 flex items-center justify-between">
                            <span className="text-xs font-semibold text-slate-900">
                              {group.branchName}
                              {group.courseName ? ` · ${group.courseName}` : ''}
                            </span>
                            <span className="text-[11px] text-[var(--muted)]">
                              {branchSelected.length} subject{branchSelected.length === 1 ? '' : 's'}
                            </span>
                          </div>
                          <ul className="divide-y divide-slate-100 text-sm">
                            {branchSelected.map((subject) => (
                              <li
                                key={`rev_${group.branchId}_${subject.id}`}
                                className="flex justify-between gap-3 py-1.5"
                              >
                                <span>
                                  <span className="font-medium text-slate-800">
                                    {subject.code}
                                  </span>
                                  {subject.type ? (
                                    <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 uppercase">
                                      {formatTypeName(subject.type)}
                                    </span>
                                  ) : null}
                                  <span className="ml-2 text-xs text-[var(--muted)]">
                                    {subject.name}
                                  </span>
                                </span>
                                <time className="shrink-0 font-medium text-xs text-slate-700">
                                  {examDates[subject.id] ? fmtDate(examDates[subject.id]) : '—'}
                                </time>
                              </li>
                            ))}
                          </ul>
                        </div>
                      );
                    })}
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
