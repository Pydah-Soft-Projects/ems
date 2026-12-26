export interface SdmsCollege {
  id: number;
  name: string;
  code: string | null;
  isActive: boolean;
}

export interface SdmsCourse {
  id: number;
  collegeId: number | null;
  name: string;
  code: string | null;
  level: string | null;
  totalYears: number;
  semestersPerYear: number;
  yearSemesterConfig?: { year: number; semesters: number }[] | null;
  isActive: boolean;
  college?: Pick<SdmsCollege, 'id' | 'name' | 'code'>;
}

export interface SdmsBranch {
  id: number;
  courseId: number;
  name: string;
  code: string | null;
  totalYears?: number | null;
  semestersPerYear?: number | null;
  yearSemesterConfig?: { year: number; semesters: number }[] | null;
  isActive: boolean;
  metadata?: Record<string, unknown> | null;
  course?: SdmsCourse;
}

export interface SdmsAcademicYear {
  id: number;
  yearLabel: string;
  startDate: string | null;
  endDate: string | null;
  isActive: boolean;
}

export interface SdmsSection {
  name: string;
  strength?: number;
  source: 'metadata' | 'assigned';
}

export interface SdmsBranchYearSemesters {
  branch: Pick<SdmsBranch, 'id' | 'name' | 'code' | 'courseId'>;
  course: Pick<SdmsCourse, 'id' | 'name' | 'code'>;
  years: {
    yearOfStudy: number;
    isAdditional: boolean;
    label: string;
    semesters: { semesterNumber: number; label: string }[];
  }[];
  additionalYear: number | null;
  hasAdditionalYear: boolean;
  sections: {
    enabled: boolean;
    items: { name: string; strength?: number }[];
  };
}

export interface SdmsSemester {
  id: number;
  collegeId: number | null;
  courseId: number;
  academicYearId: number;
  yearOfStudy: number;
  batch: string | null;
  semesterNumber: number;
  startDate: string | null;
  endDate: string | null;
}

export interface SdmsStudent {
  id: number;
  studentName: string;
  admissionNumber: string | null;
  pinNo: string | null;
  college: string | null;
  collegeId?: number | null;
  course: string | null;
  branch: string | null;
  batch: string | null;
  section: string | null;
  currentYear: number;
  currentSemester: number;
  studentStatus: string | null;
  feeStatus?: string | null;
  permitEndingDate?: string | null;
  permitRemarks?: string | null;
  studentMobile?: string | null;
  preferredMobileNumber?: string | null;
  email?: string | null;
  attendancePercentage?: number | null;
  attendancePresent?: number | null;
  attendanceTotal?: number | null;
}

export interface SdmsEvent {
  id: number;
  title: string;
  description: string | null;
  eventDate: string;
  endDate: string | null;
  startTime: string | null;
  endTime: string | null;
  eventType: string | null;
  createdBy: number | null;
  targetCollege: string | null;
  targetCourse: string | null;
  targetBranch: string | null;
  targetBatch: string | null;
  targetYear: string | null;
  targetSemester: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface SdmsStudentSection {
  id: number;
  studentId: number;
  branchId: number;
  batch: string;
  sectionName: string;
  isManual: boolean;
  student: Pick<
    SdmsStudent,
    | 'id'
    | 'studentName'
    | 'admissionNumber'
    | 'pinNo'
    | 'college'
    | 'course'
    | 'branch'
  > | null;
  branch: Pick<SdmsBranch, 'id' | 'name' | 'code'> | null;
}

export interface SdmsStudentListResponse {
  items: SdmsStudent[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  feeStatusSummary?: {
    noDue: number;
    permitted: number;
    due: number;
    pending: number;
  };
  availableFilters?: {
    colleges: string[];
    courses: string[];
    branches: string[];
    sections: string[];
  };
  attendanceWarning?: string;
}

export interface SdmsStudentFilters {
  college?: string;
  course?: string;
  branch?: string;
  batch?: string;
  academicYear?: string;
  currentYear?: number;
  currentSemester?: number;
  section?: string;
  admissionNumber?: string;
  pinNo?: string;
  feeStatus?: string;
  excludeAdmissionCancelled?: boolean;
  includeAttendance?: boolean;
  useAcademicYearBatch?: boolean;
  search?: string;
  page?: number;
  limit?: number;
}

export interface SdmsDueOverrideRecord {
  id: number;
  studentId: number | null;
  academicYearId?: number | null;
  academicYearLabel?: string | null;
  semester?: number | null;
  pinNo: string | null;
  admissionNumber: string | null;
  condonationEnabled: boolean;
  condonationAmount: number | string | null;
  condonationPaid: boolean;
  condonationPaidAmount?: number | string | null;
  condonationRemarks?: string | null;
  editedAttendancePercentage?: number | string | null;
  eligibilityStatus: 'eligible' | 'blocked' | 'detained' | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CondonationSlab {
  minPercent: number;
  maxPercent: number;
  amount: number;
}

export interface CollegeCondonationConfig {
  id: number;
  collegeId: number | null;
  collegeName: string;
  academicYearId: number | null;
  academicYearLabel: string | null;
  slabs: CondonationSlab[];
  markBelowMinAsDetained: boolean;
  detainedThreshold: number | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}
