export type SeatingRoomStatus = 'active' | 'inactive';

export interface SeatingRoom {
  id: number;
  collegeId: number | null;
  collegeName: string;
  roomNumber: string;
  rowsCount: number;
  columnsCount: number;
  seatsPerBench: number;
  totalCapacity: number;
  status: SeatingRoomStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSeatingRoomInput {
  collegeId?: number | null;
  collegeName: string;
  roomNumber: string;
  rowsCount: number;
  columnsCount: number;
  seatsPerBench?: number;
  status?: SeatingRoomStatus;
}

export type UpdateSeatingRoomInput = Partial<CreateSeatingRoomInput>;

export interface SeatingPlanSelectedRoom {
  roomId: number;
  roomNumber: string;
  collegeName: string;
  order: number;
  strength: number;
  rowsCount: number;
  columnsCount: number;
  seatsPerBench: number;
  totalCapacity: number;
}

export interface SeatingPlanSubjectGroup {
  subjectCode: string;
  pins: string[];
}

export interface SeatingPlanSummary {
  id: number;
  examDate: string;
  session: string;
  collegeName: string;
  title: string | null;
  totalRooms: number;
  totalCapacity: number;
  totalStudents: number;
  allocatedCount: number;
  overflowCount: number;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SeatingPlanDetail extends SeatingPlanSummary {
  selectedRooms: SeatingPlanSelectedRoom[];
  subjects: SeatingPlanSubjectGroup[];
  allocations: {
    rooms: Array<{
      order: number;
      room: SeatingRoom;
      strength: number;
      assignments: Array<{
        seq: number;
        row: number;
        col: number;
        seat: number;
        subjectCode: string;
        pin: string;
      }>;
      subjectBreakdown: Array<{
        subjectCode: string;
        count: number;
        pins: string[];
      }>;
    }>;
    totalStudents: number;
    allocatedCount: number;
    overflowStudents: Array<{ subjectCode: string; pin: string }>;
  };
}

export interface SaveSeatingPlanInput {
  id?: number;
  examDate: string;
  session: string;
  collegeName?: string;
  title?: string | null;
  selectedRooms: SeatingPlanSelectedRoom[];
  subjects: SeatingPlanSubjectGroup[];
  allocations: SeatingPlanDetail['allocations'];
}
