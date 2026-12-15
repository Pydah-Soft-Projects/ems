'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { Regulation } from '@/types/regulation';
import Link from 'next/link';
import { Subject, SubjectMappingEntry } from '@/types/subject';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { Tabs } from '@/components/ui/Tabs';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { MappingTable } from '@/components/subjects/MappingTable';
import { useToast } from '@/components/ui/Toast';

export default function SubjectMappingsPage() {
  const router = useRouter();
  const toast = useToast();
  const [regulations, setRegulations] = useState<Regulation[]>([]);
  const [mappings, setMappings] = useState<SubjectMappingEntry[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [showAuditDetails, setShowAuditDetails] = useState(false);
  const [filterRegulationId, setFilterRegulationId] = useState('');
  const [filterCourseName, setFilterCourseName] = useState('');
  const [filterBranchName, setFilterBranchName] = useState('');
  const [filterYear, setFilterYear] = useState('');
  const [filterSemester, setFilterSemester] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [selectedMapping, setSelectedMapping] =
    useState<SubjectMappingEntry | null>(null);
  const [actionError, setActionError] = useState('');

  const regulationFilter = filterRegulationId
    ? parseInt(filterRegulationId, 10)
    : undefined;

  const loadRegulations = useCallback(async () => {
    try {
      setRegulations(await api.getRegulations());
    } catch {
      setActionError('Failed to load regulations.');
    }
  }, []);

  const loadMappings = useCallback(async () => {
    setLoading(true);
    try {
      const [mappingRows, subjectRows] = await Promise.all([
        api.getSubjectMappings(
          regulationFilter ? { regulationId: regulationFilter } : {},
        ),
        api
          .getSubjects(regulationFilter)
          .catch(() => [] as Subject[]),
      ]);
      setMappings(mappingRows);
      setSubjects(Array.isArray(subjectRows) ? subjectRows : []);
    } catch {
      setActionError('Failed to load subject mappings.');
    } finally {
      setLoading(false);
    }
  }, [regulationFilter]);

  useEffect(() => {
    void loadRegulations();
  }, [loadRegulations]);

  useEffect(() => {
    if (regulations.length === 1 && !filterRegulationId) {
      setFilterRegulationId(String(regulations[0].id));
    }
  }, [regulations, filterRegulationId]);

  useEffect(() => {
    void loadMappings();
  }, [loadMappings]);

  const courseOptions = useMemo(
    () =>
      [...new Set(mappings.map((m) => m.courseName).filter(Boolean))].sort((a, b) =>
        a.localeCompare(b),
      ),
    [mappings],
  );

  const branchOptions = useMemo(() => {
    const scoped = filterCourseName
      ? mappings.filter((m) => m.courseName === filterCourseName)
      : mappings;
    return [...new Set(scoped.map((m) => m.branchName).filter(Boolean))].sort((a, b) =>
      a.localeCompare(b),
    );
  }, [mappings, filterCourseName]);

  const yearOptions = useMemo(() => {
    const scoped = mappings.filter(
      (m) =>
        (!filterCourseName || m.courseName === filterCourseName) &&
        (!filterBranchName || m.branchName === filterBranchName),
    );
    return [...new Set(scoped.map((m) => m.yearOfStudy))].sort((a, b) => a - b);
  }, [mappings, filterCourseName, filterBranchName]);

  const semesterOptions = useMemo(() => {
    const scoped = mappings.filter(
      (m) =>
        (!filterCourseName || m.courseName === filterCourseName) &&
        (!filterBranchName || m.branchName === filterBranchName) &&
        (!filterYear || m.yearOfStudy === Number(filterYear)),
    );
    return [...new Set(scoped.map((m) => m.semester))].sort((a, b) => a - b);
  }, [mappings, filterCourseName, filterBranchName, filterYear]);

  const subjectAudit = useMemo(() => {
    const mappedIds = new Set(mappings.map((m) => m.subjectId));
    const unmappedSubjects = subjects.filter((s) => !mappedIds.has(s.id));

    // Check same-course, same-subject-type mark mismatches among mapped subjects
    const byCourseAndType = new Map<
      string,
      {
        courseName: string;
        subjectType: string;
        subjectsByKey: Map<string, { id: number; code: string; name: string; internalMarks: number; externalMarks: number; totalMarks: number }>;
      }
    >();

    for (const m of mappings) {
      if (filterCourseName && m.courseName !== filterCourseName) continue;
      const sub = m.subject;
      if (!sub) continue;
      const st = (sub.type || 'theory').trim().toLowerCase();
      const cName = m.courseName || 'Unknown Course';
      const bucketKey = `${cName}::${st}`;
      if (!byCourseAndType.has(bucketKey)) {
        byCourseAndType.set(bucketKey, {
          courseName: cName,
          subjectType: st,
          subjectsByKey: new Map(),
        });
      }
      const bucket = byCourseAndType.get(bucketKey)!;
      if (!bucket.subjectsByKey.has(String(sub.id))) {
        bucket.subjectsByKey.set(String(sub.id), {
          id: sub.id,
          code: sub.code,
          name: sub.name,
          internalMarks: Number(sub.internalMarks ?? 0),
          externalMarks: Number(sub.externalMarks ?? 0),
          totalMarks: Number(sub.totalMarks ?? 0),
        });
      }
    }

    const typeMismatches: Array<{
      courseName: string;
      subjectType: string;
      groups: Array<{
        internalMarks: number;
        externalMarks: number;
        totalMarks: number;
        subjects: Array<{ id: number; code: string; name: string; internalMarks: number; externalMarks: number; totalMarks: number }>;
      }>;
    }> = [];

    for (const bucket of byCourseAndType.values()) {
      const subs = [...bucket.subjectsByKey.values()].filter((s) => s.internalMarks > 0);
      if (subs.length <= 1) continue;
      const patternMap = new Map<
        string,
        {
          internalMarks: number;
          externalMarks: number;
          totalMarks: number;
          subjects: typeof subs;
        }
      >();
      for (const s of subs) {
        const pKey = `${s.internalMarks}::${s.externalMarks}::${s.totalMarks}`;
        if (!patternMap.has(pKey)) {
          patternMap.set(pKey, {
            internalMarks: s.internalMarks,
            externalMarks: s.externalMarks,
            totalMarks: s.totalMarks,
            subjects: [],
          });
        }
        patternMap.get(pKey)!.subjects.push(s);
      }
      if (patternMap.size > 1) {
        const groups = [...patternMap.values()].sort(
          (a, b) => b.subjects.length - a.subjects.length,
        );
        typeMismatches.push({
          courseName: bucket.courseName,
          subjectType: bucket.subjectType,
          groups,
        });
      }
    }

    return { unmappedSubjects, typeMismatches };
  }, [subjects, mappings, filterCourseName]);

  const filteredMappings = useMemo(
    () =>
      mappings.filter(
        (m) =>
          (!filterCourseName || m.courseName === filterCourseName) &&
          (!filterBranchName || m.branchName === filterBranchName) &&
          (!filterYear || m.yearOfStudy === Number(filterYear)) &&
          (!filterSemester || m.semester === Number(filterSemester)),
      ),
    [mappings, filterCourseName, filterBranchName, filterYear, filterSemester],
  );

  const hasSubFilters = Boolean(
    filterCourseName || filterBranchName || filterYear || filterSemester,
  );

  function clearSubFilters() {
    setFilterCourseName('');
    setFilterBranchName('');
    setFilterYear('');
    setFilterSemester('');
  }

  async function handleDelete() {
    if (!selectedMapping) return;
    setSaving(true);
    setActionError('');
    try {
      await api.deleteSubjectMapping(selectedMapping.id);
      setDeleteOpen(false);
      setSelectedMapping(null);
      toast.push('Mapping deleted.', 'success');
      await loadMappings();
    } catch (err) {
      setActionError(
        err instanceof ApiError ? err.message : 'Failed to delete mapping.',
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Subject mappings"
        description="Map academic scopes (college → branch → year/sem → sections) to subjects for exam creation."
        action={
          <Button onClick={() => router.push('/dashboard/subjects/mappings/new')}>
            New mapping
          </Button>
        }
      />

      <Tabs
        activeId="mappings"
        items={[
          { id: 'subjects', label: 'Subjects', href: '/dashboard/subjects' },
          {
            id: 'mappings',
            label: 'Subject mappings',
            href: '/dashboard/subjects/mappings',
          },
        ]}
      />

      <div className="rounded-[var(--radius)] border border-[var(--border)] bg-white p-4 shadow-sm">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <label className="block text-xs font-medium text-slate-600">
            Regulation
            <select
              value={filterRegulationId}
              onChange={(e) => {
                setFilterRegulationId(e.target.value);
                clearSubFilters();
              }}
              className="mt-1 h-10 w-full rounded-[var(--radius)] border border-[var(--border)] bg-white px-3 text-sm text-slate-800 outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--ring)]"
            >
              <option value="">All regulations</option>
              {regulations.map((reg) => (
                <option key={reg.id} value={reg.id}>
                  {reg.code} — {reg.name}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-600">
            Course
            <select
              value={filterCourseName}
              onChange={(e) => {
                setFilterCourseName(e.target.value);
                setFilterBranchName('');
                setFilterYear('');
                setFilterSemester('');
              }}
              className="mt-1 h-10 w-full rounded-[var(--radius)] border border-[var(--border)] bg-white px-3 text-sm text-slate-800 outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--ring)]"
            >
              <option value="">All courses</option>
              {courseOptions.map((course) => (
                <option key={course} value={course}>
                  {course}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-600">
            Branch
            <select
              value={filterBranchName}
              onChange={(e) => {
                setFilterBranchName(e.target.value);
                setFilterYear('');
                setFilterSemester('');
              }}
              className="mt-1 h-10 w-full rounded-[var(--radius)] border border-[var(--border)] bg-white px-3 text-sm text-slate-800 outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--ring)]"
            >
              <option value="">All branches</option>
              {branchOptions.map((branch) => (
                <option key={branch} value={branch}>
                  {branch}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-600">
            Year
            <select
              value={filterYear}
              onChange={(e) => {
                setFilterYear(e.target.value);
                setFilterSemester('');
              }}
              className="mt-1 h-10 w-full rounded-[var(--radius)] border border-[var(--border)] bg-white px-3 text-sm text-slate-800 outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--ring)]"
            >
              <option value="">All years</option>
              {yearOptions.map((year) => (
                <option key={year} value={year}>
                  Year {year}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-600">
            Semester
            <select
              value={filterSemester}
              onChange={(e) => setFilterSemester(e.target.value)}
              className="mt-1 h-10 w-full rounded-[var(--radius)] border border-[var(--border)] bg-white px-3 text-sm text-slate-800 outline-none focus:border-[var(--primary)] focus:ring-2 focus:ring-[var(--ring)]"
            >
              <option value="">All semesters</option>
              {semesterOptions.map((sem) => (
                <option key={sem} value={sem}>
                  Semester {sem}
                </option>
              ))}
            </select>
          </label>
        </div>

        {hasSubFilters ? (
          <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-500">
            <span>
              Showing {filteredMappings.length} of {mappings.length} mapping
              {mappings.length !== 1 ? 's' : ''}
            </span>
            <button
              type="button"
              onClick={clearSubFilters}
              className="font-medium text-[var(--primary)] hover:underline"
            >
              Clear filters
            </button>
          </div>
        ) : null}
      </div>

      {actionError && !deleteOpen ? (
        <Alert tone="danger">{actionError}</Alert>
      ) : null}

      {!loading &&
      (subjectAudit.unmappedSubjects.length > 0 ||
        subjectAudit.typeMismatches.length > 0) ? (
        <div className="rounded-[var(--radius)] border border-amber-300 bg-amber-50/70 p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="font-bold text-amber-950 text-sm">
                Subject Mapping &amp; Type Marks Audit
              </div>
              <div className="text-amber-900">
                {subjectAudit.unmappedSubjects.length > 0 ? (
                  <span>
                    <strong>{subjectAudit.unmappedSubjects.length}</strong> unmapped subject
                    {subjectAudit.unmappedSubjects.length === 1 ? '' : 's'} (not assigned to any course)
                  </span>
                ) : null}
                {subjectAudit.unmappedSubjects.length > 0 &&
                subjectAudit.typeMismatches.length > 0
                  ? ' · '
                  : null}
                {subjectAudit.typeMismatches.length > 0 ? (
                  <span>
                    <strong>{subjectAudit.typeMismatches.length}</strong> course/subject-type mark mismatch
                    {subjectAudit.typeMismatches.length === 1 ? '' : 'es'}
                  </span>
                ) : null}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowAuditDetails((prev) => !prev)}
              className="px-3 py-1.5 rounded-md border border-amber-300 bg-white hover:bg-amber-100 text-amber-950 font-semibold cursor-pointer"
            >
              {showAuditDetails ? 'Hide Details' : 'View Mismatches & Unmapped'}
            </button>
          </div>

          {showAuditDetails && (
            <div className="space-y-3 pt-2 border-t border-amber-200">
              {subjectAudit.typeMismatches.length > 0 && (
                <div className="space-y-2">
                  <div className="font-bold text-amber-950 uppercase tracking-wide text-[11px]">
                    Same-Course Subject-Type Mark Mismatches
                  </div>
                  {subjectAudit.typeMismatches.map((mm) => (
                    <div
                      key={`${mm.courseName}_${mm.subjectType}`}
                      className="rounded-lg border border-amber-200 bg-white p-3 space-y-2"
                    >
                      <div className="font-bold text-slate-900">
                        {mm.courseName} · {mm.subjectType.toUpperCase()} ({mm.groups.length} patterns)
                      </div>
                      <div className="grid gap-2 md:grid-cols-2">
                        {mm.groups.map((grp, gIdx) => (
                          <div
                            key={`${grp.internalMarks}_${grp.externalMarks}_${gIdx}`}
                            className="rounded border border-slate-200 bg-slate-50 p-2 space-y-1"
                          >
                            <div className="font-semibold text-slate-800">
                              {grp.internalMarks} Int + {grp.externalMarks} Ext = {grp.totalMarks || grp.internalMarks + grp.externalMarks} Total ({grp.subjects.length} subj)
                            </div>
                            <div className="max-h-28 overflow-y-auto space-y-1">
                              {grp.subjects.map((sub) => (
                                <div
                                  key={sub.id}
                                  className="flex items-center justify-between gap-2 bg-white px-2 py-0.5 rounded border border-slate-100"
                                >
                                  <span className="truncate text-slate-700">
                                    <strong className="font-mono text-slate-900">{sub.code}</strong> — {sub.name}
                                  </span>
                                  <Link
                                    href={`/dashboard/subjects/${sub.id}/edit`}
                                    className="shrink-0 text-[10px] font-semibold text-[var(--primary)] hover:underline"
                                  >
                                    Edit
                                  </Link>
                                </div>
                              ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {subjectAudit.unmappedSubjects.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-amber-950 uppercase tracking-wide text-[11px]">
                      Unmapped Subjects ({subjectAudit.unmappedSubjects.length})
                    </span>
                    <Link
                      href="/dashboard/subjects/mappings/new"
                      className="text-[11px] font-semibold text-[var(--primary)] hover:underline"
                    >
                      + Map Subjects
                    </Link>
                  </div>
                  <div className="max-h-36 overflow-y-auto grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                    {subjectAudit.unmappedSubjects.map((sub) => (
                      <div
                        key={sub.id}
                        className="flex items-center justify-between gap-2 rounded border border-amber-200 bg-white px-2.5 py-1.5"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            {sub.code} <span className="font-normal text-slate-500">({sub.type})</span>
                          </div>
                          <div className="text-[10px] text-slate-600 truncate">{sub.name}</div>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-slate-600">
                          {sub.internalMarks}+{sub.externalMarks}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      ) : null}

      <Card>
        <CardHeader
          title="All mappings"
          description={
            hasSubFilters
              ? `${filteredMappings.length} of ${mappings.length} mapping${mappings.length !== 1 ? 's' : ''}`
              : `${mappings.length} mapping${mappings.length !== 1 ? 's' : ''}`
          }
        />
        <CardBody className="!p-0">
          <MappingTable
            mappings={filteredMappings}
            regulations={regulations}
            loading={loading}
            onEdit={(mapping) =>
              router.push(`/dashboard/subjects/mappings/${mapping.id}/edit`)
            }
            onDelete={(mapping) => {
              setSelectedMapping(mapping);
              setActionError('');
              setDeleteOpen(true);
            }}
          />
        </CardBody>
      </Card>

      <ConfirmDialog
        open={deleteOpen}
        onClose={() => !saving && setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="Delete mapping"
        description={
          selectedMapping
            ? `Delete mapping for ${selectedMapping.subject?.code ?? 'subject'} → ${selectedMapping.branchName} / ${selectedMapping.batch}?`
            : undefined
        }
        confirmLabel="Delete"
        tone="danger"
        loading={saving}
      >
        <p className="text-sm text-[var(--muted)]">
          This mapping will no longer be available for exam creation.
        </p>
        {actionError ? (
          <Alert tone="danger" className="mt-3">
            {actionError}
          </Alert>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
