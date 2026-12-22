'use client';

import { ChangeEvent, useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { api, ApiError } from '@/lib/api';
import { SdmsCollege } from '@/types/sdms';
import { SeatingPlanSummary, SeatingRoom } from '@/types/seating';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input, SelectField } from '@/components/ui/Field';
import { Alert } from '@/components/ui/Alert';
import { ConfirmDialog } from '@/components/ui/Dialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { LoadingBlock } from '@/components/ui/Spinner';
import { KpiTile } from '@/components/ui/SoftSearch';
import { useToast } from '@/components/ui/Toast';
import {
  ArrowUpDown,
  Calendar,
  Download,
  Eye,
  FileSpreadsheet,
  Grid3X3,
  Printer,
  Save,
  Trash2,
  Upload,
  Users,
} from 'lucide-react';

interface RoomSelectionConfig {
  selected: boolean;
  order: number;
  strength: number;
}

interface SubjectStudentGroup {
  subjectCode: string;
  pins: string[];
}

interface SeatAssignment {
  seq: number;
  row: number;
  col: number;
  seat: number;
  subjectCode: string;
  pin: string;
}

interface RoomAllocationResult {
  order: number;
  room: SeatingRoom;
  strength: number;
  assignments: SeatAssignment[];
  subjectBreakdown: {
    subjectCode: string;
    count: number;
    pins: string[];
  }[];
}

interface MappingResult {
  rooms: RoomAllocationResult[];
  totalStudents: number;
  allocatedCount: number;
  overflowStudents: { subjectCode: string; pin: string }[];
}

const SUBJECT_BADGE_COLORS = [
  'bg-blue-50 text-blue-800 border-blue-200',
  'bg-emerald-50 text-emerald-800 border-emerald-200',
  'bg-amber-50 text-amber-800 border-amber-200',
  'bg-purple-50 text-purple-800 border-purple-200',
  'bg-rose-50 text-rose-800 border-rose-200',
  'bg-cyan-50 text-cyan-800 border-cyan-200',
];

function parseAppearingStudentsSheet(rows: unknown[][]): SubjectStudentGroup[] {
  if (!rows || rows.length === 0) return [];

  const firstRow = (rows[0] || []).map((cell) => String(cell ?? '').trim());
  const nonEmptyFirstCols = firstRow.filter(Boolean);
  if (nonEmptyFirstCols.length === 0) return [];

  // Support standard 2-column row format if header explicitly says Subject Code + PIN
  const col0Lower = (firstRow[0] || '').toLowerCase();
  const col1Lower = (firstRow[1] || '').toLowerCase();
  const isTwoColRowTable =
    firstRow.length >= 2 &&
    (col0Lower.includes('subject') || col0Lower === 'code') &&
    (col1Lower.includes('pin') || col1Lower.includes('roll') || col1Lower.includes('hall'));

  if (isTwoColRowTable) {
    const grouped = new Map<string, string[]>();
    for (let r = 1; r < rows.length; r += 1) {
      const subjectCode = String(rows[r]?.[0] ?? '').trim();
      const pin = String(rows[r]?.[1] ?? '').trim();
      if (!subjectCode || !pin) continue;
      const list = grouped.get(subjectCode) || [];
      list.push(pin);
      grouped.set(subjectCode, list);
    }
    return Array.from(grouped.entries()).map(([subjectCode, pins]) => ({
      subjectCode,
      pins,
    }));
  }

  // Primary format: Row 1 has Subject Code(s) across columns, rows below contain PIN numbers
  const groups: SubjectStudentGroup[] = [];
  for (let colIdx = 0; colIdx < firstRow.length; colIdx += 1) {
    const subjectCode = firstRow[colIdx];
    if (!subjectCode) continue;

    const pins: string[] = [];
    for (let r = 1; r < rows.length; r += 1) {
      const pin = String(rows[r]?.[colIdx] ?? '').trim();
      if (pin) pins.push(pin);
    }
    if (pins.length > 0) {
      groups.push({ subjectCode, pins });
    }
  }
  return groups;
}

function generateSeatingPlan(
  orderedRooms: { order: number; room: SeatingRoom; strength: number }[],
  subjectGroups: SubjectStudentGroup[],
): MappingResult {
  const queues = subjectGroups.map((g) => ({
    subjectCode: g.subjectCode,
    pins: [...g.pins],
  }));

  const totalStudents = queues.reduce((sum, q) => sum + q.pins.length, 0);
  const roomResults: RoomAllocationResult[] = [];
  let allocatedCount = 0;

  const hasRemaining = () => queues.some((q) => q.pins.length > 0);

  let nextQueueIdx = 0;
  const pickNextStudent = (avoidSubject?: string): { subjectCode: string; pin: string } | null => {
    const active = queues.filter((q) => q.pins.length > 0);
    if (active.length === 0) return null;

    // Prefer a different subject from the adjacent seat on the same bench
    if (avoidSubject && active.length > 1) {
      for (let offset = 0; offset < queues.length; offset += 1) {
        const idx = (nextQueueIdx + offset) % queues.length;
        const candidate = queues[idx];
        if (candidate.pins.length > 0 && candidate.subjectCode !== avoidSubject) {
          const pin = candidate.pins.shift()!;
          nextQueueIdx = (idx + 1) % queues.length;
          return { subjectCode: candidate.subjectCode, pin };
        }
      }
    }

    for (let offset = 0; offset < queues.length; offset += 1) {
      const idx = (nextQueueIdx + offset) % queues.length;
      const candidate = queues[idx];
      if (candidate.pins.length > 0) {
        const pin = candidate.pins.shift()!;
        nextQueueIdx = (idx + 1) % queues.length;
        return { subjectCode: candidate.subjectCode, pin };
      }
    }
    return null;
  };

  for (const item of orderedRooms) {
    const { order, room, strength } = item;
    const maxForRoom = Math.min(strength, room.totalCapacity);
    const assignments: SeatAssignment[] = [];
    let roomSeq = 0;

    // Column-first top-to-bottom (Z-jump): Col 1 R1->Rn, Col 2 R1->Rn, Col 3 R1->Rn, ...
    for (let c = 1; c <= room.columnsCount && assignments.length < maxForRoom && hasRemaining(); c += 1) {
      for (let r = 1; r <= room.rowsCount && assignments.length < maxForRoom && hasRemaining(); r += 1) {
        let lastSubjectOnBench: string | undefined;
        for (let s = 1; s <= room.seatsPerBench && assignments.length < maxForRoom && hasRemaining(); s += 1) {
          const picked = pickNextStudent(lastSubjectOnBench);
          if (!picked) break;
          lastSubjectOnBench = picked.subjectCode;
          roomSeq += 1;
          assignments.push({
            seq: roomSeq,
            row: r,
            col: c,
            seat: s,
            subjectCode: picked.subjectCode,
            pin: picked.pin,
          });
          allocatedCount += 1;
        }
      }
    }

    const breakdownMap = new Map<string, string[]>();
    for (const a of assignments) {
      const list = breakdownMap.get(a.subjectCode) || [];
      list.push(a.pin);
      breakdownMap.set(a.subjectCode, list);
    }

    roomResults.push({
      order,
      room,
      strength: maxForRoom,
      assignments,
      subjectBreakdown: Array.from(breakdownMap.entries()).map(([subjectCode, pins]) => ({
        subjectCode,
        count: pins.length,
        pins,
      })),
    });
  }

  const overflowStudents: { subjectCode: string; pin: string }[] = [];
  for (const q of queues) {
    for (const pin of q.pins) {
      overflowStudents.push({ subjectCode: q.subjectCode, pin });
    }
  }

  return {
    rooms: roomResults,
    totalStudents,
    allocatedCount,
    overflowStudents,
  };
}

export default function SeatingMappingPage() {
  const toast = useToast();

  const [colleges, setColleges] = useState<SdmsCollege[]>([]);
  const [rooms, setRooms] = useState<SeatingRoom[]>([]);
  const [savedPlans, setSavedPlans] = useState<SeatingPlanSummary[]>([]);
  const [selectedCollege, setSelectedCollege] = useState<string>('');
  const [examDate, setExamDate] = useState<string>(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [session, setSession] = useState<string>('FN');
  const [planTitle, setPlanTitle] = useState<string>('');
  const [activePlanId, setActivePlanId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingPlan, setSavingPlan] = useState(false);
  const [loadingPlanId, setLoadingPlanId] = useState<number | null>(null);
  const [deletePlanTarget, setDeletePlanTarget] = useState<SeatingPlanSummary | null>(null);
  const [deletingPlan, setDeletingPlan] = useState(false);
  const [error, setError] = useState('');

  const [roomConfigs, setRoomConfigs] = useState<Record<number, RoomSelectionConfig>>({});
  const [subjectGroups, setSubjectGroups] = useState<SubjectStudentGroup[]>([]);
  const [uploadedFileName, setUploadedFileName] = useState<string>('');
  const [mappingResult, setMappingResult] = useState<MappingResult | null>(null);
  const [activeRoomTab, setActiveRoomTab] = useState<number | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [collegeList, roomList, planList] = await Promise.all([
        api.getSdmsColleges(),
        api.getSeatingRooms({ status: 'active' }),
        api.getSeatingPlans(),
      ]);
      setColleges(collegeList);
      setRooms(roomList);
      setSavedPlans(planList);

      const defaultCollege =
        collegeList.find((c) => roomList.some((r) => r.collegeName === c.name))?.name ||
        collegeList[0]?.name ||
        '';
      setSelectedCollege((prev) => prev || defaultCollege);

      const initialConfigs: Record<number, RoomSelectionConfig> = {};
      roomList.forEach((room, idx) => {
        initialConfigs[room.id] = {
          selected: false,
          order: idx + 1,
          strength: room.totalCapacity,
        };
      });
      setRoomConfigs(initialConfigs);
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

  useEffect(() => {
    if (loading || typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const planIdParam = Number(params.get('planId'));
    if (!Number.isInteger(planIdParam) || planIdParam <= 0) return;
    const match = savedPlans.find((p) => p.id === planIdParam);
    if (match && activePlanId !== match.id) {
      handleLoadSavedPlan(match);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, savedPlans]);

  const collegeRooms = useMemo(
    () => rooms.filter((r) => !selectedCollege || r.collegeName === selectedCollege),
    [rooms, selectedCollege],
  );

  const selectedOrderedRooms = useMemo(() => {
    return collegeRooms
      .filter((r) => roomConfigs[r.id]?.selected)
      .map((r) => {
        const cfg = roomConfigs[r.id];
        const strength = Math.max(1, Math.min(cfg.strength || r.totalCapacity, r.totalCapacity));
        return {
          room: r,
          order: cfg.order || 1,
          strength,
        };
      })
      .sort((a, b) => a.order - b.order || a.room.roomNumber.localeCompare(b.room.roomNumber));
  }, [collegeRooms, roomConfigs]);

  const totalSelectedStrength = useMemo(
    () => selectedOrderedRooms.reduce((sum, r) => sum + r.strength, 0),
    [selectedOrderedRooms],
  );

  const totalAppearingStudents = useMemo(
    () => subjectGroups.reduce((sum, g) => sum + g.pins.length, 0),
    [subjectGroups],
  );

  const subjectColorMap = useMemo(() => {
    const map = new Map<string, string>();
    subjectGroups.forEach((g, idx) => {
      map.set(g.subjectCode, SUBJECT_BADGE_COLORS[idx % SUBJECT_BADGE_COLORS.length]);
    });
    return map;
  }, [subjectGroups]);

  const handleToggleRoom = (room: SeatingRoom) => {
    setRoomConfigs((prev) => {
      const current = prev[room.id] || {
        selected: false,
        order: 1,
        strength: room.totalCapacity,
      };
      const nextSelected = !current.selected;
      const selectedCount = collegeRooms.filter((r) => prev[r.id]?.selected).length;
      return {
        ...prev,
        [room.id]: {
          ...current,
          selected: nextSelected,
          order: nextSelected ? selectedCount + 1 : current.order,
          strength: current.strength || room.totalCapacity,
        },
      };
    });
    setMappingResult(null);
  };

  const handleSelectAllRooms = () => {
    setRoomConfigs((prev) => {
      const next = { ...prev };
      collegeRooms.forEach((room, idx) => {
        next[room.id] = {
          selected: true,
          order: idx + 1,
          strength: next[room.id]?.strength || room.totalCapacity,
        };
      });
      return next;
    });
    setMappingResult(null);
  };

  const handleClearRooms = () => {
    setRoomConfigs((prev) => {
      const next = { ...prev };
      collegeRooms.forEach((room) => {
        if (next[room.id]) {
          next[room.id] = { ...next[room.id], selected: false };
        }
      });
      return next;
    });
    setMappingResult(null);
  };

  const handleAutoNumberOrders = () => {
    setRoomConfigs((prev) => {
      const next = { ...prev };
      selectedOrderedRooms.forEach((item, idx) => {
        next[item.room.id] = {
          ...next[item.room.id],
          order: idx + 1,
        };
      });
      return next;
    });
    setMappingResult(null);
    toast.push('Re-numbered selected rooms as 1, 2, 3...', 'success');
  };

  const handleRoomOrderChange = (roomId: number, value: string) => {
    const num = Math.max(1, parseInt(value, 10) || 1);
    setRoomConfigs((prev) => ({
      ...prev,
      [roomId]: {
        ...prev[roomId],
        order: num,
      },
    }));
    setMappingResult(null);
  };

  const handleRoomStrengthChange = (room: SeatingRoom, value: string) => {
    const parsed = parseInt(value, 10);
    const clamped = Number.isNaN(parsed)
      ? 1
      : Math.max(1, Math.min(parsed, room.totalCapacity));
    setRoomConfigs((prev) => ({
      ...prev,
      [room.id]: {
        ...prev[room.id],
        strength: clamped,
      },
    }));
    setMappingResult(null);
  };

  const handleDownloadSampleExcel = () => {
    const sampleRows = [
      ['PR241101', 'PR241102', 'PR241103'],
      ['24P51A0501', '24P51A0401', '24P51A0101'],
      ['24P51A0502', '24P51A0402', '24P51A0102'],
      ['24P51A0503', '24P51A0403', '24P51A0103'],
      ['24P51A0504', '24P51A0404', '24P51A0104'],
      ['24P51A0505', '24P51A0405', '24P51A0105'],
    ];
    const ws = XLSX.utils.aoa_to_sheet(sampleRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Appearing Students');
    XLSX.writeFile(wb, 'Appearing_Students_Template.xlsx');
  };

  const handleExcelUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const firstSheetName = workbook.SheetNames[0];
      if (!firstSheetName) {
        toast.push('Excel file has no worksheets.', 'danger');
        return;
      }

      const sheet = workbook.Sheets[firstSheetName];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, {
        header: 1,
        defval: '',
      });
      const parsed = parseAppearingStudentsSheet(rows);

      if (parsed.length === 0) {
        toast.push(
          'No subject codes and PIN numbers found. Put Subject Code in the first row and student PINs below it.',
          'danger',
        );
        return;
      }

      setSubjectGroups(parsed);
      setUploadedFileName(file.name);
      setMappingResult(null);
      const count = parsed.reduce((sum, g) => sum + g.pins.length, 0);
      toast.push(
        `Loaded ${count} appearing students across ${parsed.length} subject(s).`,
        'success',
      );
    } catch {
      toast.push('Failed to read Excel file. Please check the format.', 'danger');
    }
  };

  const handleGenerateMapping = () => {
    if (selectedOrderedRooms.length === 0) {
      toast.push('Select at least one room and set its order.', 'danger');
      return;
    }
    if (subjectGroups.length === 0 || totalAppearingStudents === 0) {
      toast.push('Upload the appearing students Excel sheet first.', 'danger');
      return;
    }

    const result = generateSeatingPlan(selectedOrderedRooms, subjectGroups);
    setMappingResult(result);
    setActiveRoomTab(result.rooms[0]?.room.id ?? null);

    if (result.overflowStudents.length > 0) {
      toast.push(
        `Mapped ${result.allocatedCount} students. ${result.overflowStudents.length} students exceeded selected room strength.`,
        'warning',
      );
    } else {
      toast.push(
        `Successfully mapped all ${result.allocatedCount} students across ${result.rooms.length} room(s).`,
        'success',
      );
    }
  };

  const handleExportExcel = () => {
    if (!mappingResult) return;

    const summaryRows: (string | number)[][] = [
      ['Order', 'College', 'Room Number', 'Configured Strength', 'Allocated Students', 'Subject Breakdown'],
      ...mappingResult.rooms.map((r) => [
        r.order,
        r.room.collegeName,
        r.room.roomNumber,
        r.strength,
        r.assignments.length,
        r.subjectBreakdown
          .map((s) => `${s.subjectCode} (${s.count})`)
          .join(', '),
      ]),
    ];

    const detailRows: (string | number)[][] = [
      ['Order', 'College', 'Room Number', 'Z-Seq', 'Row', 'Column', 'Seat', 'Subject Code', 'PIN Number'],
    ];

    for (const r of mappingResult.rooms) {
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
    XLSX.writeFile(wb, `Seating_Mapping_${examDate}_${session}_${selectedCollege || 'All'}.xlsx`);
  };

  const handleSavePlanForDate = async () => {
    if (!examDate) {
      toast.push('Please select an exam date before saving.', 'danger');
      return;
    }
    if (!mappingResult || selectedOrderedRooms.length === 0) {
      toast.push('Generate a seating mapping first before saving.', 'danger');
      return;
    }

    setSavingPlan(true);
    try {
      const saved = await api.saveSeatingPlan({
        id: activePlanId ?? undefined,
        examDate,
        session,
        collegeName: selectedCollege || '',
        title: planTitle.trim() || null,
        selectedRooms: selectedOrderedRooms.map((item) => ({
          roomId: item.room.id,
          roomNumber: item.room.roomNumber,
          collegeName: item.room.collegeName,
          order: item.order,
          strength: item.strength,
          rowsCount: item.room.rowsCount,
          columnsCount: item.room.columnsCount,
          seatsPerBench: item.room.seatsPerBench,
          totalCapacity: item.room.totalCapacity,
        })),
        subjects: subjectGroups,
        allocations: mappingResult,
      });

      setActivePlanId(saved.id);
      const refreshedPlans = await api.getSeatingPlans();
      setSavedPlans(refreshedPlans);
      toast.push(
        `Saved seating plan for ${saved.examDate} (${saved.session}) — ${saved.allocatedCount} students.`,
        'success',
      );
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Failed to save seating plan.';
      toast.push(message, 'danger');
    } finally {
      setSavingPlan(false);
    }
  };

  const handleLoadSavedPlan = async (planSummary: SeatingPlanSummary) => {
    setLoadingPlanId(planSummary.id);
    try {
      const detail = await api.getSeatingPlan(planSummary.id);
      setActivePlanId(detail.id);
      setExamDate(detail.examDate);
      setSession(detail.session);
      setSelectedCollege(detail.collegeName || '');
      setPlanTitle(detail.title || '');
      setSubjectGroups(detail.subjects || []);
      setUploadedFileName(`Loaded from saved plan (${detail.examDate})`);

      setRoomConfigs((prev) => {
        const next = { ...prev };
        for (const key of Object.keys(next)) {
          const idNum = Number(key);
          next[idNum] = { ...next[idNum], selected: false };
        }
        for (const sr of detail.selectedRooms || []) {
          next[sr.roomId] = {
            selected: true,
            order: sr.order,
            strength: sr.strength,
          };
        }
        return next;
      });

      setMappingResult(detail.allocations);
      setActiveRoomTab(detail.allocations?.rooms?.[0]?.room?.id ?? null);
      toast.push(
        `Loaded seating plan for ${detail.examDate} (${detail.session}).`,
        'success',
      );
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Failed to load saved seating plan.';
      toast.push(message, 'danger');
    } finally {
      setLoadingPlanId(null);
    }
  };

  const handleConfirmDeletePlan = async () => {
    if (!deletePlanTarget) return;
    setDeletingPlan(true);
    try {
      await api.deleteSeatingPlan(deletePlanTarget.id);
      setSavedPlans((prev) => prev.filter((p) => p.id !== deletePlanTarget.id));
      if (activePlanId === deletePlanTarget.id) {
        setActivePlanId(null);
      }
      toast.push(`Deleted seating plan for ${deletePlanTarget.examDate}.`, 'success');
      setDeletePlanTarget(null);
    } catch (err) {
      const message =
        err instanceof ApiError ? err.message : 'Failed to delete seating plan.';
      toast.push(message, 'danger');
    } finally {
      setDeletingPlan(false);
    }
  };

  const activeRoomResult = useMemo(() => {
    if (!mappingResult) return null;
    return (
      mappingResult.rooms.find((r) => r.room.id === activeRoomTab) ||
      mappingResult.rooms[0] ||
      null
    );
  }, [mappingResult, activeRoomTab]);

  if (loading) {
    return (
      <div className="space-y-6">
        <PageHeader
          title="Seating Mapping"
          description="Select rooms with indentation order (1, 2, 3...) and strength, then upload appearing students Excel."
        />
        <LoadingBlock label="Loading colleges and rooms..." />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Seating Mapping"
        description="Select rooms with order (1, 2, 3...) and strength, upload appearing students Excel (Subject Code + PINs), and generate seating."
        action={
          <div className="flex flex-wrap items-center gap-2">
            {mappingResult ? (
              <>
                <Button
                  variant="secondary"
                  onClick={handleSavePlanForDate}
                  disabled={savingPlan}
                >
                  <Save className="mr-1.5 h-4 w-4" />
                  {savingPlan ? 'Saving...' : 'Save for Date'}
                </Button>
                <Button variant="secondary" onClick={handleExportExcel}>
                  <Download className="mr-1.5 h-4 w-4" />
                  Export Excel
                </Button>
                <Button variant="secondary" onClick={() => window.print()}>
                  <Printer className="mr-1.5 h-4 w-4" />
                  Print
                </Button>
              </>
            ) : null}
            <Button onClick={handleGenerateMapping}>
              <Grid3X3 className="mr-1.5 h-4 w-4" />
              Generate Seating Mapping
            </Button>
          </div>
        }
      />

      {error ? <Alert tone="danger">{error}</Alert> : null}

      {/* Date & Session Selection */}
      <Card>
        <CardHeader
          title="Exam Date & Session"
          description="Select the examination date and session to store and track this seating plan."
          action={
            activePlanId ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700 border border-emerald-200">
                <Calendar className="h-3.5 w-3.5" />
                Editing Saved Plan #{activePlanId}
              </span>
            ) : null
          }
        />
        <CardBody>
          <div className="grid gap-4 sm:grid-cols-3">
            <Input
              label="Exam Date *"
              type="date"
              value={examDate}
              onChange={(e) => {
                setExamDate(e.target.value);
                setActivePlanId(null);
              }}
              required
            />
            <SelectField
              label="Session *"
              value={session}
              onChange={(e) => {
                setSession(e.target.value);
                setActivePlanId(null);
              }}
            >
              <option value="FN">FN (Forenoon / Morning)</option>
              <option value="AN">AN (Afternoon)</option>
            </SelectField>
            <Input
              label="Exam Title / Notes (Optional)"
              placeholder="e.g. II B.Tech I Sem Regular"
              value={planTitle}
              onChange={(e) => setPlanTitle(e.target.value)}
            />
          </div>
        </CardBody>
      </Card>

      {/* Top KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <KpiTile label="Selected Rooms" value={String(selectedOrderedRooms.length)} />
        <KpiTile label="Selected Strength" value={`${totalSelectedStrength} seats`} />
        <KpiTile label="Appearing Students" value={String(totalAppearingStudents)} />
        <KpiTile
          label="Remaining / Overflow"
          value={
            totalAppearingStudents > totalSelectedStrength
              ? `${totalAppearingStudents - totalSelectedStrength} short`
              : `${totalSelectedStrength - totalAppearingStudents} free`
          }
        />
      </div>

      {/* Step 1: Room Selection with Order (1, 2, 3...) & Strength */}
      <Card>
        <CardHeader
          title="1. Select Rooms, Order (1, 2, 3...) & Strength"
          description="Choose a college, check the rooms to use, set the starting/indentation order number (1, 2, 3...), and adjust each room's strength."
          action={
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-64">
                <SelectField
                  label=""
                  value={selectedCollege}
                  onChange={(e) => {
                    setSelectedCollege(e.target.value);
                    setMappingResult(null);
                  }}
                >
                  <option value="">All Colleges</option>
                  {colleges.map((c) => (
                    <option key={`${c.id ?? c.name}`} value={c.name}>
                      {c.name}
                    </option>
                  ))}
                </SelectField>
              </div>
              <Button variant="secondary" size="sm" onClick={handleSelectAllRooms}>
                Select All
              </Button>
              <Button variant="ghost" size="sm" onClick={handleAutoNumberOrders}>
                <ArrowUpDown className="mr-1 h-3.5 w-3.5" />
                Auto 1, 2, 3
              </Button>
              <Button variant="ghost" size="sm" onClick={handleClearRooms}>
                Clear
              </Button>
            </div>
          }
        />
        <CardBody className="p-0">
          {collegeRooms.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No active rooms found"
                description="Create active rooms in Room Creation first for the selected college."
              />
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-[var(--border)] text-left text-xs">
                <thead className="bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <tr>
                    <th className="w-12 px-4 py-3">Use</th>
                    <th className="w-28 px-4 py-3">Order (1,2,3)</th>
                    <th className="px-4 py-3">Room Number</th>
                    <th className="px-4 py-3">College</th>
                    <th className="px-4 py-3">Layout</th>
                    <th className="px-4 py-3">Max Capacity</th>
                    <th className="w-36 px-4 py-3">Room Strength</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] bg-white">
                  {collegeRooms.map((room) => {
                    const cfg = roomConfigs[room.id] || {
                      selected: false,
                      order: 1,
                      strength: room.totalCapacity,
                    };
                    return (
                      <tr
                        key={room.id}
                        className={cfg.selected ? 'bg-[var(--primary)]/5' : 'hover:bg-slate-50/60'}
                      >
                        <td className="px-4 py-3">
                          <input
                            type="checkbox"
                            checked={cfg.selected}
                            onChange={() => handleToggleRoom(room)}
                            className="h-4 w-4 rounded border-slate-300 text-[var(--primary)] focus:ring-[var(--ring)]"
                          />
                        </td>
                        <td className="px-4 py-3">
                          <input
                            type="number"
                            min={1}
                            disabled={!cfg.selected}
                            value={cfg.order}
                            onChange={(e) => handleRoomOrderChange(room.id, e.target.value)}
                            className="w-20 rounded-[var(--radius-sm)] border border-[var(--border)] bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 disabled:bg-slate-100 disabled:text-slate-400"
                          />
                        </td>
                        <td className="px-4 py-3 font-semibold text-slate-900">
                          {room.roomNumber}
                        </td>
                        <td className="px-4 py-3 text-slate-600">{room.collegeName}</td>
                        <td className="px-4 py-3 text-slate-600">
                          {room.rowsCount} × {room.columnsCount} ({room.seatsPerBench}/bench)
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-700">
                          {room.totalCapacity} seats
                        </td>
                        <td className="px-4 py-3">
                          <input
                            type="number"
                            min={1}
                            max={room.totalCapacity}
                            disabled={!cfg.selected}
                            value={cfg.strength}
                            onChange={(e) => handleRoomStrengthChange(room, e.target.value)}
                            className="w-24 rounded-[var(--radius-sm)] border border-[var(--border)] bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900 disabled:bg-slate-100 disabled:text-slate-400"
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {selectedOrderedRooms.length > 0 ? (
            <div className="border-t border-[var(--border)] bg-slate-50/70 px-4 py-3 text-xs text-slate-700">
              <span className="font-semibold">Filling Order: </span>
              {selectedOrderedRooms.map((item, idx) => (
                <span key={item.room.id}>
                  {idx > 0 ? ' → ' : ''}
                  <span className="font-semibold text-slate-900">
                    #{item.order} {item.room.roomNumber}
                  </span>{' '}
                  ({item.strength} seats)
                </span>
              ))}
            </div>
          ) : null}
        </CardBody>
      </Card>

      {/* Step 2: Appearing Students Excel Upload */}
      <Card>
        <CardHeader
          title="2. Upload Appearing Students List (Excel)"
          description="Put the Subject Code in the first row (first column or across columns) and student PIN numbers below each subject code."
          action={
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={handleDownloadSampleExcel}>
                <Download className="mr-1.5 h-3.5 w-3.5" />
                Sample Excel
              </Button>
              <label className="inline-flex cursor-pointer items-center rounded-[var(--radius-sm)] bg-[var(--primary)] px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition hover:opacity-95">
                <Upload className="mr-1.5 h-3.5 w-3.5" />
                Upload Excel / CSV
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleExcelUpload}
                  className="hidden"
                />
              </label>
            </div>
          }
        />
        <CardBody>
          {subjectGroups.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-[var(--radius-md)] border border-dashed border-slate-300 bg-slate-50/60 px-6 py-8 text-center">
              <FileSpreadsheet className="mb-2 h-8 w-8 text-slate-400" />
              <p className="text-sm font-semibold text-slate-800">
                No appearing students uploaded yet
              </p>
              <p className="mt-1 max-w-md text-xs text-[var(--muted)]">
                Row 1 should contain the Subject Code(s) (e.g. <code>PR241101</code>), with appearing
                student PIN numbers listed in the rows directly below each column.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-slate-700">
                  File: <span className="font-semibold text-slate-900">{uploadedFileName}</span> —{' '}
                  {totalAppearingStudents} students across {subjectGroups.length} subject(s)
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setSubjectGroups([]);
                    setUploadedFileName('');
                    setMappingResult(null);
                  }}
                >
                  <Trash2 className="mr-1 h-3.5 w-3.5" />
                  Clear Upload
                </Button>
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {subjectGroups.map((group) => (
                  <div
                    key={group.subjectCode}
                    className="rounded-[var(--radius-md)] border border-[var(--border)] bg-white p-3.5"
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className={`rounded-md border px-2 py-0.5 text-xs font-semibold ${
                          subjectColorMap.get(group.subjectCode) || 'bg-slate-100 text-slate-800'
                        }`}
                      >
                        {group.subjectCode}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-800">
                        <Users className="h-3.5 w-3.5 text-slate-500" />
                        {group.pins.length}
                      </span>
                    </div>
                    <p className="mt-2 truncate text-[11px] text-[var(--muted)]">
                      {group.pins[0]}
                      {group.pins.length > 1
                        ? ` … ${group.pins[group.pins.length - 1]}`
                        : ''}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </CardBody>
      </Card>

      {/* Step 3: Generated Seating Mapping Preview */}
      {mappingResult ? (
        <Card>
          <CardHeader
            title="3. Room-wise Seating Mapping (Column-First)"
            description={`Allocated ${mappingResult.allocatedCount} of ${mappingResult.totalStudents} students across ${mappingResult.rooms.length} room(s) column by column (R1 → R${activeRoomResult?.room.rowsCount || 'n'}).`}
            action={
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  onClick={handleSavePlanForDate}
                  disabled={savingPlan}
                >
                  <Save className="mr-1.5 h-3.5 w-3.5" />
                  {savingPlan ? 'Saving...' : `Save Plan (${examDate})`}
                </Button>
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
            {mappingResult.overflowStudents.length > 0 ? (
              <Alert tone="warning">
                {mappingResult.overflowStudents.length} student(s) could not be accommodated in the
                selected rooms. Increase room strength or select additional rooms. First unallocated:{' '}
                {mappingResult.overflowStudents
                  .slice(0, 5)
                  .map((s) => `${s.pin} (${s.subjectCode})`)
                  .join(', ')}
                {mappingResult.overflowStudents.length > 5 ? '…' : ''}
              </Alert>
            ) : null}

            {/* Room Tabs */}
            <div className="flex flex-wrap gap-2 border-b border-[var(--border)] pb-3">
              {mappingResult.rooms.map((r) => {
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

                {/* Bench Grid */}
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
                                    benchSeats.map((seat) => (
                                      <div
                                        key={seat.seat}
                                        className={`flex items-center justify-between gap-1 rounded border px-1.5 py-1 text-[11px] ${
                                          subjectColorMap.get(seat.subjectCode) ||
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
                                    ))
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

      {/* Saved Date-wise Seating Plans */}
      <Card>
        <CardHeader
          title="Saved Date-wise Seating Plans"
          description="Complete seating plan records stored by exam date and session. Click Load to view, print, export, or update."
        />
        <CardBody className="p-0">
          {savedPlans.length === 0 ? (
            <div className="p-6">
              <EmptyState
                title="No saved date-wise seating plans yet"
                description="Generate a seating mapping above and click Save Plan to store that date's complete record."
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
                  {savedPlans.map((plan) => (
                    <tr
                      key={plan.id}
                      className={
                        activePlanId === plan.id
                          ? 'bg-[var(--primary)]/5'
                          : 'hover:bg-slate-50/60'
                      }
                    >
                      <td className="px-4 py-3 font-semibold text-slate-900">
                        {plan.examDate}
                      </td>
                      <td className="px-4 py-3">
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                          {plan.session}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-slate-700">
                        {plan.collegeName || 'All Colleges'}
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        {plan.title || '—'}
                      </td>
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
                            variant="secondary"
                            size="sm"
                            onClick={() => handleLoadSavedPlan(plan)}
                            disabled={loadingPlanId === plan.id}
                          >
                            <Eye className="mr-1 h-3.5 w-3.5" />
                            {loadingPlanId === plan.id ? 'Loading...' : 'View / Load'}
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setDeletePlanTarget(plan)}
                            className="text-red-600 hover:bg-red-50 hover:text-red-700"
                            title="Delete saved plan"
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
      </Card>

      <ConfirmDialog
        open={Boolean(deletePlanTarget)}
        onClose={() => setDeletePlanTarget(null)}
        onConfirm={handleConfirmDeletePlan}
        title="Delete Saved Seating Plan"
        description={
          deletePlanTarget
            ? `Are you sure you want to delete the seating plan for ${deletePlanTarget.examDate} (${deletePlanTarget.session})?`
            : ''
        }
        confirmLabel={deletingPlan ? 'Deleting...' : 'Delete Plan'}
        tone="danger"
        loading={deletingPlan}
      />
    </div>
  );
}
