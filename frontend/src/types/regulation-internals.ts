export type CalculationMethod =
  | 'WEIGHTED_TWO_MIDS'
  | 'AVERAGE_ALL_MIDS'
  | 'BEST_SINGLE_MID';

export type RoundingRule =
  | 'ROUND_2_DECIMALS'
  | 'ROUND_NEAREST_INT'
  | 'CEIL'
  | 'FLOOR';

export type PassStrategy =
  | 'EXTERNAL_AND_TOTAL' // Standard JNTU/University rule: External >= Min AND Total >= Min
  | 'ALL_THREE' // Internal >= Min AND External >= Min AND Total >= Min
  | 'TOTAL_ONLY' // Total aggregate >= Min only
  | 'EXTERNAL_ONLY'; // External >= Min only

export interface GradePointRule {
  minPercentage: number;
  maxPercentage: number;
  grade: string;
  gradeDescription: string;
  gradePoints: number;
  isPass: boolean;
}

export const DEFAULT_GRADING_SCALE: GradePointRule[] = [
  { minPercentage: 90, maxPercentage: 100, grade: 'S', gradeDescription: 'Superior', gradePoints: 10, isPass: true },
  { minPercentage: 80, maxPercentage: 89, grade: 'A', gradeDescription: 'Excellent', gradePoints: 9, isPass: true },
  { minPercentage: 70, maxPercentage: 79, grade: 'B', gradeDescription: 'Very Good', gradePoints: 8, isPass: true },
  { minPercentage: 60, maxPercentage: 69, grade: 'C', gradeDescription: 'Good', gradePoints: 7, isPass: true },
  { minPercentage: 50, maxPercentage: 59, grade: 'D', gradeDescription: 'Average', gradePoints: 6, isPass: true },
  { minPercentage: 40, maxPercentage: 49, grade: 'E', gradeDescription: 'Pass', gradePoints: 5, isPass: true },
  { minPercentage: 0, maxPercentage: 39, grade: 'F', gradeDescription: 'Fail', gradePoints: 0, isPass: false },
  { minPercentage: 0, maxPercentage: 0, grade: 'Ab', gradeDescription: 'Absent', gradePoints: 0, isPass: false },
];

export const UGC_GRADING_SCALE: GradePointRule[] = [
  { minPercentage: 90, maxPercentage: 100, grade: 'O', gradeDescription: 'Outstanding', gradePoints: 10, isPass: true },
  { minPercentage: 80, maxPercentage: 89, grade: 'A+', gradeDescription: 'Excellent', gradePoints: 9, isPass: true },
  { minPercentage: 70, maxPercentage: 79, grade: 'A', gradeDescription: 'Very Good', gradePoints: 8, isPass: true },
  { minPercentage: 60, maxPercentage: 69, grade: 'B+', gradeDescription: 'Good', gradePoints: 7, isPass: true },
  { minPercentage: 50, maxPercentage: 59, grade: 'B', gradeDescription: 'Above Average', gradePoints: 6, isPass: true },
  { minPercentage: 40, maxPercentage: 49, grade: 'C', gradeDescription: 'Pass', gradePoints: 5, isPass: true },
  { minPercentage: 0, maxPercentage: 39, grade: 'F', gradeDescription: 'Fail', gradePoints: 0, isPass: false },
  { minPercentage: 0, maxPercentage: 0, grade: 'Ab', gradeDescription: 'Absent', gradePoints: 0, isPass: false },
];

export interface RegulationYearSetting {
  yearOfStudy: number;
  isCustomized: boolean;
  inheritedFrom: string;
  setting: RegulationInternalSetting;
}

export interface AssessmentComponent {
  id: string;
  name: string;
  code: string;
  count: number;
  maxMarksPerInstance: number;
  aggregationRule: 'AVERAGE_ALL' | 'BEST_N' | 'WEIGHTED' | 'SUM_ALL';
  bestCount?: number;
  bestWeightage?: number;
  otherWeightage?: number;
  scaledMaxMarks: number;
  mandatory?: boolean;
}

export type EvaluationArchitecture =
  | 'CYCLE_BASED'
  | 'FLAT_POOL'
  | 'BUCKET_BASED'
  | 'CUSTOM_EXPRESSION';

export interface CycleAssessmentItem {
  id: string;
  name: string;
  code: string;
  maxMarks: number;
}

export interface EvaluationCycle {
  id: string;
  name: string;
  code: string;
  combinationRule: 'AVERAGE' | 'SUM' | 'WEIGHTED';
  scaledMaxMarks: number;
  /**
   * When true (default), an Internal Exam Notification is required for this cycle.
   * When false, no notification is needed and marks uploading is shown on the Academic Portal automatically.
   */
  mandatory?: boolean;
  assessments: CycleAssessmentItem[];
}

export interface CycleAggregationConfig {
  rule: 'AVERAGE' | 'BEST_1' | 'WEIGHTED_80_20' | 'SUM' | 'SCALED_SUM' | 'CUSTOM';
  bestWeight?: number;
  otherWeight?: number;
  customFormula?: string;
}

export interface FlatPoolItem {
  id: string;
  name: string;
  code: string;
  maxMarks: number;
}

export interface CustomFormulaVariable {
  id: string;
  name: string;
  code: string;
  maxMarks: number;
  description?: string;
}

export const DEFAULT_CUSTOM_VARIABLES: CustomFormulaVariable[] = [
  { id: 'v-mid1', name: 'Mid Examination 1', code: 'MID1', maxMarks: 30, description: 'First continuous mid theory exam' },
  { id: 'v-asgn1', name: 'Assignment 1', code: 'ASGN1', maxMarks: 10, description: 'First periodic home assignment' },
  { id: 'v-mid2', name: 'Mid Examination 2', code: 'MID2', maxMarks: 30, description: 'Second continuous mid theory exam' },
  { id: 'v-asgn2', name: 'Assignment 2', code: 'ASGN2', maxMarks: 10, description: 'Second periodic home assignment' },
  { id: 'v-proj', name: 'Course Project / Seminar', code: 'PROJ', maxMarks: 20, description: 'Mini project or seminar presentation' },
];

export interface EvaluationStructureConfig {
  architecture: EvaluationArchitecture;
  cycles?: EvaluationCycle[];
  cycleAggregation?: CycleAggregationConfig;
  flatItems?: FlatPoolItem[];
  flatRule?: 'AVERAGE_ALL' | 'SUM_ALL' | 'BEST_N' | 'WEIGHTED';
  flatBestCount?: number;
  components?: AssessmentComponent[];
  customExpression?: string;
  customVariables?: CustomFormulaVariable[];
}

export interface RegulationCourseSetting {
  courseId: number;
  courseName: string;
  totalYears: number;
  batches?: string[];
  isCustomized: boolean;
  courseSetting: RegulationInternalSetting;
  years: RegulationYearSetting[];
}

export interface SubjectMarkGroupItem {
  id: number;
  code: string;
  name: string;
  courseId: number | null;
  yearOfStudy: number | null;
  internalMarks: number;
  externalMarks: number;
  totalMarks: number;
}

export interface SubjectTypeMarksGroup {
  internalMarks: number;
  externalMarks: number;
  totalMarks: number;
  count: number;
  subjects: SubjectMarkGroupItem[];
}

export interface SameCourseDiffEntry {
  courseId: number | null;
  courseName: string;
  markGroups: SubjectTypeMarksGroup[];
}

export interface SubjectTypeMarksSummary {
  subjectType: string;
  subjectCount: number;
  externalOnlyCount?: number;
  isUniform: boolean;
  differsByCourse?: boolean;
  sameCourseDiffCourses?: SameCourseDiffEntry[];
  defaultInternalMarks: number;
  defaultExternalMarks: number;
  defaultTotalMarks: number;
  markGroups: SubjectTypeMarksGroup[];
}

export interface RegulationInternalSetting {
  id: number | null;
  regulationId: number | null;
  regulationCode: string;
  regulationName?: string | null;
  courseId?: number | null;
  courseName?: string | null;
  yearOfStudy?: number | null;
  yearsOfStudy?: number[] | null;
  subjectType?: string | null;
  numInternals?: number;
  minPassPercentage?: number;

  // Internal CIE Setup
  calculationMethod: CalculationMethod;
  bestMidWeightage: number;
  otherMidWeightage: number;
  maxInternalMarks: number;
  minPassMarks: number;
  minMidsRequired: number;
  roundingRule: RoundingRule;
  includeAssignments: boolean;
  assignmentMarks: number;
  evaluationComponents?: AssessmentComponent[] | EvaluationStructureConfig | any | null;
  customFormula?: string | null;

  // External SEE Setup
  maxExternalMarks: number;
  minExternalPassMarks: number;
  minExternalPassPercentage: number;
  requireExternalPass: boolean;

  // Combo / Aggregate Setup
  maxTotalMarks: number;
  minTotalPassMarks: number;
  minTotalPassPercentage: number;
  requireInternalPass: boolean;
  requireTotalPass: boolean;
  passStrategy: PassStrategy;
  gradingScale?: GradePointRule[];

  status: string;
  remarks?: string | null;
  isCustomized?: boolean;
  isInherited?: boolean;
  inheritedFrom?: 'YEAR' | 'COURSE' | 'REGULATION' | 'GLOBAL' | string;
  internalDescription?: string;
  externalDescription?: string;
  comboDescription?: string;
  formulaDescription?: string;
  updatedAt?: string | null;

  // Populated regulation-based courses
  courses?: RegulationCourseSetting[];
  subjectTypeSettings?: RegulationInternalSetting[];
  availableSubjectTypes?: string[];
  subjectTypeMarksSummary?: Record<string, SubjectTypeMarksSummary>;
  subjectTypeMarksSummaryByCourse?: Record<string, Record<string, SubjectTypeMarksSummary>>;
}

export type RegulationMarksSetting = RegulationInternalSetting;

export interface RegulationInternalSettingsOverview {
  globalDefault: RegulationInternalSetting;
  globalSubjectTypeSettings?: RegulationInternalSetting[];
  regulations: RegulationInternalSetting[];
}

export interface RegulationMarksSimulationDto {
  midEntries?: Array<number | { marks: number; maxMarks?: number; isAbsent?: boolean }>;
  componentEntries?: Record<string, Array<number | { marks: number; maxMarks?: number; isAbsent?: boolean }>>;
  evaluationComponents?: AssessmentComponent[] | EvaluationStructureConfig | any | null;
  customFormula?: string | null;
  calculationMethod?: string;
  bestMidWeightage?: number;
  otherMidWeightage?: number;
  maxInternalMarks?: number;
  minPassMarks?: number;
  roundingRule?: string;
  minMidsRequired?: number;
  externalMarks?: number | string;
  externalAbsent?: boolean;
  maxExternalMarks?: number;
  minExternalPassMarks?: number;
  minExternalPassPercentage?: number;
  maxTotalMarks?: number;
  minTotalPassMarks?: number;
  minTotalPassPercentage?: number;
  passStrategy?: string;
  requireInternalPass?: boolean;
  requireExternalPass?: boolean;
  requireTotalPass?: boolean;
  gradingScale?: GradePointRule[];
}

export interface RegulationMarksDiff {
  field: string;
  label: string;
  from: any;
  to: any;
}

export interface RegulationMarksAuditRecord {
  id: number;
  regulationId: number | null;
  regulationCode: string;
  regulationName: string | null;
  action: 'CREATED' | 'UPDATED' | 'RESET_TO_DEFAULT';
  changedByEmail: string | null;
  changedByName: string | null;
  changedByRole: string | null;
  fromState: Record<string, any> | null;
  toState: Record<string, any> | null;
  changes: RegulationMarksDiff[];
  remarks: string | null;
  createdAt: string;
  formattedDate?: string;
}

export interface CalculationSimulationResult {
  // Top-level / legacy fields
  marks: number | null;
  status: 'PASS' | 'FAIL' | 'PENDING' | 'ABSENT';
  isPass: boolean | null;
  targetMax: number;
  minPass: number;
  bestMid: number | null;
  secondMid: number | null;
  method?: string;
  formulaDescription?: string;
  formulaStep?: string;
  rawScores?: number[];
  componentBreakdown?: Array<{
    componentId: string;
    name: string;
    code: string;
    score: number;
    scaledMax: number;
    rawAverage?: number;
    rule: string;
    formulaStep: string;
  }>;

  // Detailed Structured Assessment Sections
  internal?: {
    marks: number | null;
    targetMax: number;
    minPass: number;
    minPassPercentage?: number;
    isPass: boolean | null;
    status: string;
    formulaStep?: string;
    bestMid?: number | null;
    secondMid?: number | null;
  };

  external?: {
    marks: number | null;
    targetMax: number;
    minPass: number;
    minPassPercentage: number;
    isPass: boolean | null;
    isAbsent: boolean;
    status: string;
    formulaStep?: string;
  };

  combo?: {
    totalMarks: number | null;
    targetMax: number;
    minPass: number;
    minPassPercentage: number;
    isTotalPass: boolean | null;
    overallPass: boolean | null;
    overallStatus: 'PASS' | 'FAIL' | 'ABSENT' | 'PENDING';
    passStrategy: string;
    grade?: string | null;
    gradeDescription?: string | null;
    gradePoints?: number | null;
    percentage?: number | null;
    formulaStep?: string;
  };
}
