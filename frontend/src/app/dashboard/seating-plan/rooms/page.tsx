'use client';

import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { SdmsCollege } from '@/types/sdms';
import { SeatingRoom, SeatingRoomStatus } from '@/types/seating';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card, CardBody } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, SelectField } from '@/components/ui/Field';
import { Alert } from '@/components/ui/Alert';
import { ConfirmDialog, Dialog } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadingBlock } from '@/components/ui/Spinner';
import { KpiTile, SoftSearchField } from '@/components/ui/SoftSearch';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { useToast } from '@/components/ui/Toast';
import {
  Building2,
  ChevronDown,
  ChevronRight,
  Grid3X3,
  Pencil,
  Plus,
  Trash2,
  Users,
} from 'lucide-react';

interface RoomFormState {
  collegeName: string;
  collegeId: number | null;
  roomNumber: string;
  rowsCount: string;
  columnsCount: string;
  seatsPerBench: string;
  status: SeatingRoomStatus;
}

const DEFAULT_FORM: RoomFormState = {
  collegeName: '',
  collegeId: null,
  roomNumber: '',
  rowsCount: '5',
  columnsCount: '6',
  seatsPerBench: '2',
  status: 'active',
};

function toPositiveInt(value: string): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

export default function RoomCreationPage() {
  const toast = useToast();

  const [colleges, setColleges] = useState<SdmsCollege[]>([]);
  const [rooms, setRooms] = useState<SeatingRoom[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const [dialogError, setDialogError] = useState('');

  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState<RoomFormState>(DEFAULT_FORM);
  const [editingRoom, setEditingRoom] = useState<SeatingRoom | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SeatingRoom | null>(null);

  const [expandedColleges, setExpandedColleges] = useState<Record<string, boolean>>({});
  const [searchQuery, setSearchQuery] = useState<string>('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [collegeList, roomList] = await Promise.all([
        api.getSdmsColleges(),
        api.getSeatingRooms(),
      ]);
      setColleges(collegeList);
      setRooms(roomList);
      setForm((prev) => {
        if (prev.collegeName || collegeList.length === 0) return prev;
        return {
          ...prev,
          collegeName: collegeList[0].name,
          collegeId: collegeList[0].id ?? null,
        };
      });
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Failed to load colleges and rooms.';
      setError(message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const parsedRows = toPositiveInt(form.rowsCount);
  const parsedCols = toPositiveInt(form.columnsCount);
  const parsedSeatsPerBench = toPositiveInt(form.seatsPerBench);
  const totalBenches = parsedRows * parsedCols;
  const totalCapacity = parsedRows * parsedCols * parsedSeatsPerBench;

  const toggleCollegeRow = (collegeName: string) => {
    setExpandedColleges((prev) => ({
      ...prev,
      [collegeName]: !prev[collegeName],
    }));
  };

  const expandAll = () => {
    const next: Record<string, boolean> = {};
    for (const c of colleges) {
      next[c.name] = true;
    }
    setExpandedColleges(next);
  };

  const collapseAll = () => {
    setExpandedColleges({});
  };

  const openCreateDialogForCollege = (college?: SdmsCollege) => {
    const targetCollege = college || colleges[0];
    setEditingRoom(null);
    setDialogError('');
    setForm({
      ...DEFAULT_FORM,
      collegeName: targetCollege?.name || '',
      collegeId: targetCollege?.id ?? null,
    });
    setDialogOpen(true);
  };

  const closeDialog = () => {
    if (saving) return;
    setDialogOpen(false);
    setEditingRoom(null);
    setDialogError('');
  };

  const handleCollegeDropdownChange = (name: string) => {
    const found = colleges.find((c) => c.name === name);
    setForm((prev) => ({
      ...prev,
      collegeName: name,
      collegeId: found?.id ?? null,
    }));
  };

  const handleEdit = (room: SeatingRoom) => {
    setEditingRoom(room);
    setDialogError('');
    setForm({
      collegeName: room.collegeName,
      collegeId: room.collegeId ?? null,
      roomNumber: room.roomNumber,
      rowsCount: String(room.rowsCount),
      columnsCount: String(room.columnsCount),
      seatsPerBench: String(room.seatsPerBench),
      status: room.status,
    });
    setDialogOpen(true);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setDialogError('');

    if (!form.collegeName.trim()) {
      setDialogError('Please select a college.');
      return;
    }
    if (!form.roomNumber.trim()) {
      setDialogError('Please enter a room number.');
      return;
    }
    if (parsedRows < 1 || parsedRows > 100) {
      setDialogError('Rows must be a whole number between 1 and 100.');
      return;
    }
    if (parsedCols < 1 || parsedCols > 100) {
      setDialogError('Columns must be a whole number between 1 and 100.');
      return;
    }
    if (parsedSeatsPerBench < 1 || parsedSeatsPerBench > 10) {
      setDialogError('Seating arrangement must be between 1 and 10 seats per bench.');
      return;
    }

    setSaving(true);
    try {
      const payload = {
        collegeId: form.collegeId,
        collegeName: form.collegeName.trim(),
        roomNumber: form.roomNumber.trim(),
        rowsCount: parsedRows,
        columnsCount: parsedCols,
        seatsPerBench: parsedSeatsPerBench,
        status: form.status,
      };

      if (editingRoom) {
        const updated = await api.updateSeatingRoom(editingRoom.id, payload);
        setRooms((prev) =>
          prev.map((item) => (item.id === updated.id ? updated : item)),
        );
        setExpandedColleges((prev) => ({ ...prev, [updated.collegeName]: true }));
        toast.push(
          `Updated room ${updated.roomNumber} (Capacity: ${updated.totalCapacity})`,
          'success',
        );
      } else {
        const created = await api.createSeatingRoom(payload);
        setRooms((prev) => [...prev, created]);
        setExpandedColleges((prev) => ({ ...prev, [created.collegeName]: true }));
        toast.push(
          `Created room ${created.roomNumber} for ${created.collegeName} (Capacity: ${created.totalCapacity})`,
          'success',
        );
      }
      setDialogOpen(false);
      setEditingRoom(null);
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Failed to save room.';
      setDialogError(message);
      toast.push(message, 'danger');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteSeatingRoom(deleteTarget.id);
      setRooms((prev) => prev.filter((item) => item.id !== deleteTarget.id));
      toast.push(`Deleted room ${deleteTarget.roomNumber}`, 'success');
      setDeleteTarget(null);
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Failed to delete room.';
      toast.push(message, 'danger');
    } finally {
      setDeleting(false);
    }
  };

  const handleToggleStatus = async (room: SeatingRoom) => {
    const nextStatus: SeatingRoomStatus =
      room.status === 'active' ? 'inactive' : 'active';
    try {
      const updated = await api.updateSeatingRoom(room.id, { status: nextStatus });
      setRooms((prev) =>
        prev.map((item) => (item.id === updated.id ? updated : item)),
      );
      toast.push(
        `Room ${updated.roomNumber} marked as ${updated.status}`,
        'success',
      );
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Failed to update status.';
      toast.push(message, 'danger');
    }
  };

  const roomsByCollege = useMemo(() => {
    const map = new Map<string, SeatingRoom[]>();
    for (const r of rooms) {
      const list = map.get(r.collegeName) || [];
      list.push(r);
      map.set(r.collegeName, list);
    }
    return map;
  }, [rooms]);

  const filteredColleges = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return colleges;
    return colleges.filter((c) => {
      if (
        c.name.toLowerCase().includes(q) ||
        (c.code && c.code.toLowerCase().includes(q))
      ) {
        return true;
      }
      const collegeRooms = roomsByCollege.get(c.name) || [];
      return collegeRooms.some((r) => r.roomNumber.toLowerCase().includes(q));
    });
  }, [colleges, roomsByCollege, searchQuery]);

  const summary = useMemo(() => {
    const totalRooms = rooms.length;
    const activeRooms = rooms.filter((r) => r.status === 'active').length;
    const totalSeats = rooms
      .filter((r) => r.status === 'active')
      .reduce((sum, r) => sum + r.totalCapacity, 0);
    return {
      totalColleges: colleges.length,
      totalRooms,
      activeRooms,
      totalSeats,
    };
  }, [colleges.length, rooms]);

  const previewRows = Math.min(parsedRows, 8);
  const previewCols = Math.min(parsedCols, 10);
  const previewSeats = Math.min(parsedSeatsPerBench, 5);

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Room Creation"
          description="Expand any college row to view its configured rooms or create a new room."
        />
        <LoadingBlock label="Loading colleges and seating rooms..." />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Room Creation"
        description="Click any college row to expand its rooms, or create a new examination room with rows, columns, and seating arrangement."
        action={
          <div className="flex items-center gap-2">
            <Button variant="secondary" onClick={loadData}>
              Refresh
            </Button>
            <Button onClick={() => openCreateDialogForCollege()}>
              <Plus className="mr-1.5 h-4 w-4" />
              Create Room
            </Button>
          </div>
        }
      />

      {error ? <Alert tone="danger">{error}</Alert> : null}

      {/* Summary KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiTile label="Colleges" value={String(summary.totalColleges)} />
        <KpiTile label="Total Rooms" value={String(summary.totalRooms)} />
        <KpiTile label="Active Rooms" value={String(summary.activeRooms)} />
        <KpiTile
          label="Total Active Capacity"
          value={`${summary.totalSeats} seats`}
        />
      </div>

      {/* Filter & Expand Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="w-full sm:w-80">
          <SoftSearchField
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search college name, code, or room no..."
          />
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={expandAll}>
            Expand All
          </Button>
          <Button variant="ghost" size="sm" onClick={collapseAll}>
            Collapse All
          </Button>
        </div>
      </div>

      {/* Each College in Its Own Expandable Row */}
      {filteredColleges.length === 0 ? (
        <Card>
          <CardBody>
            <EmptyState
              title="No matching colleges"
              description="Try clearing your search filter or refreshing the page."
            />
          </CardBody>
        </Card>
      ) : (
        <div className="space-y-3">
          {filteredColleges.map((college) => {
            const collegeRooms = roomsByCollege.get(college.name) || [];
            const q = searchQuery.trim().toLowerCase();
            const collegeMatchesDirectly =
              !q ||
              college.name.toLowerCase().includes(q) ||
              (college.code && college.code.toLowerCase().includes(q));
            const visibleRooms = collegeMatchesDirectly
              ? collegeRooms
              : collegeRooms.filter((r) => r.roomNumber.toLowerCase().includes(q));

            const activeSeats = collegeRooms
              .filter((r) => r.status === 'active')
              .reduce((sum, r) => sum + r.totalCapacity, 0);

            const isExpanded = Boolean(expandedColleges[college.name]) || (Boolean(q) && !collegeMatchesDirectly);

            return (
              <Card key={`${college.id ?? college.name}`} className="overflow-hidden">
                {/* College Row Header */}
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => toggleCollegeRow(college.name)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      toggleCollegeRow(college.name);
                    }
                  }}
                  className={`flex w-full cursor-pointer flex-wrap items-center justify-between gap-3 px-5 py-4 transition ${
                    isExpanded
                      ? 'border-b border-[var(--border)] bg-slate-50/80'
                      : 'bg-white hover:bg-slate-50/60'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-[var(--border)] bg-white text-slate-600">
                      {isExpanded ? (
                        <ChevronDown className="h-4 w-4" />
                      ) : (
                        <ChevronRight className="h-4 w-4" />
                      )}
                    </span>
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--primary)]/10 text-[var(--primary)]">
                      <Building2 className="h-4 w-4" />
                    </span>
                    <div>
                      <p className="text-sm font-semibold text-slate-900">
                        {college.name}
                      </p>
                      <p className="text-xs text-[var(--muted)]">
                        {college.code ? `Code: ${college.code}` : 'College'}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3">
                    <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-medium text-slate-700">
                      {collegeRooms.length} room{collegeRooms.length === 1 ? '' : 's'}
                    </span>
                    <span className="rounded-full bg-[var(--primary)]/10 px-3 py-1 text-xs font-semibold text-[var(--primary)]">
                      {activeSeats} active seats
                    </span>
                    <Button
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        openCreateDialogForCollege(college);
                      }}
                    >
                      <Plus className="mr-1 h-3.5 w-3.5" />
                      Create Room
                    </Button>
                  </div>
                </div>

                {/* Expanded Rooms Table */}
                {isExpanded ? (
                  <CardBody className="p-0">
                    {visibleRooms.length === 0 ? (
                      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-5 text-xs text-[var(--muted)]">
                        <span>No rooms created for {college.name} yet.</span>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => openCreateDialogForCollege(college)}
                        >
                          <Plus className="mr-1.5 h-3.5 w-3.5" />
                          Add First Room
                        </Button>
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="min-w-full divide-y divide-[var(--border)] text-left text-xs">
                          <thead className="bg-slate-50/70 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                            <tr>
                              <th className="px-5 py-3">Room No.</th>
                              <th className="px-5 py-3">Rows × Columns</th>
                              <th className="px-5 py-3">Seating Arrangement</th>
                              <th className="px-5 py-3">Total Capacity</th>
                              <th className="px-5 py-3">Status</th>
                              <th className="px-5 py-3 text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border)] bg-white">
                            {visibleRooms.map((room) => (
                              <tr key={room.id} className="hover:bg-slate-50/60">
                                <td className="px-5 py-3 font-semibold text-slate-900">
                                  {room.roomNumber}
                                </td>
                                <td className="px-5 py-3 text-slate-700">
                                  {room.rowsCount} × {room.columnsCount}{' '}
                                  <span className="text-[var(--muted)]">
                                    ({room.rowsCount * room.columnsCount} benches)
                                  </span>
                                </td>
                                <td className="px-5 py-3 text-slate-700">
                                  {room.seatsPerBench} per bench
                                </td>
                                <td className="px-5 py-3 font-semibold text-slate-900">
                                  {room.totalCapacity} seats
                                </td>
                                <td className="px-5 py-3">
                                  <button
                                    type="button"
                                    onClick={() => handleToggleStatus(room)}
                                    title="Click to toggle status"
                                  >
                                    <StatusBadge
                                      status={room.status === 'active' ? 'active' : 'inactive'}
                                    />
                                  </button>
                                </td>
                                <td className="px-5 py-3 text-right">
                                  <div className="inline-flex items-center gap-1.5">
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => handleEdit(room)}
                                      title="Edit room"
                                    >
                                      <Pencil className="h-3.5 w-3.5" />
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => setDeleteTarget(room)}
                                      title="Delete room"
                                      className="text-red-600 hover:bg-red-50 hover:text-red-700"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </Button>
                                  </div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </CardBody>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}

      {/* Create / Edit Room Dialog */}
      <Dialog
        open={dialogOpen}
        onClose={closeDialog}
        size="4xl"
        title={editingRoom ? `Edit Room ${editingRoom.roomNumber}` : 'Create Room'}
        description="Configure room number, rows, columns, and seating arrangement (default 2 per bench) to compute total capacity."
      >
        <form onSubmit={handleSubmit} className="space-y-5">
          {dialogError ? <Alert tone="danger">{dialogError}</Alert> : null}

          <div className="grid gap-6 lg:grid-cols-12">
            {/* Form Inputs */}
            <div className="space-y-4 lg:col-span-6">
              <SelectField
                label="College *"
                value={form.collegeName}
                onChange={(e) => handleCollegeDropdownChange(e.target.value)}
                required
              >
                <option value="">Select college</option>
                {colleges.map((college) => (
                  <option key={`${college.id ?? college.name}`} value={college.name}>
                    {college.name}
                  </option>
                ))}
              </SelectField>

              <div className="grid gap-4 sm:grid-cols-2">
                <Input
                  label="Room Number *"
                  placeholder="e.g. 101, LH-01, A-204"
                  value={form.roomNumber}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, roomNumber: e.target.value }))
                  }
                  required
                />

                <SelectField
                  label="Status"
                  value={form.status}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      status: e.target.value as SeatingRoomStatus,
                    }))
                  }
                >
                  <option value="active">Active</option>
                  <option value="inactive">Inactive</option>
                </SelectField>
              </div>

              <div className="grid gap-4 sm:grid-cols-3">
                <Input
                  label="Rows *"
                  type="number"
                  min={1}
                  max={100}
                  value={form.rowsCount}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, rowsCount: e.target.value }))
                  }
                  required
                />
                <Input
                  label="Columns *"
                  type="number"
                  min={1}
                  max={100}
                  value={form.columnsCount}
                  onChange={(e) =>
                    setForm((prev) => ({ ...prev, columnsCount: e.target.value }))
                  }
                  required
                />
                <Input
                  label="Seating Arrangement *"
                  type="number"
                  min={1}
                  max={10}
                  hint="Default: 2"
                  value={form.seatsPerBench}
                  onChange={(e) =>
                    setForm((prev) => ({
                      ...prev,
                      seatsPerBench: e.target.value,
                    }))
                  }
                  required
                />
              </div>

              {/* Live Total Capacity */}
              <div className="rounded-[var(--radius-md)] border border-[var(--primary)]/25 bg-[var(--primary)]/5 p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-medium text-slate-600">
                      Total Room Capacity
                    </p>
                    <p className="mt-0.5 text-xs text-[var(--muted)]">
                      {parsedRows} rows × {parsedCols} columns ({totalBenches} benches) ×{' '}
                      {parsedSeatsPerBench} seats/bench
                    </p>
                  </div>
                  <div className="flex items-center gap-2 rounded-lg border border-[var(--border)] bg-white px-3.5 py-2 shadow-xs">
                    <Users className="h-4 w-4 text-[var(--primary)]" />
                    <span className="text-xl font-bold tracking-tight text-slate-900">
                      {totalCapacity}
                    </span>
                    <span className="text-xs font-medium text-slate-500">
                      seats
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Live Layout Preview */}
            <div className="space-y-3 lg:col-span-6">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-slate-800">
                  Layout Preview
                </p>
                <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700">
                  <Grid3X3 className="h-3.5 w-3.5" />
                  {totalBenches} Benches • {totalCapacity} Seats
                </span>
              </div>

              {totalCapacity <= 0 ? (
                <EmptyState
                  title="Invalid dimensions"
                  description="Enter positive numbers for Rows, Columns, and Seating Arrangement."
                />
              ) : (
                <div className="space-y-2.5">
                  <div className="rounded-md bg-slate-800 py-1.5 text-center text-[11px] font-semibold uppercase tracking-wider text-white">
                    Invigilator Desk / Board
                  </div>

                  <div className="max-h-72 overflow-auto rounded-[var(--radius-md)] border border-[var(--border)] bg-slate-50/70 p-3">
                    <div className="inline-flex min-w-full flex-col gap-2">
                      {Array.from({ length: previewRows }).map((_, rIdx) => (
                        <div key={rIdx} className="flex items-center gap-2">
                          <span className="w-7 shrink-0 text-[11px] font-medium text-slate-500">
                            R{rIdx + 1}
                          </span>
                          <div className="flex flex-1 gap-1.5">
                            {Array.from({ length: previewCols }).map((__, cIdx) => (
                              <div
                                key={cIdx}
                                className="flex min-w-[38px] flex-1 items-center justify-center gap-1 rounded border border-slate-200 bg-white px-1 py-1.5 shadow-2xs"
                                title={`Row ${rIdx + 1}, Column ${cIdx + 1} (${parsedSeatsPerBench} seats)`}
                              >
                                {Array.from({ length: previewSeats }).map((___, sIdx) => (
                                  <span
                                    key={sIdx}
                                    className="h-2 w-2 rounded-full bg-[var(--primary)]/80"
                                  />
                                ))}
                                {parsedSeatsPerBench > 5 ? (
                                  <span className="text-[10px] font-semibold text-slate-600">
                                    +{parsedSeatsPerBench - 5}
                                  </span>
                                ) : null}
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {(parsedRows > 8 || parsedCols > 10) && (
                    <p className="text-[11px] text-[var(--muted)]">
                      Showing first {previewRows} of {parsedRows} rows and {previewCols} of{' '}
                      {parsedCols} columns in preview. Full capacity ({totalCapacity} seats) is saved.
                    </p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Bottom Dialog Actions */}
          <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] pt-4">
            <Button
              type="button"
              variant="secondary"
              onClick={closeDialog}
              disabled={saving}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={saving}>
              <Plus className="mr-1.5 h-4 w-4" />
              {saving
                ? 'Saving...'
                : editingRoom
                  ? 'Update Room'
                  : 'Create Room'}
            </Button>
          </div>
        </form>
      </Dialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleConfirmDelete}
        title="Delete Room"
        description={
          deleteTarget
            ? `Are you sure you want to delete room "${deleteTarget.roomNumber}" (${deleteTarget.collegeName})?`
            : ''
        }
        confirmLabel={deleting ? 'Deleting...' : 'Delete Room'}
        tone="danger"
        loading={deleting}
      />
    </div>
  );
}
