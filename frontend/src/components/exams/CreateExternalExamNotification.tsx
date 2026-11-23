'use client';

import React, { useState, useEffect, useMemo } from 'react';
import { Card, CardHeader, CardBody } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { Badge } from '@/components/ui/Badge';
import { PageHeader } from '@/components/ui/PageHeader';
import { LoadingBlock } from '@/components/ui/Spinner';
import { useToast } from '@/components/ui/Toast';
import { api, ApiError } from '@/lib/api';
import { getStoredUser } from '@/lib/auth';
import type {
  ExamType,
  ExamSession,
  CreateExamInput,
  ExamScopeInput,
  ExamSubjectFeeInput,
} from '@/types/exam';
import type { Regulation, RegulationScope } from '@/types/regulation';
import type { SubjectMappingEntry } from '@/types/subject';
import type { SdmsCourse } from '@/types/sdms';

interface CreateExternalExamNotificationProps {
  regulations: Regulation[];
  onSuccess: () => void;
  onCancel: () => void;
}

const creationSteps = ['Scope', 'Subjects', 'Timetable & Dates', 'Review'];

// Course duration inference helper based on academic programme
function getCourseTotalYears(courseName: string): number {
  const lower = courseName.toLowerCase().trim();
  if (/b\.?\s*arch|pharm\.?\s*d/i.test(lower)) return 5;
  if (/b\.?\s*tech|b\.?\s*e|b\.?\s*pharm/i.test(lower)) return 4;
  if (/diploma|polytechnic|b\.?\s*sc|b\.?\s*com|bba|bca|b\.?\s*a/i.test(lower)) return 3;
  if (/m\.?\s*tech|m\.?\s*e|mba|mca|m\.?\s*pharm|m\.?\s*sc|m\.?\s*com|master/i.test(lower)) return 2;
  return 4; // default
}

// Time calculation helper
function computeDuration(start: string, end: string): number {
  if (!start || !end) return 180;
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  if (isNaN(sh) || isNaN(sm) || isNaN(eh) || isNaN(em)) return 180;
  const total = eh * 60 + em - (sh * 60 + sm);
  return total > 0 ? total : 180;
}

// Next working day helper (skips Sundays)
function nextWorkingDate(dateStr: string): string {
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  d.setDate(d.getDate() + 1);
  if (d.getDay() === 0) {
    d.setDate(d.getDate() + 1); // Skip Sunday
  }
  return d.toISOString().split('T')[0];
}

// Format Subject Type for Display
function formatTypeName(t?: string | null): string {
  if (!t) return 'Theory';
  const clean = t.trim().toLowerCase();
  if (clean === 'theory') return 'Theory';
  if (clean === 'practical' || clean === 'lab') return 'Practical';
  if (clean === 'elective') return 'Elective';
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function getTypeBadgeStyle(t?: string | null): string {
  const clean = (t || '').trim().toLowerCase();
  if (clean === 'theory') return 'bg-blue-50 text-blue-800 border-blue-200';
  if (clean === 'practical' || clean === 'lab') return 'bg-emerald-50 text-emerald-800 border-emerald-200';
  if (clean === 'elective') return 'bg-purple-50 text-purple-800 border-purple-200';
  return 'bg-slate-100 text-slate-800 border-slate-200';
}

interface SubjectScheduleItem {
  mappingId: number;
  subjectId: number;
  code: string;
  name: string;
  branch: string;
  course: string;
  yearOfStudy: number;
  semester: number;
  subjectType: string;
  examDate: string;
  session: ExamSession;
  startTime: string;
  endTime: string;
  durationMinutes: number;
}

export function CreateExternalExamNotification({
  regulations,
  onSuccess,
  onCancel,
}: CreateExternalExamNotificationProps) {
  const toast = useToast();
  const user = getStoredUser();

  const [step, setStep] = useState(1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Step 1: Scope & Basic Details (Multi-selection enabled)
  const [name, setName] = useState('');
  const [regulationId, setRegulationId] = useState<string>('');
  const [college, setCollege] = useState('');
  const [selectedCourses, setSelectedCourses] = useState<string[]>([]);
  const [selectedBatches, setSelectedBatches] = useState<string[]>([]);
  const [selectedYears, setSelectedYears] = useState<number[]>([1]);
  const [selectedSemesters, setSelectedSemesters] = useState<number[]>([1]);
  const [selectedBranches, setSelectedBranches] = useState<string[]>([]);
  const [allowedTypes, setAllowedTypes] = useState<ExamType[]>(['regular', 'supply']);

  // Subject mappings loaded for the regulation
  const [allMappings, setAllMappings] = useState<SubjectMappingEntry[]>([]);
  const [loadingMappings, setLoadingMappings] = useState(false);
  const [selectedMappingIds, setSelectedMappingIds] = useState<Set<number>>(new Set());

  // Step 2: Subject Type Selection & Filtering
  const [selectedTypeFilter, setSelectedTypeFilter] = useState<string>('all');

  // Step 3: Timetable & Dates
  const [examinationStartDate, setExaminationStartDate] = useState('');
  const [examinationEndDate, setExaminationEndDate] = useState('');
  const [schedules, setSchedules] = useState<Record<number, SubjectScheduleItem>>({});

  // Quick fill defaults
  const [defaultSession, setDefaultSession] = useState<ExamSession>('FN');
  const [defaultStartTime, setDefaultStartTime] = useState('10:00');
  const [defaultEndTime, setDefaultEndTime] = useState('13:00');

  // Load regulation subject mappings when regulation is chosen
  useEffect(() => {
    if (!regulationId) {
      setAllMappings([]);
      return;
    }
    let cancelled = false;
    const load = async () => {
      setLoadingMappings(true);
      setError('');
      try {
        const entries = await api.getSubjectMappings({ regulationId: Number(regulationId) });
        if (!cancelled) {
          setAllMappings(entries);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : 'Failed to load subject mappings for regulation.');
        }
      } finally {
        if (!cancelled) {
          setLoadingMappings(false);
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [regulationId]);

  // Derived options from regulation and its mappings
  const selectedReg = useMemo(() => {
    if (!regulationId) return null;
    return regulations.find((r) => r.id === Number(regulationId)) || null;
  }, [regulations, regulationId]);

  const availableColleges = useMemo(() => {
    const set = new Set<string>();
    selectedReg?.scopes?.forEach((s: RegulationScope) => {
      if (s.collegeName?.trim()) set.add(s.collegeName.trim());
    });
    allMappings.forEach((m) => {
      if (m.collegeName?.trim()) set.add(m.collegeName.trim());
    });
    let list = Array.from(set).sort();
    if (!user?.isSuperAdmin && Array.isArray(user?.collegeNames) && user.collegeNames.length > 0) {
      const allowed = new Set(user.collegeNames);
      list = list.filter((c) => allowed.has(c));
    }
    return list;
  }, [selectedReg, allMappings, user]);

  const availableCourses = useMemo(() => {
    const set = new Set<string>();
    const isTargetCollege = (cName?: string | null) =>
      !college || cName?.trim().toLowerCase() === college.trim().toLowerCase();

    selectedReg?.scopes?.forEach((s: RegulationScope) => {
      if (isTargetCollege(s.collegeName) && s.courseName?.trim()) {
        set.add(s.courseName.trim());
      }
    });
    allMappings.forEach((m) => {
      if (isTargetCollege(m.collegeName) && m.courseName?.trim()) {
        set.add(m.courseName.trim());
      }
    });
    return Array.from(set).sort();
  }, [selectedReg, allMappings, college]);

  const [sdmsCourses, setSdmsCourses] = useState<SdmsCourse[]>([]);

  // Find college ID for SDMS lookup
  const selectedCollegeId = useMemo(() => {
    if (!college) return null;
    const scopeMatch = selectedReg?.scopes?.find(
      (s: RegulationScope) => s.collegeName?.trim().toLowerCase() === college.trim().toLowerCase(),
    );
    if (scopeMatch?.collegeId) return scopeMatch.collegeId;
    const mapMatch = allMappings.find(
      (m) => m.collegeName?.trim().toLowerCase() === college.trim().toLowerCase(),
    );
    return mapMatch?.collegeId || null;
  }, [college, selectedReg, allMappings]);

  // Load SDMS courses for college to know exact totalYears
  useEffect(() => {
    if (!selectedCollegeId) {
      setSdmsCourses([]);
      return;
    }
    api
      .getSdmsCourses(selectedCollegeId, false)
      .then((data) => setSdmsCourses(data || []))
      .catch(() => setSdmsCourses([]));
  }, [selectedCollegeId]);

  // Helper to get total years for a course
  const getCourseYears = (courseName: string): number => {
    const sdms = sdmsCourses.find(
      (c) => c.name.trim().toLowerCase() === courseName.trim().toLowerCase(),
    );
    if (sdms?.totalYears && sdms.totalYears > 0) {
      return sdms.totalYears;
    }
    return getCourseTotalYears(courseName);
  };

  const availableBatches = useMemo(() => {
    const set = new Set<string>();
    allMappings.forEach((m) => {
      if (m.batch?.trim()) set.add(m.batch.trim());
    });
    return Array.from(set).sort().reverse();
  }, [allMappings]);

  // Dynamically load years based on selected courses
  const availableYears = useMemo(() => {
    if (selectedCourses.length === 0) {
      return [1, 2, 3, 4];
    }

    const yearSet = new Set<number>();

    // 1. Determine years based on each selected course's total duration
    selectedCourses.forEach((cName) => {
      const totalY = getCourseYears(cName);
      for (let y = 1; y <= totalY; y++) {
        yearSet.add(y);
      }
    });

    // 2. Also ensure any year present in subject mappings for the selected courses is included
    const courseSet = new Set(selectedCourses.map((c) => c.trim().toLowerCase()));
    allMappings.forEach((m) => {
      if (courseSet.has(m.courseName?.trim().toLowerCase()) && m.yearOfStudy) {
        yearSet.add(Number(m.yearOfStudy));
      }
    });

    return Array.from(yearSet).sort((a, b) => a - b);
  }, [selectedCourses, sdmsCourses, allMappings]);

  // Synchronize selectedYears with availableYears when courses change
  useEffect(() => {
    if (availableYears.length > 0) {
      setSelectedYears((prev) => {
        const valid = prev.filter((y) => availableYears.includes(y));
        if (valid.length > 0) return valid;
        return [availableYears[0]];
      });
    }
  }, [availableYears]);

  const availableSemesters = useMemo(() => {
    const set = new Set<number>();
    allMappings.forEach((m) => {
      if (m.semester) set.add(Number(m.semester));
    });
    if (set.size === 0) return [1, 2];
    return Array.from(set).sort((a, b) => a - b);
  }, [allMappings]);

  const availableBranches = useMemo(() => {
    const set = new Set<string>();
    const isTargetCollege = (cName?: string | null) =>
      !college || cName?.trim().toLowerCase() === college.trim().toLowerCase();
    const courseSet = new Set(selectedCourses.map((c) => c.trim().toLowerCase()));

    allMappings.forEach((m) => {
      if (isTargetCollege(m.collegeName)) {
        if (courseSet.size === 0 || courseSet.has(m.courseName?.trim().toLowerCase())) {
          if (m.branchName?.trim()) {
            set.add(m.branchName.trim());
          }
        }
      }
    });
    return Array.from(set).sort();
  }, [allMappings, college, selectedCourses]);

  // Set default college/course when available
  useEffect(() => {
    if (availableColleges.length === 1 && !college) {
      setCollege(availableColleges[0]);
    }
  }, [availableColleges, college]);

  useEffect(() => {
    if (availableCourses.length === 1 && selectedCourses.length === 0) {
      setSelectedCourses([availableCourses[0]]);
    }
  }, [availableCourses, selectedCourses.length]);

  // Scoped mappings based on multi-selected scope
  const scopedMappings = useMemo(() => {
    if (!college || selectedCourses.length === 0 || selectedBranches.length === 0) return [];
    const courseSet = new Set(selectedCourses.map((c) => c.trim().toLowerCase()));
    const branchSet = new Set(selectedBranches);
    const batchSet = new Set(selectedBatches.map((b) => b.trim().toLowerCase()));
    const yearSet = new Set(selectedYears);
    const semSet = new Set(selectedSemesters);

    return allMappings.filter((m) => {
      if (m.collegeName?.trim().toLowerCase() !== college.trim().toLowerCase()) return false;
      if (!courseSet.has(m.courseName?.trim().toLowerCase())) return false;
      if (!branchSet.has(m.branchName)) return false;
      if (yearSet.size > 0 && !yearSet.has(m.yearOfStudy)) return false;
      if (semSet.size > 0 && !semSet.has(m.semester)) return false;
      if (batchSet.size > 0 && m.batch?.trim() && !batchSet.has(m.batch.trim().toLowerCase())) return false;
      return true;
    });
  }, [allMappings, college, selectedCourses, selectedBranches, selectedYears, selectedSemesters, selectedBatches]);

  // Available subject types in scope
  const availableSubjectTypes = useMemo(() => {
    const set = new Set<string>();
    scopedMappings.forEach((m) => {
      const t = m.subject?.type?.trim() || 'Other';
      set.add(t);
    });
    return Array.from(set).sort();
  }, [scopedMappings]);

  // Counts of total and selected subjects per subject type
  const subjectTypeCounts = useMemo(() => {
    const total: Record<string, number> = {};
    const selected: Record<string, number> = {};

    scopedMappings.forEach((m) => {
      const t = m.subject?.type?.trim() || 'Other';
      total[t] = (total[t] || 0) + 1;
      if (selectedMappingIds.has(m.id)) {
        selected[t] = (selected[t] || 0) + 1;
      }
    });

    return { total, selected };
  }, [scopedMappings, selectedMappingIds]);

  // Group scoped mappings by Branch (with Course indication if multi-course)
  const branchGroups = useMemo(() => {
    const map = new Map<string, SubjectMappingEntry[]>();
    for (const br of selectedBranches) {
      map.set(br, []);
    }
    scopedMappings.forEach((m) => {
      const list = map.get(m.branchName) || [];
      list.push(m);
      map.set(m.branchName, list);
    });

    return Array.from(map.entries()).map(([branchName, mappings]) => ({
      branchName,
      mappings,
    }));
  }, [selectedBranches, scopedMappings]);

  // Update selected mapping IDs when scoped mappings change
  useEffect(() => {
    setSelectedMappingIds(new Set(scopedMappings.map((m) => m.id)));
  }, [scopedMappings]);

  // Update schedules when selected mapping entries change
  useEffect(() => {
    setSchedules((prev) => {
      const next: Record<number, SubjectScheduleItem> = { ...prev };
      const selectedList = scopedMappings.filter((m) => selectedMappingIds.has(m.id));

      for (const m of selectedList) {
        if (!next[m.id]) {
          next[m.id] = {
            mappingId: m.id,
            subjectId: m.subjectId,
            code: m.subject?.code || '',
            name: m.subject?.name || '',
            branch: m.branchName,
            course: m.courseName,
            yearOfStudy: m.yearOfStudy,
            semester: m.semester,
            subjectType: m.subject?.type || 'Theory',
            examDate: '',
            session: defaultSession,
            startTime: defaultStartTime,
            endTime: defaultEndTime,
            durationMinutes: computeDuration(defaultStartTime, defaultEndTime),
          };
        }
      }
      return next;
    });
  }, [scopedMappings, selectedMappingIds, defaultSession, defaultStartTime, defaultEndTime]);

  // Branch Selection Helpers
  function toggleBranchSubjects(branchMappings: SubjectMappingEntry[], select: boolean) {
    setSelectedMappingIds((prev) => {
      const next = new Set(prev);
      branchMappings.forEach((m) => {
        if (select) next.add(m.id);
        else next.delete(m.id);
      });
      return next;
    });
  }

  // Subject Type Selection Helpers
  function toggleSubjectsByType(typeCode: string, select: boolean) {
    setSelectedMappingIds((prev) => {
      const next = new Set(prev);
      scopedMappings.forEach((m) => {
        const t = m.subject?.type?.trim() || 'Other';
        if (t.toLowerCase() === typeCode.toLowerCase()) {
          if (select) next.add(m.id);
          else next.delete(m.id);
        }
      });
      return next;
    });
  }

  // Validate step progression
  function handleNext() {
    setError('');
    if (step === 1) {
      if (!name.trim()) {
        setError('Please enter the examination notification name.');
        return;
      }
      if (!regulationId) {
        setError('Please select an academic regulation.');
        return;
      }
      if (!college.trim()) {
        setError('Please select a college.');
        return;
      }
      if (selectedCourses.length === 0) {
        setError('Please select at least one course / programme.');
        return;
      }
      if (selectedYears.length === 0) {
        setError('Please select at least one year of study.');
        return;
      }
      if (selectedSemesters.length === 0) {
        setError('Please select at least one semester.');
        return;
      }
      if (selectedBranches.length === 0) {
        setError('Please select at least one branch.');
        return;
      }
      if (allowedTypes.length === 0) {
        setError('Select at least one enrollment type (Regular / Supply).');
        return;
      }
      setStep(2);
      return;
    }

    if (step === 2) {
      if (selectedMappingIds.size === 0) {
        setError('Please select at least one subject for the notification.');
        return;
      }
      setStep(3);
      return;
    }

    if (step === 3) {
      if (!examinationStartDate || !examinationEndDate) {
        setError('Please specify both examination start and end dates.');
        return;
      }
      if (examinationStartDate > examinationEndDate) {
        setError('Examination start date cannot be after end date.');
        return;
      }

      // Check that every selected subject has an assigned date
      const selectedList = scopedMappings.filter((m) => selectedMappingIds.has(m.id));
      for (const m of selectedList) {
        const item = schedules[m.id];
        if (!item?.examDate) {
          setError(
            `Please specify an exam date for ${m.subject?.code || 'subject'} (${m.branchName}): ${m.subject?.name || ''}.`,
          );
          return;
        }
        if (item.examDate < examinationStartDate || item.examDate > examinationEndDate) {
          setError(
            `Exam date ${item.examDate} for ${m.subject?.code} must fall within the examination window (${examinationStartDate} to ${examinationEndDate}).`,
          );
          return;
        }
      }
      setStep(4);
      return;
    }
  }

  // Quick Scheduling Helpers
  function applyDefaultTimingsToAll() {
    setSchedules((prev) => {
      const next = { ...prev };
      Object.keys(next).forEach((idStr) => {
        const id = Number(idStr);
        next[id] = {
          ...next[id],
          session: defaultSession,
          startTime: defaultStartTime,
          endTime: defaultEndTime,
          durationMinutes: computeDuration(defaultStartTime, defaultEndTime),
        };
      });
      return next;
    });
    toast.push('Applied default timings to all subjects.', 'info');
  }

  function autoAssignSequentialDates() {
    if (!examinationStartDate) {
      setError('Please set the Examination Start Date first.');
      return;
    }
    const selectedList = scopedMappings.filter((m) => selectedMappingIds.has(m.id));
    if (selectedList.length === 0) return;

    let curDate = examinationStartDate;
    const d = new Date(curDate);
    if (d.getDay() === 0) {
      curDate = nextWorkingDate(curDate);
    }

    setSchedules((prev) => {
      const next = { ...prev };
      selectedList.forEach((sub, idx) => {
        const targetDate =
          idx === 0
            ? curDate
            : nextWorkingDate(next[selectedList[idx - 1].id]?.examDate || curDate);
        curDate = targetDate;
        next[sub.id] = {
          ...(next[sub.id] || {}),
          mappingId: sub.id,
          subjectId: sub.subjectId,
          code: sub.subject?.code || '',
          name: sub.subject?.name || '',
          branch: sub.branchName,
          course: sub.courseName,
          yearOfStudy: sub.yearOfStudy,
          semester: sub.semester,
          subjectType: sub.subject?.type || 'Theory',
          examDate: targetDate,
          session: next[sub.id]?.session || defaultSession,
          startTime: next[sub.id]?.startTime || defaultStartTime,
          endTime: next[sub.id]?.endTime || defaultEndTime,
          durationMinutes: computeDuration(
            next[sub.id]?.startTime || defaultStartTime,
            next[sub.id]?.endTime || defaultEndTime,
          ),
        };
      });
      return next;
    });

    if (curDate > examinationEndDate) {
      setExaminationEndDate(curDate);
    }
    toast.push('Sequential exam dates assigned (Sundays skipped).', 'success');
  }

  // Handle final submission
  async function handleSubmit() {
    setSaving(true);
    setError('');

    try {
      const selectedList = scopedMappings.filter((m) => selectedMappingIds.has(m.id));

      const subjects: ExamSubjectFeeInput[] = selectedList.map((m) => {
        const sched = schedules[m.id];
        return {
          subjectId: m.subjectId,
          branch: m.branchName,
          fee: 0,
          examDate: sched?.examDate || null,
          session: (sched?.session as ExamSession) || undefined,
          startTime: sched?.startTime || undefined,
          endTime: sched?.endTime || undefined,
          durationMinutes: sched?.durationMinutes || undefined,
        };
      });

      // Construct scopes for each branch and course combination
      const branchCourseMap = new Map<string, Set<string>>();
      selectedList.forEach((m) => {
        const set = branchCourseMap.get(m.branchName) || new Set();
        set.add(m.courseName);
        branchCourseMap.set(m.branchName, set);
      });

      const scopes: ExamScopeInput[] = [];
      for (const br of selectedBranches) {
        const branchCourses = Array.from(branchCourseMap.get(br) || selectedCourses);
        for (const cr of branchCourses) {
          scopes.push({
            college: college.trim(),
            course: cr,
            branch: br,
            batch: selectedBatches.length > 0 ? selectedBatches.join(', ') : 'All',
            batches: selectedBatches,
            yearOfStudy: selectedYears[0] ?? 1,
            yearOfStudies: selectedYears,
            semester: selectedSemesters[0] ?? 1,
            semesters: selectedSemesters,
          });
        }
      }

      const payload: CreateExamInput = {
        name: name.trim(),
        examCategory: 'EXTERNAL',
        hasFee: false, // Direct exam notification without fee requirement
        type: allowedTypes[0] || 'regular',
        types: allowedTypes,
        regulationId: Number(regulationId),
        college: college.trim(),
        course: selectedCourses.join(', '),
        courses: selectedCourses,
        branch: selectedBranches.join(', '),
        batch: selectedBatches.length > 0 ? selectedBatches.join(', ') : 'All',
        batches: selectedBatches,
        yearOfStudy: selectedYears[0] ?? 1,
        yearOfStudies: selectedYears,
        semester: selectedSemesters[0] ?? 1,
        semesters: selectedSemesters,
        examinationStartDate,
        examinationEndDate,
        scopes,
        subjects,
        packageFee: 0,
        instructions: '[NO_FEE] Direct External Exam Notification (No Fee Collection Connected)',
      };

      await api.createExam(payload);
      toast.push('External examination notification created successfully.', 'success');
      onSuccess();
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Failed to create the external examination notification.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Create External Exam Notification"
        description="Direct external examination timetable & date notification — multi-course, branch, batch, year & semester selection."
        action={
          <Button variant="secondary" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
        }
      />

      {error ? <Alert tone="danger">{error}</Alert> : null}

      <Card>
        <CardHeader
          title={`Step ${step} of ${creationSteps.length}: ${creationSteps[step - 1]}`}
          description={
            step === 1
              ? 'Select regulation, college, courses, branches, batches, years, semesters, and title.'
              : step === 2
                ? 'Select mapped subjects separated by branch with subject type selection.'
                : step === 3
                  ? 'Define examination window and timetable dates/timings by branch.'
                  : 'Review the examination scope, timetable, and submit notification.'
          }
        />
        <CardBody className="space-y-6">
          {/* Stepper Progress Bar */}
          <ol className="grid grid-cols-2 gap-3 border-b border-[var(--border)] pb-4 sm:grid-cols-4">
            {creationSteps.map((st, index) => {
              const stepNumber = index + 1;
              const active = step === stepNumber;
              const complete = step > stepNumber;
              return (
                <li
                  key={st}
                  className={`flex items-center gap-2 text-sm ${
                    active || complete ? 'font-medium text-slate-900' : 'text-[var(--muted)]'
                  }`}
                >
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold ${
                      complete
                        ? 'bg-emerald-600 text-white'
                        : active
                          ? 'bg-[var(--primary)] text-white'
                          : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {complete ? '✓' : stepNumber}
                  </span>
                  <span>{st}</span>
                </li>
              );
            })}
          </ol>

          {/* STEP 1: SCOPE WITH MULTI-SELECTION FOR COURSES, BATCHES, YEARS, SEMS & BRANCHES */}
          {step === 1 && (
            <div className="space-y-5">
              <Input
                label="Examination Notification Title"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. B.Tech & M.Tech I, II Year Regular & Supply Examination Notification Dec 2026"
                required
              />

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-slate-700">
                    Regulation
                  </label>
                  <select
                    value={regulationId}
                    onChange={(e) => {
                      setRegulationId(e.target.value);
                      setCollege('');
                      setSelectedCourses([]);
                      setSelectedBranches([]);
                      setSelectedBatches([]);
                    }}
                    className="w-full rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
                  >
                    <option value="">-- Choose Regulation --</option>
                    {regulations.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-slate-700">
                    College
                  </label>
                  <select
                    value={college}
                    onChange={(e) => {
                      setCollege(e.target.value);
                      setSelectedCourses([]);
                      setSelectedBranches([]);
                      setSelectedBatches([]);
                    }}
                    disabled={!regulationId}
                    className="w-full rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm outline-none focus:border-[var(--primary)] disabled:bg-slate-100"
                  >
                    <option value="">-- Choose College --</option>
                    {availableColleges.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* 1. Course / Programme Multi-Select */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                    Course / Programme ({selectedCourses.length} selected)
                  </label>
                  {availableCourses.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCourses(
                          selectedCourses.length === availableCourses.length
                            ? []
                            : [...availableCourses],
                        );
                        setSelectedBranches([]);
                      }}
                      className="text-xs font-medium text-[var(--primary)] hover:underline"
                    >
                      {selectedCourses.length === availableCourses.length
                        ? 'Deselect all'
                        : 'Select all'}
                    </button>
                  )}
                </div>
                {!college ? (
                  <p className="rounded-lg border border-dashed border-[var(--border)] bg-slate-50 p-3 text-xs text-[var(--muted)]">
                    Select regulation and college first to load programmes.
                  </p>
                ) : availableCourses.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-[var(--border)] bg-slate-50 p-3 text-xs text-[var(--muted)]">
                    No programmes found for this college in subject mappings.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                    {availableCourses.map((co) => {
                      const isChecked = selectedCourses.includes(co);
                      const yearsCount = getCourseYears(co);
                      return (
                        <label
                          key={co}
                          className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg border p-2.5 text-xs transition ${
                            isChecked
                              ? 'border-indigo-300 bg-indigo-50/50 text-indigo-900 font-semibold'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <div className="flex items-center gap-2 truncate">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => {
                                setSelectedCourses((prev) =>
                                  isChecked ? prev.filter((c) => c !== co) : [...prev, co],
                                );
                                setSelectedBranches([]);
                              }}
                              className="rounded text-[var(--primary)]"
                            />
                            <span className="truncate">{co}</span>
                          </div>
                          <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-normal text-slate-600">
                            {yearsCount} Yrs
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 2. Year of Study & Semester Multi-Select Grid */}
              <div className="grid gap-4 sm:grid-cols-2 pt-1">
                {/* Year of Study Multi-Select */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                      Year of Study ({selectedYears.length} selected)
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedYears(
                          selectedYears.length === availableYears.length
                            ? []
                            : [...availableYears],
                        )
                      }
                      className="text-xs font-medium text-[var(--primary)] hover:underline"
                    >
                      {selectedYears.length === availableYears.length
                        ? 'Deselect all'
                        : 'Select all'}
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {availableYears.map((y) => {
                      const isChecked = selectedYears.includes(y);
                      return (
                        <label
                          key={y}
                          className={`flex cursor-pointer items-center justify-center gap-2 rounded-lg border p-2.5 text-xs transition ${
                            isChecked
                              ? 'border-indigo-300 bg-indigo-50/50 text-indigo-900 font-semibold'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() =>
                              setSelectedYears((prev) =>
                                isChecked
                                  ? prev.filter((item) => item !== y)
                                  : [...prev, y].sort((a, b) => a - b),
                              )
                            }
                            className="rounded text-[var(--primary)]"
                          />
                          <span>Year {y}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>

                {/* Semester Multi-Select */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                      Semester ({selectedSemesters.length} selected)
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedSemesters(
                          selectedSemesters.length === availableSemesters.length
                            ? []
                            : [...availableSemesters],
                        )
                      }
                      className="text-xs font-medium text-[var(--primary)] hover:underline"
                    >
                      {selectedSemesters.length === availableSemesters.length
                        ? 'Deselect all'
                        : 'Select all'}
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {availableSemesters.map((s) => {
                      const isChecked = selectedSemesters.includes(s);
                      return (
                        <label
                          key={s}
                          className={`flex cursor-pointer items-center justify-center gap-2 rounded-lg border p-2.5 text-xs transition ${
                            isChecked
                              ? 'border-indigo-300 bg-indigo-50/50 text-indigo-900 font-semibold'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() =>
                              setSelectedSemesters((prev) =>
                                isChecked
                                  ? prev.filter((item) => item !== s)
                                  : [...prev, s].sort((a, b) => a - b),
                              )
                            }
                            className="rounded text-[var(--primary)]"
                          />
                          <span>Semester {s}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* 3. Batches Multi-Select */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                    Batches ({selectedBatches.length > 0 ? `${selectedBatches.length} selected` : 'All Batches'})
                  </label>
                  {availableBatches.length > 0 && (
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setSelectedBatches([])}
                        className="text-xs font-medium text-slate-500 hover:text-slate-800 hover:underline"
                      >
                        Reset (All Batches)
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedBatches(
                            selectedBatches.length === availableBatches.length
                              ? []
                              : [...availableBatches],
                          )
                        }
                        className="text-xs font-medium text-[var(--primary)] hover:underline"
                      >
                        {selectedBatches.length === availableBatches.length
                          ? 'Deselect all'
                          : 'Select all'}
                      </button>
                    </div>
                  )}
                </div>
                {availableBatches.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-[var(--border)] bg-slate-50 p-3 text-xs text-[var(--muted)]">
                    No specific batches listed — all batches will be included.
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-6">
                    {availableBatches.map((b) => {
                      const isChecked = selectedBatches.includes(b);
                      return (
                        <label
                          key={b}
                          className={`flex cursor-pointer items-center gap-2 rounded-lg border p-2 text-xs transition ${
                            isChecked
                              ? 'border-indigo-300 bg-indigo-50/50 text-indigo-900 font-semibold'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() =>
                              setSelectedBatches((prev) =>
                                isChecked ? prev.filter((x) => x !== b) : [...prev, b],
                              )
                            }
                            className="rounded text-[var(--primary)]"
                          />
                          <span className="truncate">Batch {b}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 4. Target Branches Multi-select */}
              <div className="space-y-2 pt-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                    Target Branches ({selectedBranches.length} selected)
                  </label>
                  {availableBranches.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedBranches(
                          selectedBranches.length === availableBranches.length
                            ? []
                            : [...availableBranches],
                        )
                      }
                      className="text-xs font-medium text-[var(--primary)] hover:underline"
                    >
                      {selectedBranches.length === availableBranches.length
                        ? 'Deselect all'
                        : 'Select all'}
                    </button>
                  )}
                </div>
                {selectedCourses.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-[var(--border)] bg-slate-50 p-4 text-xs text-[var(--muted)]">
                    Select at least one course / programme to load branches.
                  </p>
                ) : availableBranches.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-[var(--border)] bg-slate-50 p-4 text-xs text-[var(--muted)]">
                    No branches found for the selected programme(s).
                  </p>
                ) : (
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                    {availableBranches.map((br) => {
                      const isChecked = selectedBranches.includes(br);
                      return (
                        <label
                          key={br}
                          className={`flex cursor-pointer items-center gap-2 rounded-lg border p-2.5 text-xs transition ${
                            isChecked
                              ? 'border-indigo-300 bg-indigo-50/50 text-indigo-900 font-semibold'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={() => {
                              setSelectedBranches((prev) =>
                                isChecked ? prev.filter((b) => b !== br) : [...prev, br],
                              );
                            }}
                            className="rounded text-[var(--primary)]"
                          />
                          <span className="truncate">{br}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 5. Enrollment Types */}
              <div className="space-y-2 pt-1">
                <label className="text-xs font-semibold uppercase tracking-wider text-slate-700">
                  Enrollment Types Included
                </label>
                <div className="flex gap-6">
                  {(['regular', 'supply'] as ExamType[]).map((t) => (
                    <label
                      key={t}
                      className="flex cursor-pointer items-center gap-2 text-sm text-slate-800"
                    >
                      <input
                        type="checkbox"
                        checked={allowedTypes.includes(t)}
                        onChange={() => {
                          setAllowedTypes((prev) =>
                            prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t],
                          );
                        }}
                        className="rounded text-[var(--primary)]"
                      />
                      <span className="capitalize">{t}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: BRANCH-BASED SECTIONS WITH SUBJECT TYPE SELECTION */}
          {step === 2 && (
            <div className="space-y-5">
              {/* Header Overview */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] pb-3">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    Select Mapped Subjects by Branch
                  </h3>
                  <p className="mt-0.5 text-xs text-[var(--muted)]">
                    {branchGroups.length} branch{branchGroups.length === 1 ? '' : 'es'} in scope ·{' '}
                    <strong className="text-slate-800">{selectedMappingIds.size}</strong> of {scopedMappings.length} subjects selected
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedMappingIds(new Set(scopedMappings.map((m) => m.id)))}
                  >
                    Select All Across Branches
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedMappingIds(new Set())}
                  >
                    Deselect All
                  </Button>
                </div>
              </div>

              {/* SUBJECT TYPE SELECTION & FILTER TOOLBAR */}
              {availableSubjectTypes.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-slate-50/80 p-3 shadow-2xs">
                  {/* Filter tabs by Subject Type */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-600 mr-1">
                      Filter by Type:
                    </span>
                    <button
                      type="button"
                      onClick={() => setSelectedTypeFilter('all')}
                      className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                        selectedTypeFilter === 'all'
                          ? 'bg-[var(--primary)] text-white shadow-xs font-semibold'
                          : 'bg-white text-slate-700 border border-[var(--border)] hover:bg-slate-100'
                      }`}
                    >
                      All ({selectedMappingIds.size}/{scopedMappings.length})
                    </button>
                    {availableSubjectTypes.map((typeCode) => {
                      const total = subjectTypeCounts.total[typeCode] ?? 0;
                      const sel = subjectTypeCounts.selected[typeCode] ?? 0;
                      const isActive = selectedTypeFilter.toLowerCase() === typeCode.toLowerCase();
                      return (
                        <button
                          key={typeCode}
                          type="button"
                          onClick={() => setSelectedTypeFilter(typeCode)}
                          className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs font-medium transition flex items-center gap-1.5 ${
                            isActive
                              ? 'bg-[var(--primary)] text-white shadow-xs font-semibold'
                              : 'bg-white text-slate-700 border border-[var(--border)] hover:bg-slate-100'
                          }`}
                        >
                          <span>{formatTypeName(typeCode)}</span>
                          <span
                            className={`rounded px-1.5 py-0.2 text-[10px] font-semibold ${
                              isActive
                                ? 'bg-white/20 text-white'
                                : sel > 0
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {sel}/{total}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Quick Selection by Type Buttons */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mr-1">
                      Quick Type Select:
                    </span>
                    {availableSubjectTypes.map((typeCode) => {
                      const total = subjectTypeCounts.total[typeCode] ?? 0;
                      const sel = subjectTypeCounts.selected[typeCode] ?? 0;
                      const isAllSel = total > 0 && sel === total;
                      return (
                        <button
                          key={`quick_${typeCode}`}
                          type="button"
                          onClick={() => toggleSubjectsByType(typeCode, !isAllSel)}
                          className={`cursor-pointer rounded-md border px-2 py-1 text-[11px] font-medium transition ${
                            isAllSel
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100 font-semibold'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                          }`}
                          title={isAllSel ? `Deselect all ${formatTypeName(typeCode)}` : `Select all ${formatTypeName(typeCode)}`}
                        >
                          {isAllSel ? `✓ ${formatTypeName(typeCode)} (${total})` : `+ ${formatTypeName(typeCode)} (${total})`}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {loadingMappings ? (
                <div className="py-12 text-center">
                  <LoadingBlock />
                </div>
              ) : scopedMappings.length === 0 ? (
                <div className="rounded-xl border border-dashed border-amber-200 bg-amber-50/50 p-6 text-center text-xs text-amber-800">
                  <p className="font-semibold">No subject mappings found</p>
                  <p className="mt-1">
                    There are no mapped subjects for the selected regulation, courses, branches, years, and semesters.
                    Please verify subject mappings in Academic Setup.
                  </p>
                </div>
              ) : (
                /* BRANCH-BASED SECTIONS */
                <div className="space-y-4">
                  {branchGroups.map(({ branchName, mappings: branchMappings }) => {
                    const displayedSubjects =
                      selectedTypeFilter === 'all'
                        ? branchMappings
                        : branchMappings.filter(
                            (m) =>
                              (m.subject?.type?.trim() || 'Other').toLowerCase() ===
                              selectedTypeFilter.toLowerCase(),
                          );

                    const branchSelectedCount = branchMappings.filter((m) =>
                      selectedMappingIds.has(m.id),
                    ).length;
                    const isAllBranchSelected =
                      branchMappings.length > 0 && branchSelectedCount === branchMappings.length;
                    const hasNoneBranchSelected = branchSelectedCount === 0;

                    const displayedSelectedCount = displayedSubjects.filter((m) =>
                      selectedMappingIds.has(m.id),
                    ).length;
                    const isAllDisplayedSelected =
                      displayedSubjects.length > 0 && displayedSelectedCount === displayedSubjects.length;

                    return (
                      <div
                        key={branchName}
                        className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-xs transition hover:border-slate-300"
                      >
                        {/* Branch Section Header */}
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/90 px-4 py-3">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <span className="text-sm font-bold text-slate-900 tracking-wide">
                              {branchName}
                            </span>
                            <span
                              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold border ${
                                hasNoneBranchSelected
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : isAllBranchSelected
                                    ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                    : 'bg-indigo-50 text-indigo-800 border-indigo-200'
                              }`}
                            >
                              {hasNoneBranchSelected
                                ? `0 / ${branchMappings.length} selected`
                                : isAllBranchSelected
                                  ? `All ${branchMappings.length} selected`
                                  : `${branchSelectedCount} / ${branchMappings.length} selected`}
                            </span>
                            {selectedTypeFilter !== 'all' && (
                              <span className="rounded bg-sky-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-sky-800">
                                {formatTypeName(selectedTypeFilter)}: {displayedSelectedCount}/{displayedSubjects.length}
                              </span>
                            )}
                          </div>

                          {/* Branch Selection Actions */}
                          {displayedSubjects.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                if (selectedTypeFilter === 'all') {
                                  toggleBranchSubjects(branchMappings, !isAllBranchSelected);
                                } else {
                                  toggleBranchSubjects(displayedSubjects, !isAllDisplayedSelected);
                                }
                              }}
                              className="text-xs font-semibold text-[var(--primary)] hover:underline cursor-pointer"
                            >
                              {selectedTypeFilter === 'all'
                                ? isAllBranchSelected
                                  ? 'Deselect branch'
                                  : 'Select all for branch'
                                : isAllDisplayedSelected
                                  ? `Deselect ${formatTypeName(selectedTypeFilter)} for branch`
                                  : `Select all ${formatTypeName(selectedTypeFilter)} for branch`}
                            </button>
                          )}
                        </div>

                        {/* Branch Subjects Content */}
                        {displayedSubjects.length === 0 ? (
                          <p className="p-4 text-xs italic text-[var(--muted)]">
                            {selectedTypeFilter === 'all'
                              ? 'No mapped subjects available for this branch.'
                              : `No ${formatTypeName(selectedTypeFilter)} subjects mapped for ${branchName}.`}
                          </p>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left text-xs">
                              <thead className="border-b border-slate-100 bg-slate-50/50 font-semibold text-slate-500">
                                <tr>
                                  <th className="w-10 px-4 py-2.5 text-center">
                                    <input
                                      type="checkbox"
                                      checked={isAllDisplayedSelected}
                                      onChange={() =>
                                        toggleBranchSubjects(displayedSubjects, !isAllDisplayedSelected)
                                      }
                                    />
                                  </th>
                                  <th className="px-4 py-2.5 w-32">Subject Code</th>
                                  <th className="px-4 py-2.5">Subject Name</th>
                                  <th className="px-4 py-2.5 w-36">Course & Scope</th>
                                  <th className="px-4 py-2.5 w-28 text-right">Type</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {displayedSubjects.map((m) => {
                                  const isChecked = selectedMappingIds.has(m.id);
                                  return (
                                    <tr
                                      key={m.id}
                                      onClick={() => {
                                        setSelectedMappingIds((prev) => {
                                          const next = new Set(prev);
                                          if (next.has(m.id)) next.delete(m.id);
                                          else next.add(m.id);
                                          return next;
                                        });
                                      }}
                                      className={`cursor-pointer transition hover:bg-slate-50/90 ${
                                        isChecked ? 'bg-indigo-50/30' : ''
                                      }`}
                                    >
                                      <td className="px-4 py-2.5 text-center" onClick={(e) => e.stopPropagation()}>
                                        <input
                                          type="checkbox"
                                          checked={isChecked}
                                          onChange={() => {
                                            setSelectedMappingIds((prev) => {
                                              const next = new Set(prev);
                                              if (next.has(m.id)) next.delete(m.id);
                                              else next.add(m.id);
                                              return next;
                                            });
                                          }}
                                        />
                                      </td>
                                      <td className="px-4 py-2.5 font-bold text-slate-800">
                                        {m.subject?.code || '—'}
                                      </td>
                                      <td className="px-4 py-2.5 font-medium text-slate-900">
                                        {m.subject?.name || '—'}
                                      </td>
                                      <td className="px-4 py-2.5 text-slate-600">
                                        <span className="font-semibold text-slate-800">{m.courseName}</span>
                                        <span className="ml-1 text-[11px] text-slate-500">
                                          (Y{m.yearOfStudy} S{m.semester})
                                        </span>
                                      </td>
                                      <td className="px-4 py-2.5 text-right">
                                        <span
                                          className={`inline-block rounded px-2 py-0.5 text-[10px] font-semibold border ${getTypeBadgeStyle(
                                            m.subject?.type,
                                          )}`}
                                        >
                                          {formatTypeName(m.subject?.type)}
                                        </span>
                                      </td>
                                    </tr>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* STEP 3: TIMETABLE & DATES */}
          {step === 3 && (
            <div className="space-y-6">
              {/* Examination Window Setting */}
              <div className="rounded-xl border border-[var(--border)] bg-slate-50/70 p-4 shadow-2xs space-y-4">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  1. Overall Examination Window
                </h4>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Examination Start Date <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="date"
                      value={examinationStartDate}
                      onChange={(e) => setExaminationStartDate(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-700">
                      Examination End Date <span className="text-red-500">*</span>
                    </label>
                    <input
                      type="date"
                      value={examinationEndDate}
                      onChange={(e) => setExaminationEndDate(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border)] bg-white px-3 py-2 text-sm outline-none focus:border-[var(--primary)]"
                    />
                  </div>
                </div>
              </div>

              {/* Quick Fill Toolbar */}
              <div className="rounded-xl border border-[var(--border)] bg-white p-4 shadow-2xs space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                    2. Quick-Apply Default Timings & Sequential Dates
                  </h4>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button variant="secondary" size="sm" onClick={applyDefaultTimingsToAll}>
                      Apply Timings to All
                    </Button>
                    <Button variant="secondary" size="sm" onClick={autoAssignSequentialDates}>
                      Auto-Assign Sequential Dates
                    </Button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3 text-xs pt-1">
                  <div>
                    <label className="block mb-1 font-medium text-slate-600">Default Session</label>
                    <select
                      value={defaultSession}
                      onChange={(e) => {
                        const sess = e.target.value as ExamSession;
                        setDefaultSession(sess);
                        if (sess === 'FN') {
                          setDefaultStartTime('10:00');
                          setDefaultEndTime('13:00');
                        } else {
                          setDefaultStartTime('14:00');
                          setDefaultEndTime('17:00');
                        }
                      }}
                      className="w-full rounded border border-slate-200 bg-white px-2 py-1.5 outline-none focus:border-[var(--primary)]"
                    >
                      <option value="FN">FN (Forenoon)</option>
                      <option value="AN">AN (Afternoon)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block mb-1 font-medium text-slate-600">Start Time</label>
                    <input
                      type="time"
                      value={defaultStartTime}
                      onChange={(e) => setDefaultStartTime(e.target.value)}
                      className="w-full rounded border border-slate-200 bg-white px-2 py-1.5 outline-none focus:border-[var(--primary)]"
                    />
                  </div>
                  <div>
                    <label className="block mb-1 font-medium text-slate-600">End Time</label>
                    <input
                      type="time"
                      value={defaultEndTime}
                      onChange={(e) => setDefaultEndTime(e.target.value)}
                      className="w-full rounded border border-slate-200 bg-white px-2 py-1.5 outline-none focus:border-[var(--primary)]"
                    />
                  </div>
                </div>
              </div>

              {/* Timetable Subject List Grouped by Branch */}
              <div className="space-y-4">
                <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  3. Subject Timetable & Schedule ({selectedMappingIds.size} Subjects Selected)
                </h4>

                {branchGroups.map(({ branchName, mappings: branchMappings }) => {
                  const branchSubs = branchMappings.filter((m) => selectedMappingIds.has(m.id));
                  if (branchSubs.length === 0) return null;

                  return (
                    <div
                      key={`tt_${branchName}`}
                      className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-xs"
                    >
                      {/* Branch Header */}
                      <div className="border-b border-slate-200 bg-slate-50/90 px-4 py-2.5 font-bold text-xs text-slate-800 flex items-center justify-between">
                        <span>{branchName}</span>
                        <span className="text-[11px] font-normal text-slate-500">
                          {branchSubs.length} paper{branchSubs.length === 1 ? '' : 's'}
                        </span>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[700px] text-left text-xs">
                          <thead className="border-b border-slate-100 bg-slate-50/50 font-semibold text-slate-500">
                            <tr>
                              <th className="px-3.5 py-2.5">Subject</th>
                              <th className="px-3.5 py-2.5 w-32">Scope</th>
                              <th className="px-3.5 py-2.5 w-40">Exam Date *</th>
                              <th className="px-3.5 py-2.5 w-24">Session</th>
                              <th className="px-3.5 py-2.5 w-28">Start Time</th>
                              <th className="px-3.5 py-2.5 w-28">End Time</th>
                              <th className="px-3.5 py-2.5 w-20">Duration</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {branchSubs.map((m) => {
                              const sched = schedules[m.id] || {};
                              return (
                                <tr key={m.id} className="hover:bg-slate-50">
                                  <td className="px-3.5 py-2.5">
                                    <p className="font-bold text-slate-900">{m.subject?.code}</p>
                                    <p className="text-slate-600 truncate max-w-xs">{m.subject?.name}</p>
                                    <span
                                      className={`mt-1 inline-block rounded px-1.5 py-0.2 text-[9px] font-semibold border ${getTypeBadgeStyle(
                                        m.subject?.type,
                                      )}`}
                                    >
                                      {formatTypeName(m.subject?.type)}
                                    </span>
                                  </td>
                                  <td className="px-3.5 py-2.5 text-slate-600">
                                    <p className="font-semibold text-slate-800">{m.courseName}</p>
                                    <p className="text-[11px] text-slate-500">Y{m.yearOfStudy} · S{m.semester}</p>
                                  </td>
                                  <td className="px-3.5 py-2.5">
                                    <input
                                      type="date"
                                      value={sched.examDate || ''}
                                      onChange={(e) => {
                                        const dt = e.target.value;
                                        setSchedules((prev) => ({
                                          ...prev,
                                          [m.id]: {
                                            ...prev[m.id],
                                            examDate: dt,
                                          },
                                        }));
                                      }}
                                      className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--primary)]"
                                    />
                                  </td>
                                  <td className="px-3.5 py-2.5">
                                    <select
                                      value={sched.session || 'FN'}
                                      onChange={(e) => {
                                        const sess = e.target.value as ExamSession;
                                        setSchedules((prev) => ({
                                          ...prev,
                                          [m.id]: {
                                            ...prev[m.id],
                                            session: sess,
                                          },
                                        }));
                                      }}
                                      className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs outline-none focus:border-[var(--primary)]"
                                    >
                                      <option value="FN">FN</option>
                                      <option value="AN">AN</option>
                                    </select>
                                  </td>
                                  <td className="px-3.5 py-2.5">
                                    <input
                                      type="time"
                                      value={sched.startTime || ''}
                                      onChange={(e) => {
                                        const st = e.target.value;
                                        const et = sched.endTime || '';
                                        setSchedules((prev) => ({
                                          ...prev,
                                          [m.id]: {
                                            ...prev[m.id],
                                            startTime: st,
                                            durationMinutes: computeDuration(st, et),
                                          },
                                        }));
                                      }}
                                      className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--primary)]"
                                    />
                                  </td>
                                  <td className="px-3.5 py-2.5">
                                    <input
                                      type="time"
                                      value={sched.endTime || ''}
                                      onChange={(e) => {
                                        const et = e.target.value;
                                        const st = sched.startTime || '';
                                        setSchedules((prev) => ({
                                          ...prev,
                                          [m.id]: {
                                            ...prev[m.id],
                                            endTime: et,
                                            durationMinutes: computeDuration(st, et),
                                          },
                                        }));
                                      }}
                                      className="w-full rounded border border-slate-200 px-2 py-1 text-xs outline-none focus:border-[var(--primary)]"
                                    />
                                  </td>
                                  <td className="px-3.5 py-2.5 text-slate-600 font-medium">
                                    {sched.durationMinutes ? `${sched.durationMinutes}m` : '—'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 4: REVIEW */}
          {step === 4 && (
            <div className="space-y-5">
              <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">{name}</h3>
                    <p className="text-xs text-[var(--muted)]">
                      Regulation: {selectedReg?.name} ({selectedReg?.code})
                    </p>
                  </div>
                  <Badge variant="accent">Direct Exam Notification (No Fee Connected)</Badge>
                </div>

                <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
                  <div>
                    <p className="font-semibold text-slate-500 uppercase tracking-wider text-[10px]">
                      College
                    </p>
                    <p className="mt-0.5 font-medium text-slate-900">{college}</p>
                  </div>
                  <div>
                    <p className="font-semibold text-slate-500 uppercase tracking-wider text-[10px]">
                      Courses
                    </p>
                    <p className="mt-0.5 font-medium text-slate-900">
                      {selectedCourses.join(', ')}
                    </p>
                  </div>
                  <div>
                    <p className="font-semibold text-slate-500 uppercase tracking-wider text-[10px]">
                      Years & Semesters
                    </p>
                    <p className="mt-0.5 font-medium text-slate-900">
                      {selectedYears.map((y) => `Y${y}`).join(', ')} ·{' '}
                      {selectedSemesters.map((s) => `S${s}`).join(', ')}
                    </p>
                  </div>
                  <div>
                    <p className="font-semibold text-slate-500 uppercase tracking-wider text-[10px]">
                      Exam Window
                    </p>
                    <p className="mt-0.5 font-medium text-slate-900">
                      {examinationStartDate} → {examinationEndDate}
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4 text-xs sm:grid-cols-2 pt-1 border-t border-slate-100">
                  <div>
                    <p className="font-semibold text-slate-500 uppercase tracking-wider text-[10px]">
                      Branches Included
                    </p>
                    <p className="mt-0.5 font-medium text-slate-900">{selectedBranches.join(', ')}</p>
                  </div>
                  <div>
                    <p className="font-semibold text-slate-500 uppercase tracking-wider text-[10px]">
                      Batches
                    </p>
                    <p className="mt-0.5 font-medium text-slate-900">
                      {selectedBatches.length > 0 ? selectedBatches.join(', ') : 'All Batches'}
                    </p>
                  </div>
                </div>
              </div>

              {/* Timetable Preview Grouped by Branch */}
              <div className="space-y-4">
                {branchGroups.map(({ branchName, mappings: branchMappings }) => {
                  const branchSubs = branchMappings.filter((m) => selectedMappingIds.has(m.id));
                  if (branchSubs.length === 0) return null;

                  return (
                    <div
                      key={`rev_${branchName}`}
                      className="rounded-xl border border-slate-200 bg-white overflow-hidden shadow-xs"
                    >
                      <div className="border-b border-slate-200 bg-slate-50 px-4 py-2 font-bold text-xs text-slate-800">
                        {branchName} ({branchSubs.length} subjects)
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[650px] text-left text-xs">
                          <thead className="border-b border-slate-100 bg-slate-50/50 font-semibold text-slate-500">
                            <tr>
                              <th className="px-4 py-2.5">Exam Date</th>
                              <th className="px-4 py-2.5">Session & Time</th>
                              <th className="px-4 py-2.5">Subject Code</th>
                              <th className="px-4 py-2.5">Subject Title</th>
                              <th className="px-4 py-2.5">Course & Scope</th>
                              <th className="px-4 py-2.5 text-right">Type</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {branchSubs
                              .sort((a, b) => {
                                const da = schedules[a.id]?.examDate || '';
                                const db = schedules[b.id]?.examDate || '';
                                return da.localeCompare(db);
                              })
                              .map((m) => {
                                const sched = schedules[m.id] || {};
                                return (
                                  <tr key={m.id} className="hover:bg-slate-50">
                                    <td className="px-4 py-2.5 font-bold text-slate-900">
                                      {sched.examDate || '—'}
                                    </td>
                                    <td className="px-4 py-2.5 text-slate-700">
                                      <span className="mr-1.5 inline-block">
                                        <Badge variant="default">
                                          {sched.session || 'FN'}
                                        </Badge>
                                      </span>
                                      {sched.startTime && sched.endTime
                                        ? `${sched.startTime} - ${sched.endTime}`
                                        : '—'}
                                    </td>
                                    <td className="px-4 py-2.5 font-bold text-slate-800">
                                      {m.subject?.code}
                                    </td>
                                    <td className="px-4 py-2.5 text-slate-800">{m.subject?.name}</td>
                                    <td className="px-4 py-2.5 text-slate-600">
                                      {m.courseName} (Y{m.yearOfStudy} S{m.semester})
                                    </td>
                                    <td className="px-4 py-2.5 text-right">
                                      <span
                                        className={`inline-block rounded px-2 py-0.5 text-[9px] font-semibold border ${getTypeBadgeStyle(
                                          m.subject?.type,
                                        )}`}
                                      >
                                        {formatTypeName(m.subject?.type)}
                                      </span>
                                    </td>
                                  </tr>
                                );
                              })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Footer Navigation Buttons */}
          <div className="flex items-center justify-between border-t border-[var(--border)] pt-4">
            <div>
              {step > 1 ? (
                <Button
                  variant="secondary"
                  onClick={() => setStep((s) => Math.max(1, s - 1))}
                  disabled={saving}
                >
                  Back
                </Button>
              ) : (
                <Button variant="secondary" onClick={onCancel} disabled={saving}>
                  Cancel
                </Button>
              )}
            </div>

            <div>
              {step < 4 ? (
                <Button
                  variant="primary"
                  onClick={handleNext}
                  disabled={loadingMappings}
                >
                  Continue
                </Button>
              ) : (
                <Button
                  variant="primary"
                  onClick={handleSubmit}
                  disabled={saving}
                >
                  {saving ? 'Creating Notification...' : 'Create Exam Notification'}
                </Button>
              )}
            </div>
          </div>
        </CardBody>
      </Card>
    </div>
  );
}
