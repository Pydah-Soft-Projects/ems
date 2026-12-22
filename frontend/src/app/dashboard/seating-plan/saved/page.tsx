'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import * as XLSX from 'xlsx';
import { api, ApiError } from '@/lib/api';
import { SeatingPlanDetail, SeatingPlanSummary } from '@/types/seating';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadingBlock } from '@/components/ui/Spinner';
import { KpiTile, SoftSearchField } from '@/components/ui/SoftSearch';
import { useToast } from '@/components/ui/Toast';
import {
  Calendar,
  Download,
  Eye,
  Pencil,
  Plus,
  Printer,
  Search,
  Trash2,
} from 'lucide-react';

const SUBJECT_BADGE_COLORS = [
  'bg-blue-50 text-blue-800 border-blue-200',
  'bg-emerald-50 text-emerald-800 border-emerald-200',
  'bg-amber-50 text-amber-800 border-amber-200',
  'bg-purple-50 text-purple-800 border-purple-200',
  'bg-rose-50 text-rose-800 border-rose-200',
  'bg-cyan-50 text-cyan-800 border-cyan-200',
];

export default function SavedSeatingPlansPage() {
  const toast = useToast();

  const [plans, setPlans] = useState<SeatingPlanSummary[]>([]);
  const [selectedPlan, setSelectedPlan] = useState<SeatingPlanDetail | null>(null);
  const [activeRoomTab, setActiveRoomTab] = useState<number | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState('');

  const [dateFilter, setDateFilter] = useState<string>('');
  const [sessionFilter, setSessionFilter] = useState<string>('ALL');
  const [collegeFilter, setCollegeFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [pinLookup, setPinLookup] = useState<string>('');

  const [deleteTarget, setDeleteTarget] = useState<SeatingPlanSummary | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadPlanDetail = useCallback(
    async (id: number) => {
      setLoadingDetail(true);
      try {
        const detail = await api.getSeatingPlan(id);
        setSelectedPlan(detail);
        setActiveRoomTab(detail.allocations?.rooms?.[0]?.room?.id ?? null);
        setPinLookup('');
      } catch (err) {
        const message =
          err instanceof ApiError ? err.message : 'Failed to load seating arrangement.';
        toast.push(message, 'danger');
      } finally {
        setLoadingDetail(false);
      }
    },
    [toast],
  );

  const loadPlans = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const list = await api.getSeatingPlans();
      setPlans(list);
      if (list.length > 0) {
        const detail = await api.getSeatingPlan(list[0].id);
        setSelectedPlan(detail);
        setActiveRoomTab(detail.allocations?.rooms?.[0]?.room?.id ?? null);
      } else {
        setSelectedPlan(null);
      }
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Failed to load saved seating plans.';
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPlans();
  }, [loadPlans]);

  const collegeOptions = useMemo(() => {
    const set = new Set<string>();
    for (const p of plans) {
      if (p.collegeName) set.add(p.collegeName);
    }
    return Array.from(set).sort();
  }, [plans]);

  const filteredPlans = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return plans.filter((p) => {
      if (dateFilter && p.examDate !== dateFilter) return false;
      if (sessionFilter !== 'ALL' && p.session !== sessionFilter) return false;
      if (collegeFilter !== 'ALL' && (p.collegeName || '') !== collegeFilter) return false;
      if (!q) return true;
      return (
        p.examDate.toLowerCase().includes(q) ||
        p.session.toLowerCase().includes(q) ||
        (p.collegeName || '').toLowerCase().includes(q) ||
        (p.title || '').toLowerCase().includes(q)
      );
    });
  }, [plans, dateFilter, sessionFilter, collegeFilter, searchQuery]);

  const subjectColorMap = useMemo(() => {
    const map = new Map<string, string>();
    (selectedPlan?.subjects || []).forEach((s, idx) => {
      map.set(s.subjectCode, SUBJECT_BADGE_COLORS[idx % SUBJECT_BADGE_COLORS.length]);
    });
    return map;
  }, [selectedPlan]);

  const activeRoomResult = useMemo(() => {
    if (!selectedPlan?.allocations?.rooms?.length) return null;
    return (
      selectedPlan.allocations.rooms.find((r) => r.room.id === activeRoomTab) ||
      selectedPlan.allocations.rooms[0] ||
      null
    );
  }, [selectedPlan, activeRoomTab]);

  const pinMatches = useMemo(() => {
    const q = pinLookup.trim().toLowerCase();
    if (!q || !selectedPlan?.allocations?.rooms) return [];
    const matches: {
      roomId: number;
      roomNumber: string;
      order: number;
      row: number;
      col: number;
      seat: number;
      seq: number;
      subjectCode: string;
      pin: string;
    }[] = [];

    for (const r of selectedPlan.allocations.rooms) {
      for (const a of r.assignments) {
        if (a.pin.toLowerCase().includes(q)) {
          matches.push({
            roomId: r.room.id,
            roomNumber: r.room.roomNumber,
            order: r.order,
            row: a.row,
            col: a.col,
            seat: a.seat,
            seq: a.seq,
            subjectCode: a.subjectCode,
            pin: a.pin,
          });
        }
      }
    }
    return matches.slice(0, 12);
  }, [pinLookup, selectedPlan]);

  const handleExportExcel = () => {
    if (!selectedPlan) return;

    const summaryRows: (string | number)[][] = [
      ['Exam Date', selectedPlan.examDate, 'Session', selectedPlan.session, 'College', selectedPlan.collegeName || 'All'],
      [],
      ['Order', 'College', 'Room Number', 'Configured Strength', 'Allocated Students', 'Subject Breakdown'],
      ...(selectedPlan.allocations?.rooms || []).map((r) => [
        r.order,
        r.room.collegeName,
        r.room.roomNumber,
        r.strength,
        r.assignments.length,
        r.subjectBreakdown.map((s) => `${s.subjectCode} (${s.count})`).join(', '),
      ]),
    ];

    const detailRows: (string | number)[][] = [
      ['Order', 'College', 'Room Number', 'Z-Seq', 'Row', 'Column', 'Seat', 'Subject Code', 'PIN Number'],
    ];

    for (const r of selectedPlan.allocations?.rooms || []) {
      for (const a of r.assignments) {
        detailRows.push([
          r.order,
          r.room.collegeName,
          r.room.roomNumber,
          a.seq,
          `R${a.row}`,
          `C${a.col}`,
          `S${a.seat}`,
          a.subjectCode,
          a.pin,
        ]);
      }
    }

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summaryRows), 'Room Summary');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(detailRows), 'Seating Mapping');
    XLSX.writeFile(
      wb,
      `Seating_Plan_${selectedPlan.examDate}_${selectedPlan.session}_${selectedPlan.collegeName || 'All'}.xlsx`,
    );
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteSeatingPlan(deleteTarget.id);
      const remaining = plans.filter((p) => p.id !== deleteTarget.id);
      setPlans(remaining);
      if (selectedPlan?.id === deleteTarget.id) {
        if (remaining.length > 0) {
          await loadPlanDetail(remaining[0].id);
        } else {
          setSelectedPlan(null);
        }
      }
      toast.push(`Deleted seating plan for ${deleteTarget.examDate} (${deleteTarget.session}).`, 'success');
      setDeleteTarget(null);
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Failed to delete seating plan.';
      toast.push(message, 'danger');
    } finally {
      setDeleting(false);
    }
  };

  const summary = useMemo(() => {
    const uniqueDates = new Set(plans.map((p) => p.examDate)).size;
    const totalAllocated = plans.reduce((sum, p) => sum + p.allocatedCount, 0);
    return {
      totalPlans: plans.length,
      uniqueDates,
      totalAllocated,
    };
  }, [plans]);

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Saved Seating Plans"
          description="Browse date-wise saved seating plans and inspect room-by-room seating arrangements."
        />
        <LoadingBlock label="Loading saved seating plans..." />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Saved Seating Plans"
        description="Browse date-wise saved seating plans, inspect room bench grids, look up student PINs, and export or print."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={loadPlans}>
              Refresh
            </Button>
            <Link href="/dashboard/seating-plan/mapping">
              <Button>
                <Plus className="mr-1.5 h-4 w-4" />
                New Seating Mapping
              </Button>
            </Link>
          </div>
        }
      />

      {error ? <Alert tone="danger">{error}</Alert> : null}

      {/* Summary KPIs */}
      <div className="grid gap-4 sm:grid-cols-3">
        <KpiTile label="Saved Plans" value={String(summary.totalPlans)} />
        <KpiTile label="Exam Dates Covered" value={String(summary.uniqueDates)} />
        <KpiTile label="Total Seats Mapped" value={String(summary.totalAllocated)} />
      </div>

      {/* Date-wise Saved Plans Table */}
      <Card>
        <CardHeader
          title="Date-wise Seating Records"
          description="Filter by exam date, session, or college and click View Seating to inspect the full room arrangement."
          action={
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-48">
                <SoftSearchField
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search date, title..."
                />
              </div>
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-white px-2.5 py-2 text-xs text-slate-800 outline-none focus:border-[var(--primary)]"
                title="Filter by exam date"
              />
              <select
                value={sessionFilter}
                onChange={(e) => setSessionFilter(e.target.value)}
                className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-white px-2.5 py-2 text-xs text-slate-800 outline-none focus:border-[var(--primary)]"
              >
                <option value="ALL">All Sessions</option>
                <option value="FN">FN</option>
                <option value="AN">AN</option>
              </select>
              <select
                value={collegeFilter}
                onChange={(e) => setCollegeFilter(e.target.value)}
                className="rounded-[var(--radius-sm)] border border-[var(--border)] bg-white px-2.5 py-2 text-xs text-slate-800 outline-none focus:border-[var(--primary)]"
              >
                <option value="ALL">All Colleges</option>
                {collegeOptions.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              {(dateFilter || sessionFilter !== 'ALL' || collegeFilter !== 'ALL' || searchQuery) ? (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setDateFilter('');
                    setSessionFilter('ALL');
                    setCollegeFilter('ALL');
                    setSearchQuery('');
                  }}
                >
                  Clear
                </Button>
              ) : null}
            </div>
          }
        />
        <CardBody className="p-0">
          {filteredPlans.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No saved seating plans found"
                description="Create and save a date-wise seating plan in Seating Mapping to view it here."
                action={
                  <Link href="/dashboard/seating-plan/mapping">
                    <Button>
                      <Plus className="mr-1.5 h-4 w-4" />
                      Go to Seating Mapping
                    </Button>
                  </Link>
                }
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-[var(--border)] text-left text-xs">
                <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="px-4 py-3">Exam Date</th>
                    <th className="px-4 py-3">Session</th>
                    <th className="px-4 py-3">College</th>
                    <th className="px-4 py-3">Title / Notes</th>
                    <th className="px-4 py-3">Rooms</th>
                    <th className="px-4 py-3">Allocated / Total</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] bg-white">
                  {filteredPlans.map((plan) => {
                    const isSelected = selectedPlan?.id === plan.id;
                    return (
                      <tr
                        key={plan.id}
                        className={isSelected ? 'bg-[var(--primary)]/5' : 'hover:bg-slate-50/60'}
                      >
                        <td className="px-4 py-3 font-semibold text-slate-900">
                          <span className="inline-flex items-center gap-1.5">
                            <Calendar className="h-3.5 w-3.5 text-[var(--primary)]" />
                            {plan.examDate}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                            {plan.session}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-slate-700">
                          {plan.collegeName || 'All Colleges'}
                        </td>
                        <td className="px-4 py-3 text-slate-600">{plan.title || '—'}</td>
                        <td className="px-4 py-3 text-slate-700">
                          {plan.totalRooms} ({plan.totalCapacity} seats)
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-900">
                          {plan.allocatedCount} / {plan.totalStudents}
                          {plan.overflowCount > 0 ? (
                            <span className="ml-1.5 text-[11px] font-medium text-amber-600">
                              ({plan.overflowCount} short)
                            </span>
                          ) : null}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              variant={isSelected ? 'primary' : 'secondary'}
                              size="sm"
                              onClick={() => loadPlanDetail(plan.id)}
                            >
                              <Eye className="mr-1 h-3.5 w-3.5" />
                              View Seating
                            </Button>
                            <Link href={`/dashboard/seating-plan/mapping?planId=${plan.id}`}>
                              <Button variant="ghost" size="sm" title="Edit in Seating Mapping">
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                            </Link>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setDeleteTarget(plan)}
                              className="text-red-600 hover:bg-red-50 hover:text-red-700"
                              title="Delete saved plan"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>

      {/* Selected Date Seating Arrangement Viewer */}
      {loadingDetail ? (
        <LoadingBlock label="Loading seating arrangement..." />
      ) : selectedPlan ? (
        <Card>
          <CardHeader
            title={`Seating Arrangement — ${selectedPlan.examDate} (${selectedPlan.session})`}
            description={`${selectedPlan.collegeName || 'All Colleges'}${selectedPlan.title ? ` • ${selectedPlan.title}` : ''} • ${selectedPlan.allocatedCount} / ${selectedPlan.totalStudents} students across ${selectedPlan.totalRooms} room(s)`}
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Link href={`/dashboard/seating-plan/mapping?planId=${selectedPlan.id}`}>
                  <Button variant="secondary" size="sm">
                    <Pencil className="mr-1.5 h-3.5 w-3.5" />
                    Edit in Mapping
                  </Button>
                </Link>
                <Button variant="secondary" size="sm" onClick={handleExportExcel}>
                  <Download className="mr-1.5 h-3.5 w-3.5" />
                  Export Excel
                </Button>
                <Button variant="secondary" size="sm" onClick={() => window.print()}>
                  <Printer className="mr-1.5 h-3.5 w-3.5" />
                  Print
                </Button>
              </div>
            }
          />
          <CardBody className="space-y-5">
            {/* Student PIN Lookup */}
            <div className="rounded-[var(--radius-md)] border border-[var(--border)] bg-slate-50/70 p-3.5">
              <div className="flex flex-wrap items-center gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={pinLookup}
                    onChange={(e) => setPinLookup(e.target.value)}
                    placeholder="Quick lookup by student PIN number..."
                    className="w-full rounded-[var(--radius-sm)] border border-[var(--border)] bg-white py-1.5 pl-8 pr-3 text-xs text-slate-900 outline-none focus:border-[var(--primary)]"
                  />
                </div>
                {pinLookup.trim() ? (
                  <span className="text-xs text-[var(--muted)]">
                    {pinMatches.length} match{pinMatches.length === 1 ? '' : 'es'}
                  </span>
                ) : null}
              </div>

              {pinMatches.length > 0 ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  {pinMatches.map((m) => (
                    <button
                      key={`${m.roomId}-${m.seq}`}
                      type="button"
                      onClick={() => setActiveRoomTab(m.roomId)}
                      className="rounded-md border border-[var(--border)] bg-white px-2.5 py-1.5 text-left text-[11px] shadow-2xs hover:border-[var(--primary)]"
                    >
                      <span className="font-bold text-slate-900">{m.pin}</span>{' '}
                      <span className="text-[var(--muted)]">({m.subjectCode})</span> →{' '}
                      <span className="font-semibold text-[var(--primary)]">
                        Room {m.roomNumber} • R{m.row} C{m.col} S{m.seat} (#{m.seq})
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Room Tabs */}
            <div className="flex flex-wrap gap-2 border-b border-[var(--border)] pb-3">
              {(selectedPlan.allocations?.rooms || []).map((r) => {
                const isActive = activeRoomResult?.room.id === r.room.id;
                return (
                  <button
                    key={r.room.id}
                    type="button"
                    onClick={() => setActiveRoomTab(r.room.id)}
                    className={`rounded-[var(--radius-sm)] border px-3 py-1.5 text-xs font-semibold transition ${
                      isActive
                        ? 'border-[var(--primary)] bg-[var(--primary)] text-white'
                        : 'border-[var(--border)] bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    #{r.order} • {r.room.roomNumber} ({r.assignments.length}/{r.strength})
                  </button>
                );
              })}
            </div>

            {/* Active Room Bench Grid */}
            {activeRoomResult ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius-md)] bg-slate-50 px-4 py-3 text-xs">
                  <div>
                    <span className="font-semibold text-slate-900">
                      Order #{activeRoomResult.order} — Room {activeRoomResult.room.roomNumber}
                    </span>{' '}
                    <span className="text-[var(--muted)]">
                      ({activeRoomResult.room.collegeName} • {activeRoomResult.room.rowsCount} ×{' '}
                      {activeRoomResult.room.columnsCount}, {activeRoomResult.room.seatsPerBench}/bench)
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {activeRoomResult.subjectBreakdown.map((sb) => (
                      <span
                        key={sb.subjectCode}
                        className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                          subjectColorMap.get(sb.subjectCode) || 'bg-white text-slate-800'
                        }`}
                      >
                        {sb.subjectCode}: {sb.count}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="rounded-md bg-slate-800 py-1.5 text-center text-[11px] font-semibold uppercase tracking-wider text-white">
                  Invigilator Desk / Board — Room {activeRoomResult.room.roomNumber}
                </div>

                <div className="overflow-x-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-slate-50/60 p-3">
                  <div className="inline-flex min-w-full flex-col gap-2">
                    {Array.from({ length: activeRoomResult.room.rowsCount }).map((_, rIdx) => {
                      const rowNum = rIdx + 1;
                      return (
                        <div key={rowNum} className="flex items-stretch gap-2">
                          <span className="flex w-8 shrink-0 items-center justify-center text-[11px] font-semibold text-slate-500">
                            R{rowNum}
                          </span>
                          <div className="flex flex-1 gap-2">
                            {Array.from({ length: activeRoomResult.room.columnsCount }).map((__, cIdx) => {
                              const colNum = cIdx + 1;
                              const benchSeats = activeRoomResult.assignments.filter(
                                (a) => a.row === rowNum && a.col === colNum,
                              );
                              return (
                                <div
                                  key={colNum}
                                  className="flex min-w-[130px] flex-1 flex-col gap-1 rounded border border-slate-200 bg-white p-2 shadow-2xs"
                                >
                                  <div className="flex items-center justify-between text-[10px] font-medium text-slate-400">
                                    <span>C{colNum}</span>
                                    <span>↓</span>
                                  </div>
                                  {benchSeats.length === 0 ? (
                                    <div className="py-1 text-center text-[10px] text-slate-300">
                                      Empty
                                    </div>
                                  ) : (
                                    benchSeats.map((seat) => {
                                      const isHighlighted =
                                        pinLookup.trim().length > 0 &&
                                        seat.pin.toLowerCase().includes(pinLookup.trim().toLowerCase());
                                      return (
                                        <div
                                          key={seat.seat}
                                          className={`flex items-center justify-between gap-1 rounded border px-1.5 py-1 text-[11px] ${
                                            isHighlighted
                                              ? 'border-[var(--primary)] bg-[var(--primary)]/10 ring-2 ring-[var(--ring)]'
                                              : subjectColorMap.get(seat.subjectCode) ||
                                                'border-slate-200 bg-slate-50 text-slate-800'
                                          }`}
                                        >
                                          <span className="font-bold">
                                            <span className="mr-1 text-[10px] font-normal opacity-65">
                                              #{seat.seq}
                                            </span>
                                            {seat.pin}
                                          </span>
                                          <span className="text-[10px] opacity-80">
                                            {seat.subjectCode}
                                          </span>
                                        </div>
                                      );
                                    })
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : null}
          </CardBody>
        </Card>
      ) : null}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
        title="Delete Saved Seating Plan"
        description={
          deleteTarget
            ? `Are you sure you want to delete the seating plan for ${deleteTarget.examDate} (${deleteTarget.session})?`
            : ''
        }
        confirmLabel={deleting ? 'Deleting...' : 'Delete Plan'}
        tone="danger"
        loading={deleting}
      />
    </div>
  );
}
