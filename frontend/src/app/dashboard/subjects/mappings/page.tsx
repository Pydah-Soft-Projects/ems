'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, ApiError } from '@/lib/api';
import { Regulation } from '@/types/regulation';
import { SubjectMappingEntry } from '@/types/subject';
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
      setMappings(
        await api.getSubjectMappings(
          regulationFilter ? { regulationId: regulationFilter } : {},
        ),
      );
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
