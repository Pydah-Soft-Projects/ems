'use strict';
'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { PageHeader } from '@/components/ui/PageHeader';
import { Card, CardBody, CardHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Badge } from '@/components/ui/Badge';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/components/ui/Toast';
import { api, ApiError } from '@/lib/api';
import { getStoredUser } from '@/lib/auth';
import { can } from '@/lib/permissions';
import { AccessDenied } from '@/components/auth/AccessDenied';
import type {
  CalculationMethod,
  RoundingRule,
  PassStrategy,
  GradePointRule,
  RegulationInternalSetting,
  RegulationCourseSetting,
  RegulationInternalSettingsOverview,
  RegulationMarksAuditRecord,
  AssessmentComponent,
  EvaluationArchitecture,
  CycleAssessmentItem,
  EvaluationCycle,
  CycleAggregationConfig,
  FlatPoolItem,
  CustomFormulaVariable,
  EvaluationStructureConfig,
} from '@/types/regulation-internals';
import {
  DEFAULT_GRADING_SCALE,
  UGC_GRADING_SCALE,
  DEFAULT_CUSTOM_VARIABLES,
} from '@/types/regulation-internals';
import type { SubjectTypeOption } from '@/types/subject';

const CALCULATION_METHODS: { value: CalculationMethod; label: string; description: string }[] = [
  {
    value: 'WEIGHTED_TWO_MIDS',
    label: 'Weighted: Best Mid + Second-Best Mid',
    description: 'Calculates internal marks strictly from the best and second-best mid exams (e.g. 80% / 20%).',
  },
  {
    value: 'AVERAGE_ALL_MIDS',
    label: 'Average of All Conducted Mid Exams',
    description: 'Calculates the simple arithmetic average of all conducted mid examinations.',
  },
  {
    value: 'BEST_SINGLE_MID',
    label: 'Best Single Mid Only (100%)',
    description: 'Takes 100% of the single best score among conducted mid examinations.',
  },
];

const ROUNDING_RULES: { value: RoundingRule; label: string; example: string }[] = [
  { value: 'ROUND_2_DECIMALS', label: 'Round to 2 Decimal Places (Standard)', example: '21.65 → 21.65' },
  { value: 'ROUND_NEAREST_INT', label: 'Round to Nearest Integer', example: '21.5 → 22, 21.4 → 21' },
  { value: 'CEIL', label: 'Round Up (Ceil)', example: '21.1 → 22' },
  { value: 'FLOOR', label: 'Round Down (Floor)', example: '21.9 → 21' },
];

const PASS_STRATEGIES: { value: PassStrategy; label: string; description: string }[] = [
  {
    value: 'EXTERNAL_AND_TOTAL',
    label: 'Standard University Rule: External Pass AND Total Aggregate Pass',
    description: 'Candidate must secure minimum external marks AND minimum total marks to pass (Standard JNTU/Autonomous).',
  },
  {
    value: 'ALL_THREE',
    label: 'Strict Three-Way Pass: Internal Pass AND External Pass AND Total Pass',
    description: 'Candidate must independently clear internal cutoff, external cutoff, and total aggregate cutoff.',
  },
  {
    value: 'TOTAL_ONLY',
    label: 'Aggregate Only: Total Marks Pass',
    description: 'Candidate passes if total marks (Internal + External) reach minimum total pass cutoff.',
  },
];

export const DEFAULT_ASSESSMENT_COMPONENTS: AssessmentComponent[] = [
  {
    id: 'comp-mids',
    name: 'Mid Examinations',
    code: 'MIDS',
    count: 2,
    maxMarksPerInstance: 30,
    aggregationRule: 'AVERAGE_ALL',
    bestCount: 2,
    bestWeightage: 80,
    otherWeightage: 20,
    scaledMaxMarks: 30,
    mandatory: true,
  },
];

export const DEFAULT_EVALUATION_CYCLES: EvaluationCycle[] = [
  {
    id: 'cycle-1',
    name: 'Internal Assessment 1 (Cycle 1)',
    code: 'CYCLE1',
    combinationRule: 'AVERAGE',
    scaledMaxMarks: 40,
    mandatory: true,
    assessments: [
      { id: 'c1-mid', name: 'Mid Exam 1', code: 'MID1', maxMarks: 30 },
      { id: 'c1-asgn', name: 'Assignment 1', code: 'ASGN1', maxMarks: 10 },
    ],
  },
  {
    id: 'cycle-2',
    name: 'Internal Assessment 2 (Cycle 2)',
    code: 'CYCLE2',
    combinationRule: 'AVERAGE',
    scaledMaxMarks: 40,
    mandatory: true,
    assessments: [
      { id: 'c2-mid', name: 'Mid Exam 2', code: 'MID2', maxMarks: 30 },
      { id: 'c2-asgn', name: 'Assignment 2', code: 'ASGN2', maxMarks: 10 },
    ],
  },
];

export const DEFAULT_FLAT_POOL_ITEMS: FlatPoolItem[] = [
  { id: 'fp-m1', name: 'Mid Exam 1', code: 'MID1', maxMarks: 30 },
  { id: 'fp-m2', name: 'Mid Exam 2', code: 'MID2', maxMarks: 30 },
  { id: 'fp-a1', name: 'Assignment 1', code: 'ASGN1', maxMarks: 10 },
  { id: 'fp-a2', name: 'Assignment 2', code: 'ASGN2', maxMarks: 10 },
  { id: 'fp-prj', name: 'Course Project', code: 'PROJ', maxMarks: 20 },
];

export function generateFormulaPreview(configOrComponents: any, maxInternal: number): string {
  if (!configOrComponents) return `Standard Mid Scheme (${maxInternal} Marks)`;

  // If it's a Cycle-Based Architecture
  if (configOrComponents.architecture === 'CYCLE_BASED' && Array.isArray(configOrComponents.cycles)) {
    const cycles: EvaluationCycle[] = configOrComponents.cycles;
    const agg: CycleAggregationConfig = configOrComponents.cycleAggregation || { rule: 'AVERAGE' };
    const cycleStrings = cycles.map((c) => {
      const itemNames = (c.assessments || []).map((a: CycleAssessmentItem) => `${a.name} (${a.maxMarks}M)`).join(' + ');
      const ruleLabel = c.combinationRule === 'SUM' ? 'Sum' : c.combinationRule === 'WEIGHTED' ? 'Weighted' : 'Avg';
      return `${c.name}: [${ruleLabel}: ${itemNames}]`;
    });

    let aggLabel = 'Average of Cycles';
    if (agg.rule === 'BEST_1') aggLabel = 'Best of Conducted Cycles';
    if (agg.rule === 'WEIGHTED_80_20') aggLabel = `Weighted (${agg.bestWeight ?? 80}:${agg.otherWeight ?? 20}) of Cycles`;
    if (agg.rule === 'SUM') aggLabel = 'Sum of Cycles';
    if (agg.rule === 'SCALED_SUM') {
      const totalRawMax = cycles.reduce(
        (sum, c) => sum + (c.assessments || []).reduce((s, a) => s + (Number(a.maxMarks) || 0), 0),
        0
      );
      aggLabel = `Scaled Sum (${totalRawMax}M ➔ ${maxInternal}M)`;
    }

    return `Total Internal (${maxInternal}M) = ${aggLabel} across [ ${cycleStrings.join(' | ')} ]`;
  }

  // If it's a Flat Pool Architecture
  if (configOrComponents.architecture === 'FLAT_POOL' && Array.isArray(configOrComponents.flatItems)) {
    const items: FlatPoolItem[] = configOrComponents.flatItems;
    const itemNames = items.map((i: FlatPoolItem) => `${i.name} (${i.maxMarks}M)`).join(' + ');
    const rule = configOrComponents.flatRule || 'AVERAGE_ALL';
    if (rule === 'SCALED_SUM') {
      const totalRawMax = items.reduce((s, i) => s + (Number(i.maxMarks) || 0), 0);
      return `Total Internal (${maxInternal}M) = Scaled Sum (${totalRawMax}M ➔ ${maxInternal}M) of ${items.length} Assessments: ${itemNames}`;
    }
    if (rule === 'SUM_ALL') {
      return `Total Internal (${maxInternal}M) = Sum of ${items.length} Assessments: ${itemNames}`;
    }
    if (rule === 'BEST_N') {
      return `Total Internal (${maxInternal}M) = Best ${configOrComponents.flatBestCount ?? 3} of ${items.length} Assessments: [ ${itemNames} ]`;
    }
    return `Total Internal (${maxInternal}M) = Average of ${items.length} Assessments: (${itemNames}) / ${items.length}`;
  }

  // If it's a Custom Expression
  if (configOrComponents.architecture === 'CUSTOM_EXPRESSION' && configOrComponents.customExpression) {
    return `Total Internal (${maxInternal}M) = Math Expression: ${configOrComponents.customExpression}`;
  }

  // Standard Component Array (BUCKET_BASED)
  const components: AssessmentComponent[] = Array.isArray(configOrComponents)
    ? configOrComponents
    : (Array.isArray(configOrComponents.components) ? configOrComponents.components : []);

  if (components.length === 0) return `Standard Mid Scheme (${maxInternal} Marks)`;

  const parts = components.map((c) => {
    let ruleText = 'Avg';
    if (c.aggregationRule === 'BEST_N') ruleText = `Best ${c.bestCount ?? 2}`;
    if (c.aggregationRule === 'WEIGHTED') ruleText = `${c.bestWeightage ?? 80}:${c.otherWeightage ?? 20}`;
    if (c.aggregationRule === 'SUM_ALL') ruleText = 'Sum';
    return `${c.name} [${ruleText} of ${c.count}] (${c.scaledMaxMarks}M)`;
  });
  return `Total Internal (${maxInternal}M) = ${parts.join(' + ')}`;
}

export interface FormulaValidationResult {
  valid: boolean;
  error?: string;
  sampleResult?: number;
  detectedVariables: string[];
  unusedVariables: string[];
  unknownTokens: string[];
}

export function validateFormulaExpression(
  expr: string,
  variables: CustomFormulaVariable[] = [],
  inputs?: Record<string, number>
): FormulaValidationResult {
  const allCodes = variables.map((v) => v.code.toUpperCase());
  if (!expr || !expr.trim()) {
    return { valid: false, error: 'Formula expression cannot be empty', detectedVariables: [], unusedVariables: allCodes, unknownTokens: [] };
  }

  const trimmed = expr.trim();

  // 1. Parentheses Balance Check
  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed[i] === '(') depth++;
    else if (trimmed[i] === ')') {
      depth--;
      if (depth < 0) {
        return { valid: false, error: "Unexpected closing parenthesis ')' without matching '('", detectedVariables: [], unusedVariables: allCodes, unknownTokens: [] };
      }
    }
  }
  if (depth > 0) {
    return { valid: false, error: `Missing ${depth} closing parenthesis ')'`, detectedVariables: [], unusedVariables: allCodes, unknownTokens: [] };
  }

  // 2. Character Whitelist Check
  if (/[^a-zA-Z0-9_+\-*\/%(),.\s]/.test(trimmed)) {
    return { valid: false, error: 'Expression contains disallowed characters or symbols', detectedVariables: [], unusedVariables: allCodes, unknownTokens: [] };
  }

  // 3. Extract Identifiers and Check Against Allowed Functions & Variables
  const builtins = [
    'MAX', 'MIN', 'AVG', 'AVERAGE', 'SUM', 'ROUND', 'CEIL', 'FLOOR', 'ABS', 'SQRT',
    'max', 'min', 'avg', 'average', 'sum', 'round', 'ceil', 'floor', 'abs', 'sqrt',
  ];
  const allowed = new Set([
    ...builtins,
    ...allCodes,
    ...allCodes.map((k) => k.toLowerCase()),
  ]);

  const tokens = trimmed.match(/[a-zA-Z_][a-zA-Z0-9_]*/g) || [];
  const unknownTokens: string[] = [];
  const detectedVariablesSet = new Set<string>();

  for (const t of tokens) {
    const upper = t.toUpperCase();
    if (allCodes.includes(upper)) {
      detectedVariablesSet.add(upper);
    } else if (!allowed.has(t)) {
      if (!unknownTokens.includes(t)) unknownTokens.push(t);
    }
  }
  const detectedVariables = Array.from(detectedVariablesSet);
  const unusedVariables = allCodes.filter((c) => !detectedVariablesSet.has(c));

  if (unknownTokens.length > 0) {
    return {
      valid: false,
      error: `Unknown variable(s): '${unknownTokens.join("', '")}'. Please define in the variables list or check spelling.`,
      detectedVariables,
      unusedVariables,
      unknownTokens,
    };
  }

  // 4. Safe Dry-Run Evaluation Test
  try {
    const varArgNames: string[] = [];
    const varArgVals: number[] = [];
    const seenArg = new Set<string>();
    for (const v of variables) {
      const val =
        inputs && inputs[v.code] !== undefined
          ? Number(inputs[v.code])
          : Number(v.maxMarks ?? 10) * 0.8;
      for (const variant of [v.code, v.code.toUpperCase(), v.code.toLowerCase()]) {
        if (!seenArg.has(variant)) {
          seenArg.add(variant);
          varArgNames.push(variant);
          varArgVals.push(val);
        }
      }
    }
    const fnArgs = [
      'MAX', 'MIN', 'AVG', 'AVERAGE', 'SUM', 'ROUND', 'CEIL', 'FLOOR', 'ABS', 'SQRT',
      'max', 'min', 'avg', 'average', 'sum', 'round', 'ceil', 'floor', 'abs', 'sqrt',
      ...varArgNames,
    ];
    const fnVals = [
      Math.max, Math.min,
      (...n: number[]) => (n.length ? n.reduce((a, b) => a + b, 0) / n.length : 0),
      (...n: number[]) => (n.length ? n.reduce((a, b) => a + b, 0) / n.length : 0),
      (...n: number[]) => n.reduce((a, b) => a + b, 0),
      Math.round, Math.ceil, Math.floor, Math.abs, Math.sqrt,
      Math.max, Math.min,
      (...n: number[]) => (n.length ? n.reduce((a, b) => a + b, 0) / n.length : 0),
      (...n: number[]) => (n.length ? n.reduce((a, b) => a + b, 0) / n.length : 0),
      (...n: number[]) => n.reduce((a, b) => a + b, 0),
      Math.round, Math.ceil, Math.floor, Math.abs, Math.sqrt,
      ...varArgVals,
    ];

    const fn = new Function(...fnArgs, 'return (' + trimmed + ');');
    const res = fn(...fnVals);
    if (typeof res !== 'number' || isNaN(res) || !isFinite(res)) {
      return { valid: false, error: 'Formula did not evaluate to a finite number', detectedVariables, unusedVariables, unknownTokens: [] };
    }
    return { valid: true, sampleResult: Number(res.toFixed(2)), detectedVariables, unusedVariables, unknownTokens: [] };
  } catch (err: any) {
    return { valid: false, error: `Syntax Error: ${err.message}`, detectedVariables, unusedVariables, unknownTokens: [] };
  }
}

export default function RegulationMarksPage() {
  const toast = useToast();
  const user = getStoredUser();
  const canRead = can(user, [
    'regulations:internals:read',
    'regulations:internals:write',
  ]);
  const canWrite = can(user, 'regulations:internals:write');
  const [activeMainTab, setActiveMainTab] = useState<'schemes' | 'formula-builder' | 'history'>('schemes');
  const [schemeViewFilter, setSchemeViewFilter] = useState<'ALL' | 'INTERNAL' | 'EXTERNAL' | 'COMBO'>('ALL');

  const [data, setData] = useState<RegulationInternalSettingsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  // Course and Year-Wise Accordion Expand State
  const [expandedRegCodes, setExpandedRegCodes] = useState<Record<string, boolean>>({});
  const [selectedCourseTabByReg, setSelectedCourseTabByReg] = useState<Record<string, number>>({});

  // History State
  const [allHistoryLogs, setAllHistoryLogs] = useState<RegulationMarksAuditRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyRegulationFilter, setHistoryRegulationFilter] = useState('ALL');
  const [historyActionFilter, setHistoryActionFilter] = useState<'ALL' | 'CREATED' | 'UPDATED' | 'RESET_TO_DEFAULT'>('ALL');
  const [historySearchQuery, setHistorySearchQuery] = useState('');

  // Individual Regulation History Modal State
  const [selectedHistoryRegulation, setSelectedHistoryRegulation] = useState<{
    code: string;
    name?: string | null;
  } | null>(null);
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [individualHistoryLogs, setIndividualHistoryLogs] = useState<RegulationMarksAuditRecord[]>([]);
  const [loadingIndividualHistory, setLoadingIndividualHistory] = useState(false);

  // Formula Editor Modal State
  const [editingItem, setEditingItem] = useState<RegulationInternalSetting | null>(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  // Scope Level for Configuration (Regulation Default vs Specific Course vs Specific Year)
  const [formCourseId, setFormCourseId] = useState<number | null>(null);
  const [formCourseName, setFormCourseName] = useState<string>('');
  const [formYearOfStudy, setFormYearOfStudy] = useState<number | null>(null);

  // Form Fields - Auto Balance Mode
  const [autoBalance100, setAutoBalance100] = useState(true);

  // Form Fields - Internal (CIE) - "How Many Internals" & Dynamic Targeting
  const [formNumInternals, setFormNumInternals] = useState<string>('2');
  const [formMethod, setFormMethod] = useState<CalculationMethod>('WEIGHTED_TWO_MIDS');
  const [formBestWeight, setFormBestWeight] = useState('80');
  const [formOtherWeight, setFormOtherWeight] = useState('20');
  const [formMaxInternal, setFormMaxInternal] = useState('30');
  const [formMinPassInternal, setFormMinPassInternal] = useState('16');
  const [formMinPassInternalPct, setFormMinPassInternalPct] = useState('40');
  const [formRounding, setFormRounding] = useState<RoundingRule>('ROUND_2_DECIMALS');

  // Dynamic Assessment Components & Custom Formula State (Sole CIE Setup)
  const [formComponents, setFormComponents] = useState<AssessmentComponent[]>(DEFAULT_ASSESSMENT_COMPONENTS);
  const [formSelectedYears, setFormSelectedYears] = useState<number[]>([]);

  // Dedicated Standalone Custom Formula Builder & Interactive Playground State
  const [isFormulaModalOpen, setIsFormulaModalOpen] = useState(false);
  const [formulaTargetRegCode, setFormulaTargetRegCode] = useState<string>('GLOBAL_DEFAULT');
  const [formulaTargetCourseId, setFormulaTargetCourseId] = useState<string>('');
  const [formulaTargetYear, setFormulaTargetYear] = useState<string>('');
  const [formulaTargetSubjectType, setFormulaTargetSubjectType] = useState<string>('');
  const [subjectTypes, setSubjectTypes] = useState<SubjectTypeOption[]>([]);
  const [courseWiseModalInfo, setCourseWiseModalInfo] = useState<{
    regCode: string;
    subjectTypeCode: string;
    subjectTypeName: string;
  } | null>(null);

  const availableFormulaSubjectTypes = useMemo(() => {
    const activeTypes = subjectTypes.filter((t) => t.status === 'active');
    if (formulaTargetRegCode === 'GLOBAL_DEFAULT') return activeTypes;
    const reg = data?.regulations.find((r) => r.regulationCode === formulaTargetRegCode);
    const regTypes = reg?.availableSubjectTypes;
    if (Array.isArray(regTypes) && regTypes.length > 0) {
      const allowed = new Set(regTypes.map((st) => st.toLowerCase()));
      const filtered = activeTypes.filter((t) => allowed.has(t.code.toLowerCase()));
      if (filtered.length > 0) return filtered;
    }
    return activeTypes;
  }, [subjectTypes, formulaTargetRegCode, data?.regulations]);
  const [formulaSelectedYears, setFormulaSelectedYears] = useState<number[]>([]);
  const [formulaComponents, setFormulaComponents] = useState<AssessmentComponent[]>(DEFAULT_ASSESSMENT_COMPONENTS);

  // Formula Architecture & Multi-Flow State
  const [formulaArchitecture, setFormulaArchitecture] = useState<EvaluationArchitecture>('CYCLE_BASED');
  const [formulaCycles, setFormulaCycles] = useState<EvaluationCycle[]>(DEFAULT_EVALUATION_CYCLES);
  const [formulaCycleAggregation, setFormulaCycleAggregation] = useState<CycleAggregationConfig>({
    rule: 'BEST_1',
    bestWeight: 80,
    otherWeight: 20,
  });
  const [formulaFlatItems, setFormulaFlatItems] = useState<FlatPoolItem[]>(DEFAULT_FLAT_POOL_ITEMS);
  const [formulaFlatRule, setFormulaFlatRule] = useState<'AVERAGE_ALL' | 'SUM_ALL' | 'BEST_N' | 'SCALED_SUM'>('AVERAGE_ALL');
  const [formulaFlatBestCount, setFormulaFlatBestCount] = useState<number>(3);
  const [formulaCustomExpression, setFormulaCustomExpression] = useState<string>(
    '0.8 * MAX((MID1 + ASGN1)/2, (MID2 + ASGN2)/2) + 0.2 * MIN((MID1 + ASGN1)/2, (MID2 + ASGN2)/2)'
  );
  // Custom Variables for Custom Math Formula (Dynamic user-created tokens)
  const [formulaCustomVariables, setFormulaCustomVariables] = useState<CustomFormulaVariable[]>(DEFAULT_CUSTOM_VARIABLES);
  const [formulaCustomInputs, setFormulaCustomInputs] = useState<Record<string, string>>({
    MID1: '25',
    ASGN1: '8',
    MID2: '20',
    ASGN2: '7',
    PROJ: '18',
  });
  const [isAddingCustomVar, setIsAddingCustomVar] = useState(false);
  const [newVarCode, setNewVarCode] = useState('');
  const [newVarName, setNewVarName] = useState('');
  const [newVarMaxMarks, setNewVarMaxMarks] = useState('20');
  const [newVarDesc, setNewVarDesc] = useState('');

  // Real-time formula syntax & token validation
  const formulaValidation = useMemo(
    () => validateFormulaExpression(formulaCustomExpression, formulaCustomVariables),
    [formulaCustomExpression, formulaCustomVariables]
  );

  // Playground live candidate test inputs for Cycles & Flat Pool
  const [formulaCycleInputs, setFormulaCycleInputs] = useState<Record<string, Record<string, string>>>({
    'cycle-1': { 'c1-mid': '26', 'c1-asgn': '8' },
    'cycle-2': { 'c2-mid': '28', 'c2-asgn': '10' },
  });
  const [formulaFlatInputs, setFormulaFlatInputs] = useState<Record<string, string>>({
    'fp-m1': '24',
    'fp-m2': '26',
    'fp-a1': '8',
    'fp-a2': '9',
    'fp-prj': '18',
  });
  const [formulaMaxInternal, setFormulaMaxInternal] = useState<string>('40');
  const [formulaMinPassPct, setFormulaMinPassPct] = useState<string>('40');
  // External SEE & Aggregate Total Setup in Formula Builder
  const [formulaMaxExternal, setFormulaMaxExternal] = useState<string>('60');
  const [formulaMinPassExternalPct, setFormulaMinPassExternalPct] = useState<string>('35');
  const [formulaMinPassExternal, setFormulaMinPassExternal] = useState<string>('21');
  const [formulaRequireExternalPass, setFormulaRequireExternalPass] = useState(true);
  const [formulaMaxTotal, setFormulaMaxTotal] = useState<string>('100');
  const [formulaMinPassTotalPct, setFormulaMinPassTotalPct] = useState<string>('40');
  const [formulaMinPassTotal, setFormulaMinPassTotal] = useState<string>('40');
  const [formulaPassStrategy, setFormulaPassStrategy] = useState<PassStrategy>('EXTERNAL_AND_TOTAL');
  const [formulaTestExternal, setFormulaTestExternal] = useState<string>('42');
  const [formulaTestInputs, setFormulaTestInputs] = useState<Record<string, string[]>>({});
  const [savingFormula, setSavingFormula] = useState(false);

  // Form Fields - External (SEE) & Dynamic Targeting
  const [formMaxExternal, setFormMaxExternal] = useState('70');
  const [formMinPassExternal, setFormMinPassExternal] = useState('25');
  const [formMinPassExternalPct, setFormMinPassExternalPct] = useState('35');
  const [formRequireExternalPass, setFormRequireExternalPass] = useState(true);

  // Form Fields - Combo & Aggregate Total & Dynamic Targeting
  const [formMaxTotal, setFormMaxTotal] = useState('100');
  const [formMinPassTotal, setFormMinPassTotal] = useState('40');
  const [formMinPassTotalPct, setFormMinPassTotalPct] = useState('40');
  const [formRequireInternalPass, setFormRequireInternalPass] = useState(false);
  const [formPassStrategy, setFormPassStrategy] = useState<PassStrategy>('EXTERNAL_AND_TOTAL');
  const [formRemarks, setFormRemarks] = useState('');

  // Form Fields - Grading Structure & Points Evaluation
  const [formGradingScale, setFormGradingScale] = useState<GradePointRule[]>(DEFAULT_GRADING_SCALE);

  // Load Settings & Subject Types
  const loadSettings = useCallback(async () => {
    if (!canRead) return;
    try {
      setLoading(true);
      setError(null);
      const [res, types] = await Promise.all([
        api.getRegulationMarksSettings(),
        api.getSubjectTypes().catch(() => [] as SubjectTypeOption[]),
      ]);
      setData(res);
      setSubjectTypes(Array.isArray(types) ? types : []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load regulation marks settings');
    } finally {
      setLoading(false);
    }
  }, []);

  // Load Audit History Logs
  const loadHistory = useCallback(async () => {
    try {
      setLoadingHistory(true);
      const logs = await api.getRegulationMarksHistory();
      setAllHistoryLogs(logs);
    } catch (err) {
      console.error('Failed to load regulation marks history:', err);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  // Open Individual Regulation History Modal
  const handleOpenIndividualHistory = async (regCode: string, regName?: string | null) => {
    setSelectedHistoryRegulation({ code: regCode, name: regName });
    setIsHistoryModalOpen(true);
    try {
      setLoadingIndividualHistory(true);
      const logs = await api.getRegulationMarksHistoryForRegulation(regCode);
      setIndividualHistoryLogs(logs);
    } catch (err) {
      toast.push(err instanceof ApiError ? err.message : 'Failed to load history for this regulation', 'danger');
    } finally {
      setLoadingIndividualHistory(false);
    }
  };

  useEffect(() => {
    void loadSettings();
    void loadHistory();
  }, [loadSettings, loadHistory]);

  // Derived current mathematical sum
  const currentInternalNum = parseFloat(formMaxInternal) || 0;
  const currentExternalNum = parseFloat(formMaxExternal) || 0;
  const currentCalculatedSum = currentInternalNum + currentExternalNum;
  const currentTotalNum = parseFloat(formMaxTotal) || currentCalculatedSum;
  const isSumMismatch = Math.abs(currentCalculatedSum - currentTotalNum) > 0.01;

  // Toggle Accordion
  const toggleRegAccordion = (regCode: string) => {
    setExpandedRegCodes((prev) => ({
      ...prev,
      [regCode]: !prev[regCode],
    }));
  };

  // Dynamic Real-Time Data Flow Preview inside Modal
  const previewDataFlow = useMemo(() => {
    const intMax = parseFloat(formMaxInternal) || 40;
    const extMax = parseFloat(formMaxExternal) || 60;
    const totMax = intMax + extMax;
    const intMinPass = parseFloat(formMinPassInternal) || 16;
    const extMinPass = parseFloat(formMinPassExternal) || 21;
    const totMinPass = parseFloat(formMinPassTotal) || 40;
    const bestWeight = (parseFloat(formBestWeight) || 75) / 100;
    const otherWeight = (parseFloat(formOtherWeight) || 25) / 100;

    const sampleMid1 = Math.round(intMax * 0.85 * 10) / 10;
    const sampleMid2 = Math.round(intMax * 0.65 * 10) / 10;
    const sampleExt = Math.round(extMax * 0.65 * 10) / 10;

    let sampleIntScore = 0;
    if (formMethod === 'WEIGHTED_TWO_MIDS') {
      const best = Math.max(sampleMid1, sampleMid2);
      const other = Math.min(sampleMid1, sampleMid2);
      sampleIntScore = Math.round((best * bestWeight + other * otherWeight) * 100) / 100;
    } else if (formMethod === 'AVERAGE_ALL_MIDS') {
      sampleIntScore = Math.round(((sampleMid1 + sampleMid2) / 2) * 100) / 100;
    } else {
      sampleIntScore = Math.max(sampleMid1, sampleMid2);
    }

    const sampleTotal = Math.round((sampleIntScore + sampleExt) * 100) / 100;
    const intPassed = sampleIntScore >= intMinPass;
    const extPassed = sampleExt >= extMinPass;
    const totPassed = sampleTotal >= totMinPass;

    let overallPass = false;
    let reason = '';
    if (formPassStrategy === 'EXTERNAL_AND_TOTAL') {
      overallPass = (!formRequireExternalPass || extPassed) && totPassed;
      if (!overallPass) {
        reason = !extPassed ? `Failed External Cutoff (< ${extMinPass})` : `Failed Aggregate Minimum (< ${totMinPass})`;
      }
    } else if (formPassStrategy === 'ALL_THREE') {
      overallPass = intPassed && (!formRequireExternalPass || extPassed) && totPassed;
      if (!overallPass) {
        reason = !intPassed
          ? `Failed Internal Cutoff (< ${intMinPass})`
          : !extPassed
          ? `Failed External Cutoff (< ${extMinPass})`
          : `Failed Aggregate Minimum (< ${totMinPass})`;
      }
    } else {
      overallPass = totPassed;
      if (!overallPass) reason = `Failed Aggregate Minimum (< ${totMinPass})`;
    }

    if (formRequireInternalPass && !intPassed) {
      overallPass = false;
      reason = `Failed Mandatory Internal Cutoff (< ${intMinPass})`;
    }

    const pct = totMax > 0 ? (sampleTotal / totMax) * 100 : 0;
    let grade = 'F';
    let gradeDescription = 'Fail';
    let gradePoints = 0;

    if (!overallPass) {
      const failRule = (formGradingScale || DEFAULT_GRADING_SCALE).find((r) => !r.isPass && r.grade.toUpperCase() !== 'AB');
      grade = failRule?.grade || 'F';
      gradeDescription = failRule?.gradeDescription || 'Fail';
      gradePoints = failRule?.gradePoints ?? 0;
    } else {
      const passRules = [...(formGradingScale || DEFAULT_GRADING_SCALE)]
        .filter((r) => r.isPass && r.grade.toUpperCase() !== 'AB')
        .sort((a, b) => Number(b.minPercentage) - Number(a.minPercentage));
      const matched = passRules.find((r) => pct >= Number(r.minPercentage));
      if (matched) {
        grade = matched.grade;
        gradeDescription = matched.gradeDescription;
        gradePoints = matched.gradePoints;
      } else {
        const lowestPass = passRules[passRules.length - 1];
        grade = lowestPass?.grade || 'E';
        gradeDescription = lowestPass?.gradeDescription || 'Pass';
        gradePoints = lowestPass?.gradePoints ?? 5;
      }
    }

    return {
      sampleMid1,
      sampleMid2,
      sampleIntScore,
      sampleExt,
      sampleTotal,
      intPassed,
      extPassed,
      totPassed,
      overallPass,
      reason,
      pct: pct.toFixed(1),
      grade,
      gradeDescription,
      gradePoints,
    };
  }, [
    formMaxInternal,
    formMaxExternal,
    formMinPassInternal,
    formMinPassExternal,
    formMinPassTotal,
    formBestWeight,
    formOtherWeight,
    formMethod,
    formPassStrategy,
    formRequireExternalPass,
    formRequireInternalPass,
    formGradingScale,
  ]);

  // Filtered History for Tab 3
  const filteredHistoryLogs = useMemo(() => {
    return allHistoryLogs.filter((log) => {
      if (historyRegulationFilter !== 'ALL' && log.regulationCode !== historyRegulationFilter) {
        return false;
      }
      if (historyActionFilter !== 'ALL' && log.action !== historyActionFilter) {
        return false;
      }
      if (historySearchQuery.trim()) {
        const q = historySearchQuery.toLowerCase();
        const matchesCode = (log.regulationCode || '').toLowerCase().includes(q);
        const matchesName = (log.regulationName || '').toLowerCase().includes(q);
        const matchesUser = (log.changedByName || '').toLowerCase().includes(q);
        const matchesEmail = (log.changedByEmail || '').toLowerCase().includes(q);
        const matchesRemarks = (log.remarks || '').toLowerCase().includes(q);
        return matchesCode || matchesName || matchesUser || matchesEmail || matchesRemarks;
      }
      return true;
    });
  }, [allHistoryLogs, historyRegulationFilter, historyActionFilter, historySearchQuery]);

  // Open modal to configure marks rules (supports Regulation level, Course level, or Year level)
  const handleOpenEdit = (
    item: RegulationInternalSetting,
    courseId: number | null = null,
    courseName: string = '',
    yearOfStudy: number | null = null,
    yearsOfStudy: number[] = [],
  ) => {
    setEditingItem(item);
    setFormCourseId(courseId ?? item.courseId ?? null);
    setFormCourseName(courseName || item.courseName || '');
    setFormYearOfStudy(yearOfStudy ?? item.yearOfStudy ?? null);
    setFormSelectedYears(
      yearsOfStudy.length > 0
        ? yearsOfStudy
        : (yearOfStudy ? [yearOfStudy] : (item.yearOfStudy ? [item.yearOfStudy] : []))
    );
    setFormNumInternals(String(item.numInternals ?? 2));

    const itemInt = Number(item.maxInternalMarks ?? 30);
    const itemExt = Number(item.maxExternalMarks ?? 70);
    const itemTot = item.maxTotalMarks ? Number(item.maxTotalMarks) : itemInt + itemExt;

    setAutoBalance100(itemTot === 100);

    // Internal CIE
    setFormMethod(item.calculationMethod || 'WEIGHTED_TWO_MIDS');
    setFormBestWeight(String(item.bestMidWeightage ?? 80));
    setFormOtherWeight(String(item.otherMidWeightage ?? 20));
    setFormMaxInternal(String(itemInt));
    setFormMinPassInternal(String(item.minPassMarks ?? 16));
    const intPct = item.minPassPercentage != null
      ? item.minPassPercentage
      : itemInt > 0
      ? Math.round((Number(item.minPassMarks ?? 16) / itemInt) * 100)
      : 40;
    setFormMinPassInternalPct(String(intPct));
    setFormRounding(item.roundingRule || 'ROUND_2_DECIMALS');

    // External SEE
    setFormMaxExternal(String(itemExt));
    setFormMinPassExternal(String(item.minExternalPassMarks ?? 25));
    setFormMinPassExternalPct(String(item.minExternalPassPercentage ?? 35));
    setFormRequireExternalPass(item.requireExternalPass !== false);

    // Combo
    setFormMaxTotal(String(itemTot));
    setFormMinPassTotal(String(item.minTotalPassMarks ?? 40));
    setFormMinPassTotalPct(String(item.minTotalPassPercentage ?? 40));
    setFormRequireInternalPass(Boolean(item.requireInternalPass));
    setFormPassStrategy(item.passStrategy || 'EXTERNAL_AND_TOTAL');
    setFormRemarks(item.remarks || '');

    // Grading Scale
    const rawScale = Array.isArray(item.gradingScale) && item.gradingScale.length > 0
      ? item.gradingScale
      : DEFAULT_GRADING_SCALE;

    const cleanScale = rawScale.map((rule) => {
      const rawMin = Number(rule.minPercentage ?? 0);
      const rawMax = Number(rule.maxPercentage ?? 100);
      return {
        ...rule,
        minPercentage: Math.round(rawMin),
        maxPercentage: rawMax >= 100 ? 100 : Math.floor(rawMax),
        gradePoints: Math.round(Number(rule.gradePoints ?? 0)),
      };
    });

    setFormGradingScale(cleanScale);

    // Dynamic Components & Custom Formula (Sole CIE Interface)
    if (Array.isArray(item.evaluationComponents) && item.evaluationComponents.length > 0) {
      setFormComponents(item.evaluationComponents);
    } else {
      const defCount = item.numInternals ?? 2;
      const defMax = itemInt || 30;
      setFormComponents([
        {
          id: 'comp-mids',
          name: 'Mid Examinations',
          code: 'MIDS',
          count: defCount,
          maxMarksPerInstance: defMax,
          aggregationRule: item.calculationMethod === 'AVERAGE_ALL_MIDS' ? 'AVERAGE_ALL' : item.calculationMethod === 'BEST_SINGLE_MID' ? 'BEST_N' : 'WEIGHTED',
          bestCount: item.calculationMethod === 'BEST_SINGLE_MID' ? 1 : 2,
          bestWeightage: item.bestMidWeightage ?? 80,
          otherWeightage: item.otherMidWeightage ?? 20,
          scaledMaxMarks: defMax,
          mandatory: true,
        },
      ]);
    }

    setIsModalOpen(true);
  };

  // Smart Rebalance & Dynamic Targeting: Internal Change
  const handleMaxInternalChange = (val: string) => {
    setFormMaxInternal(val);
    const numInt = parseFloat(val);
    if (!isNaN(numInt)) {
      const targetPct = parseFloat(formMinPassInternalPct) || 40;
      setFormMinPassInternal(String(Math.round((numInt * targetPct) / 100)));

      if (autoBalance100 && numInt <= 100) {
        const balancedExt = Math.max(0, 100 - numInt);
        setFormMaxExternal(String(balancedExt));
        setFormMaxTotal('100');
        const extTargetPct = parseFloat(formMinPassExternalPct) || 35;
        setFormMinPassExternal(String(Math.round((balancedExt * extTargetPct) / 100)));
      } else {
        setFormMaxTotal(String(numInt + (parseFloat(formMaxExternal) || 0)));
      }
    }
  };

  // Dynamic Linking: Internal Target % changed -> auto-updates Marks
  const handleInternalPassPctChange = (pctStr: string) => {
    setFormMinPassInternalPct(pctStr);
    const pct = parseFloat(pctStr);
    const maxInt = parseFloat(formMaxInternal) || 0;
    if (!isNaN(pct) && maxInt > 0) {
      setFormMinPassInternal(String(Math.round((maxInt * pct) / 100)));
    }
  };

  // Dynamic Linking: Internal Marks changed -> auto-updates Target %
  const handleInternalMarksChange = (marksStr: string) => {
    setFormMinPassInternal(marksStr);
    const marks = parseFloat(marksStr);
    const maxInt = parseFloat(formMaxInternal) || 0;
    if (!isNaN(marks) && maxInt > 0) {
      setFormMinPassInternalPct(String(Math.round((marks / maxInt) * 100)));
    }
  };

  // Smart Rebalance & Dynamic Targeting: External Change
  const handleMaxExternalChange = (val: string) => {
    setFormMaxExternal(val);
    const numExt = parseFloat(val);
    if (!isNaN(numExt)) {
      const targetPct = parseFloat(formMinPassExternalPct) || 35;
      setFormMinPassExternal(String(Math.round((numExt * targetPct) / 100)));

      if (autoBalance100 && numExt <= 100) {
        const balancedInt = Math.max(0, 100 - numExt);
        setFormMaxInternal(String(balancedInt));
        setFormMaxTotal('100');
        const intTargetPct = parseFloat(formMinPassInternalPct) || 40;
        setFormMinPassInternal(String(Math.round((balancedInt * intTargetPct) / 100)));
      } else {
        setFormMaxTotal(String((parseFloat(formMaxInternal) || 0) + numExt));
      }
    }
  };

  // Dynamic Linking: External Target % changed -> auto-updates Marks
  const handleExternalPassPctChange = (pctStr: string) => {
    setFormMinPassExternalPct(pctStr);
    const pct = parseFloat(pctStr);
    const maxExt = parseFloat(formMaxExternal) || 0;
    if (!isNaN(pct) && maxExt > 0) {
      setFormMinPassExternal(String(Math.round((maxExt * pct) / 100)));
    }
  };

  // Dynamic Linking: External Marks changed -> auto-updates Target %
  const handleExternalMarksChange = (marksStr: string) => {
    setFormMinPassExternal(marksStr);
    const marks = parseFloat(marksStr);
    const maxExt = parseFloat(formMaxExternal) || 0;
    if (!isNaN(marks) && maxExt > 0) {
      setFormMinPassExternalPct(String(Math.round((marks / maxExt) * 100)));
    }
  };

  // Dynamic Linking: Total Target % changed -> auto-updates Marks
  const handleTotalPassPctChange = (pctStr: string) => {
    setFormMinPassTotalPct(pctStr);
    const pct = parseFloat(pctStr);
    const maxTot = parseFloat(formMaxTotal) || currentCalculatedSum;
    if (!isNaN(pct) && maxTot > 0) {
      setFormMinPassTotal(String(Math.round((maxTot * pct) / 100)));
    }
  };

  // Dynamic Linking: Total Marks changed -> auto-updates Target %
  const handleTotalMarksChange = (marksStr: string) => {
    setFormMinPassTotal(marksStr);
    const marks = parseFloat(marksStr);
    const maxTot = parseFloat(formMaxTotal) || currentCalculatedSum;
    if (!isNaN(marks) && maxTot > 0) {
      setFormMinPassTotalPct(String(Math.round((marks / maxTot) * 100)));
    }
  };

  const handleBestWeightChange = (val: string) => {
    setFormBestWeight(val);
    const num = parseFloat(val);
    if (!isNaN(num) && num >= 0 && num <= 100) {
      setFormOtherWeight(String(Math.max(0, 100 - num)));
    }
  };

  // Grading Scale Management
  const handleUpdateGradeRule = (index: number, field: keyof GradePointRule, value: any) => {
    setFormGradingScale((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  };

  const handleAddGradeRule = () => {
    setFormGradingScale((prev) => [
      ...prev,
      {
        minPercentage: 0,
        maxPercentage: 0,
        grade: 'NEW',
        gradeDescription: 'Custom Grade',
        gradePoints: 0,
        isPass: true,
      },
    ]);
  };

  const handleDeleteGradeRule = (index: number) => {
    setFormGradingScale((prev) => prev.filter((_, i) => i !== index));
  };

  const handleApplyGradingPreset = (scale: GradePointRule[], name: string) => {
    setFormGradingScale(scale);
    toast.push(`Applied "${name}" grading scale`, 'info');
  };

  // Reset custom regulation/course/year rules back to inherited baseline
  const handleResetToDefault = async (item: RegulationInternalSetting) => {
    if (!item.id) return;
    const scopeDesc = item.yearOfStudy
      ? `${item.regulationCode} / ${item.courseName || 'Course'} / Year ${item.yearOfStudy}`
      : item.courseId
      ? `${item.regulationCode} / ${item.courseName || 'Course'} (All Years)`
      : item.regulationCode;

    if (!window.confirm(`Are you sure you want to reset "${scopeDesc}" to inherit the baseline marks setup?`)) {
      return;
    }

    try {
      await api.resetRegulationMarksSetting(item.id);
      toast.push(`Marks setup for "${scopeDesc}" reset to inherited baseline`, 'success');
      void loadSettings();
      void loadHistory();
    } catch (err) {
      toast.push(err instanceof ApiError ? err.message : 'Failed to reset marks setup', 'danger');
    }
  };

  // Copy Year 1 Setup across remaining years of a course
  const handleApplyYear1ToRemaining = async (course: RegulationCourseSetting, regCode: string) => {
    const y1 = course.years.find((y) => y.yearOfStudy === 1)?.setting;
    if (!y1) {
      toast.push('Year 1 configuration not found for this course.', 'danger');
      return;
    }
    const remainingYears = course.years.filter((y) => y.yearOfStudy > 1).map((y) => y.yearOfStudy);
    if (remainingYears.length === 0) {
      toast.push('No remaining years found for this course.', 'info');
      return;
    }
    if (
      !window.confirm(
        `Apply Year 1 configuration across Year ${remainingYears.join(', ')} of ${course.courseName}?\n\nThis will apply the CIE formula components, external examination marks (${y1.maxExternalMarks}M), and aggregate pass cutoffs to all remaining years.`
      )
    ) {
      return;
    }

    try {
      setSaving(true);
      await api.saveRegulationMarksSetting({
        regulationCode: regCode,
        courseId: course.courseId,
        courseName: course.courseName,
        yearsOfStudy: remainingYears,
        yearOfStudy: remainingYears[0],
        calculationMethod: y1.calculationMethod,
        numInternals: y1.numInternals,
        bestMidWeightage: y1.bestMidWeightage,
        otherMidWeightage: y1.otherMidWeightage,
        maxInternalMarks: y1.maxInternalMarks,
        minPassMarks: y1.minPassMarks,
        minPassPercentage: y1.minPassPercentage,
        maxExternalMarks: y1.maxExternalMarks,
        minExternalPassMarks: y1.minExternalPassMarks,
        minExternalPassPercentage: y1.minExternalPassPercentage,
        requireExternalPass: y1.requireExternalPass,
        maxTotalMarks: y1.maxTotalMarks,
        minTotalPassMarks: y1.minTotalPassMarks,
        minTotalPassPercentage: y1.minTotalPassPercentage,
        passStrategy: y1.passStrategy,
        requireInternalPass: y1.requireInternalPass,
        requireTotalPass: y1.requireTotalPass,
        gradingScale: y1.gradingScale,
        evaluationComponents: y1.evaluationComponents || [],
        customFormula: y1.customFormula || null,
        remarks: `Synchronized from Year 1 setup for ${course.courseName}`,
      });
      toast.push(`Year 1 setup successfully applied across Year ${remainingYears.join(', ')}!`, 'success');
      void loadSettings();
      void loadHistory();
    } catch (err) {
      toast.push(err instanceof ApiError ? err.message : 'Failed to apply Year 1 setup', 'danger');
    } finally {
      setSaving(false);
    }
  };

  const loadScopeIntoFormulaBuilder = useCallback(
    (regCode: string, courseId?: number | null, year?: number | null, subjectType?: string | null) => {
      if (!data) return;

      const normalizedSt =
        subjectType && subjectType.trim() && subjectType.trim().toUpperCase() !== 'ALL'
          ? subjectType.trim().toLowerCase()
          : null;

      let s: RegulationInternalSetting | null = null;
      let foundSubjectTypeOverride = false;
      const reg = regCode === 'GLOBAL_DEFAULT' ? null : data.regulations.find((r) => r.regulationCode === regCode) || null;
      if (regCode === 'GLOBAL_DEFAULT') {
        if (normalizedSt && Array.isArray(data.globalSubjectTypeSettings)) {
          s =
            data.globalSubjectTypeSettings.find(
              (st) => (st.subjectType || '').toLowerCase() === normalizedSt,
            ) || null;
          if (s) foundSubjectTypeOverride = true;
        }
        if (!s) {
          s = data.globalDefault || null;
        }
      } else {
        if (reg) {
          if (normalizedSt && Array.isArray(reg.subjectTypeSettings)) {
            const stList = reg.subjectTypeSettings.filter(
              (st) => (st.subjectType || '').toLowerCase() === normalizedSt,
            );
            if (courseId && year) {
              s = stList.find((st) => Number(st.courseId) === courseId && Number(st.yearOfStudy) === year) || null;
            }
            if (!s && courseId) {
              s = stList.find((st) => Number(st.courseId) === courseId && !st.yearOfStudy) || null;
            }
            if (!s) {
              s = stList.find((st) => !st.courseId && !st.yearOfStudy) || null;
            }
            if (s) foundSubjectTypeOverride = true;
          }
          if (!s && courseId) {
            const course = reg.courses?.find((c) => c.courseId === courseId);
            if (course) {
              if (year) {
                const yr = course.years?.find((y) => y.yearOfStudy === year);
                s = yr?.setting || null;
              } else {
                s = course.courseSetting || null;
              }
            }
          }
          if (!s) {
            s = reg;
          }
        }
      }

      if (!s) return;

      const typeMarksSummary = normalizedSt
        ? (courseId
            ? reg?.subjectTypeMarksSummaryByCourse?.[String(courseId)]?.[normalizedSt] ||
              reg?.subjectTypeMarksSummary?.[normalizedSt]
            : reg?.subjectTypeMarksSummary?.[normalizedSt])
        : undefined;
      const shouldAutoFillFromSubjects =
        !foundSubjectTypeOverride &&
        typeMarksSummary &&
        typeMarksSummary.subjectCount > 0 &&
        (typeMarksSummary.defaultInternalMarks > 0 || typeMarksSummary.defaultExternalMarks > 0);

      const resolvedMaxInt = shouldAutoFillFromSubjects
        ? typeMarksSummary.defaultInternalMarks
        : (s.maxInternalMarks ?? 40);
      const resolvedMaxExt = shouldAutoFillFromSubjects
        ? typeMarksSummary.defaultExternalMarks
        : (s.maxExternalMarks ?? 60);
      const resolvedTotal = Number((resolvedMaxInt + resolvedMaxExt).toFixed(2));
      const extPassPct = s.minExternalPassPercentage ?? 35;
      const totPassPct = s.minTotalPassPercentage ?? 40;

      setFormulaMaxInternal(String(resolvedMaxInt));
      if (s.minPassPercentage != null) setFormulaMinPassPct(String(s.minPassPercentage));
      setFormulaMaxExternal(String(resolvedMaxExt));
      setFormulaMinPassExternal(
        shouldAutoFillFromSubjects
          ? String(Math.round((resolvedMaxExt * extPassPct) / 100))
          : String(s.minExternalPassMarks ?? 21),
      );
      if (s.minExternalPassPercentage != null) setFormulaMinPassExternalPct(String(s.minExternalPassPercentage));
      setFormulaMaxTotal(String(resolvedTotal));
      if (shouldAutoFillFromSubjects) {
        setFormulaMinPassTotalPct(String(totPassPct));
        setFormulaMinPassTotal(String(Math.round((resolvedTotal * totPassPct) / 100)));
      }
      if (s.passStrategy) setFormulaPassStrategy(s.passStrategy as any);
      if (s.requireExternalPass !== undefined) setFormulaRequireExternalPass(s.requireExternalPass);

      const ec: any = s.evaluationComponents;
      if (ec && typeof ec === 'object') {
        if (ec.architecture === 'CUSTOM_EXPRESSION') {
          setFormulaArchitecture('CUSTOM_EXPRESSION');
          setFormulaCustomExpression(ec.customExpression || '');
          setFormulaCustomVariables(
            Array.isArray(ec.customVariables) && ec.customVariables.length > 0
              ? ec.customVariables
              : DEFAULT_CUSTOM_VARIABLES,
          );
          if (Array.isArray(ec.flatItems) && ec.flatItems.length > 0) {
            setFormulaFlatItems(ec.flatItems);
          }
          return;
        }
        if (ec.architecture === 'CYCLE_BASED') {
          setFormulaArchitecture('CYCLE_BASED');
          setFormulaCycles(
            Array.isArray(ec.cycles) && ec.cycles.length > 0
              ? ec.cycles.map((c: EvaluationCycle) => ({
                  ...c,
                  mandatory: c.mandatory !== false,
                }))
              : DEFAULT_EVALUATION_CYCLES,
          );
          setFormulaCycleAggregation(ec.cycleAggregation || { rule: 'AVERAGE' });
          return;
        }
        if (ec.architecture === 'FLAT_POOL') {
          setFormulaArchitecture('FLAT_POOL');
          setFormulaFlatItems(
            Array.isArray(ec.flatItems) && ec.flatItems.length > 0
              ? ec.flatItems
              : DEFAULT_FLAT_POOL_ITEMS,
          );
          setFormulaFlatRule(ec.flatRule || 'AVERAGE_ALL');
          if (ec.flatBestCount != null) setFormulaFlatBestCount(ec.flatBestCount);
          return;
        }
        if (ec.architecture === 'BUCKET_BASED' && Array.isArray(ec.components) && ec.components.length > 0) {
          setFormulaArchitecture('BUCKET_BASED');
          setFormulaComponents(ec.components);
          return;
        }
        if (Array.isArray(ec) && ec.length > 0) {
          setFormulaArchitecture('BUCKET_BASED');
          setFormulaComponents(ec);
          return;
        }
      }

      // Fallback when regulation/scope has no custom evaluationComponents saved yet
      setFormulaArchitecture('CYCLE_BASED');
      setFormulaCycles(DEFAULT_EVALUATION_CYCLES);
      setFormulaCycleAggregation({ rule: 'AVERAGE' });
    },
    [data],
  );

  const handleOpenFormulaBuilder = (
    regCode: string,
    courseId?: number | null,
    year?: number | null,
    subjectType?: string | null,
  ) => {
    const st = subjectType || '';
    setFormulaTargetRegCode(regCode);
    setFormulaTargetCourseId(courseId ? String(courseId) : '');
    setFormulaTargetYear(year ? String(year) : '');
    setFormulaSelectedYears(year ? [year] : []);
    setFormulaTargetSubjectType(st);
    loadScopeIntoFormulaBuilder(regCode, courseId, year, st || null);
    setActiveMainTab('formula-builder');
  };

  // Save full marks scheme
  const handleSaveScheme = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canWrite) {
      toast.push('You have read-only access to Regulation Marks Setup.', 'warning');
      return;
    }
    if (!editingItem) return;

    const maxInt = parseFloat(formMaxInternal);
    const minPassInt = parseFloat(formMinPassInternal);
    const bestWeight = parseFloat(formBestWeight);
    const otherWeight = parseFloat(formOtherWeight);
    const maxExt = parseFloat(formMaxExternal);
    const minPassExt = parseFloat(formMinPassExternal);
    const exactSum = maxInt + maxExt;

    if (isNaN(maxInt) || maxInt <= 0) {
      toast.push('Maximum Internal Marks must be greater than 0', 'warning');
      return;
    }
    if (isNaN(maxExt) || maxExt <= 0) {
      toast.push('Maximum External Marks must be greater than 0', 'warning');
      return;
    }
    if (isNaN(minPassExt) || minPassExt < 0 || minPassExt > maxExt) {
      toast.push(`Minimum External Pass Marks must be between 0 and Maximum External Marks (${maxExt})`, 'warning');
      return;
    }

    const minPassTot = parseFloat(formMinPassTotal);
    if (isNaN(minPassTot) || minPassTot < 0 || minPassTot > exactSum) {
      toast.push(`Minimum Total Pass Marks must be between 0 and Maximum Total Marks (${exactSum})`, 'warning');
      return;
    }

    // Validate weighted components if any
    for (const comp of formComponents) {
      if (comp.aggregationRule === 'WEIGHTED') {
        const bw = comp.bestWeightage ?? 80;
        const ow = comp.otherWeightage ?? 20;
        if (Math.abs(bw + ow - 100) > 0.01) {
          toast.push(`Weights for component "${comp.name}" must sum to 100% (currently ${bw + ow}%)`, 'warning');
          return;
        }
      }
    }

    const primaryMidComp = formComponents.find((c) => c.code.includes('MID') || c.name.toLowerCase().includes('mid')) || formComponents[0];
    const numInts = primaryMidComp ? primaryMidComp.count : formComponents.length;
    const legacyMethod = primaryMidComp?.aggregationRule === 'AVERAGE_ALL'
      ? 'AVERAGE_ALL_MIDS'
      : primaryMidComp?.aggregationRule === 'BEST_N'
      ? 'BEST_SINGLE_MID'
      : 'WEIGHTED_TWO_MIDS';
    const legacyBestWeight = primaryMidComp?.bestWeightage ?? 80;
    const legacyOtherWeight = primaryMidComp?.otherWeightage ?? 20;
    const customFormulaStr = generateFormulaPreview(formComponents, maxInt);

    const hasMulti = formSelectedYears.length > 0;
    const finalYearOfStudy = formSelectedYears.length === 1 ? formSelectedYears[0] : (hasMulti ? null : formYearOfStudy);
    const finalYearsOfStudy = formSelectedYears.length > 1 ? formSelectedYears : undefined;

    const scopeLabel = finalYearsOfStudy
      ? `${editingItem.regulationCode} / ${formCourseName || 'Course'} / Years [${finalYearsOfStudy.join(', ')}]`
      : finalYearOfStudy
      ? `${editingItem.regulationCode} / ${formCourseName || 'Course'} / Year ${finalYearOfStudy}`
      : formCourseId
      ? `${editingItem.regulationCode} / ${formCourseName || 'Course'} (All Years)`
      : `${editingItem.regulationCode} (Regulation Default)`;

    try {
      setSaving(true);
      await api.saveRegulationMarksSetting({
        id: (finalYearsOfStudy || (!finalYearOfStudy && formCourseId)) ? undefined : (editingItem.id || undefined),
        regulationId: editingItem.regulationId,
        regulationCode: editingItem.regulationCode,
        regulationName: editingItem.regulationName,
        courseId: formCourseId,
        courseName: formCourseName || null,
        yearOfStudy: finalYearOfStudy,
        yearsOfStudy: finalYearsOfStudy,
        numInternals: numInts,
        // Internal - backward compatible fields derived from Custom Assessment Components
        calculationMethod: legacyMethod as CalculationMethod,
        bestMidWeightage: legacyBestWeight,
        otherMidWeightage: legacyOtherWeight,
        maxInternalMarks: maxInt,
        minPassMarks: minPassInt,
        minPassPercentage: parseFloat(formMinPassInternalPct) || ((minPassInt / maxInt) * 100),
        minMidsRequired: legacyMethod === 'BEST_SINGLE_MID' ? 1 : Math.min(2, numInts),
        roundingRule: formRounding,
        // External
        maxExternalMarks: maxExt,
        minExternalPassMarks: minPassExt,
        minExternalPassPercentage: parseFloat(formMinPassExternalPct) || ((minPassExt / maxExt) * 100),
        requireExternalPass: formRequireExternalPass,
        // Combo
        maxTotalMarks: exactSum,
        minTotalPassMarks: minPassTot,
        minTotalPassPercentage: parseFloat(formMinPassTotalPct) || ((minPassTot / exactSum) * 100),
        requireInternalPass: formRequireInternalPass,
        requireTotalPass: true,
        passStrategy: formPassStrategy,
        gradingScale: formGradingScale,
        remarks: formRemarks.trim() || null,
        // Sole calculation mechanism: Dynamic Assessment Components & Custom Formula
        evaluationComponents: formComponents,
        customFormula: customFormulaStr,
      });

      toast.push(`Marks setup for "${scopeLabel}" saved successfully (${maxInt} Int + ${maxExt} Ext = ${exactSum} Total)`, 'success');
      setIsModalOpen(false);
      void loadSettings();
      void loadHistory();
    } catch (err) {
      toast.push(err instanceof ApiError ? err.message : 'Failed to save marks setup', 'danger');
    } finally {
      setSaving(false);
    }
  };

  // Filter regulations by search query
  const filteredRegulations = useMemo(() => {
    if (!data?.regulations) return [];
    if (!searchQuery.trim()) return data.regulations;
    const q = searchQuery.toLowerCase().trim();
    return data.regulations.filter(
      (r) =>
        r.regulationCode.toLowerCase().includes(q) ||
        (r.regulationName && r.regulationName.toLowerCase().includes(q)) ||
        (r.courses && r.courses.some((c) => c.courseName.toLowerCase().includes(q))),
    );
  }, [data, searchQuery]);

  // Scaled sum of components in Edit Modal
  const formComponentsScaledSum = useMemo(() => {
    return formComponents.reduce((acc, c) => acc + (Number(c.scaledMaxMarks) || 0), 0);
  }, [formComponents]);

  // Scaled sum of components in Formula Builder tab
  const formulaComponentsSum = useMemo(() => {
    return formulaComponents.reduce((acc, c) => acc + (Number(c.scaledMaxMarks) || 0), 0);
  }, [formulaComponents]);

  // Component handlers for Edit Modal
  const handleUpdateComponent = (index: number, field: keyof AssessmentComponent, value: any) => {
    setFormComponents((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  };

  const handleAddComponent = () => {
    const nextIdx = formComponents.length + 1;
    setFormComponents((prev) => [
      ...prev,
      {
        id: `comp-custom-${Date.now()}`,
        name: `Component ${nextIdx}`,
        code: `COMP${nextIdx}`,
        count: 2,
        maxMarksPerInstance: 10,
        aggregationRule: 'AVERAGE_ALL',
        scaledMaxMarks: 5,
        mandatory: false,
      },
    ]);
  };

  const handleDeleteComponent = (index: number) => {
    setFormComponents((prev) => prev.filter((_, i) => i !== index));
  };

  // Component handlers for Formula Builder Tab
  const handleUpdateFormulaTabComponent = (index: number, field: keyof AssessmentComponent, value: any) => {
    setFormulaComponents((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  };

  const handleAddFormulaTabComponent = () => {
    const nextIdx = formulaComponents.length + 1;
    setFormulaComponents((prev) => [
      ...prev,
      {
        id: `comp-tab-${Date.now()}`,
        name: `Assessment Component ${nextIdx}`,
        code: `COMP${nextIdx}`,
        count: 2,
        maxMarksPerInstance: 10,
        aggregationRule: 'AVERAGE_ALL',
        scaledMaxMarks: 5,
        mandatory: false,
      },
    ]);
  };

  const handleDeleteFormulaTabComponent = (index: number) => {
    setFormulaComponents((prev) => prev.filter((_, i) => i !== index));
  };

  const clampMarkInputString = (val: string, maxMarks: number): string => {
    if (val === '') return '';
    const num = parseFloat(val);
    if (isNaN(num)) return '';
    const cap = Number.isFinite(maxMarks) && maxMarks >= 0 ? maxMarks : 0;
    if (num < 0) return '0';
    if (num > cap) return String(cap);
    return val;
  };

  const handleFormulaTestInputChange = (compId: string, index: number, val: string) => {
    const comp = formulaComponents.find((c) => c.id === compId);
    const maxMarks = comp?.maxMarksPerInstance ?? 100;
    const clamped = clampMarkInputString(val, maxMarks);
    setFormulaTestInputs((prev) => {
      const currentList = prev[compId] ? [...prev[compId]] : [];
      currentList[index] = clamped;
      return { ...prev, [compId]: currentList };
    });
  };

  // Convert current architecture's taken components into Custom Math variables & expression for direct editing
  const handleEditAsCustomFormula = () => {
    const vars: CustomFormulaVariable[] = [];
    const seen = new Set<string>();
    const nextInputs: Record<string, string> = { ...formulaCustomInputs };
    let expr = formulaCustomExpression;

    if (formulaArchitecture === 'CYCLE_BASED') {
      const cycleExprs: string[] = [];
      formulaCycles.forEach((cycle, cIdx) => {
        const itemCodes: string[] = [];
        (cycle.assessments || []).forEach((item) => {
          const code = (item.code || `C${cIdx + 1}_ITEM`).toUpperCase().replace(/[^A-Z0-9_]/g, '');
          if (code && !seen.has(code)) {
            seen.add(code);
            vars.push({ id: item.id || `v-${code}`, name: item.name, code, maxMarks: item.maxMarks });
            const rawInput = formulaCycleInputs[cycle.id]?.[item.id];
            nextInputs[code] = rawInput !== undefined && rawInput !== '' ? rawInput : String(Math.round(item.maxMarks * 0.8));
          }
          if (code) itemCodes.push(code);
        });
        if (itemCodes.length > 0) {
          if (cycle.combinationRule === 'SUM') cycleExprs.push(`(${itemCodes.join(' + ')})`);
          else cycleExprs.push(`AVG(${itemCodes.join(', ')})`);
        }
      });
      if (cycleExprs.length > 0) {
        if (formulaCycleAggregation.rule === 'BEST_1') {
          expr = cycleExprs.length > 1 ? `MAX(${cycleExprs.join(', ')})` : cycleExprs[0];
        } else if (formulaCycleAggregation.rule === 'WEIGHTED_80_20' && cycleExprs.length >= 2) {
          const bw = ((formulaCycleAggregation.bestWeight ?? 80) / 100).toFixed(2);
          const ow = ((formulaCycleAggregation.otherWeight ?? 20) / 100).toFixed(2);
          expr = `${bw} * MAX(${cycleExprs[0]}, ${cycleExprs[1]}) + ${ow} * MIN(${cycleExprs[0]}, ${cycleExprs[1]})`;
        } else if (formulaCycleAggregation.rule === 'SUM') {
          expr = cycleExprs.join(' + ');
        } else {
          expr = cycleExprs.length > 1 ? `AVG(${cycleExprs.join(', ')})` : cycleExprs[0];
        }
      }
    } else if (formulaArchitecture === 'FLAT_POOL') {
      const codes: string[] = [];
      formulaFlatItems.forEach((item, idx) => {
        const code = (item.code || `ITEM${idx + 1}`).toUpperCase().replace(/[^A-Z0-9_]/g, '');
        if (code && !seen.has(code)) {
          seen.add(code);
          vars.push({ id: item.id || `v-${code}`, name: item.name, code, maxMarks: item.maxMarks });
          const rawInput = formulaFlatInputs[item.id];
          nextInputs[code] = rawInput !== undefined && rawInput !== '' ? rawInput : String(Math.round(item.maxMarks * 0.8));
        }
        if (code) codes.push(code);
      });
      if (codes.length > 0) {
        expr = formulaFlatRule === 'SUM_ALL' ? codes.join(' + ') : `AVG(${codes.join(', ')})`;
      }
    } else if (formulaArchitecture === 'BUCKET_BASED') {
      const bucketParts: string[] = [];
      formulaComponents.forEach((comp) => {
        const instanceCodes: string[] = [];
        for (let i = 0; i < comp.count; i++) {
          const code = `${comp.code.toUpperCase().replace(/[^A-Z0-9_]/g, '')}${comp.count > 1 ? i + 1 : ''}`;
          if (code && !seen.has(code)) {
            seen.add(code);
            vars.push({
              id: `${comp.id}-${i + 1}`,
              name: comp.count > 1 ? `${comp.name} ${i + 1}` : comp.name,
              code,
              maxMarks: comp.maxMarksPerInstance,
            });
            const rawInput = formulaTestInputs[comp.id]?.[i];
            nextInputs[code] = rawInput !== undefined && rawInput !== '' ? rawInput : String(Math.round(comp.maxMarksPerInstance * 0.8));
          }
          if (code) instanceCodes.push(code);
        }
        if (instanceCodes.length > 0) {
          const scaleFactor = comp.maxMarksPerInstance > 0 && comp.scaledMaxMarks !== comp.maxMarksPerInstance
            ? ` * (${comp.scaledMaxMarks} / ${comp.maxMarksPerInstance})`
            : '';
          if (comp.aggregationRule === 'SUM_ALL') {
            bucketParts.push(`(${instanceCodes.join(' + ')})`);
          } else if (comp.aggregationRule === 'WEIGHTED' && instanceCodes.length >= 2) {
            bucketParts.push(`(0.8 * MAX(${instanceCodes.join(', ')}) + 0.2 * MIN(${instanceCodes.join(', ')}))${scaleFactor}`);
          } else {
            bucketParts.push(`AVG(${instanceCodes.join(', ')})${scaleFactor}`);
          }
        }
      });
      if (bucketParts.length > 0) {
        expr = bucketParts.join(' + ');
      }
    }

    if (vars.length > 0) {
      setFormulaCustomVariables(vars);
      setFormulaCustomInputs(nextInputs);
    }
    if (expr) {
      setFormulaCustomExpression(expr);
    }
    setFormulaArchitecture('CUSTOM_EXPRESSION');
  };

  // Validate Custom Formula against Backend Engine & Check Taken Component Usage
  const [validatingFormula, setValidatingFormula] = useState(false);
  const handleValidateFormulaServer = async () => {
    if (!formulaValidation.valid) {
      toast.push(`Formula Invalid: ${formulaValidation.error}`, 'danger');
      return;
    }
    if (formulaCustomVariables.length > 0 && formulaValidation.detectedVariables.length === 0) {
      toast.push('Warning: None of your taken assessment components are used in the formula.', 'warning');
      return;
    }
    try {
      setValidatingFormula(true);
      const varsPayload: Record<string, number> = {};
      formulaCustomVariables.forEach((v) => {
        const val = parseFloat(formulaCustomInputs[v.code] ?? '');
        varsPayload[v.code] = !isNaN(val) ? val : Math.round(v.maxMarks * 0.8);
      });
      const res = await api.validateRegulationMarksFormula({
        expression: formulaCustomExpression.trim(),
        variables: varsPayload,
      });
      if (res.valid) {
        const unusedMsg = formulaValidation.unusedVariables.length > 0
          ? ` (Unused: ${formulaValidation.unusedVariables.join(', ')})`
          : ' (All taken components used)';
        toast.push(`Formula Validated! Evaluated Score: ${res.result?.toFixed(2) ?? formulaValidation.sampleResult}M${unusedMsg}`, 'success');
      } else {
        toast.push(`Validation Failed: ${res.error}`, 'danger');
      }
    } catch (err) {
      toast.push(err instanceof ApiError ? err.message : 'Failed to validate formula', 'danger');
    } finally {
      setValidatingFormula(false);
    }
  };

  // Architecture Switcher Handler
  const handleSelectArchitecture = (arch: EvaluationArchitecture) => {
    setFormulaArchitecture(arch);
    if (arch === 'CYCLE_BASED') {
      setFormulaCycles(DEFAULT_EVALUATION_CYCLES);
      setFormulaMaxInternal('40');
      setFormulaMaxExternal('60');
      setFormulaMaxTotal('100');
    } else if (arch === 'FLAT_POOL') {
      setFormulaFlatItems(DEFAULT_FLAT_POOL_ITEMS);
      setFormulaMaxInternal('40');
      setFormulaMaxExternal('60');
      setFormulaMaxTotal('100');
    } else if (arch === 'CUSTOM_EXPRESSION') {
      if (formulaCustomVariables.length === 0) {
        setFormulaCustomVariables(DEFAULT_CUSTOM_VARIABLES);
      }
      setFormulaMaxInternal('40');
      setFormulaMaxExternal('60');
      setFormulaMaxTotal('100');
    }
  };

  // Custom Assessment Variables Handlers (User-Created Tokens for Custom Formula)
  const handleAddCustomVariable = (code?: string | React.MouseEvent, name?: string, maxMarks?: number) => {
    const codeParam = typeof code === 'string' ? code : undefined;
    const rawCode = (codeParam || newVarCode).trim().toUpperCase().replace(/[^A-Z0-9_]/g, '');
    if (!rawCode) {
      toast.push('Variable Code is required (e.g. QUIZ1, LAB, ATTN)', 'warning');
      return;
    }
    if (formulaCustomVariables.some((v) => v.code.toUpperCase() === rawCode)) {
      toast.push(`Variable with code '${rawCode}' already exists`, 'warning');
      return;
    }
    const maxVal = maxMarks !== undefined ? maxMarks : (parseFloat(newVarMaxMarks) || 20);
    const newVar: CustomFormulaVariable = {
      id: `v-${Date.now()}`,
      code: rawCode,
      name: (name || newVarName).trim() || `Assessment ${rawCode}`,
      maxMarks: maxVal,
      description: newVarDesc.trim() || undefined,
    };
    setFormulaCustomVariables((prev) => [...prev, newVar]);
    setFormulaCustomInputs((prev) => ({
      ...prev,
      [rawCode]: String(Math.round(maxVal * 0.8)),
    }));
    setNewVarCode('');
    setNewVarName('');
    setNewVarMaxMarks('20');
    setNewVarDesc('');
    setIsAddingCustomVar(false);
    toast.push(`Created variable '${rawCode}' (${maxVal} Marks)`, 'success');
  };

  const handleDeleteCustomVariable = (varId: string) => {
    setFormulaCustomVariables((prev) => prev.filter((v) => v.id !== varId));
  };

  const handleResetDefaultVariables = () => {
    setFormulaCustomVariables(DEFAULT_CUSTOM_VARIABLES);
    toast.push('Reset variables to default presets', 'info');
  };

  const handleCustomTestInputChange = (code: string, val: string) => {
    const v = formulaCustomVariables.find((item) => item.code === code);
    const maxMarks = v?.maxMarks ?? 100;
    const clamped = clampMarkInputString(val, maxMarks);
    setFormulaCustomInputs((prev) => ({
      ...prev,
      [code]: clamped,
    }));
  };

  // Cycle Management Handlers
  const handleAddCycle = () => {
    const nextIdx = formulaCycles.length + 1;
    const newCycle: EvaluationCycle = {
      id: `cycle-${Date.now()}`,
      name: `Internal Assessment ${nextIdx} (Cycle ${nextIdx})`,
      code: `CYCLE${nextIdx}`,
      combinationRule: 'AVERAGE',
      scaledMaxMarks: parseFloat(formulaMaxInternal) || 40,
      mandatory: true,
      assessments: [
        { id: `c${nextIdx}-mid`, name: `Mid Exam ${nextIdx}`, code: `MID${nextIdx}`, maxMarks: 30 },
        { id: `c${nextIdx}-asgn`, name: `Assignment ${nextIdx}`, code: `ASGN${nextIdx}`, maxMarks: 10 },
      ],
    };
    setFormulaCycles((prev) => [...prev, newCycle]);
  };

  const handleDeleteCycle = (cycleIdx: number) => {
    setFormulaCycles((prev) => prev.filter((_, i) => i !== cycleIdx));
  };

  const handleUpdateCycle = (cycleIdx: number, field: keyof EvaluationCycle, val: any) => {
    setFormulaCycles((prev) => {
      const next = [...prev];
      next[cycleIdx] = { ...next[cycleIdx], [field]: val };
      return next;
    });
  };

  const handleAddCycleAssessment = (cycleIdx: number) => {
    setFormulaCycles((prev) => {
      const next = [...prev];
      const cycle = next[cycleIdx];
      const existingCodes = new Set(
        prev.flatMap((c) => (c.assessments || []).map((a) => (a.code || '').toUpperCase()))
      );
      let num = (cycle.assessments || []).length + 1;
      while (existingCodes.has(`A${num}`)) num++;
      const newItem: CycleAssessmentItem = {
        id: `item-${Date.now()}-${num}`,
        name: `Assessment ${num}`,
        code: `A${num}`,
        maxMarks: 10,
      };
      next[cycleIdx] = {
        ...cycle,
        assessments: [...(cycle.assessments || []), newItem],
      };
      return next;
    });
  };

  const handleDeleteCycleAssessment = (cycleIdx: number, itemIdx: number) => {
    setFormulaCycles((prev) => {
      const next = [...prev];
      const cycle = next[cycleIdx];
      next[cycleIdx] = {
        ...cycle,
        assessments: (cycle.assessments || []).filter((_: unknown, i: number) => i !== itemIdx),
      };
      return next;
    });
  };

  const handleUpdateCycleAssessment = (
    cycleIdx: number,
    itemIdx: number,
    field: keyof CycleAssessmentItem,
    val: any
  ) => {
    setFormulaCycles((prev) => {
      const next = [...prev];
      const cycle = next[cycleIdx];
      const items = [...(cycle.assessments || [])];
      items[itemIdx] = { ...items[itemIdx], [field]: val };
      next[cycleIdx] = { ...cycle, assessments: items };
      return next;
    });
  };

  const handleCycleTestInputChange = (cycleId: string, itemId: string, val: string) => {
    const cycle = formulaCycles.find((c) => c.id === cycleId);
    const item = cycle?.assessments?.find((a) => a.id === itemId);
    const maxMarks = item?.maxMarks ?? 100;
    const clamped = clampMarkInputString(val, maxMarks);
    setFormulaCycleInputs((prev) => ({
      ...prev,
      [cycleId]: {
        ...(prev[cycleId] || {}),
        [itemId]: clamped,
      },
    }));
  };

  // Flat Pool Management Handlers
  const handleAddFlatItem = () => {
    const existingCodes = new Set(formulaFlatItems.map((i) => (i.code || '').toUpperCase()));
    let num = formulaFlatItems.length + 1;
    while (existingCodes.has(`ITEM${num}`)) num++;
    setFormulaFlatItems((prev) => [
      ...prev,
      {
        id: `fp-${Date.now()}-${num}`,
        name: `Assessment Item ${num}`,
        code: `ITEM${num}`,
        maxMarks: 20,
      },
    ]);
  };

  const handleDeleteFlatItem = (itemIdx: number) => {
    setFormulaFlatItems((prev) => prev.filter((_, i) => i !== itemIdx));
  };

  const handleUpdateFlatItem = (itemIdx: number, field: keyof FlatPoolItem, val: any) => {
    setFormulaFlatItems((prev) => {
      const next = [...prev];
      next[itemIdx] = { ...next[itemIdx], [field]: val };
      return next;
    });
  };

  const handleFlatTestInputChange = (itemId: string, val: string) => {
    const item = formulaFlatItems.find((i) => i.id === itemId);
    const maxMarks = item?.maxMarks ?? 100;
    const clamped = clampMarkInputString(val, maxMarks);
    setFormulaFlatInputs((prev) => ({
      ...prev,
      [itemId]: clamped,
    }));
  };

  // Dynamic Linking handlers for Formula Builder External SEE Setup
  const handleFormulaMaxExternalChange = (val: string) => {
    setFormulaMaxExternal(val);
    const numExt = parseFloat(val);
    if (!isNaN(numExt) && numExt >= 0) {
      const targetPct = parseFloat(formulaMinPassExternalPct) || 35;
      setFormulaMinPassExternal(String(Math.round((numExt * targetPct) / 100)));
      const numInt = parseFloat(formulaMaxInternal) || 40;
      setFormulaMaxTotal(String(numInt + numExt));
      setFormulaTestExternal((prev) => clampMarkInputString(prev, numExt));
    }
  };

  const handleFormulaExternalPassPctChange = (pctStr: string) => {
    setFormulaMinPassExternalPct(pctStr);
    const pct = parseFloat(pctStr);
    const maxExt = parseFloat(formulaMaxExternal) || 0;
    if (!isNaN(pct) && maxExt > 0) {
      setFormulaMinPassExternal(String(Math.round((maxExt * pct) / 100)));
    }
  };

  const handleFormulaExternalMarksChange = (marksStr: string) => {
    setFormulaMinPassExternal(marksStr);
    const marks = parseFloat(marksStr);
    const maxExt = parseFloat(formulaMaxExternal) || 0;
    if (!isNaN(marks) && maxExt > 0) {
      setFormulaMinPassExternalPct(String(Math.round((marks / maxExt) * 100)));
    }
  };

  // Real-time calculation logic for the custom formula playground (Internal + External + Total)
  const formulaPlaygroundResult = useMemo(() => {
    const targetMax = parseFloat(formulaMaxInternal) || 40;
    const minPassPct = parseFloat(formulaMinPassPct) || 40;
    const minPass = Math.round((targetMax * minPassPct) / 100);

    let finalMarks = 0;
    const breakdown: {
      componentId: string;
      name: string;
      code: string;
      rawScores: number[];
      rawAverage: number;
      scaledScore: number;
      scaledMax: number;
      step: string;
    }[] = [];

    // Evaluate based on active architecture
    if (formulaArchitecture === 'CUSTOM_EXPRESSION') {
      const vars: Record<string, number> = {};
      formulaCustomVariables.forEach((v) => {
        const valStr = formulaCustomInputs[v.code] ?? '';
        const num = parseFloat(valStr);
        const validVal = !isNaN(num) ? Math.min(Math.max(0, num), v.maxMarks) : Math.round(v.maxMarks * 0.75);
        vars[v.code] = validVal;
        breakdown.push({
          componentId: v.id,
          name: v.name,
          code: v.code,
          rawScores: [validVal],
          rawAverage: validVal,
          scaledScore: validVal,
          scaledMax: v.maxMarks,
          step: `${v.code} (${v.name}): ${validVal} / ${v.maxMarks}`,
        });
      });

      const validation = validateFormulaExpression(formulaCustomExpression, formulaCustomVariables, vars);
      if (validation.valid && validation.sampleResult !== undefined) {
        finalMarks = validation.sampleResult;
      } else {
        finalMarks = 0;
      }
    } else if (formulaArchitecture === 'CYCLE_BASED') {
      const cycleScores: number[] = [];
      let totalRawScored = 0;
      let totalRawMax = 0;
      formulaCycles.forEach((cycle) => {
        const itemScores: number[] = [];
        let cycleRawMax = 0;
        (cycle.assessments || []).forEach((item: CycleAssessmentItem) => {
          const valStr = formulaCycleInputs[cycle.id]?.[item.id] ?? '';
          const num = parseFloat(valStr);
          const validVal = !isNaN(num) ? Math.max(0, Math.min(num, item.maxMarks)) : 0;
          itemScores.push(validVal);
          totalRawScored += validVal;
          const m = Number(item.maxMarks) || 0;
          totalRawMax += m;
          cycleRawMax += m;
        });

        let cycleScore = 0;
        let stepText = '';
        if (formulaCycleAggregation.rule === 'SCALED_SUM') {
          const rawSum = itemScores.reduce((acc, v) => acc + v, 0);
          cycleScore = rawSum;
          stepText = `${cycle.name} Raw: (${itemScores.join(' + ')}) = ${rawSum.toFixed(2)}/${cycleRawMax}M`;
        } else if (cycle.combinationRule === 'SUM') {
          cycleScore = itemScores.reduce((acc, v) => acc + v, 0);
          stepText = `${cycle.name} Sum: (${itemScores.join(' + ')}) = ${cycleScore.toFixed(2)}`;
        } else {
          // AVERAGE (default)
          const sum = itemScores.reduce((acc, v) => acc + v, 0);
          cycleScore = itemScores.length > 0 ? sum / itemScores.length : 0;
          stepText = `${cycle.name} Avg: (${itemScores.join(' + ')}) / ${itemScores.length} = ${cycleScore.toFixed(2)}`;
        }
        cycleScores.push(cycleScore);
        breakdown.push({
          componentId: cycle.id,
          name: cycle.name,
          code: cycle.code,
          rawScores: itemScores,
          rawAverage: Number(cycleScore.toFixed(2)),
          scaledScore: Number(cycleScore.toFixed(2)),
          scaledMax: formulaCycleAggregation.rule === 'SCALED_SUM' ? cycleRawMax : (cycle.scaledMaxMarks || targetMax),
          step: stepText,
        });
      });

      // Inter-cycle aggregation
      if (formulaCycleAggregation.rule === 'SCALED_SUM') {
        finalMarks = totalRawMax > 0 ? (totalRawScored / totalRawMax) * targetMax : 0;
      } else if (formulaCycleAggregation.rule === 'BEST_1') {
        const sorted = [...cycleScores].sort((a, b) => b - a);
        finalMarks = sorted[0] || 0;
      } else if (formulaCycleAggregation.rule === 'WEIGHTED_80_20') {
        const sorted = [...cycleScores].sort((a, b) => b - a);
        const best = sorted[0] || 0;
        const other = sorted[1] || 0;
        const bw = formulaCycleAggregation.bestWeight ?? 80;
        const ow = formulaCycleAggregation.otherWeight ?? 20;
        finalMarks = best * (bw / 100) + other * (ow / 100);
      } else if (formulaCycleAggregation.rule === 'SUM') {
        finalMarks = cycleScores.reduce((acc, v) => acc + v, 0);
      } else {
        // AVERAGE
        const sum = cycleScores.reduce((acc, v) => acc + v, 0);
        finalMarks = cycleScores.length > 0 ? sum / cycleScores.length : 0;
      }
    } else if (formulaArchitecture === 'FLAT_POOL') {
      const itemScores: number[] = [];
      formulaFlatItems.forEach((item) => {
        const valStr = formulaFlatInputs[item.id] ?? '';
        const num = parseFloat(valStr);
        const validVal = !isNaN(num) ? Math.max(0, Math.min(num, item.maxMarks)) : 0;
        itemScores.push(validVal);
        breakdown.push({
          componentId: item.id,
          name: item.name,
          code: item.code,
          rawScores: [validVal],
          rawAverage: validVal,
          scaledScore: validVal,
          scaledMax: item.maxMarks,
          step: `${item.name} Score: ${validVal} / ${item.maxMarks}`,
        });
      });

      if (formulaFlatRule === 'SCALED_SUM') {
        const totalMax = formulaFlatItems.reduce((acc, i) => acc + (Number(i.maxMarks) || 0), 0);
        const totalScored = itemScores.reduce((acc, v) => acc + v, 0);
        finalMarks = totalMax > 0 ? (totalScored / totalMax) * targetMax : 0;
      } else if (formulaFlatRule === 'SUM_ALL') {
        finalMarks = itemScores.reduce((acc, v) => acc + v, 0);
      } else if (formulaFlatRule === 'BEST_N') {
        const sorted = [...itemScores].sort((a, b) => b - a);
        const top = sorted.slice(0, Math.min(formulaFlatBestCount, sorted.length));
        const sum = top.reduce((acc, v) => acc + v, 0);
        finalMarks = top.length > 0 ? sum / top.length : 0;
      } else {
        // AVERAGE_ALL
        const sum = itemScores.reduce((acc, v) => acc + v, 0);
        finalMarks = itemScores.length > 0 ? sum / itemScores.length : 0;
      }
    } else {
      // BUCKET_BASED (default components)
      let totalScore = 0;
      for (const comp of formulaComponents) {
        const entries = formulaTestInputs[comp.id] || [];
        const validScores: number[] = [];
        for (let i = 0; i < comp.count; i++) {
          const valStr = entries[i];
          if (valStr !== undefined && valStr !== '' && !isNaN(parseFloat(valStr))) {
            validScores.push(Math.max(0, Math.min(parseFloat(valStr), comp.maxMarksPerInstance)));
          } else {
            validScores.push(0);
          }
        }

        const maxPerInstance = comp.maxMarksPerInstance || 30;
        const scaledMax = comp.scaledMaxMarks || maxPerInstance;
        let rawAverage = 0;
        let scaledScore = 0;
        let step = '';

        if (comp.aggregationRule === 'BEST_N') {
          const sorted = [...validScores].sort((a, b) => b - a);
          const topN = sorted.slice(0, Math.min(comp.bestCount || 2, sorted.length));
          const sum = topN.reduce((acc, v) => acc + v, 0);
          rawAverage = topN.length > 0 ? sum / topN.length : 0;
          scaledScore = maxPerInstance > 0 ? (rawAverage / maxPerInstance) * scaledMax : rawAverage;
          step = `Best ${topN.length} avg: (${topN.join(' + ')})/${topN.length} = ${rawAverage.toFixed(1)} ➔ Scaled: ${scaledScore.toFixed(1)}/${scaledMax}`;
        } else if (comp.aggregationRule === 'WEIGHTED') {
          const sorted = [...validScores].sort((a, b) => b - a);
          const best = sorted[0] || 0;
          const second = sorted[1] || 0;
          const bw = comp.bestWeightage || 80;
          const ow = comp.otherWeightage || 20;
          rawAverage = best * (bw / 100) + second * (ow / 100);
          scaledScore = maxPerInstance > 0 ? (rawAverage / maxPerInstance) * scaledMax : rawAverage;
          step = `Weighted: (${best}×${bw}%) + (${second}×${ow}%) = ${rawAverage.toFixed(1)} ➔ Scaled: ${scaledScore.toFixed(1)}/${scaledMax}`;
        } else if (comp.aggregationRule === 'SUM_ALL') {
          const sum = validScores.reduce((acc, v) => acc + v, 0);
          rawAverage = sum;
          scaledScore = Math.min(sum, scaledMax);
          step = `Sum: (${validScores.join(' + ')}) = ${scaledScore.toFixed(1)}/${scaledMax}`;
        } else {
          const sum = validScores.reduce((acc, v) => acc + v, 0);
          rawAverage = validScores.length > 0 ? sum / validScores.length : 0;
          scaledScore = maxPerInstance > 0 ? (rawAverage / maxPerInstance) * scaledMax : rawAverage;
          step = `Average: (${validScores.join(' + ')})/${validScores.length} = ${rawAverage.toFixed(1)} ➔ Scaled: ${scaledScore.toFixed(1)}/${scaledMax}`;
        }

        totalScore += scaledScore;
        breakdown.push({
          componentId: comp.id,
          name: comp.name,
          code: comp.code,
          rawScores: validScores,
          rawAverage: Number(rawAverage.toFixed(2)),
          scaledScore: Number(scaledScore.toFixed(2)),
          scaledMax,
          step,
        });
      }
      finalMarks = totalScore;
    }

    finalMarks = Math.max(0, Math.min(targetMax, Number(finalMarks.toFixed(2))));
    const isPass = finalMarks >= minPass;

    // External SEE & Aggregate Calculations in Playground
    const parsedExtMax = parseFloat(formulaMaxExternal);
    const extMax = !isNaN(parsedExtMax) && parsedExtMax >= 0 ? parsedExtMax : 60;
    const extMinPassPct = parseFloat(formulaMinPassExternalPct) || 35;
    const extMinPass = Math.round((extMax * extMinPassPct) / 100);
    const rawExt = parseFloat(formulaTestExternal);
    const candidateExt = !isNaN(rawExt) ? Math.max(0, Math.min(rawExt, extMax)) : 0;
    const isExtPass = candidateExt >= extMinPass;

    const totMax = targetMax + extMax;
    const totScore = Number((finalMarks + candidateExt).toFixed(2));
    const totMinPassPct = parseFloat(formulaMinPassTotalPct) || 40;
    const totMinPass = Math.round((totMax * totMinPassPct) / 100);
    const isTotPass = totScore >= totMinPass;

    let overallPass = false;
    let overallReason = '';
    if (formulaPassStrategy === 'ALL_THREE') {
      overallPass = isPass && isExtPass && isTotPass;
      overallReason = overallPass
        ? 'Cleared CIE Internal, SEE External & Total Aggregate Cutoffs'
        : (!isPass ? 'Failed Internal Cutoff' : (!isExtPass ? 'Failed External Cutoff' : 'Failed Total Aggregate Cutoff'));
    } else if (formulaPassStrategy === 'TOTAL_ONLY') {
      overallPass = isTotPass;
      overallReason = overallPass ? 'Cleared Aggregate Pass Cutoff' : 'Failed Aggregate Pass Cutoff';
    } else {
      // EXTERNAL_AND_TOTAL
      const extCheck = formulaRequireExternalPass ? isExtPass : true;
      overallPass = extCheck && isTotPass;
      overallReason = overallPass
        ? 'Cleared SEE External Cutoff & Total Aggregate Cutoff'
        : (!extCheck ? 'Failed External SEE Cutoff' : 'Failed Total Aggregate Cutoff');
    }

    return {
      finalMarks,
      targetMax,
      minPass,
      minPassPct,
      isPass,
      breakdown,
      external: {
        marks: candidateExt,
        max: extMax,
        minPass: extMinPass,
        minPassPct: extMinPassPct,
        isPass: isExtPass,
      },
      total: {
        marks: totScore,
        max: totMax,
        minPass: totMinPass,
        minPassPct: totMinPassPct,
        isPass: isTotPass,
        overallPass,
        overallReason,
      },
    };
  }, [
    formulaArchitecture,
    formulaCycles,
    formulaCycleAggregation,
    formulaFlatItems,
    formulaFlatRule,
    formulaFlatBestCount,
    formulaCycleInputs,
    formulaFlatInputs,
    formulaComponents,
    formulaTestInputs,
    formulaCustomExpression,
    formulaCustomVariables,
    formulaCustomInputs,
    formulaMaxInternal,
    formulaMinPassPct,
    formulaMaxExternal,
    formulaMinPassExternalPct,
    formulaTestExternal,
    formulaMinPassTotalPct,
    formulaPassStrategy,
    formulaRequireExternalPass,
  ]);

  // Save from Formula Builder Playground (Supports Multi-Years & External SEE setup)
  const handleSaveFormulaFromPlayground = async () => {
    if (!canWrite) {
      toast.push('You have read-only access to Regulation Marks Setup.', 'warning');
      return;
    }
    if (!data) return;
    const targetReg = formulaTargetRegCode === 'GLOBAL_DEFAULT'
      ? data.globalDefault
      : data.regulations.find((r) => r.regulationCode === formulaTargetRegCode) || data.globalDefault;

    const maxInt = parseFloat(formulaMaxInternal) || 40;
    const minPassPct = parseFloat(formulaMinPassPct) || 40;
    const minPass = Math.round((maxInt * minPassPct) / 100);

    const maxExt = parseFloat(formulaMaxExternal) || 60;
    const minPassExtPct = parseFloat(formulaMinPassExternalPct) || 35;
    const minPassExt = parseFloat(formulaMinPassExternal) || Math.round((maxExt * minPassExtPct) / 100);

    const exactSum = maxInt + maxExt;
    const minPassTotPct = parseFloat(formulaMinPassTotalPct) || 40;
    const minPassTot = parseFloat(formulaMinPassTotal) || Math.round((exactSum * minPassTotPct) / 100);

    const cId = formulaTargetCourseId ? parseInt(formulaTargetCourseId, 10) : null;
    const matchedCourse = cId && targetReg.courses ? targetReg.courses.find(c => c.courseId === cId) : null;
    const hasMulti = formulaSelectedYears.length > 0;
    const yOfStudy = formulaSelectedYears.length === 1 ? formulaSelectedYears[0] : (hasMulti ? null : (formulaTargetYear ? parseInt(formulaTargetYear, 10) : null));
    const multiYears = formulaSelectedYears.length > 1 ? formulaSelectedYears : undefined;

    let evalComponentsPayload: any = formulaComponents;
    if (formulaArchitecture === 'CYCLE_BASED') {
      evalComponentsPayload = {
        architecture: 'CYCLE_BASED',
        cycles: formulaCycles,
        cycleAggregation: formulaCycleAggregation,
      };
    } else if (formulaArchitecture === 'FLAT_POOL') {
      evalComponentsPayload = {
        architecture: 'FLAT_POOL',
        flatItems: formulaFlatItems,
        flatRule: formulaFlatRule,
        flatBestCount: formulaFlatBestCount,
      };
    } else if (formulaArchitecture === 'CUSTOM_EXPRESSION') {
      if (!formulaValidation.valid) {
        toast.push(`Cannot save formula: ${formulaValidation.error || 'Invalid mathematical expression'}`, 'danger');
        return;
      }
      if (formulaCustomVariables.length > 0 && formulaValidation.detectedVariables.length === 0) {
        toast.push('Cannot save formula: Please use at least one taken assessment component in the formula.', 'warning');
        return;
      }
      evalComponentsPayload = {
        architecture: 'CUSTOM_EXPRESSION',
        customExpression: formulaCustomExpression.trim(),
        customVariables: formulaCustomVariables,
        flatItems: formulaFlatItems,
      };
    }

    const normalizedSubjectType = formulaTargetSubjectType.trim().toLowerCase() || null;
    if (normalizedSubjectType) {
      const matchedType = subjectTypes.find(
        (t) => t.code.trim().toLowerCase() === normalizedSubjectType,
      );
      if (!matchedType) {
        toast.push(
          `Invalid subject type "${formulaTargetSubjectType}". Please select a valid subject type.`,
          'danger',
        );
        return;
      }
      if (matchedType.status !== 'active') {
        toast.push(
          `Subject type "${matchedType.name}" is inactive and cannot be used in regulation setup.`,
          'danger',
        );
        return;
      }
    }

    const formulaStr = generateFormulaPreview(evalComponentsPayload, maxInt);

    try {
      setSavingFormula(true);
      await api.saveRegulationMarksSetting({
        id: undefined,
        regulationId: targetReg.regulationId,
        regulationCode: targetReg.regulationCode,
        courseId: cId,
        courseName: matchedCourse ? matchedCourse.courseName : null,
        yearOfStudy: yOfStudy,
        yearsOfStudy: multiYears,
        subjectType: normalizedSubjectType,
        numInternals: formulaComponents.find(c => c.code.toLowerCase().includes('mid'))?.count || 2,
        calculationMethod: 'AVERAGE_ALL_MIDS',
        maxInternalMarks: maxInt,
        minPassMarks: minPass,
        minPassPercentage: minPassPct,
        // External SEE Setup (User-Configured)
        maxExternalMarks: maxExt,
        minExternalPassMarks: minPassExt,
        minExternalPassPercentage: minPassExtPct,
        requireExternalPass: formulaRequireExternalPass,
        // Total Aggregate Setup (User-Configured)
        maxTotalMarks: exactSum,
        minTotalPassMarks: minPassTot,
        minTotalPassPercentage: minPassTotPct,
        requireInternalPass: formulaPassStrategy === 'ALL_THREE',
        requireTotalPass: true,
        passStrategy: formulaPassStrategy,
        evaluationComponents: evalComponentsPayload,
        customFormula: formulaStr,
        remarks: `Custom formula & assessment setup: ${formulaStr} + ${maxExt}M SEE`,
      });

      const yearLabel = multiYears
        ? `Years [${multiYears.join(', ')}]`
        : yOfStudy
        ? `Year ${yOfStudy}`
        : 'All Years';

      const stLabel = normalizedSubjectType ? ` [${normalizedSubjectType}]` : '';
      toast.push(`Custom formula & External SEE setup saved successfully for ${formulaTargetRegCode}${matchedCourse ? ` / ${matchedCourse.courseName}` : ''}${stLabel} (${yearLabel})`, 'success');
      void loadSettings();
      void loadHistory();
    } catch (err) {
      toast.push(err instanceof ApiError ? err.message : 'Failed to save custom formula', 'danger');
    } finally {
      setSavingFormula(false);
    }
  };

  // Scope resolution for the active editing item in modal
  const currentEditingReg = data?.regulations.find(
    (r) => r.regulationCode === editingItem?.regulationCode || r.regulationId === editingItem?.regulationId,
  );
  const editingCourses = currentEditingReg?.courses || [];
  const editingSelectedCourse = editingCourses.find((c) =>
    (formCourseId != null && c.courseId === formCourseId) ||
    (formCourseName && c.courseName.toLowerCase() === formCourseName.toLowerCase()),
  );
  const editingYears = editingSelectedCourse?.years || [];

  if (!canRead) {
    return (
      <AccessDenied
        title="Regulation Marks Setup access required"
        description="You need the Regulation Marks & Assessment Setup privilege in User Management to view this page."
      />
    );
  }

  return (
    <div className="space-y-6 pb-12">
      <PageHeader
        title="Regulation Marks & Assessment Setup"
        description="Configure dynamic marks calculation schemes and pass criteria: Regulation-Based Courses, Year-Wise Breakdown, Continuous Internal Evaluation (CIE), Semester End Examination (SEE), and Aggregate Pass Rules."
        action={
          <div className="flex items-center gap-2">
            <Link
              href="/dashboard/internal-marks"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors shadow-2xs"
            >
              <svg className="w-4 h-4 text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
              </svg>
              View Internal Marks Table
            </Link>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void loadSettings()}
              disabled={loading}
            >
              {loading ? 'Refreshing…' : 'Refresh'}
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => setActiveMainTab('formula-builder')}
              className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer"
            >
              <span>✨</span>
              Custom Formula Builder
            </Button>
          </div>
        }
      />

      {/* Primary Navigation Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-200 pb-2">
        <button
          type="button"
          onClick={() => setActiveMainTab('schemes')}
          className={`flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${
            activeMainTab === 'schemes'
              ? 'bg-sky-600 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          Regulation Marks Schemes (Courses & Year-Wise)
        </button>

        <button
          type="button"
          onClick={() => {
            loadScopeIntoFormulaBuilder(
              formulaTargetRegCode,
              formulaTargetCourseId ? parseInt(formulaTargetCourseId, 10) : null,
              formulaTargetYear ? parseInt(formulaTargetYear, 10) : null,
              formulaTargetSubjectType || null,
            );
            setActiveMainTab('formula-builder');
          }}
          className={`flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${
            activeMainTab === 'formula-builder'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'text-indigo-700 bg-indigo-50/70 hover:bg-indigo-100 hover:text-indigo-900 border border-indigo-200'
          }`}
        >
          <span>✨</span>
          Custom Formula Builder & Playground
        </button>

        <button
          type="button"
          onClick={() => {
            setActiveMainTab('history');
            void loadHistory();
          }}
          className={`flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${
            activeMainTab === 'history'
              ? 'bg-sky-600 text-white shadow-xs'
              : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          Audit History & Change Log
          {allHistoryLogs.length > 0 && (
            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-mono bg-sky-800 text-white font-black">
              {allHistoryLogs.length}
            </span>
          )}
        </button>
      </div>

      {/* TAB 1: REGULATION MARKS SCHEMES */}
      {activeMainTab === 'schemes' && (
        <div className="space-y-6">
          {/* Global Default Architecture Card */}
          {data?.globalDefault && (
            <Card className="border-sky-200 bg-linear-to-r from-sky-50/70 via-white to-blue-50/40 shadow-xs">
              <CardBody>
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold tracking-wider uppercase bg-sky-100 text-sky-800 border border-sky-300">
                        Baseline Template
                      </span>
                      <h3 className="text-sm font-bold text-slate-900">
                        Global Standard Assessment Architecture (Baseline Fallback)
                      </h3>
                    </div>
                    <p className="text-xs text-slate-600">
                      Regulations without custom overrides inherit these proportions: {data.globalDefault.numInternals ?? 2} Internals, {data.globalDefault.maxInternalMarks} Internal + {data.globalDefault.maxExternalMarks} External = {data.globalDefault.maxTotalMarks} Total Marks.
                    </p>
                  </div>

                  <div className="inline-flex items-center gap-2">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => void handleOpenIndividualHistory('GLOBAL_DEFAULT', 'Global Standard Assessment Baseline')}
                      className="text-indigo-700 border border-indigo-200 bg-white hover:bg-indigo-50"
                    >
                      <svg className="w-3.5 h-3.5 mr-1" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                      </svg>
                      Baseline History
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => handleOpenEdit(data.globalDefault)}
                    >
                      Configure Global Baseline
                    </Button>
                  </div>
                </div>

                {/* 3 Tier Summary Cards */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 mt-4 pt-3.5 border-t border-sky-100">
                  {/* Tier 1: Internal Assessment */}
                  <div className="p-3 bg-white rounded-xl border border-sky-100 shadow-2xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-sky-700">1. Internal CIE ({data.globalDefault.numInternals ?? 2} Mids)</span>
                      <span className="text-xs font-bold text-slate-900">/{data.globalDefault.maxInternalMarks} Marks</span>
                    </div>
                    <p className="text-xs font-semibold text-slate-800">
                      {data.globalDefault.calculationMethod === 'WEIGHTED_TWO_MIDS'
                        ? `${data.globalDefault.bestMidWeightage}% Best + ${data.globalDefault.otherMidWeightage}% Second Mid`
                        : data.globalDefault.calculationMethod === 'AVERAGE_ALL_MIDS'
                        ? 'Average of All Conducted Mids'
                        : 'Best Single Mid'}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Targeting: <strong className="text-emerald-700">≥ {data.globalDefault.minPassMarks} Marks</strong> ({data.globalDefault.minPassPercentage ?? 40}%) · Rule: {data.globalDefault.roundingRule}
                    </p>
                  </div>

                  {/* Tier 2: External Assessment */}
                  <div className="p-3 bg-white rounded-xl border border-emerald-100 shadow-2xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">2. External SEE</span>
                      <span className="text-xs font-bold text-slate-900">/{data.globalDefault.maxExternalMarks} Marks</span>
                    </div>
                    <p className="text-xs font-semibold text-slate-800">
                      Semester End Exam Cutoff: <strong className="text-emerald-700">≥ {data.globalDefault.minExternalPassMarks} Marks</strong> ({data.globalDefault.minExternalPassPercentage}%)
                    </p>
                    <p className="text-[11px] text-slate-500">
                      External Pass Required: <span className="font-semibold text-slate-700">{data.globalDefault.requireExternalPass ? 'Yes (Mandatory)' : 'No'}</span>
                    </p>
                  </div>

                  {/* Tier 3: Combo Aggregate */}
                  <div className="p-3 bg-white rounded-xl border border-purple-100 shadow-2xs space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-purple-700">3. Combined Aggregate</span>
                      <span className="text-xs font-bold text-slate-900">/{data.globalDefault.maxTotalMarks} Total</span>
                    </div>
                    <p className="text-xs font-semibold text-slate-800">
                      Minimum Total Pass: <strong className="text-purple-700">≥ {data.globalDefault.minTotalPassMarks} Marks</strong> ({data.globalDefault.minTotalPassPercentage}%)
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Strategy: <span className="font-semibold text-slate-700">{data.globalDefault.passStrategy}</span>
                    </p>
                  </div>
                </div>
              </CardBody>
            </Card>
          )}

          {/* Regulations List Card */}
          <Card>
            <CardHeader
              title="Academic Regulations Schemes Catalog"
              description="Configure dynamic marks calculation schemes, course-specific assessment rules, and year-wise breakdowns under each academic regulation."
              action={
                <div className="flex items-center gap-3">
                  {/* Category View Pills */}
                  <div className="hidden sm:inline-flex items-center p-0.5 rounded-lg bg-slate-100 border border-slate-200 text-[11px] font-semibold text-slate-600">
                    <button
                      type="button"
                      onClick={() => setSchemeViewFilter('ALL')}
                      className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                        schemeViewFilter === 'ALL' ? 'bg-white text-slate-900 shadow-2xs font-bold' : 'hover:text-slate-900'
                      }`}
                    >
                      All Dimensions
                    </button>
                    <button
                      type="button"
                      onClick={() => setSchemeViewFilter('INTERNAL')}
                      className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                        schemeViewFilter === 'INTERNAL' ? 'bg-white text-sky-800 shadow-2xs font-bold' : 'hover:text-slate-900'
                      }`}
                    >
                      Internals (CIE)
                    </button>
                    <button
                      type="button"
                      onClick={() => setSchemeViewFilter('EXTERNAL')}
                      className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                        schemeViewFilter === 'EXTERNAL' ? 'bg-white text-emerald-800 shadow-2xs font-bold' : 'hover:text-slate-900'
                      }`}
                    >
                      Externals (SEE)
                    </button>
                    <button
                      type="button"
                      onClick={() => setSchemeViewFilter('COMBO')}
                      className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                        schemeViewFilter === 'COMBO' ? 'bg-white text-purple-800 shadow-2xs font-bold' : 'hover:text-slate-900'
                      }`}
                    >
                      Combo / Aggregate
                    </button>
                  </div>

                  <div className="w-64">
                    <input
                      type="text"
                      placeholder="Search regulations or courses..."
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="w-full rounded-md border border-[var(--border)] bg-white px-3 py-1.5 text-xs text-slate-900 outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500"
                    />
                  </div>
                </div>
              }
            />
            <CardBody className="p-0">
              {loading ? (
                <div className="py-12 text-center text-slate-400 text-sm">
                  <div className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-sky-600 mb-2"></div>
                  <p>Loading regulation marks setups…</p>
                </div>
              ) : filteredRegulations.length === 0 ? (
                <div className="py-12 text-center text-slate-500 text-sm">
                  No regulations matched your search query.
                </div>
              ) : (
                <div className="divide-y divide-slate-200">
                  {filteredRegulations.map((reg) => {
                    const isExpanded = Boolean(expandedRegCodes[reg.regulationCode]);
                    const courses = reg.courses || [];
                    const activeCourseTab = selectedCourseTabByReg[reg.regulationCode] || 0;
                    const selectedCourse = courses[activeCourseTab] || courses[0];

                    return (
                      <div key={reg.regulationCode} className="p-4 space-y-4 hover:bg-slate-50/40 transition-colors">
                        {/* Regulation Summary Bar */}
                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                          <div className="flex items-start gap-3">
                            <button
                              type="button"
                              onClick={() => toggleRegAccordion(reg.regulationCode)}
                              className="mt-0.5 p-1 rounded-md border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 transition-transform cursor-pointer"
                              title={isExpanded ? 'Collapse courses & year-wise view' : 'Expand regulation-based courses & year-wise setup'}
                            >
                              <svg
                                className={`w-4 h-4 transition-transform duration-200 ${isExpanded ? 'rotate-90 text-sky-600' : ''}`}
                                fill="none"
                                stroke="currentColor"
                                viewBox="0 0 24 24"
                              >
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M9 5l7 7-7 7" />
                              </svg>
                            </button>

                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-mono font-bold text-xs px-2.5 py-0.5 rounded bg-sky-100 text-sky-900 border border-sky-200">
                                  {reg.regulationCode}
                                </span>
                                <h4 className="font-bold text-sm text-slate-900">{reg.regulationName}</h4>
                                {reg.isCustomized ? (
                                  <Badge variant="success">Customized Scheme</Badge>
                                ) : (
                                  <Badge variant="default">Inherited Baseline</Badge>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 mt-1">
                                <span>
                                  Default: <strong>{reg.numInternals ?? 2} Mids</strong>, <strong>{reg.maxInternalMarks} Int</strong> + <strong>{reg.maxExternalMarks} Ext</strong> = <strong>{reg.maxTotalMarks} Total</strong>
                                </span>
                                <span>·</span>
                                <span className="text-sky-700 font-medium">
                                  {courses.length} Regulation Course{courses.length !== 1 ? 's' : ''} Mapped
                                </span>
                                {reg.remarks && (
                                  <>
                                    <span>·</span>
                                    <span className="italic">{reg.remarks}</span>
                                  </>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Quick Actions */}
                          <div className="flex items-center gap-2 self-end lg:self-center">
                            <button
                              type="button"
                              onClick={() => toggleRegAccordion(reg.regulationCode)}
                              className="text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
                            >
                              <span>{isExpanded ? 'Hide Courses & Years' : 'View Courses & Year Setup'}</span>
                              <span className="px-1.5 py-0.2 rounded-full bg-sky-100 text-sky-800 text-[10px] font-bold">
                                {courses.length}
                              </span>
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleOpenIndividualHistory(reg.regulationCode, reg.regulationName)}
                              className="text-xs text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg px-2.5 py-1.5 font-bold transition-colors cursor-pointer flex items-center gap-1"
                              title={`View history for ${reg.regulationCode}`}
                            >
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                              </svg>
                              History
                            </button>

                            {reg.isCustomized && (
                              <button
                                type="button"
                                onClick={() => void handleResetToDefault(reg)}
                                className="text-xs text-rose-600 hover:text-rose-800 hover:underline px-2 py-1 font-medium transition-colors cursor-pointer"
                                title="Reset regulation baseline back to inherit Global Default"
                              >
                                Reset
                              </button>
                            )}

                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => handleOpenEdit(reg, null, '', null)}
                            >
                              Configure Regulation Default
                            </Button>
                          </div>
                        </div>

                        {/* Subject-Type Internal Setups Strip (Regulation-wise) */}
                        {(() => {
                          const regTypes = reg.availableSubjectTypes || [];
                          const stSettings = reg.subjectTypeSettings || [];
                          const displayCodes = Array.from(
                            new Set([
                              ...regTypes.map((t) => t.toLowerCase()),
                              ...stSettings.map((s) => (s.subjectType || '').toLowerCase()).filter(Boolean),
                            ]),
                          );
                          if (displayCodes.length === 0 && stSettings.length === 0) return null;
                          return (
                            <div className="flex flex-wrap items-center gap-2 pt-1">
                              <span className="text-[11px] font-bold text-slate-600">
                                Subject-Type Internal Setups:
                              </span>
                              {displayCodes.map((code) => {
                                const typeObj = subjectTypes.find((t) => t.code.toLowerCase() === code);
                                const label = typeObj?.name || code.toUpperCase();
                                const customSetting = stSettings.find(
                                  (s) => (s.subjectType || '').toLowerCase() === code && !s.courseId && !s.yearOfStudy,
                                ) || stSettings.find((s) => (s.subjectType || '').toLowerCase() === code);
                                return (
                                  <button
                                    key={code}
                                    type="button"
                                    onClick={() => handleOpenFormulaBuilder(reg.regulationCode, null, null, code)}
                                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-semibold transition-colors cursor-pointer ${
                                      customSetting
                                        ? 'bg-indigo-50 border-indigo-200 text-indigo-900 hover:bg-indigo-100'
                                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                                    }`}
                                    title={`Configure ${label} internal & external marks for ${reg.regulationCode}`}
                                  >
                                    <span>{label}</span>
                                    <span className="opacity-60">•</span>
                                    <span className="font-mono text-[10px]">
                                      {customSetting
                                        ? `${customSetting.maxInternalMarks} Int + ${customSetting.maxExternalMarks} Ext`
                                        : 'Inherits Baseline'}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          );
                        })()}

                        {/* ACCORDION CONTENT: REGULATION-BASED COURSES & YEAR-WISE SETUP */}
                        {isExpanded && (
                          <div className="mt-3 p-4 rounded-xl border border-sky-200 bg-linear-to-b from-sky-50/40 via-white to-slate-50/50 space-y-4 shadow-2xs">
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-sky-100 pb-3">
                              <div>
                                <h5 className="text-xs font-black uppercase tracking-wider text-sky-900 flex items-center gap-1.5">
                                  <span>🏛️</span> Regulation-Based Courses & Year-Wise Marks Setup for {reg.regulationCode}
                                </h5>
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  Configure dynamic internal exams, targeting percentages, and total pass rules per course and study year.
                                </p>
                              </div>

                              <span className="text-[11px] font-semibold text-slate-600 bg-white px-2.5 py-1 rounded-md border border-slate-200">
                                Year-specific setups override course defaults, which override regulation baselines.
                              </span>
                            </div>

                            {courses.length === 0 ? (
                              <div className="p-6 text-center rounded-lg border border-dashed border-slate-200 bg-white space-y-2">
                                <p className="text-xs font-semibold text-slate-700">No courses mapped to {reg.regulationCode} yet.</p>
                                <p className="text-[11px] text-slate-500">
                                  Map colleges, programmes, and batches to this regulation in the Regulations scope configuration.
                                </p>
                                <Link
                                  href={`/dashboard/regulations/${reg.regulationId}`}
                                  className="inline-block mt-1 text-xs font-bold text-sky-600 hover:underline"
                                >
                                  Go to Regulation Scope Mapping →
                                </Link>
                              </div>
                            ) : (
                              <div className="space-y-4">
                                {/* Course Selector Tabs */}
                                <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 pb-2">
                                  {courses.map((course, cIdx) => {
                                    const active = (selectedCourseTabByReg[reg.regulationCode] || 0) === cIdx;
                                    return (
                                      <button
                                        key={course.courseId}
                                        type="button"
                                        onClick={() =>
                                          setSelectedCourseTabByReg((prev) => ({
                                            ...prev,
                                            [reg.regulationCode]: cIdx,
                                          }))
                                        }
                                        className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
                                          active
                                            ? 'bg-sky-600 text-white shadow-2xs'
                                            : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                                        }`}
                                      >
                                        <span>{course.courseName}</span>
                                        <span
                                          className={`px-1.5 py-0.2 rounded-full text-[10px] font-mono ${
                                            active ? 'bg-sky-800 text-white' : 'bg-slate-100 text-slate-600'
                                          }`}
                                        >
                                          {course.totalYears} Years
                                        </span>
                                        {course.isCustomized && (
                                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" title="Course custom scheme active" />
                                        )}
                                      </button>
                                    );
                                  })}
                                </div>

                                {/* Active Course Content: Course Default & Year-Wise Grid */}
                                {selectedCourse && (
                                  <div className="space-y-4">
                                    {/* Course Baseline Overview Bar */}
                                    <div className="p-3 rounded-xl border border-slate-200 bg-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
                                      <div className="space-y-0.5">
                                        <div className="flex items-center gap-2">
                                          <span className="text-xs font-extrabold text-slate-900">
                                            {selectedCourse.courseName} — Course Default Scheme
                                          </span>
                                          {selectedCourse.isCustomized ? (
                                            <Badge variant="success">Custom Course Scheme</Badge>
                                          ) : (
                                            <Badge variant="default">Inheriting {reg.regulationCode} Baseline</Badge>
                                          )}
                                        </div>
                                        <p className="text-[11px] text-slate-500">
                                          Applies across all {selectedCourse.totalYears} years of {selectedCourse.courseName} unless overridden for an individual year.
                                        </p>
                                      </div>

                                      <div className="flex items-center gap-2">
                                        {selectedCourse.isCustomized && selectedCourse.courseSetting.id && (
                                          <button
                                            type="button"
                                            onClick={() => void handleResetToDefault(selectedCourse.courseSetting)}
                                            className="text-xs text-rose-600 hover:text-rose-800 hover:underline px-2 py-1 font-medium cursor-pointer"
                                          >
                                            Reset Course Default
                                          </button>
                                        )}
                                        <Button
                                          variant="secondary"
                                          size="sm"
                                          onClick={() =>
                                            handleOpenEdit(
                                              selectedCourse.courseSetting,
                                              selectedCourse.courseId,
                                              selectedCourse.courseName,
                                              null,
                                            )
                                          }
                                        >
                                          Configure Course Default
                                        </Button>
                                      </div>
                                    </div>

                                    {/* VISUAL YEAR STATUS OVERVIEW & MULTI-YEAR ACTION BAR */}
                                    {(() => {
                                      const customizedYears = selectedCourse.years.filter((y) => y.isCustomized);
                                      const inheritedYears = selectedCourse.years.filter((y) => !y.isCustomized);
                                      const y1 = selectedCourse.years.find((y) => y.yearOfStudy === 1);
                                      const remainingCount = selectedCourse.years.filter((y) => y.yearOfStudy > 1).length;

                                      return (
                                        <div className="space-y-4">
                                          {/* Status Summary & Quick Batch Actions Bar */}
                                          <div className="p-4 rounded-xl border border-indigo-200 bg-linear-to-r from-indigo-50/80 via-white to-sky-50/70 shadow-2xs flex flex-col md:flex-row md:items-center justify-between gap-3">
                                            <div className="space-y-0.5">
                                              <div className="flex items-center gap-2">
                                                <span className="text-[10px] font-black uppercase tracking-wider text-indigo-900 bg-indigo-100 px-2 py-0.5 rounded border border-indigo-200">
                                                  Year-Wise Configurations Overview
                                                </span>
                                                <span className="text-xs font-bold text-slate-700">
                                                  {selectedCourse.courseName} ({selectedCourse.totalYears} Study Years)
                                                </span>
                                              </div>
                                              <p className="text-xs text-slate-600">
                                                <strong className="text-emerald-700">{customizedYears.length}</strong> year{customizedYears.length === 1 ? '' : 's'} with custom overrides &bull;{' '}
                                                <strong className="text-slate-700">{inheritedYears.length}</strong> year{inheritedYears.length === 1 ? '' : 's'} inheriting baseline
                                              </p>
                                            </div>

                                            <div className="flex flex-wrap items-center gap-2">
                                              {y1 && remainingCount > 0 && (
                                                <Button
                                                  variant="secondary"
                                                  size="sm"
                                                  onClick={() => void handleApplyYear1ToRemaining(selectedCourse, reg.regulationCode)}
                                                  disabled={saving}
                                                  className="bg-white hover:bg-emerald-50 text-emerald-800 border-emerald-300 font-bold flex items-center gap-1.5 shadow-2xs text-xs"
                                                  title="Apply Year 1 continuous & external configuration to Years 2, 3, 4"
                                                >
                                                  <span>⚡</span>
                                                  <span>Apply Year 1 Setup to Remaining Years (Y2–Y{selectedCourse.totalYears})</span>
                                                </Button>
                                              )}
                                              <Button
                                                variant="primary"
                                                size="sm"
                                                onClick={() => handleOpenFormulaBuilder(reg.regulationCode, selectedCourse.courseId, null)}
                                                className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs flex items-center gap-1.5 shadow-2xs"
                                              >
                                                <span>✨</span>
                                                <span>Multi-Year Formula Builder</span>
                                              </Button>
                                            </div>
                                          </div>

                                          {/* Visual Year Cards Grid */}
                                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                                            {selectedCourse.years.map((yr) => {
                                              const yCfg = yr.setting;
                                              const formulaDisplay = yCfg.customFormula || generateFormulaPreview(yCfg.evaluationComponents || [], yCfg.maxInternalMarks);
                                              const isY1 = yr.yearOfStudy === 1;

                                              return (
                                                <div
                                                  key={yr.yearOfStudy}
                                                  className={`p-4 rounded-xl border transition-all space-y-3 relative ${
                                                    yr.isCustomized
                                                      ? 'border-emerald-300 bg-emerald-50/40 shadow-xs ring-1 ring-emerald-200'
                                                      : 'border-slate-200 bg-white hover:border-slate-300 shadow-2xs'
                                                  }`}
                                                >
                                                  {/* Card Top: Year Title & Status Badge */}
                                                  <div className="flex items-center justify-between gap-1.5 border-b pb-2 ${
                                                    yr.isCustomized ? 'border-emerald-200' : 'border-slate-100'
                                                  }">
                                                    <div className="flex items-center gap-1.5">
                                                      <span className="font-black text-slate-900 text-sm">
                                                        Year {yr.yearOfStudy}
                                                      </span>
                                                      <span className="text-[10px] text-slate-500 font-medium">
                                                        (Sem {yr.yearOfStudy * 2 - 1}&{yr.yearOfStudy * 2})
                                                      </span>
                                                    </div>

                                                    <span
                                                      className={`text-[10px] font-black px-2 py-0.5 rounded border uppercase tracking-wider ${
                                                        yr.isCustomized
                                                          ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                                                          : 'bg-slate-100 text-slate-600 border-slate-200'
                                                      }`}
                                                    >
                                                      {yr.isCustomized ? '✓ Configured' : '↳ Inherited'}
                                                    </span>
                                                  </div>

                                                  {/* Marks Breakdown Metric */}
                                                  <div className="space-y-1.5 text-xs">
                                                    <div className="flex items-center justify-between font-mono">
                                                      <span className="text-slate-500 font-medium">CIE + SEE:</span>
                                                      <span className="font-bold text-slate-900">
                                                        {yCfg.maxInternalMarks} Int + {yCfg.maxExternalMarks} Ext
                                                      </span>
                                                    </div>
                                                    <div className="flex items-center justify-between font-mono">
                                                      <span className="text-slate-500 font-medium">Course Total:</span>
                                                      <span className="font-black text-indigo-900">
                                                        {yCfg.maxTotalMarks} Total (Pass &ge; {yCfg.minTotalPassMarks})
                                                      </span>
                                                    </div>
                                                  </div>

                                                  {/* Formula Badge */}
                                                  <div className="p-2 rounded-lg bg-white/90 border border-slate-200/80 text-[11px] space-y-1">
                                                    <span className="text-[9px] font-bold text-slate-400 uppercase tracking-wider block">
                                                      Assessment Formula
                                                    </span>
                                                    <p className="font-mono text-slate-800 font-semibold line-clamp-2" title={formulaDisplay}>
                                                      {formulaDisplay}
                                                    </p>
                                                  </div>

                                                  {/* Card Action Buttons */}
                                                  <div className="flex items-center justify-between gap-1.5 pt-1 border-t border-slate-100">
                                                    {yr.isCustomized && yCfg.id ? (
                                                      <button
                                                        type="button"
                                                        onClick={() => void handleResetToDefault(yCfg)}
                                                        className="text-[11px] text-rose-600 hover:text-rose-800 font-medium hover:underline cursor-pointer"
                                                        title="Reset this year to inherit Course Default"
                                                      >
                                                        Reset
                                                      </button>
                                                    ) : (
                                                      <span className="text-[10px] text-slate-400">
                                                        {yr.inheritedFrom ? `↳ ${yr.inheritedFrom}` : 'Course Default'}
                                                      </span>
                                                    )}

                                                    <div className="flex items-center gap-1.5 ml-auto">
                                                      <button
                                                        type="button"
                                                        onClick={() => handleOpenFormulaBuilder(reg.regulationCode, selectedCourse.courseId, yr.yearOfStudy)}
                                                        className="text-[11px] font-bold text-indigo-700 hover:text-indigo-900 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 px-2 py-1 rounded cursor-pointer transition-colors"
                                                        title="Open in dynamic formula builder"
                                                      >
                                                        Formula
                                                      </button>
                                                      <button
                                                        type="button"
                                                        onClick={() =>
                                                          handleOpenEdit(
                                                            yCfg,
                                                            selectedCourse.courseId,
                                                            selectedCourse.courseName,
                                                            yr.yearOfStudy,
                                                          )
                                                        }
                                                        className="text-[11px] font-bold text-slate-800 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 border border-slate-300 px-2 py-1 rounded cursor-pointer transition-colors"
                                                      >
                                                        Edit
                                                      </button>
                                                    </div>
                                                  </div>
                                                </div>
                                              );
                                            })}
                                          </div>
                                        </div>
                                      );
                                    })()}

                                    {/* YEAR-WISE BREAKDOWN TABLE */}
                                    <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-2xs">
                                      <table className="w-full border-collapse text-left text-xs">
                                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-700 font-semibold">
                                          <tr>
                                            <th className="px-4 py-3">Academic Year of Study</th>
                                            <th className="px-4 py-3">Continuous Internal Evaluation (CIE Formula & Scheme)</th>
                                            <th className="px-4 py-3">External Exam (SEE)</th>
                                            <th className="px-4 py-3">Total Aggregate & Strategy</th>
                                            <th className="px-4 py-3 text-center">Status / Origin</th>
                                            <th className="px-4 py-3 text-right">Actions</th>
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-slate-100">
                                          {selectedCourse.years.map((yr) => {
                                            const yCfg = yr.setting;
                                            const formulaDisplay = yCfg.customFormula || generateFormulaPreview(yCfg.evaluationComponents || [], yCfg.maxInternalMarks);
                                            return (
                                              <tr key={yr.yearOfStudy} className="hover:bg-slate-50/70 transition-colors">
                                                {/* Year Name */}
                                                <td className="px-4 py-3">
                                                  <div className="flex items-center gap-2">
                                                    <span className="font-bold text-slate-900 bg-slate-100 px-2.5 py-1 rounded-md border border-slate-200">
                                                      Year {yr.yearOfStudy}
                                                    </span>
                                                    <span className="text-[11px] text-slate-500 font-medium">
                                                      (Sem {yr.yearOfStudy * 2 - 1} & {yr.yearOfStudy * 2})
                                                    </span>
                                                  </div>
                                                  {yCfg.remarks && (
                                                    <p className="text-[10px] text-slate-400 mt-1 italic">{yCfg.remarks}</p>
                                                  )}
                                                </td>

                                                {/* Internals CIE Formula */}
                                                <td className="px-4 py-3">
                                                  <div className="font-semibold text-slate-900">
                                                    Scale: /{yCfg.maxInternalMarks} Marks
                                                  </div>
                                                  <div className="text-[11px] font-mono font-bold text-indigo-900 bg-indigo-50/70 border border-indigo-100 px-2 py-0.5 rounded mt-1 max-w-sm">
                                                    {formulaDisplay}
                                                  </div>
                                                  <div className="text-[11px] text-slate-500 mt-1">
                                                    Pass Cutoff: <strong className="text-emerald-700">≥ {yCfg.minPassMarks} Marks</strong> ({yCfg.minPassPercentage ?? 40}% Target)
                                                  </div>
                                                </td>

                                                {/* External SEE */}
                                                <td className="px-4 py-3">
                                                  <div className="font-semibold text-slate-900">
                                                    Scale: /{yCfg.maxExternalMarks} Marks
                                                  </div>
                                                  <div className="text-[11px] text-slate-500 mt-0.5">
                                                    Pass Cutoff: <strong className="text-emerald-700">≥ {yCfg.minExternalPassMarks} Marks</strong> ({yCfg.minExternalPassPercentage}% Target)
                                                  </div>
                                                  <div className="text-[11px] text-slate-400 mt-0.5">
                                                    Mandatory Pass: <span className="font-medium text-slate-700">{yCfg.requireExternalPass ? 'Yes' : 'No'}</span>
                                                  </div>
                                                </td>

                                                {/* Total Aggregate */}
                                                <td className="px-4 py-3">
                                                  <div className="font-semibold text-slate-900">
                                                    Course Total: /{yCfg.maxTotalMarks} Total
                                                  </div>
                                                  <div className="text-[11px] text-slate-500 mt-0.5">
                                                    Min Pass: <strong className="text-purple-700">≥ {yCfg.minTotalPassMarks} Marks</strong> ({yCfg.minTotalPassPercentage}% Target)
                                                  </div>
                                                  <div className="text-[10px] text-slate-400 font-mono mt-0.5">
                                                    {yCfg.passStrategy}
                                                  </div>
                                                </td>

                                                {/* Status / Origin */}
                                                <td className="px-4 py-3 text-center">
                                                  {yr.isCustomized ? (
                                                    <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                                                      Year {yr.yearOfStudy} Override
                                                    </span>
                                                  ) : yr.inheritedFrom === 'COURSE' ? (
                                                    <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-bold bg-sky-100 text-sky-800 border border-sky-200">
                                                      Course Default
                                                    </span>
                                                  ) : (
                                                    <span className="inline-flex px-2 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                                                      {reg.regulationCode} Baseline
                                                    </span>
                                                  )}
                                                </td>

                                                {/* Actions */}
                                                <td className="px-4 py-3 text-right">
                                                  <div className="inline-flex items-center gap-1.5">
                                                    {yr.isCustomized && yCfg.id && (
                                                      <button
                                                        type="button"
                                                        onClick={() => void handleResetToDefault(yCfg)}
                                                        className="text-xs text-rose-600 hover:text-rose-800 hover:underline px-2 py-1 font-medium cursor-pointer"
                                                        title="Reset this year back to inherit Course Default"
                                                      >
                                                        Reset
                                                      </button>
                                                    )}
                                                    <Button
                                                      variant="secondary"
                                                      size="sm"
                                                      onClick={() =>
                                                        handleOpenEdit(
                                                          yCfg,
                                                          selectedCourse.courseId,
                                                          selectedCourse.courseName,
                                                          yr.yearOfStudy,
                                                        )
                                                      }
                                                    >
                                                      Configure Year {yr.yearOfStudy}
                                                    </Button>
                                                  </div>
                                                </td>
                                              </tr>
                                            );
                                          })}
                                        </tbody>
                                      </table>
                                    </div>
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </CardBody>
          </Card>
        </div>
      )}

      {/* TAB 2: DYNAMIC ASSESSMENT FORMULA BUILDER & PLAYGROUND */}
      {activeMainTab === 'formula-builder' && (
        <div className="space-y-3">
          {/* TOP COMPACT BAR: TARGET SCOPE + APPROACH TOGGLE + SAVE */}
          <div className="p-3.5 rounded-xl border border-indigo-200 bg-white shadow-2xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Left: Target Scope Summary + Selectors */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="pr-2 border-r border-slate-200">
                  <span className="text-[10px] font-black uppercase tracking-wider text-indigo-700 block">
                    Target Scope
                  </span>
                  <span className="text-xs font-black text-slate-900">
                    {formulaTargetYear
                      ? `${formulaTargetRegCode} › ${data?.regulations.find(r => r.regulationCode === formulaTargetRegCode)?.courses?.find(c => String(c.courseId) === formulaTargetCourseId)?.courseName || 'Course'} › Y${formulaTargetYear}`
                      : formulaTargetCourseId
                      ? `${formulaTargetRegCode} › ${data?.regulations.find(r => r.regulationCode === formulaTargetRegCode)?.courses?.find(c => String(c.courseId) === formulaTargetCourseId)?.courseName || 'Course'} (All Years)`
                      : formulaTargetRegCode === 'GLOBAL_DEFAULT'
                      ? 'Global Default'
                      : `${formulaTargetRegCode} Baseline`}
                    {formulaTargetSubjectType
                      ? ` · ${subjectTypes.find((t) => t.code.toLowerCase() === formulaTargetSubjectType.toLowerCase())?.name || formulaTargetSubjectType}`
                      : ''}
                  </span>
                </div>

                {/* Regulation Select */}
                <select
                  aria-label="Target Regulation"
                  value={formulaTargetRegCode}
                  onChange={(e) => {
                    const nextReg = e.target.value;
                    setFormulaTargetRegCode(nextReg);
                    setFormulaTargetCourseId('');
                    setFormulaTargetYear('');
                    setFormulaSelectedYears([]);
                    let nextSt = formulaTargetSubjectType;
                    if (nextSt && nextReg !== 'GLOBAL_DEFAULT') {
                      const regObj = data?.regulations.find((r) => r.regulationCode === nextReg);
                      const allowed = regObj?.availableSubjectTypes;
                      if (Array.isArray(allowed) && allowed.length > 0 && !allowed.includes(nextSt.toLowerCase())) {
                        nextSt = '';
                        setFormulaTargetSubjectType('');
                      }
                    }
                    loadScopeIntoFormulaBuilder(nextReg, null, null, nextSt || null);
                  }}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-slate-50 font-bold text-slate-900 outline-none focus:border-indigo-500"
                >
                  <option value="GLOBAL_DEFAULT">Global Standard Default</option>
                  {data?.regulations.map((r) => (
                    <option key={r.regulationCode} value={r.regulationCode}>
                      {r.regulationCode} {r.regulationName ? `— ${r.regulationName}` : ''}
                    </option>
                  ))}
                </select>

                {/* Subject Type Select (filtered by regulation) */}
                <select
                  aria-label="Target Subject Type"
                  value={formulaTargetSubjectType}
                  onChange={(e) => {
                    const nextSt = e.target.value;
                    setFormulaTargetSubjectType(nextSt);
                    loadScopeIntoFormulaBuilder(
                      formulaTargetRegCode,
                      formulaTargetCourseId ? parseInt(formulaTargetCourseId, 10) : null,
                      formulaTargetYear ? parseInt(formulaTargetYear, 10) : null,
                      nextSt || null,
                    );
                  }}
                  className="px-2.5 py-1.5 text-xs rounded-lg border border-indigo-200 bg-indigo-50/60 font-bold text-indigo-950 outline-none focus:border-indigo-500"
                  title="Subject types available under the selected regulation"
                >
                  <option value="">All Subject Types (Default)</option>
                  {availableFormulaSubjectTypes.map((t) => {
                    const codeLower = t.code.toLowerCase();
                    const hasOverride =
                      formulaTargetRegCode === 'GLOBAL_DEFAULT'
                        ? data?.globalSubjectTypeSettings?.some(
                            (st) => (st.subjectType || '').toLowerCase() === codeLower,
                          )
                        : data?.regulations
                            .find((r) => r.regulationCode === formulaTargetRegCode)
                            ?.subjectTypeSettings?.some(
                              (st) => (st.subjectType || '').toLowerCase() === codeLower,
                            );
                    return (
                      <option key={t.id} value={codeLower}>
                        {t.name} ({t.code}){hasOverride ? ' ★' : ''}
                      </option>
                    );
                  })}
                </select>

                {/* Course Select */}
                {formulaTargetRegCode !== 'GLOBAL_DEFAULT' && (
                  <select
                    aria-label="Target Course"
                    value={formulaTargetCourseId}
                    onChange={(e) => {
                      const nextCourseId = e.target.value;
                      setFormulaTargetCourseId(nextCourseId);
                      setFormulaTargetYear('');
                      setFormulaSelectedYears([]);
                      loadScopeIntoFormulaBuilder(
                        formulaTargetRegCode,
                        nextCourseId ? parseInt(nextCourseId, 10) : null,
                        null,
                        formulaTargetSubjectType || null,
                      );
                    }}
                    className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-slate-50 font-bold text-slate-900 outline-none focus:border-indigo-500"
                  >
                    <option value="">Regulation-Wide Default</option>
                    {data?.regulations
                      .find((r) => r.regulationCode === formulaTargetRegCode)
                      ?.courses?.map((c) => (
                        <option key={c.courseId} value={String(c.courseId)}>
                          {c.courseName} ({c.totalYears}Y)
                        </option>
                      ))}
                  </select>
                )}

                {/* Year Multi-Select Pills */}
                {formulaTargetCourseId && (
                  <div className="flex flex-wrap items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        setFormulaTargetYear('');
                        setFormulaSelectedYears([]);
                        loadScopeIntoFormulaBuilder(
                          formulaTargetRegCode,
                          parseInt(formulaTargetCourseId, 10),
                          null,
                          formulaTargetSubjectType || null,
                        );
                      }}
                      className={`px-2 py-1 text-[11px] rounded-md font-bold transition-all cursor-pointer ${
                        !formulaTargetYear && formulaSelectedYears.length === 0
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                      }`}
                    >
                      All Years
                    </button>
                    {data?.regulations
                      .find((r) => r.regulationCode === formulaTargetRegCode)
                      ?.courses?.find((c) => String(c.courseId) === formulaTargetCourseId)
                      ?.years.map((y) => {
                        const isSelected =
                          formulaTargetYear === String(y.yearOfStudy) ||
                          formulaSelectedYears.includes(y.yearOfStudy);
                        return (
                          <button
                            key={y.yearOfStudy}
                            type="button"
                            onClick={() => {
                              let next: number[];
                              if (formulaSelectedYears.includes(y.yearOfStudy)) {
                                next = formulaSelectedYears.filter((num) => num !== y.yearOfStudy);
                              } else {
                                next = [...formulaSelectedYears, y.yearOfStudy].sort((a, b) => a - b);
                              }
                              setFormulaSelectedYears(next);
                              if (next.length === 1) {
                                setFormulaTargetYear(String(next[0]));
                                loadScopeIntoFormulaBuilder(
                                  formulaTargetRegCode,
                                  parseInt(formulaTargetCourseId, 10),
                                  next[0],
                                  formulaTargetSubjectType || null,
                                );
                              } else {
                                setFormulaTargetYear('');
                                loadScopeIntoFormulaBuilder(
                                  formulaTargetRegCode,
                                  parseInt(formulaTargetCourseId, 10),
                                  null,
                                  formulaTargetSubjectType || null,
                                );
                              }
                            }}
                            className={`px-2 py-1 text-[11px] rounded-md font-bold transition-all cursor-pointer ${
                              isSelected
                                ? 'bg-indigo-600 text-white'
                                : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                            }`}
                          >
                            Y{y.yearOfStudy}{y.isCustomized ? '★' : ''}
                          </button>
                        );
                      })}
                    <button
                      type="button"
                      onClick={() => {
                        const matched = data?.regulations
                          .find((r) => r.regulationCode === formulaTargetRegCode)
                          ?.courses?.find((c) => String(c.courseId) === formulaTargetCourseId);
                        if (matched) {
                          const remaining = matched.years
                            .filter((y) => y.yearOfStudy > 1)
                            .map((y) => y.yearOfStudy);
                          setFormulaSelectedYears(remaining);
                          setFormulaTargetYear('');
                        }
                      }}
                      className="text-[10px] text-indigo-700 hover:underline px-1 font-bold cursor-pointer"
                    >
                      Y2+
                    </button>
                  </div>
                )}
              </div>

              {/* Right: Compact Approach Switcher + Save Button */}
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 border border-slate-200">
                  {[
                    {
                      id: 'CYCLE_BASED' as const,
                      label: 'Round-Wise',
                      hint: 'Group assessments by round (e.g. Mid 1 + Assign 1, Mid 2 + Assign 2), then pick Best, Average, or 80:20',
                    },
                    {
                      id: 'FLAT_POOL' as const,
                      label: 'All Tests',
                      hint: 'One combined list of all tests & assignments (Average, Sum, or Best N)',
                    },
                    {
                      id: 'BUCKET_BASED' as const,
                      label: 'Group-Wise',
                      hint: 'Separate groups (e.g. Mids + Assignments) calculated and added together',
                    },
                    {
                      id: 'CUSTOM_EXPRESSION' as const,
                      label: 'Write Formula',
                      hint: 'Write or edit your own custom math formula using assessment variables',
                    },
                  ].map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      title={mode.hint}
                      onClick={() => handleSelectArchitecture(mode.id)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-all cursor-pointer ${
                        formulaArchitecture === mode.id
                          ? 'bg-indigo-600 text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>

                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleSaveFormulaFromPlayground()}
                  disabled={savingFormula || !canWrite}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold flex items-center gap-1.5 shadow-2xs cursor-pointer disabled:opacity-50"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M5 13l4 4L19 7" />
                  </svg>
                  {savingFormula ? 'Saving…' : 'Save Formula'}
                </Button>
              </div>
            </div>
          </div>

          {/* SEPARATE SUBJECT-TYPE INTERNAL & EXTERNAL SECTIONS FOR REGULATION */}
          {availableFormulaSubjectTypes.length > 0 && (
            <div className="p-3.5 rounded-xl border border-indigo-200 bg-white shadow-2xs space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-black uppercase tracking-wide text-indigo-950">
                    Subject-Type Level Configuration ({formulaTargetRegCode === 'GLOBAL_DEFAULT' ? 'Global Baseline' : formulaTargetRegCode})
                  </h4>
                  <p className="text-[11px] text-slate-500">
                    Each subject type included in this regulation has its own Internal (CIE) &amp; External (SEE) configuration. Click a type to configure its rules below.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setFormulaTargetSubjectType('');
                    loadScopeIntoFormulaBuilder(
                      formulaTargetRegCode,
                      formulaTargetCourseId ? parseInt(formulaTargetCourseId, 10) : null,
                      formulaTargetYear ? parseInt(formulaTargetYear, 10) : null,
                      null,
                    );
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold border transition-colors cursor-pointer ${
                    !formulaTargetSubjectType
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  All Subject Types (Default)
                </button>
              </div>

              <div
                className={`grid gap-3 ${
                  availableFormulaSubjectTypes.length === 1
                    ? 'grid-cols-1'
                    : availableFormulaSubjectTypes.length === 2
                    ? 'grid-cols-1 md:grid-cols-2'
                    : 'grid-cols-1 md:grid-cols-2 lg:grid-cols-3'
                }`}
              >
                {availableFormulaSubjectTypes.map((t) => {
                  const codeLower = t.code.toLowerCase();
                  const isActive = formulaTargetSubjectType.toLowerCase() === codeLower;
                  const regObj =
                    formulaTargetRegCode === 'GLOBAL_DEFAULT'
                      ? null
                      : data?.regulations.find((r) => r.regulationCode === formulaTargetRegCode);
                  const cIdNum = formulaTargetCourseId ? parseInt(formulaTargetCourseId, 10) : null;
                  const yNum = formulaTargetYear ? parseInt(formulaTargetYear, 10) : null;

                  const stList =
                    formulaTargetRegCode === 'GLOBAL_DEFAULT'
                      ? (data?.globalSubjectTypeSettings || []).filter(
                          (st) => (st.subjectType || '').toLowerCase() === codeLower,
                        )
                      : (regObj?.subjectTypeSettings || []).filter(
                          (st) => (st.subjectType || '').toLowerCase() === codeLower,
                        );

                  const matchedSt =
                    (cIdNum && yNum
                      ? stList.find((st) => Number(st.courseId) === cIdNum && Number(st.yearOfStudy) === yNum)
                      : null) ||
                    (cIdNum ? stList.find((st) => Number(st.courseId) === cIdNum && !st.yearOfStudy) : null) ||
                    stList.find((st) => !st.courseId && !st.yearOfStudy) ||
                    null;

                  const baseRef = regObj || data?.globalDefault;
                  const typeSummary =
                    (formulaTargetCourseId
                      ? regObj?.subjectTypeMarksSummaryByCourse?.[formulaTargetCourseId]?.[codeLower]
                      : undefined) || regObj?.subjectTypeMarksSummary?.[codeLower];
                  const subjectDerivedRef =
                    typeSummary && typeSummary.subjectCount > 0 && (typeSummary.defaultInternalMarks > 0 || typeSummary.defaultExternalMarks > 0)
                      ? {
                          maxInternalMarks: typeSummary.defaultInternalMarks,
                          minPassPercentage: baseRef?.minPassPercentage ?? 40,
                          maxExternalMarks: typeSummary.defaultExternalMarks,
                          minExternalPassPercentage: baseRef?.minExternalPassPercentage ?? 35,
                          maxTotalMarks: typeSummary.defaultInternalMarks + typeSummary.defaultExternalMarks,
                        }
                      : baseRef;

                  const displaySetting = isActive
                    ? {
                        maxInternalMarks: parseFloat(formulaMaxInternal) || 40,
                        minPassPercentage: parseFloat(formulaMinPassPct) || 40,
                        maxExternalMarks: parseFloat(formulaMaxExternal) || 60,
                        minExternalPassPercentage: parseFloat(formulaMinPassExternalPct) || 35,
                        maxTotalMarks: parseFloat(formulaMaxTotal) || 100,
                      }
                    : matchedSt || subjectDerivedRef;

                  return (
                    <div
                      key={t.id}
                      onClick={() => {
                        setFormulaTargetSubjectType(codeLower);
                        loadScopeIntoFormulaBuilder(
                          formulaTargetRegCode,
                          cIdNum,
                          yNum,
                          codeLower,
                        );
                      }}
                      className={`p-3 rounded-xl border transition-all cursor-pointer space-y-2 ${
                        isActive
                          ? 'border-indigo-500 bg-indigo-50/50 ring-2 ring-indigo-500/20 shadow-xs'
                          : 'border-slate-200 bg-slate-50/50 hover:border-indigo-300 hover:bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-black text-slate-900">{t.name}</span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-200/70 text-[10px] font-mono font-bold text-slate-700 uppercase">
                            {t.code}
                          </span>
                          {typeSummary && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setCourseWiseModalInfo({
                                  regCode: formulaTargetRegCode,
                                  subjectTypeCode: codeLower,
                                  subjectTypeName: t.name,
                                });
                              }}
                              title="Click to view course-wise internal & external marks breakdown"
                              className={`px-2 py-0.5 rounded text-[10px] font-bold border transition-colors cursor-pointer ${
                                typeSummary.isUniform
                                  ? 'bg-sky-50 hover:bg-sky-100 text-sky-800 border-sky-200'
                                  : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border-amber-200'
                              }`}
                            >
                              {typeSummary.isUniform
                                ? typeSummary.differsByCourse
                                  ? `${typeSummary.subjectCount} subj · Course-Wise Uniform ↗`
                                  : `${typeSummary.subjectCount} subj · Uniform ↗`
                                : `${typeSummary.subjectCount} subj · Same-Course Mixed ↗`}
                            </button>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {matchedSt ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                              Custom Configured
                            </span>
                          ) : typeSummary && !typeSummary.isUniform ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                              Check Mixed Marks
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-100 text-slate-600 border border-slate-200">
                              {typeSummary ? 'Auto from Subjects' : 'Inherits Baseline'}
                            </span>
                          )}
                          {isActive && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-600 text-white">
                              Editing
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-2 text-[11px]">
                        <div className="p-2 rounded-lg bg-white border border-indigo-100">
                          <span className="block text-[9px] font-bold uppercase text-indigo-700">1. Internal (CIE)</span>
                          <span className="font-black text-slate-900">
                            {displaySetting?.maxInternalMarks ?? 40}M
                          </span>{' '}
                          <span className="text-slate-500">({displaySetting?.minPassPercentage ?? 40}%)</span>
                        </div>
                        <div className="p-2 rounded-lg bg-white border border-emerald-100">
                          <span className="block text-[9px] font-bold uppercase text-emerald-700">2. External (SEE)</span>
                          <span className="font-black text-slate-900">
                            {displaySetting?.maxExternalMarks ?? 60}M
                          </span>{' '}
                          <span className="text-slate-500">({displaySetting?.minExternalPassPercentage ?? 35}%)</span>
                        </div>
                        <div className="p-2 rounded-lg bg-white border border-purple-100">
                          <span className="block text-[9px] font-bold uppercase text-purple-700">Total Scale</span>
                          <span className="font-black text-slate-900">
                            {displaySetting?.maxTotalMarks ?? 100}M
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Mixed Subject Marks Alert & Subject Breakdown (Same-Course Differences Only) */}
              {(() => {
                if (!formulaTargetSubjectType || formulaTargetRegCode === 'GLOBAL_DEFAULT') return null;
                const regObj = data?.regulations.find((r) => r.regulationCode === formulaTargetRegCode);
                const codeLower = formulaTargetSubjectType.toLowerCase();
                const summary =
                  (formulaTargetCourseId
                    ? regObj?.subjectTypeMarksSummaryByCourse?.[formulaTargetCourseId]?.[codeLower]
                    : undefined) || regObj?.subjectTypeMarksSummary?.[codeLower];
                if (!summary || summary.isUniform) return null;

                const diffSections =
                  !formulaTargetCourseId && summary.sameCourseDiffCourses && summary.sameCourseDiffCourses.length > 0
                    ? summary.sameCourseDiffCourses
                    : [{ courseId: null, courseName: '', markGroups: summary.markGroups }];

                return (
                  <div className="p-3 rounded-xl border border-amber-300 bg-amber-50/70 space-y-3 text-xs">
                    <div>
                      <span className="font-black text-amber-950">
                        Same-course mark differences detected for {summary.subjectType.toUpperCase()} in {formulaTargetRegCode}
                      </span>
                      <p className="text-[11px] text-amber-800">
                        Only courses where subjects within the same course have different marks are listed below.
                      </p>
                    </div>
                    {diffSections.map((section, sIdx) => (
                      <div key={section.courseId ?? `sec_${sIdx}`} className="space-y-2">
                        {section.courseName && (
                          <div className="text-[11px] font-black text-amber-950 uppercase tracking-wide">
                            Course: {section.courseName} ({section.markGroups.length} patterns)
                          </div>
                        )}
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          {section.markGroups.map((grp, gIdx) => (
                            <div
                              key={`${grp.internalMarks}-${grp.externalMarks}-${gIdx}`}
                              className="p-2.5 rounded-lg bg-white border border-amber-200 space-y-1.5"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-bold text-slate-900">
                                  {grp.internalMarks} Int + {grp.externalMarks} Ext = {grp.totalMarks || grp.internalMarks + grp.externalMarks} Total
                                  <span className="ml-1.5 text-[10px] font-semibold text-slate-500">
                                    ({grp.count} subject{grp.count === 1 ? '' : 's'})
                                  </span>
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setFormulaMaxInternal(String(grp.internalMarks));
                                    setFormulaMaxExternal(String(grp.externalMarks));
                                    const tot = grp.internalMarks + grp.externalMarks;
                                    setFormulaMaxTotal(String(tot));
                                    const extPct = parseFloat(formulaMinPassExternalPct) || 35;
                                    const totPct = parseFloat(formulaMinPassTotalPct) || 40;
                                    setFormulaMinPassExternal(String(Math.round((grp.externalMarks * extPct) / 100)));
                                    setFormulaMinPassTotal(String(Math.round((tot * totPct) / 100)));
                                  }}
                                  className="px-2 py-0.5 rounded bg-amber-100 hover:bg-amber-200 text-amber-950 text-[10px] font-bold border border-amber-300 cursor-pointer"
                                >
                                  Apply {grp.internalMarks}/{grp.externalMarks}
                                </button>
                              </div>
                              <div className="max-h-28 overflow-y-auto space-y-1 pr-1">
                                {grp.subjects.map((sub) => (
                                  <div
                                    key={sub.id}
                                    className="flex items-center justify-between gap-2 text-[11px] text-slate-700 bg-slate-50 px-2 py-0.5 rounded border border-slate-100"
                                  >
                                    <span className="truncate">
                                      <strong className="font-mono text-slate-900">{sub.code}</strong> — {sub.name}
                                    </span>
                                    <span className="shrink-0 font-mono text-[10px] text-slate-600">
                                      {sub.internalMarks}+{sub.externalMarks}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>
          )}

          {/* SINGLE-EYE-VIEW 2-COLUMN WORKSPACE */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
            {/* LEFT COLUMN (7/12): DYNAMIC INTERNAL & EXTERNAL CONFIGURATION */}
            <div className="xl:col-span-7 space-y-3">
              {/* 1. DYNAMIC INTERNAL ASSESSMENT CARD */}
              <div className="p-4 rounded-xl border border-indigo-200 bg-white space-y-3 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-100">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-black text-slate-900 uppercase tracking-wide">
                      1. Internal (CIE) Dynamic Setup
                    </span>
                    <span className="text-[11px] font-mono font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200">
                      /{formulaMaxInternal}M
                    </span>
                    {/* Regulation-wise Subject Type quick pills inside Internal Setup */}
                    <div className="inline-flex flex-wrap items-center gap-1 pl-1">
                      <button
                        type="button"
                        onClick={() => {
                          setFormulaTargetSubjectType('');
                          loadScopeIntoFormulaBuilder(
                            formulaTargetRegCode,
                            formulaTargetCourseId ? parseInt(formulaTargetCourseId, 10) : null,
                            formulaTargetYear ? parseInt(formulaTargetYear, 10) : null,
                            null,
                          );
                        }}
                        className={`px-2 py-0.5 rounded text-[10px] font-bold border transition-colors cursor-pointer ${
                          !formulaTargetSubjectType
                            ? 'bg-indigo-600 text-white border-indigo-600'
                            : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        All Types
                      </button>
                      {availableFormulaSubjectTypes.map((t) => {
                        const codeLower = t.code.toLowerCase();
                        const active = formulaTargetSubjectType.toLowerCase() === codeLower;
                        return (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => {
                              setFormulaTargetSubjectType(codeLower);
                              loadScopeIntoFormulaBuilder(
                                formulaTargetRegCode,
                                formulaTargetCourseId ? parseInt(formulaTargetCourseId, 10) : null,
                                formulaTargetYear ? parseInt(formulaTargetYear, 10) : null,
                                codeLower,
                              );
                            }}
                            className={`px-2 py-0.5 rounded text-[10px] font-bold border transition-colors cursor-pointer ${
                              active
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                            }`}
                          >
                            {t.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {/* Scale & Cutoff inline */}
                    <div className="flex items-center gap-1 text-[11px]">
                      <span className="text-slate-500 font-bold">Max:</span>
                      <input
                        type="number"
                        value={formulaMaxInternal}
                        onChange={(e) => setFormulaMaxInternal(e.target.value)}
                        className="w-12 px-1.5 py-0.5 text-center font-black rounded border border-slate-300 text-indigo-900"
                      />
                    </div>
                    <div className="flex items-center gap-1 text-[11px]">
                      <span className="text-slate-500 font-bold">Pass%:</span>
                      <input
                        type="number"
                        value={formulaMinPassPct}
                        onChange={(e) => setFormulaMinPassPct(e.target.value)}
                        className="w-12 px-1.5 py-0.5 text-center font-black rounded border border-slate-300 text-slate-900"
                      />
                    </div>

                    {formulaArchitecture === 'BUCKET_BASED' && (
                      <Button size="sm" variant="secondary" onClick={handleAddFormulaTabComponent} className="text-[11px] font-bold py-1 px-2">
                        + Component
                      </Button>
                    )}
                    {formulaArchitecture === 'CYCLE_BASED' && (
                      <Button size="sm" variant="secondary" onClick={handleAddCycle} className="text-[11px] font-bold py-1 px-2 bg-indigo-50 text-indigo-900 border-indigo-200">
                        + Cycle
                      </Button>
                    )}
                    {formulaArchitecture === 'FLAT_POOL' && (
                      <Button size="sm" variant="secondary" onClick={handleAddFlatItem} className="text-[11px] font-bold py-1 px-2 bg-indigo-50 text-indigo-900 border-indigo-200">
                        + Item
                      </Button>
                    )}
                  </div>
                </div>

                {/* VIEW 1: PERIODIC CYCLES (COMPACT) */}
                {formulaArchitecture === 'CYCLE_BASED' && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {formulaCycles.map((cycle, cIdx) => (
                        <div key={cycle.id || cIdx} className="p-3 rounded-lg border border-slate-200 bg-slate-50/60 space-y-2">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="w-5 h-5 rounded-full bg-indigo-600 text-white text-[10px] font-black flex items-center justify-center shrink-0">
                              {cIdx + 1}
                            </span>
                            <input
                              type="text"
                              value={cycle.name}
                              onChange={(e) => handleUpdateCycle(cIdx, 'name', e.target.value)}
                              className="font-bold text-xs text-slate-900 bg-white px-2 py-1 rounded border border-slate-300 flex-1 min-w-0 outline-none focus:border-indigo-500"
                              placeholder="Cycle Name"
                            />
                            <select
                              value={cycle.combinationRule || 'AVERAGE'}
                              onChange={(e) => handleUpdateCycle(cIdx, 'combinationRule', e.target.value)}
                              className="px-1.5 py-1 rounded border border-slate-300 bg-white font-bold text-slate-700 text-[11px] outline-none"
                              title="Inside-Cycle Combination Rule"
                            >
                              <option value="AVERAGE">Avg</option>
                              <option value="SUM">Sum</option>
                              <option value="WEIGHTED">Weighted</option>
                            </select>
                            {formulaCycles.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleDeleteCycle(cIdx)}
                                className="text-slate-400 hover:text-rose-600 px-1 cursor-pointer text-xs font-bold"
                                title="Delete Cycle"
                              >
                                &times;
                              </button>
                            )}
                          </div>

                          {/* Mandatory / Notification vs Academic Portal Auto-Upload Checklist */}
                          <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-white border border-slate-200/90">
                            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                              <input
                                type="checkbox"
                                checked={cycle.mandatory !== false}
                                onChange={(e) => handleUpdateCycle(cIdx, 'mandatory', e.target.checked)}
                                className="h-3.5 w-3.5 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                              />
                              <span className="text-[11px] font-bold text-slate-800">
                                Mandatory
                              </span>
                            </label>
                            {cycle.mandatory !== false ? (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200"
                                title="An Internal Examination Notification is required for this cycle"
                              >
                                Internal Notification Needed
                              </span>
                            ) : (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200"
                                title="No notification needed — marks uploading is shown on the Academic Portal automatically"
                              >
                                Academic Portal Auto-Upload
                              </span>
                            )}
                          </div>

                          <div className="space-y-1.5">
                            {(cycle.assessments || []).map((item: CycleAssessmentItem, itemIdx: number) => (
                              <div key={item.id || itemIdx} className="flex items-center gap-1.5 text-xs">
                                <input
                                  type="text"
                                  value={item.name}
                                  onChange={(e) => handleUpdateCycleAssessment(cIdx, itemIdx, 'name', e.target.value)}
                                  placeholder="Assessment"
                                  className="font-semibold text-[11px] text-slate-900 bg-white px-2 py-1 rounded border border-slate-200 flex-1 min-w-0 outline-none"
                                />
                                <input
                                  type="text"
                                  value={item.code}
                                  onChange={(e) => handleUpdateCycleAssessment(cIdx, itemIdx, 'code', e.target.value.toUpperCase())}
                                  placeholder="Code"
                                  className="font-mono text-[11px] font-bold text-slate-600 bg-white px-1.5 py-1 rounded border border-slate-200 w-16 outline-none text-center"
                                />
                                <input
                                  type="number"
                                  min={1}
                                  max={100}
                                  value={item.maxMarks}
                                  onChange={(e) => handleUpdateCycleAssessment(cIdx, itemIdx, 'maxMarks', parseFloat(e.target.value) || 10)}
                                  className="w-12 px-1 py-1 rounded border border-slate-200 bg-white font-bold text-slate-900 text-center text-[11px]"
                                />
                                <span className="text-[10px] text-slate-400 font-bold">M</span>
                                {(cycle.assessments || []).length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteCycleAssessment(cIdx, itemIdx)}
                                    className="text-slate-300 hover:text-rose-600 px-0.5 cursor-pointer"
                                  >
                                    &times;
                                  </button>
                                )}
                              </div>
                            ))}
                            <button
                              type="button"
                              onClick={() => handleAddCycleAssessment(cIdx)}
                              className="text-[11px] text-indigo-700 hover:underline font-bold cursor-pointer"
                            >
                              + Add Assessment Item
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Slim Inter-Cycle Aggregation Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-indigo-50/50 border border-indigo-200 text-xs">
                      <span className="text-[11px] font-black text-indigo-950 uppercase">Combine Cycles Using:</span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {[
                          { id: 'BEST_1' as const, label: 'Best Single Cycle' },
                          { id: 'AVERAGE' as const, label: 'Average of Cycles' },
                          { id: 'WEIGHTED_80_20' as const, label: '80% Best + 20% Other' },
                          { id: 'SCALED_SUM' as const, label: 'Scale Total to Max' },
                        ].map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setFormulaCycleAggregation((p: CycleAggregationConfig) => ({ ...p, rule: opt.id }))}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer transition-all ${
                              formulaCycleAggregation.rule === opt.id
                                ? 'bg-indigo-600 text-white shadow-2xs'
                                : 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-50'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Cycle Notification & Academic Portal Summary */}
                    <div className="flex flex-wrap items-center gap-3 px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-[11px]">
                      <span className="text-slate-600">
                        <strong className="text-amber-800">Notification Needed ({formulaCycles.filter((c) => c.mandatory !== false).length}):</strong>{' '}
                        {formulaCycles.filter((c) => c.mandatory !== false).map((c) => c.name).join(', ') || 'None'}
                      </span>
                      <span className="text-slate-300">|</span>
                      <span className="text-slate-600">
                        <strong className="text-emerald-800">Academic Portal Auto-Upload ({formulaCycles.filter((c) => c.mandatory === false).length}):</strong>{' '}
                        {formulaCycles.filter((c) => c.mandatory === false).map((c) => c.name).join(', ') || 'None'}
                      </span>
                    </div>
                  </div>
                )}

                {/* VIEW 2: FLAT ASSESSMENT POOL (COMPACT) */}
                {formulaArchitecture === 'FLAT_POOL' && (
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-700 text-[11px]">Pool Rule:</span>
                        <select
                          value={formulaFlatRule}
                          onChange={(e) => setFormulaFlatRule(e.target.value as any)}
                          className="px-2 py-1 rounded border border-slate-300 bg-white font-bold text-slate-900 text-xs"
                        >
                          <option value="AVERAGE_ALL">Average of All Items</option>
                          <option value="SUM_ALL">Sum of All Items</option>
                          <option value="SCALED_SUM">Scale Total to Max (e.g. 100 ➔ 40)</option>
                          <option value="BEST_N">Best N of Items</option>
                        </select>
                      </div>
                      {formulaFlatRule === 'BEST_N' && (
                        <div className="flex items-center gap-1.5 text-xs">
                          <span className="font-bold text-slate-600">Top:</span>
                          <input
                            type="number"
                            min={1}
                            max={formulaFlatItems.length}
                            value={formulaFlatBestCount}
                            onChange={(e) => setFormulaFlatBestCount(parseInt(e.target.value, 10) || 1)}
                            className="w-12 px-1.5 py-0.5 rounded border border-slate-300 font-bold text-center"
                          />
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                      {formulaFlatItems.map((item, idx) => (
                        <div key={item.id || idx} className="p-2.5 rounded-lg border border-slate-200 bg-slate-50/50 space-y-1.5">
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={item.name}
                              onChange={(e) => handleUpdateFlatItem(idx, 'name', e.target.value)}
                              className="font-bold text-xs text-slate-900 bg-white px-2 py-1 rounded border border-slate-300 flex-1 min-w-0 outline-none"
                              placeholder="Name"
                            />
                            {formulaFlatItems.length > 1 && (
                              <button
                                type="button"
                                onClick={() => handleDeleteFlatItem(idx)}
                                className="text-slate-400 hover:text-rose-600 px-1 cursor-pointer"
                              >
                                &times;
                              </button>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 text-[11px]">
                            <input
                              type="text"
                              value={item.code}
                              onChange={(e) => handleUpdateFlatItem(idx, 'code', e.target.value.toUpperCase())}
                              className="flex-1 px-2 py-0.5 rounded border border-slate-200 bg-white font-mono font-bold text-slate-700"
                            />
                            <input
                              type="number"
                              min={1}
                              max={100}
                              value={item.maxMarks}
                              onChange={(e) => handleUpdateFlatItem(idx, 'maxMarks', parseFloat(e.target.value) || 10)}
                              className="w-14 px-1.5 py-0.5 rounded border border-slate-200 bg-white font-bold text-slate-900 text-center"
                            />
                            <span className="text-slate-400 font-bold">M</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* VIEW 3: COMPONENT BUCKETS (COMPACT) */}
                {formulaArchitecture === 'BUCKET_BASED' && (
                  <div className="space-y-2.5">
                    {formulaComponents.map((comp, idx) => (
                      <div key={comp.id || idx} className="p-2.5 rounded-lg border border-slate-200 bg-slate-50/50 flex flex-wrap items-center gap-2 text-xs">
                        <input
                          type="text"
                          value={comp.name}
                          onChange={(e) => handleUpdateFormulaTabComponent(idx, 'name', e.target.value)}
                          placeholder="Component"
                          className="font-bold text-xs text-slate-900 bg-white px-2 py-1 rounded border border-slate-300 flex-1 min-w-[130px] outline-none"
                        />
                        <input
                          type="text"
                          value={comp.code}
                          onChange={(e) => handleUpdateFormulaTabComponent(idx, 'code', e.target.value.toUpperCase())}
                          placeholder="Code"
                          className="font-mono text-xs font-bold text-slate-600 bg-white px-2 py-1 rounded border border-slate-300 w-20 outline-none text-center"
                        />
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] font-bold text-slate-500">Qty:</span>
                          <input
                            type="number"
                            min={1}
                            max={10}
                            value={comp.count}
                            onChange={(e) => handleUpdateFormulaTabComponent(idx, 'count', parseInt(e.target.value, 10) || 1)}
                            className="w-12 px-1.5 py-1 rounded border border-slate-300 bg-white font-bold text-center"
                          />
                        </div>
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] font-bold text-slate-500">Max:</span>
                          <input
                            type="number"
                            min={1}
                            max={100}
                            value={comp.maxMarksPerInstance}
                            onChange={(e) => handleUpdateFormulaTabComponent(idx, 'maxMarksPerInstance', parseFloat(e.target.value) || 30)}
                            className="w-12 px-1.5 py-1 rounded border border-slate-300 bg-white font-bold text-center"
                          />
                        </div>
                        <select
                          value={comp.aggregationRule}
                          onChange={(e) => handleUpdateFormulaTabComponent(idx, 'aggregationRule', e.target.value as any)}
                          className="px-2 py-1 rounded border border-slate-300 bg-white font-bold text-slate-800 text-[11px]"
                        >
                          <option value="AVERAGE_ALL">Avg All</option>
                          <option value="BEST_N">Best N</option>
                          <option value="WEIGHTED">80:20</option>
                          <option value="SUM_ALL">Sum</option>
                        </select>
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] font-bold text-indigo-700">Scale:</span>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={comp.scaledMaxMarks}
                            onChange={(e) => handleUpdateFormulaTabComponent(idx, 'scaledMaxMarks', parseFloat(e.target.value) || 0)}
                            className="w-12 px-1.5 py-1 rounded border border-indigo-300 bg-white font-black text-indigo-900 text-center"
                          />
                        </div>
                        {formulaComponents.length > 1 && (
                          <button
                            type="button"
                            onClick={() => handleDeleteFormulaTabComponent(idx)}
                            className="text-slate-400 hover:text-rose-600 px-1 cursor-pointer font-bold"
                          >
                            &times;
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* VIEW 4: CUSTOM MATH FORMULA (COMPACT) */}
                {formulaArchitecture === 'CUSTOM_EXPRESSION' && (
                  <div className="space-y-2.5">
                    {/* Compact Variables Bar */}
                    <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-black text-slate-700 uppercase">Variables (click to insert):</span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={handleResetDefaultVariables}
                            className="text-[10px] font-bold text-slate-600 hover:text-slate-900 bg-white border border-slate-300 px-2 py-0.5 rounded cursor-pointer"
                          >
                            Reset
                          </button>
                          <button
                            type="button"
                            onClick={() => setIsAddingCustomVar(!isAddingCustomVar)}
                            className="text-[10px] font-bold text-white bg-indigo-600 hover:bg-indigo-700 px-2 py-0.5 rounded cursor-pointer"
                          >
                            {isAddingCustomVar ? 'Cancel' : '+ New Variable'}
                          </button>
                        </div>
                      </div>

                      {isAddingCustomVar && (
                        <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 p-2 bg-white rounded-lg border border-indigo-300">
                          <input
                            type="text"
                            value={newVarCode}
                            onChange={(e) => setNewVarCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ''))}
                            placeholder="Code (e.g. QUIZ1)"
                            className="px-2 py-1 text-xs font-mono font-bold rounded border border-slate-300 outline-none"
                          />
                          <input
                            type="text"
                            value={newVarName}
                            onChange={(e) => setNewVarName(e.target.value)}
                            placeholder="Display Name"
                            className="px-2 py-1 text-xs font-semibold rounded border border-slate-300 outline-none"
                          />
                          <input
                            type="number"
                            min={1}
                            max={100}
                            value={newVarMaxMarks}
                            onChange={(e) => setNewVarMaxMarks(e.target.value)}
                            placeholder="Max Marks"
                            className="px-2 py-1 text-xs font-bold rounded border border-slate-300 outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => handleAddCustomVariable()}
                            className="px-3 py-1 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 rounded cursor-pointer"
                          >
                            Add
                          </button>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-1.5">
                        {formulaCustomVariables.map((v) => {
                          const isUsed = formulaValidation.detectedVariables.includes(v.code.toUpperCase());
                          return (
                            <div
                              key={v.id}
                              className={`inline-flex items-center rounded-md bg-white shadow-2xs overflow-hidden border ${
                                isUsed ? 'border-emerald-300' : 'border-amber-300 border-dashed'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => setFormulaCustomExpression((p) => (p.trim() ? `${p} + ${v.code}` : v.code))}
                                className="px-2 py-0.5 font-mono font-bold text-indigo-900 hover:bg-indigo-50 text-[11px] cursor-pointer flex items-center gap-1"
                                title={`${v.name} (Max ${v.maxMarks}M) — ${isUsed ? 'Used in formula' : 'Unused: click to insert'}`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${isUsed ? 'bg-emerald-500' : 'bg-amber-400'}`}
                                />
                                +{v.code} <span className="text-slate-400 font-normal">({v.maxMarks}M)</span>
                                <span className={`text-[9px] font-sans font-black px-1 rounded ${
                                  isUsed ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                                }`}>
                                  {isUsed ? 'Used' : 'Unused'}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteCustomVariable(v.id)}
                                className="px-1.5 py-0.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 text-[11px] font-bold cursor-pointer border-l border-slate-100"
                                title={`Remove ${v.code}`}
                              >
                                &times;
                              </button>
                            </div>
                          );
                        })}
                        {['MAX(, )', 'MIN(, )', 'AVG(, )', 'ROUND()'].map((fn) => (
                          <button
                            key={fn}
                            type="button"
                            onClick={() => setFormulaCustomExpression((p) => p + ' ' + fn)}
                            className="px-2 py-0.5 rounded bg-slate-100 border border-slate-300 hover:border-indigo-400 font-mono text-[11px] font-bold text-slate-700 cursor-pointer"
                          >
                            +{fn}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold text-slate-700">Enter / Edit Mathematical Formula:</span>
                        <button
                          type="button"
                          onClick={() => void handleValidateFormulaServer()}
                          disabled={validatingFormula}
                          className="text-[11px] font-bold px-2.5 py-1 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer shadow-2xs disabled:opacity-50"
                        >
                          {validatingFormula ? 'Validating…' : '✓ Validate Formula'}
                        </button>
                      </div>
                      <textarea
                        rows={2}
                        value={formulaCustomExpression}
                        onChange={(e) => setFormulaCustomExpression(e.target.value)}
                        className={`w-full p-2.5 font-mono text-xs font-bold text-slate-900 bg-white rounded-lg border outline-none focus:ring-2 ${
                          formulaValidation.valid
                            ? 'border-emerald-300 focus:ring-emerald-300'
                            : 'border-rose-300 focus:ring-rose-300'
                        }`}
                        placeholder="e.g. 0.8 * MAX((MID1 + ASGN1)/2, (MID2 + ASGN2)/2) + 0.2 * MIN((MID1 + ASGN1)/2, (MID2 + ASGN2)/2)"
                      />
                    </div>

                    {/* Compact Live Validation & Taken Component Usage Strip */}
                    <div className={`px-3 py-2 rounded-lg border text-[11px] space-y-1 ${
                      formulaValidation.valid
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-rose-50 border-rose-200 text-rose-900'
                    }`}>
                      {formulaValidation.valid ? (
                        <>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold">
                              ✓ Valid Expression &bull; Using {formulaValidation.detectedVariables.length}/{formulaCustomVariables.length} Components ({formulaValidation.detectedVariables.join(', ') || 'None'})
                            </span>
                            <span className="font-mono font-black bg-white px-2 py-0.5 rounded border border-emerald-300">
                              Dry-Run: {formulaValidation.sampleResult} / {formulaMaxInternal}M
                            </span>
                          </div>
                          {formulaValidation.unusedVariables.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 text-amber-800 bg-amber-50/90 px-2 py-1 rounded border border-amber-200">
                              <span className="font-bold">⚠ Unused Components:</span>
                              {formulaValidation.unusedVariables.map((u) => (
                                <button
                                  key={u}
                                  type="button"
                                  onClick={() => setFormulaCustomExpression((p) => (p.trim() ? `${p} + ${u}` : u))}
                                  className="px-1.5 py-0.2 rounded bg-white border border-amber-300 hover:bg-amber-100 font-mono font-bold text-[10px] cursor-pointer"
                                  title={`Insert ${u} into formula`}
                                >
                                  +{u}
                                </button>
                              ))}
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                          <span className="font-bold font-mono">{formulaValidation.error}</span>
                          {formulaValidation.unknownTokens.map((tok) => (
                            <button
                              key={tok}
                              type="button"
                              onClick={() => handleAddCustomVariable(tok, tok, 20)}
                              className="px-2 py-0.5 rounded bg-rose-600 text-white font-bold text-[10px] cursor-pointer"
                            >
                              + Add &apos;{tok}&apos;
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {/* Generated Formula Preview Strip + Enter/Edit Action */}
                <div className="px-3 py-2 rounded-lg bg-indigo-50/60 border border-indigo-200 text-[11px] flex items-center justify-between gap-2">
                  <div className="font-mono font-bold text-indigo-950 truncate" title={generateFormulaPreview(
                    formulaArchitecture === 'CYCLE_BASED'
                      ? { architecture: 'CYCLE_BASED', cycles: formulaCycles, cycleAggregation: formulaCycleAggregation }
                      : formulaArchitecture === 'FLAT_POOL'
                      ? { architecture: 'FLAT_POOL', flatItems: formulaFlatItems, flatRule: formulaFlatRule, flatBestCount: formulaFlatBestCount }
                      : formulaArchitecture === 'CUSTOM_EXPRESSION'
                      ? { architecture: 'CUSTOM_EXPRESSION', customExpression: formulaCustomExpression, flatItems: formulaFlatItems }
                      : formulaComponents,
                    parseFloat(formulaMaxInternal) || 40
                  )}>
                    <span className="text-indigo-700 uppercase font-sans font-black mr-1.5">Formula:</span>
                    {generateFormulaPreview(
                      formulaArchitecture === 'CYCLE_BASED'
                        ? { architecture: 'CYCLE_BASED', cycles: formulaCycles, cycleAggregation: formulaCycleAggregation }
                        : formulaArchitecture === 'FLAT_POOL'
                        ? { architecture: 'FLAT_POOL', flatItems: formulaFlatItems, flatRule: formulaFlatRule, flatBestCount: formulaFlatBestCount }
                        : formulaArchitecture === 'CUSTOM_EXPRESSION'
                        ? { architecture: 'CUSTOM_EXPRESSION', customExpression: formulaCustomExpression, flatItems: formulaFlatItems }
                        : formulaComponents,
                      parseFloat(formulaMaxInternal) || 40
                    )}
                  </div>
                  {formulaArchitecture !== 'CUSTOM_EXPRESSION' && (
                    <button
                      type="button"
                      onClick={handleEditAsCustomFormula}
                      className="shrink-0 px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white font-sans font-bold text-[11px] cursor-pointer shadow-2xs"
                    >
                      ✏️ Enter / Edit Formula
                    </button>
                  )}
                </div>
              </div>

              {/* 2. EXTERNAL (SEE) & OVERALL PASS RULES CARD (COMPACT) */}
              <div className="p-4 rounded-xl border border-emerald-200 bg-white space-y-3 shadow-2xs">
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-black text-slate-900 uppercase tracking-wide">
                      2. External (SEE) &amp; Aggregate Pass Rules
                    </span>
                    <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                      {formulaTargetSubjectType
                        ? availableFormulaSubjectTypes.find((t) => t.code.toLowerCase() === formulaTargetSubjectType.toLowerCase())?.name || formulaTargetSubjectType
                        : 'All Subject Types'}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono font-bold px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                    /{formulaMaxInternal} CIE + /{formulaMaxExternal} SEE = /{formulaMaxTotal} Total
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2.5 text-xs">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Ext Max (SEE)</label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={formulaMaxExternal}
                      onChange={(e) => handleFormulaMaxExternalChange(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 font-bold text-slate-900 text-center"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Ext Pass %</label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="any"
                      value={formulaMinPassExternalPct}
                      onChange={(e) => handleFormulaExternalPassPctChange(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 font-bold text-slate-900 text-center"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Ext Min Marks</label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="any"
                      value={formulaMinPassExternal}
                      onChange={(e) => handleFormulaExternalMarksChange(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 font-bold text-slate-900 text-center"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Total Scale</label>
                    <div className="w-full px-2 py-1.5 rounded-lg bg-slate-100 border border-slate-200 font-black text-slate-900 text-center font-mono">
                      {formulaMaxTotal}M
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Total Pass %</label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="any"
                      value={formulaMinPassTotalPct}
                      onChange={(e) => setFormulaMinPassTotalPct(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 font-bold text-slate-900 text-center"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Total Min Marks</label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step="any"
                      value={formulaMinPassTotal}
                      onChange={(e) => setFormulaMinPassTotal(e.target.value)}
                      className="w-full px-2 py-1.5 rounded-lg border border-slate-300 font-bold text-slate-900 text-center"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-bold text-slate-500 uppercase mr-1">Pass Strategy:</span>
                    {PASS_STRATEGIES.map((s) => (
                      <button
                        key={s.value}
                        type="button"
                        onClick={() => setFormulaPassStrategy(s.value)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-bold cursor-pointer transition-all ${
                          formulaPassStrategy === s.value
                            ? 'bg-purple-600 text-white shadow-2xs'
                            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                        }`}
                        title={s.description}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>

                  <label className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formulaRequireExternalPass}
                      onChange={(e) => setFormulaRequireExternalPass(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    Mandatory SEE &ge; {formulaMinPassExternal}M
                  </label>
                </div>
              </div>
            </div>

            {/* RIGHT COLUMN (5/12): SINGLE-EYE LIVE SIMULATOR & OUTCOME */}
            <div className="xl:col-span-5 xl:sticky xl:top-4 space-y-3">
              <div className="p-4 rounded-xl border border-sky-200 bg-linear-to-b from-sky-50/40 via-white to-indigo-50/30 space-y-3.5 shadow-2xs">
                {/* Header + Overall Pass Badge */}
                <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-sky-200/70">
                  <div>
                    <span className="text-[10px] font-black uppercase tracking-wider text-sky-800 block">
                      Live Formula Simulator
                    </span>
                    <p className="text-[11px] text-slate-500">
                      Edit marks below to verify instant calculation
                    </p>
                  </div>
                  <span
                    className={`text-xs font-black px-3 py-1 rounded-full border shadow-2xs ${
                      formulaPlaygroundResult.total.overallPass
                        ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                        : 'bg-rose-100 text-rose-800 border-rose-300'
                    }`}
                  >
                    {formulaPlaygroundResult.total.overallPass ? '✓ PASS' : '✕ FAIL'}
                  </span>
                </div>

                {/* 3-Step Score Summary Strip */}
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="p-2.5 rounded-lg bg-sky-50 border border-sky-200">
                    <span className="text-[10px] font-bold text-sky-800 uppercase block">Internal</span>
                    <span className="font-mono font-black text-slate-900 text-base">
                      {formulaPlaygroundResult.finalMarks}
                      <span className="text-[11px] text-slate-500 font-normal">/{formulaPlaygroundResult.targetMax}</span>
                    </span>
                    <span className={`block text-[9px] font-black mt-0.5 ${formulaPlaygroundResult.isPass ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {formulaPlaygroundResult.isPass ? 'PASS' : 'FAIL'} (&ge;{formulaPlaygroundResult.minPass}M)
                    </span>
                  </div>

                  <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200">
                    <span className="text-[10px] font-bold text-emerald-800 uppercase block">External</span>
                    <span className="font-mono font-black text-slate-900 text-base">
                      {formulaPlaygroundResult.external.marks}
                      <span className="text-[11px] text-slate-500 font-normal">/{formulaPlaygroundResult.external.max}</span>
                    </span>
                    <span className={`block text-[9px] font-black mt-0.5 ${formulaPlaygroundResult.external.isPass ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {formulaPlaygroundResult.external.isPass ? 'PASS' : 'FAIL'} (&ge;{formulaPlaygroundResult.external.minPass}M)
                    </span>
                  </div>

                  <div className="p-2.5 rounded-lg bg-purple-50 border border-purple-200">
                    <span className="text-[10px] font-bold text-purple-800 uppercase block">Total</span>
                    <span className="font-mono font-black text-purple-950 text-base">
                      {formulaPlaygroundResult.total.marks}
                      <span className="text-[11px] text-slate-500 font-normal">/{formulaPlaygroundResult.total.max}</span>
                    </span>
                    <span className={`block text-[9px] font-black mt-0.5 ${formulaPlaygroundResult.total.isPass ? 'text-emerald-700' : 'text-rose-700'}`}>
                      {formulaPlaygroundResult.total.isPass ? 'PASS' : 'FAIL'} (&ge;{formulaPlaygroundResult.total.minPass}M)
                    </span>
                  </div>
                </div>

                {/* Live Sample Inputs (Compact) */}
                <div className="p-3 rounded-lg bg-white border border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-black text-slate-600 uppercase">Sample Student Marks</span>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-bold text-emerald-800">SEE Score:</span>
                      <input
                        type="number"
                        min={0}
                        max={parseFloat(formulaMaxExternal) || 60}
                        value={formulaTestExternal}
                        onChange={(e) => {
                          const parsedMax = parseFloat(formulaMaxExternal);
                          const cap = !isNaN(parsedMax) && parsedMax >= 0 ? parsedMax : 60;
                          setFormulaTestExternal(clampMarkInputString(e.target.value, cap));
                        }}
                        className="w-14 px-1.5 py-0.5 rounded border border-emerald-300 bg-emerald-50/40 font-mono font-bold text-xs text-slate-900 text-center"
                      />
                      <span className="text-[10px] text-slate-500 font-bold">/{formulaMaxExternal}</span>
                    </div>
                  </div>

                  {formulaArchitecture === 'CYCLE_BASED' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {formulaCycles.map((cycle, cIdx) => (
                        <div key={cycle.id || cIdx} className="p-2 rounded border border-slate-200 bg-slate-50/60 space-y-1.5">
                          <div className="flex items-center justify-between gap-1 text-[11px]">
                            <div className="flex items-center gap-1.5 min-w-0">
                              <span className="font-bold text-indigo-950 truncate">{cycle.name}</span>
                              <span
                                className={`shrink-0 px-1.5 py-0.2 rounded text-[9px] font-bold ${
                                  cycle.mandatory !== false
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-emerald-100 text-emerald-800'
                                }`}
                              >
                                {cycle.mandatory !== false ? 'Notification' : 'Academic Portal'}
                              </span>
                            </div>
                            <span className="font-mono font-bold text-indigo-700 shrink-0">
                              {(formulaPlaygroundResult.breakdown[cIdx]?.scaledScore ?? 0).toFixed(1)}M
                            </span>
                          </div>
                          <div className="grid grid-cols-2 gap-1.5">
                            {(cycle.assessments || []).map((item: CycleAssessmentItem) => {
                              const val = formulaCycleInputs[cycle.id]?.[item.id] ?? '';
                              return (
                                <div key={item.id}>
                                  <label className="block text-[9px] font-bold text-slate-500 truncate">{item.code}</label>
                                  <div className="flex items-center gap-0.5">
                                    <input
                                      type="number"
                                      min={0}
                                      max={item.maxMarks}
                                      value={val}
                                      onChange={(e) => handleCycleTestInputChange(cycle.id, item.id, e.target.value)}
                                      className="w-full px-1 py-0.5 rounded border border-slate-300 bg-white text-xs font-bold text-center"
                                    />
                                    <span className="text-[9px] text-slate-400">/{item.maxMarks}</span>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {formulaArchitecture === 'CUSTOM_EXPRESSION' && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {formulaCustomVariables.map((v) => {
                        const val = formulaCustomInputs[v.code] ?? '';
                        return (
                          <div key={v.id} className="p-2 rounded border border-indigo-100 bg-indigo-50/30 space-y-1">
                            <span className="font-mono font-bold text-[10px] text-indigo-900 block truncate">{v.code}</span>
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min={0}
                                max={v.maxMarks}
                                value={val}
                                onChange={(e) => handleCustomTestInputChange(v.code, e.target.value)}
                                placeholder={String(Math.round(v.maxMarks * 0.75))}
                                className="w-full px-1.5 py-0.5 rounded border border-slate-300 bg-white text-xs font-bold text-center"
                              />
                              <span className="text-[10px] text-slate-400">/{v.maxMarks}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {formulaArchitecture === 'FLAT_POOL' && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {formulaFlatItems.map((item) => {
                        const val = formulaFlatInputs[item.id] ?? '';
                        return (
                          <div key={item.id} className="p-2 rounded border border-slate-200 bg-slate-50/50 space-y-1">
                            <span className="text-[10px] font-bold text-slate-700 block truncate">{item.name}</span>
                            <div className="flex items-center gap-1">
                              <input
                                type="number"
                                min={0}
                                max={item.maxMarks}
                                value={val}
                                onChange={(e) => handleFlatTestInputChange(item.id, e.target.value)}
                                className="w-full px-1.5 py-0.5 rounded border border-slate-300 bg-white text-xs font-bold text-center"
                              />
                              <span className="text-[10px] text-slate-400">/{item.maxMarks}</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {formulaArchitecture === 'BUCKET_BASED' && (
                    <div className="space-y-2">
                      {formulaComponents.map((comp) => (
                        <div key={comp.id} className="p-2 rounded border border-slate-200 bg-slate-50/50 space-y-1">
                          <div className="flex items-center justify-between text-[11px]">
                            <span className="font-bold text-slate-800">{comp.name}</span>
                            <span className="font-mono text-indigo-700 font-bold">/{comp.scaledMaxMarks}M</span>
                          </div>
                          <div className="grid grid-cols-3 gap-1.5">
                            {Array.from({ length: comp.count }).map((_, instIdx) => {
                              const val = formulaTestInputs[comp.id]?.[instIdx] ?? '';
                              return (
                                <div key={instIdx} className="flex items-center gap-0.5">
                                  <input
                                    type="number"
                                    min={0}
                                    max={comp.maxMarksPerInstance}
                                    value={val}
                                    onChange={(e) => handleFormulaTestInputChange(comp.id, instIdx, e.target.value)}
                                    placeholder={`#${instIdx + 1}`}
                                    className="w-full px-1 py-0.5 rounded border border-slate-300 bg-white text-xs font-bold text-center"
                                  />
                                  <span className="text-[9px] text-slate-400">/{comp.maxMarksPerInstance}</span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Compact Step-by-Step Math Resolution */}
                <div className="space-y-1 text-[11px] font-mono">
                  <span className="text-[10px] font-bold text-slate-500 uppercase font-sans block">
                    Math Breakdown:
                  </span>
                  {formulaPlaygroundResult.breakdown.map((b) => (
                    <div key={b.componentId} className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded bg-white border border-slate-200">
                      <span className="text-slate-700 truncate" title={b.step}>
                        <strong className="text-slate-900">{b.name}:</strong> {b.step}
                      </span>
                      <span className="font-bold text-indigo-900 shrink-0">
                        {b.scaledScore.toFixed(2)}/{b.scaledMax}M
                      </span>
                    </div>
                  ))}
                  <p className="text-[11px] font-sans text-slate-600 pt-1">
                    {formulaPlaygroundResult.total.overallReason}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: AUDIT HISTORY & CHANGE LOG */}
      {activeMainTab === 'history' && (
        <div className="space-y-6">
          <Card>
            <CardHeader
              title="Assessment Schemes Revision History & Audit Trail"
              description="Chronological log of all modifications made to academic regulation assessment formulas, pass cutoffs, and scheme configurations with 'From ➔ To' parameter comparisons."
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void loadHistory()}
                  disabled={loadingHistory}
                >
                  {loadingHistory ? 'Refreshing…' : 'Refresh Audit Log'}
                </Button>
              }
            />
            <CardBody>
              <div className="space-y-6">
                {/* Stats Summary Bar */}
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70">
                    <span className="text-[10px] font-bold uppercase text-slate-500 tracking-wider">Total Revisions</span>
                    <p className="text-2xl font-black text-slate-900 mt-0.5">{allHistoryLogs.length}</p>
                    <p className="text-[11px] text-slate-500 mt-1">Logged configuration changes</p>
                  </div>
                  <div className="p-3.5 rounded-xl border border-sky-100 bg-sky-50/50">
                    <span className="text-[10px] font-bold uppercase text-sky-800 tracking-wider">Updates</span>
                    <p className="text-2xl font-black text-sky-900 mt-0.5">
                      {allHistoryLogs.filter((l) => l.action === 'UPDATED').length}
                    </p>
                    <p className="text-[11px] text-sky-700 mt-1">Scheme modifications</p>
                  </div>
                  <div className="p-3.5 rounded-xl border border-emerald-100 bg-emerald-50/50">
                    <span className="text-[10px] font-bold uppercase text-emerald-800 tracking-wider">Creations</span>
                    <p className="text-2xl font-black text-emerald-900 mt-0.5">
                      {allHistoryLogs.filter((l) => l.action === 'CREATED').length}
                    </p>
                    <p className="text-[11px] text-emerald-700 mt-1">New regulation schemes</p>
                  </div>
                  <div className="p-3.5 rounded-xl border border-amber-100 bg-amber-50/50">
                    <span className="text-[10px] font-bold uppercase text-amber-800 tracking-wider">Resets</span>
                    <p className="text-2xl font-black text-amber-900 mt-0.5">
                      {allHistoryLogs.filter((l) => l.action === 'RESET_TO_DEFAULT').length}
                    </p>
                    <p className="text-[11px] text-amber-700 mt-1">Reverted to Baseline</p>
                  </div>
                </div>

                {/* Filters */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <select
                      value={historyRegulationFilter}
                      onChange={(e) => setHistoryRegulationFilter(e.target.value)}
                      className="px-3 py-1.5 rounded-lg text-xs bg-white border border-slate-300 font-semibold text-slate-800 focus:outline-hidden focus:ring-1 focus:ring-sky-500"
                    >
                      <option value="ALL">All Regulations</option>
                      <option value="GLOBAL_DEFAULT">GLOBAL_DEFAULT (Baseline)</option>
                      {data?.regulations.map((r) => (
                        <option key={r.regulationCode} value={r.regulationCode}>
                          {r.regulationCode} — {r.regulationName || 'Regulation'}
                        </option>
                      ))}
                    </select>

                    <div className="inline-flex items-center p-0.5 rounded-lg bg-white border border-slate-200 text-xs font-semibold">
                      {(['ALL', 'UPDATED', 'CREATED', 'RESET_TO_DEFAULT'] as const).map((act) => (
                        <button
                          key={act}
                          type="button"
                          onClick={() => setHistoryActionFilter(act)}
                          className={`px-2.5 py-1 rounded-md transition-all cursor-pointer ${
                            historyActionFilter === act
                              ? 'bg-sky-600 text-white shadow-2xs font-bold'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {act === 'ALL' ? 'All Actions' : act === 'UPDATED' ? 'Updates' : act === 'CREATED' ? 'Creations' : 'Resets'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="w-full md:w-80">
                    <input
                      type="text"
                      placeholder="Search by user, email, regulation, remarks..."
                      value={historySearchQuery}
                      onChange={(e) => setHistorySearchQuery(e.target.value)}
                      className="w-full px-3 py-1.5 rounded-lg text-xs bg-white border border-slate-300 text-slate-900 outline-none focus:border-sky-500 focus:ring-1 focus:ring-sky-500"
                    />
                  </div>
                </div>

                {/* Audit List */}
                {loadingHistory ? (
                  <div className="py-12 text-center text-slate-400 text-sm">
                    <div className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-sky-600 mb-2"></div>
                    <p>Loading historical audit records…</p>
                  </div>
                ) : filteredHistoryLogs.length === 0 ? (
                  <div className="py-12 text-center text-slate-500 text-sm rounded-xl border border-dashed border-slate-200 p-8 space-y-1">
                    <p className="font-bold text-slate-800 text-base">No audit history entries found</p>
                    <p className="text-xs text-slate-400">Modifications to regulation and course schemes will be recorded here.</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {filteredHistoryLogs.map((log) => (
                      <div
                        key={log.id}
                        className="p-4 rounded-xl border border-slate-200 bg-white hover:border-slate-300 transition-colors shadow-2xs space-y-3"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-xs px-2 py-0.5 rounded bg-sky-100 text-sky-900 border border-sky-300">
                              {log.regulationCode}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                log.action === 'CREATED'
                                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                                  : log.action === 'RESET_TO_DEFAULT'
                                  ? 'bg-amber-100 text-amber-800 border border-amber-300'
                                  : 'bg-sky-100 text-sky-800 border border-sky-300'
                              }`}
                            >
                              {log.action}
                            </span>
                            {log.remarks && <span className="text-xs text-slate-600 font-medium">{log.remarks}</span>}
                          </div>
                          <span className="text-[11px] text-slate-400 font-mono">
                            {log.formattedDate || log.createdAt} · By {log.changedByName || log.changedByEmail || 'Admin'}
                          </span>
                        </div>

                        {/* Changes Diff */}
                        {Array.isArray(log.changes) && log.changes.length > 0 && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1 text-xs">
                            {log.changes.map((ch, idx) => (
                              <div key={idx} className="p-2 rounded bg-slate-50 border border-slate-200">
                                <span className="text-[10px] font-bold text-slate-500 uppercase block">{ch.label}</span>
                                <div className="flex items-center gap-1.5 mt-0.5 font-mono text-[11px]">
                                  <span className="text-rose-600 line-through">{String(ch.from ?? 'None')}</span>
                                  <span className="text-slate-400">➔</span>
                                  <span className="text-emerald-700 font-bold">{String(ch.to ?? 'None')}</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </CardBody>
          </Card>
        </div>
      )}

      {/* FORMULA CONFIGURATION MODAL (SIMPLE, INTUITIVE, COMPREHENSIVE) */}
      <Dialog
        open={isModalOpen}
        onClose={() => !saving && setIsModalOpen(false)}
        title={
          formYearOfStudy
            ? `Configure Marks Scheme: Year ${formYearOfStudy} (${formCourseName || 'Course'}) — ${editingItem?.regulationCode}`
            : formCourseId
            ? `Configure Marks Scheme: ${formCourseName || 'Course'} Default — ${editingItem?.regulationCode}`
            : editingItem?.regulationCode === 'GLOBAL_DEFAULT'
            ? 'Configure Global Standard Baseline'
            : `Configure Regulation Default: ${editingItem?.regulationCode || 'Regulation'}`
        }
        size="4xl"
        className="max-w-[76rem]"
      >
        <form onSubmit={handleSaveScheme} className="space-y-6">
          {/* TOP CONTEXT & SCOPE SELECTOR */}
          <div className="p-4 rounded-xl border border-sky-200 bg-linear-to-r from-sky-50 via-white to-indigo-50/50 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-sky-800">Target Configuration Scope</span>
                <h4 className="text-sm font-black text-slate-900 mt-0.5">
                  {formYearOfStudy
                    ? `Year-Specific Setup: ${formCourseName || 'Course'} ➔ Year ${formYearOfStudy} of Study`
                    : formCourseId
                    ? `Course-Wide Default Setup: ${formCourseName || 'Course'} (All Years)`
                    : `${editingItem?.regulationCode} Regulation-Wide Baseline`}
                </h4>
              </div>

              {/* Scope Selection Controls */}
              {editingItem?.regulationCode !== 'GLOBAL_DEFAULT' && (
                <div className="flex flex-wrap items-center gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 uppercase">Course Scope</label>
                    <select
                      value={formCourseId ? String(formCourseId) : ''}
                      onChange={(e) => {
                        const cId = e.target.value ? parseInt(e.target.value, 10) : null;
                        setFormCourseId(cId);
                        const cObj = editingCourses.find((x) => x.courseId === cId);
                        setFormCourseName(cObj ? cObj.courseName : '');
                        setFormYearOfStudy(null);
                      }}
                      className="px-2.5 py-1 text-xs rounded-md border border-slate-300 bg-white font-semibold text-slate-800"
                    >
                      <option value="">All Courses (Regulation Default)</option>
                      {editingCourses.map((c) => (
                        <option key={c.courseId} value={String(c.courseId)}>
                          {c.courseName}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[10px] font-bold text-slate-500 uppercase">
                      Year Scope (Multi-Year Selection Supported)
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={!formCourseId}
                        onClick={() => {
                          setFormYearOfStudy(null);
                          setFormSelectedYears([]);
                        }}
                        className={`px-2.5 py-1 text-xs rounded-md font-bold transition-all cursor-pointer ${
                          !formYearOfStudy && formSelectedYears.length === 0
                            ? 'bg-sky-700 text-white shadow-2xs'
                            : 'bg-white text-slate-700 border border-slate-300 hover:bg-slate-100'
                        } disabled:opacity-40`}
                      >
                        All Years (Course Default)
                      </button>
                      {editingYears.map((y) => {
                        const isSelected =
                          formYearOfStudy === y.yearOfStudy ||
                          formSelectedYears.includes(y.yearOfStudy);

                        return (
                          <button
                            key={y.yearOfStudy}
                            type="button"
                            disabled={!formCourseId}
                            onClick={() => {
                              let next: number[];
                              if (formSelectedYears.includes(y.yearOfStudy)) {
                                next = formSelectedYears.filter((num) => num !== y.yearOfStudy);
                              } else {
                                next = [...formSelectedYears, y.yearOfStudy].sort((a, b) => a - b);
                              }
                              setFormSelectedYears(next);
                              if (next.length === 1) {
                                setFormYearOfStudy(next[0]);
                              } else {
                                setFormYearOfStudy(null);
                              }
                            }}
                            className={`px-2.5 py-1 text-xs rounded-md font-bold transition-all cursor-pointer flex items-center gap-1 ${
                              isSelected
                                ? 'bg-indigo-600 text-white shadow-2xs ring-2 ring-indigo-300'
                                : 'bg-white text-slate-800 border border-slate-300 hover:bg-slate-100'
                            } disabled:opacity-40`}
                          >
                            <span>Year {y.yearOfStudy}</span>
                            {y.isCustomized && (
                              <span className="text-[9px] opacity-90 font-black">★</span>
                            )}
                          </button>
                        );
                      })}
                      {formCourseId && editingYears.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            const allY = editingYears.map((y) => y.yearOfStudy);
                            setFormSelectedYears(allY);
                            setFormYearOfStudy(null);
                          }}
                          className="text-[10px] text-indigo-700 hover:underline px-1.5 py-1 font-bold cursor-pointer"
                        >
                          Select All
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* SECTION 1: CIE INTERNALS & CUSTOM FORMULA BUILDER */}
          <div className="p-4 rounded-xl border border-indigo-200 bg-linear-to-b from-indigo-50/40 via-white to-sky-50/20 space-y-4 shadow-2xs">
            <div className="flex items-center justify-between border-b border-indigo-100 pb-2">
              <h4 className="text-xs font-black uppercase tracking-wider text-indigo-900 flex items-center gap-1.5">
                <span>✨</span> 1. Continuous Internal Evaluation (CIE) — Custom Assessment Formula Builder
              </h4>
              <span className="text-xs font-black text-indigo-900 font-mono">/{formMaxInternal} Marks Scale</span>
            </div>

            <div className="space-y-4 p-4 rounded-xl bg-white border border-indigo-200 shadow-2xs">
              <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                <div>
                  <h5 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                    <span>🧩</span> Evaluation Components & Aggregation Rules
                  </h5>
                  <p className="text-[11px] text-slate-500">
                    Dynamically configure assessments (e.g. 3 Mids, 2 Assignments, Quizzes, Attendance) and scaled contributions.
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={handleAddComponent}
                  className="text-xs font-bold"
                >
                  + Add Component
                </Button>
              </div>

              {/* Components List */}
              <div className="space-y-3">
                {formComponents.map((comp, idx) => (
                  <div
                    key={comp.id || idx}
                    className="p-3.5 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 flex-1">
                        <span className="w-5 h-5 rounded-full bg-indigo-100 text-indigo-800 text-[10px] font-black flex items-center justify-center">
                          {idx + 1}
                        </span>
                        <input
                          type="text"
                          value={comp.name}
                          onChange={(e) => handleUpdateComponent(idx, 'name', e.target.value)}
                          placeholder="Component Name (e.g. Mid Examinations)"
                          className="font-bold text-xs text-slate-900 bg-white px-2 py-1 rounded border border-slate-300 flex-1 outline-none"
                        />
                        <input
                          type="text"
                          value={comp.code}
                          onChange={(e) => handleUpdateComponent(idx, 'code', e.target.value.toUpperCase())}
                          placeholder="Code"
                          className="font-mono text-xs font-bold text-slate-600 bg-white px-2 py-1 rounded border border-slate-300 w-24 outline-none"
                        />
                      </div>
                      {formComponents.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleDeleteComponent(idx)}
                          className="text-slate-400 hover:text-rose-600 p-1 transition-colors cursor-pointer"
                          title="Delete Component"
                        >
                          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                          </svg>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 uppercase">Instances</label>
                        <input
                          type="number"
                          min={1}
                          max={10}
                          value={comp.count}
                          onChange={(e) => handleUpdateComponent(idx, 'count', parseInt(e.target.value, 10) || 1)}
                          className="w-full px-2 py-1 rounded border border-slate-300 bg-white font-bold text-slate-800"
                        />
                        <span className="text-[10px] text-slate-400">e.g. 3 Mids</span>
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 uppercase">Marks / Instance</label>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={comp.maxMarksPerInstance}
                          onChange={(e) => handleUpdateComponent(idx, 'maxMarksPerInstance', parseFloat(e.target.value) || 30)}
                          className="w-full px-2 py-1 rounded border border-slate-300 bg-white font-bold text-slate-800"
                        />
                        <span className="text-[10px] text-slate-400">Paper Max</span>
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-slate-500 uppercase">Rule</label>
                        <select
                          value={comp.aggregationRule}
                          onChange={(e) => handleUpdateComponent(idx, 'aggregationRule', e.target.value)}
                          className="w-full px-2 py-1 rounded border border-slate-300 bg-white font-bold text-slate-800 text-[11px]"
                        >
                          <option value="AVERAGE_ALL">Average of All Conducted</option>
                          <option value="BEST_N">Best N of Total</option>
                          <option value="WEIGHTED">Weighted (80:20)</option>
                          <option value="SUM_ALL">Sum of Scores</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10px] font-bold text-indigo-700 uppercase">Scaled Max</label>
                        <input
                          type="number"
                          min={0}
                          max={100}
                          value={comp.scaledMaxMarks}
                          onChange={(e) => handleUpdateComponent(idx, 'scaledMaxMarks', parseFloat(e.target.value) || 0)}
                          className="w-full px-2 py-1 rounded border border-indigo-300 bg-white font-black text-indigo-900"
                        />
                        <span className="text-[10px] text-indigo-600 font-bold">Contribution</span>
                      </div>
                    </div>

                    {comp.aggregationRule === 'BEST_N' && (
                      <div className="flex items-center gap-2 pt-1 text-xs">
                        <span className="text-[11px] font-semibold text-slate-600">Take Top:</span>
                        <input
                          type="number"
                          min={1}
                          max={comp.count}
                          value={comp.bestCount || 2}
                          onChange={(e) => handleUpdateComponent(idx, 'bestCount', parseInt(e.target.value, 10) || 1)}
                          className="w-16 px-2 py-0.5 rounded border border-slate-300 bg-white font-bold text-slate-900 text-xs"
                        />
                        <span className="text-[11px] text-slate-500">best scores among {comp.count} conducted</span>
                      </div>
                    )}

                    {comp.aggregationRule === 'WEIGHTED' && (
                      <div className="grid grid-cols-2 gap-2 pt-1 text-xs">
                        <div>
                          <label className="block text-[10px] font-semibold text-slate-600">Best Weight %</label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={comp.bestWeightage ?? 80}
                            onChange={(e) => {
                              const b = parseFloat(e.target.value) || 0;
                              handleUpdateComponent(idx, 'bestWeightage', b);
                              handleUpdateComponent(idx, 'otherWeightage', Math.max(0, 100 - b));
                            }}
                            className="w-full px-2 py-1 rounded border border-slate-300 bg-white font-bold text-slate-900 text-xs"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-semibold text-slate-600">Second-Best Weight %</label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={comp.otherWeightage ?? 20}
                            onChange={(e) => handleUpdateComponent(idx, 'otherWeightage', parseFloat(e.target.value) || 0)}
                            className="w-full px-2 py-1 rounded border border-slate-300 bg-white font-bold text-slate-900 text-xs"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                ))}

                <div className="flex items-center justify-between pt-1">
                  <span className="text-xs font-bold text-slate-600">
                    Total Scaled: <strong className="text-indigo-950 font-black">{formComponentsScaledSum}M</strong>
                  </span>
                  {formComponentsScaledSum !== parseFloat(formMaxInternal) && (
                    <button
                      type="button"
                      onClick={() => handleMaxInternalChange(String(formComponentsScaledSum))}
                      className="px-2.5 py-1 rounded bg-indigo-50 border border-indigo-300 text-indigo-900 text-xs font-bold hover:bg-indigo-100 transition-colors cursor-pointer"
                    >
                      Sync Internal Max ({formComponentsScaledSum}M)
                    </button>
                  )}
                </div>
              </div>

              {/* Formula Preview Badge */}
              <div className="p-3 rounded-lg border border-indigo-200 bg-indigo-50/50 text-xs font-mono font-bold text-indigo-950">
                <span className="text-[10px] font-black uppercase text-indigo-800 tracking-wider block font-sans">
                  Live Formula Preview:
                </span>
                {generateFormulaPreview(formComponents, parseFloat(formMaxInternal) || 40)}
              </div>
            </div>

            {/* Internal Max & Dynamic Targeting Percentage */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-white rounded-lg border border-slate-200">
              <Input
                label="Maximum Internal Marks (CIE Total)"
                type="number"
                min={1}
                max={100}
                value={formMaxInternal}
                onChange={(e) => handleMaxInternalChange(e.target.value)}
                hint="Typically 30 or 40"
              />
              <Input
                label="Internal Pass Target % (Completely Dynamic)"
                type="number"
                min={0}
                max={100}
                step="any"
                value={formMinPassInternalPct}
                onChange={(e) => handleInternalPassPctChange(e.target.value)}
                hint="e.g. 40% target → auto-calculates cutoff marks"
              />
              <Input
                label="Internal Minimum Pass Cutoff Marks"
                type="number"
                min={0}
                max={100}
                step="any"
                value={formMinPassInternal}
                onChange={(e) => handleInternalMarksChange(e.target.value)}
                hint="Changing marks auto-updates target %"
              />
            </div>
          </div>

          {/* SECTION 2: EXTERNAL SEE & DYNAMIC TARGETING */}
          <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50/20 space-y-4">
            <div className="flex items-center justify-between border-b border-emerald-100 pb-2">
              <h4 className="text-xs font-black uppercase tracking-wider text-emerald-800 flex items-center gap-1.5">
                <span>📗</span> 2. Semester End Examination (SEE Setup) — Dynamic Targeting
              </h4>
              <span className="text-xs font-black text-emerald-900 font-mono">/{formMaxExternal} Marks Scale</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-white rounded-lg border border-slate-200">
              <Input
                label="Maximum External Marks (SEE Total)"
                type="number"
                min={1}
                max={100}
                value={formMaxExternal}
                onChange={(e) => handleMaxExternalChange(e.target.value)}
                hint="70 (when Int=30) or 60 (when Int=40)"
              />
              <Input
                label="External Pass Target % (Completely Dynamic)"
                type="number"
                min={0}
                max={100}
                step="any"
                value={formMinPassExternalPct}
                onChange={(e) => handleExternalPassPctChange(e.target.value)}
                hint="e.g. 35% target → auto-calculates cutoff marks"
              />
              <Input
                label="External Minimum Pass Cutoff Marks"
                type="number"
                min={0}
                max={100}
                step="any"
                value={formMinPassExternal}
                onChange={(e) => handleExternalMarksChange(e.target.value)}
                hint="Changing marks auto-updates target %"
              />
            </div>

            <div className="p-3 bg-white rounded-lg border border-emerald-100 space-y-2">
              <label className="flex items-start gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={formRequireExternalPass}
                  onChange={(e) => setFormRequireExternalPass(e.target.checked)}
                  className="rounded border-slate-300 mt-0.5"
                />
                <div>
                  <span>Mandatory External Minimum Pass Requirement</span>
                  <p className="text-[11px] text-slate-500 font-normal">
                    Student MUST score ≥ {formMinPassExternal} marks ({formMinPassExternalPct}% target) in external exam to pass the course.
                  </p>
                </div>
              </label>
            </div>
          </div>

          {/* SECTION 3: TOTAL COURSE MARKS & AGGREGATE STRATEGY */}
          <div className="p-4 rounded-xl border border-purple-200 bg-purple-50/20 space-y-4">
            <div className="flex items-center justify-between border-b border-purple-100 pb-2">
              <h4 className="text-xs font-black uppercase tracking-wider text-purple-800 flex items-center gap-1.5">
                <span>📙</span> 3. Total Course Marks & Aggregate Targeting (Internal + External = Total)
              </h4>
              <span className="text-xs font-black text-purple-900 font-mono">/{currentCalculatedSum} Total Marks</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3 bg-white rounded-lg border border-slate-200">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Course Total Scale</label>
                <div className="w-full px-3 py-2 rounded-lg text-xs bg-slate-100 border border-slate-300 font-black text-slate-900 font-mono">
                  {currentCalculatedSum} Total Marks ({formMaxInternal} Int + {formMaxExternal} Ext)
                </div>
                <p className="text-[10px] text-slate-400 mt-1">Strict sum of CIE + SEE</p>
              </div>

              <Input
                label="Total Pass Target % (Completely Dynamic)"
                type="number"
                min={0}
                max={100}
                step="any"
                value={formMinPassTotalPct}
                onChange={(e) => handleTotalPassPctChange(e.target.value)}
                hint="Typically 40% aggregate target"
              />

              <Input
                label="Min Total Pass Cutoff Marks"
                type="number"
                min={0}
                max={100}
                step="any"
                value={formMinPassTotal}
                onChange={(e) => handleTotalMarksChange(e.target.value)}
                hint="Changing marks auto-updates target %"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                Evaluation Pass Strategy
              </label>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                {PASS_STRATEGIES.map((s) => (
                  <label
                    key={s.value}
                    className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer transition-all ${
                      formPassStrategy === s.value
                        ? 'border-purple-500 bg-white shadow-2xs ring-2 ring-purple-300'
                        : 'border-slate-200 bg-white/70 hover:bg-white'
                    }`}
                  >
                    <input
                      type="radio"
                      name="passStrategy"
                      checked={formPassStrategy === s.value}
                      onChange={() => setFormPassStrategy(s.value)}
                      className="mt-0.5"
                    />
                    <div>
                      <p className="text-xs font-bold text-slate-900">{s.label}</p>
                      <p className="text-[11px] text-slate-500 mt-0.5">{s.description}</p>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer pt-1">
              <input
                type="checkbox"
                checked={formRequireInternalPass}
                onChange={(e) => setFormRequireInternalPass(e.target.checked)}
                className="rounded border-slate-300"
              />
              Strict Three-Way Requirement: Candidate must also separately achieve ≥ Internal Pass Cutoff ({formMinPassInternal} marks)
            </label>

            {/* Live Data Flow Preview Box */}
            <div className="p-3.5 rounded-xl border border-indigo-200 bg-white shadow-2xs space-y-2">
              <div className="flex items-center justify-between border-b border-indigo-100 pb-2">
                <span className="text-xs font-bold text-indigo-900 flex items-center gap-1.5">
                  <span>⚡</span> Live Data Flow Preview (Dynamic Sample Calculation):
                </span>
                <span
                  className={`text-[11px] font-black px-2.5 py-0.5 rounded border ${
                    previewDataFlow.overallPass
                      ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                      : 'bg-rose-100 text-rose-800 border-rose-300'
                  }`}
                >
                  {previewDataFlow.overallPass ? 'SAMPLE CANDIDATE: PASS' : 'SAMPLE CANDIDATE: FAIL'}
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-1 text-xs">
                <div className="p-2.5 rounded-lg bg-sky-50/60 border border-sky-100 space-y-1">
                  <span className="text-[10px] font-bold text-sky-800 uppercase">1. CIE Result ({formNumInternals} Mids)</span>
                  <p className="font-mono font-bold text-slate-900 text-sm">
                    {previewDataFlow.sampleIntScore} <span className="text-xs text-slate-500">/{formMaxInternal}</span>
                  </p>
                  <p className="text-[10px] text-slate-500">
                    Cutoff: ≥ {formMinPassInternal} ({formMinPassInternalPct}%) ➔{' '}
                    <strong className={previewDataFlow.intPassed ? 'text-emerald-700' : 'text-rose-700'}>
                      {previewDataFlow.intPassed ? 'Target Achieved' : 'Below Target'}
                    </strong>
                  </p>
                </div>

                <div className="p-2.5 rounded-lg bg-emerald-50/60 border border-emerald-100 space-y-1">
                  <span className="text-[10px] font-bold text-emerald-800 uppercase">2. SEE Result</span>
                  <p className="font-mono font-bold text-slate-900 text-sm">
                    {previewDataFlow.sampleExt} <span className="text-xs text-slate-500">/{formMaxExternal}</span>
                  </p>
                  <p className="text-[10px] text-slate-500">
                    Cutoff: ≥ {formMinPassExternal} ({formMinPassExternalPct}%) ➔{' '}
                    <strong className={previewDataFlow.extPassed ? 'text-emerald-700' : 'text-rose-700'}>
                      {previewDataFlow.extPassed ? 'Target Achieved' : 'Below Target'}
                    </strong>
                  </p>
                </div>

                <div className="p-2.5 rounded-lg bg-purple-50/60 border border-purple-100 space-y-1">
                  <span className="text-[10px] font-bold text-purple-800 uppercase">3. Total Aggregate & Grade</span>
                  <p className="font-mono font-bold text-slate-900 text-sm">
                    {previewDataFlow.sampleTotal} <span className="text-xs text-slate-500">/{currentCalculatedSum}</span> ({previewDataFlow.pct}%)
                  </p>
                  <p className="text-[10px] text-purple-900 font-semibold">
                    Awarded: <strong className="text-purple-800">{previewDataFlow.grade} ({previewDataFlow.gradeDescription}) · {previewDataFlow.gradePoints} GP</strong>
                    {!previewDataFlow.overallPass && ` · ${previewDataFlow.reason}`}
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Remarks */}
          <div>
            <Input
              label="Scheme Remarks / Academic Council Reference"
              value={formRemarks}
              onChange={(e) => setFormRemarks(e.target.value)}
              placeholder="e.g. Approved Academic Scheme for Course/Year"
            />
          </div>

          {/* Modal Actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-200">
            <div>
              {editingItem && (
                <button
                  type="button"
                  onClick={() => {
                    void handleOpenIndividualHistory(editingItem.regulationCode, editingItem.regulationName);
                  }}
                  className="text-xs text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-md px-3 py-1.5 font-bold transition-colors cursor-pointer flex items-center gap-1.5"
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  View Revision History
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                onClick={() => setIsModalOpen(false)}
                disabled={saving}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? 'Saving Scheme…' : `Save Scheme (${formMaxInternal} Int + ${formMaxExternal} Ext = ${currentCalculatedSum} Total)`}
              </Button>
            </div>
          </div>
        </form>
      </Dialog>

      {/* COURSE-WISE SUBJECT-TYPE BREAKDOWN MODAL */}
      <Dialog
        open={Boolean(courseWiseModalInfo)}
        onClose={() => setCourseWiseModalInfo(null)}
        title={
          courseWiseModalInfo
            ? `${courseWiseModalInfo.regCode} — ${courseWiseModalInfo.subjectTypeName} (Course-Wise Breakdown)`
            : 'Course-Wise Breakdown'
        }
        size="4xl"
        className="max-w-[64rem]"
      >
        {(() => {
          if (!courseWiseModalInfo) return null;
          const regObj = data?.regulations.find(
            (r) => r.regulationCode === courseWiseModalInfo.regCode,
          );
          const stCode = courseWiseModalInfo.subjectTypeCode.toLowerCase();
          const byCourse = regObj?.subjectTypeMarksSummaryByCourse || {};
          const regCourses = regObj?.courses || [];

          const courseIdsSet = new Set<string>([
            ...regCourses.map((c) => String(c.courseId)),
            ...Object.keys(byCourse).filter((cId) => Boolean(byCourse[cId]?.[stCode])),
          ]);

          const rows = Array.from(courseIdsSet)
            .map((cIdStr) => {
              const cMeta = regCourses.find((c) => String(c.courseId) === cIdStr);
              const summary = byCourse[cIdStr]?.[stCode];
              const customOverride = (regObj?.subjectTypeSettings || []).find(
                (st) =>
                  (st.subjectType || '').toLowerCase() === stCode &&
                  String(st.courseId || '') === cIdStr &&
                  !st.yearOfStudy,
              );
              return {
                courseId: Number(cIdStr),
                courseName: cMeta?.courseName || `Course #${cIdStr}`,
                summary,
                customOverride,
              };
            })
            .filter((r) => r.summary || r.customOverride)
            .sort((a, b) => a.courseName.localeCompare(b.courseName));

          return (
            <div className="space-y-4 text-xs">
              <div className="p-3 rounded-lg bg-sky-50/70 border border-sky-200 text-sky-950">
                Showing course-by-course marks for <strong>{courseWiseModalInfo.subjectTypeName}</strong> subjects under{' '}
                <strong>{courseWiseModalInfo.regCode}</strong>. Click <strong>Configure</strong> on any course to customize its rules.
              </div>

              {rows.length === 0 ? (
                <div className="p-8 text-center text-slate-500 border border-dashed border-slate-200 rounded-lg">
                  No mapped course subjects found for {courseWiseModalInfo.subjectTypeName} in {courseWiseModalInfo.regCode}.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="bg-slate-100 border-b border-slate-200 text-slate-700 text-[11px] uppercase">
                        <th className="px-3 py-2 font-bold">Course</th>
                        <th className="px-3 py-2 font-bold">Subjects</th>
                        <th className="px-3 py-2 font-bold">Internal (CIE)</th>
                        <th className="px-3 py-2 font-bold">External (SEE)</th>
                        <th className="px-3 py-2 font-bold">Total</th>
                        <th className="px-3 py-2 font-bold">Status</th>
                        <th className="px-3 py-2 font-bold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 bg-white">
                      {rows.map((row) => {
                        const intMax =
                          row.customOverride?.maxInternalMarks ??
                          row.summary?.defaultInternalMarks ??
                          regObj?.maxInternalMarks ??
                          40;
                        const extMax =
                          row.customOverride?.maxExternalMarks ??
                          row.summary?.defaultExternalMarks ??
                          regObj?.maxExternalMarks ??
                          60;
                        const totMax =
                          row.customOverride?.maxTotalMarks ??
                          (intMax + extMax);
                        return (
                          <tr key={row.courseId} className="hover:bg-slate-50/70">
                            <td className="px-3 py-2.5 font-bold text-slate-900">
                              {row.courseName}
                            </td>
                            <td className="px-3 py-2.5 text-slate-700">
                              {row.summary ? (
                                <span>
                                  <strong>{row.summary.subjectCount}</strong> mapped
                                  {row.summary.externalOnlyCount ? (
                                    <span className="text-[10px] text-slate-500 ml-1">
                                      (+{row.summary.externalOnlyCount} ext-only)
                                    </span>
                                  ) : null}
                                </span>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="px-3 py-2.5 font-mono font-bold text-indigo-900">
                              {intMax}M
                            </td>
                            <td className="px-3 py-2.5 font-mono font-bold text-emerald-900">
                              {extMax}M
                            </td>
                            <td className="px-3 py-2.5 font-mono font-bold text-slate-900">
                              {totMax}M
                            </td>
                            <td className="px-3 py-2.5">
                              {row.customOverride ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                                  Custom Configured
                                </span>
                              ) : row.summary && !row.summary.isUniform ? (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                  Mixed ({row.summary.markGroups.length} patterns)
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-50 text-sky-800 border border-sky-200">
                                  Uniform
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <button
                                type="button"
                                onClick={() => {
                                  const cidStr = String(row.courseId);
                                  setFormulaTargetRegCode(courseWiseModalInfo.regCode);
                                  setFormulaTargetCourseId(cidStr);
                                  setFormulaTargetYear('');
                                  setFormulaSelectedYears([]);
                                  setFormulaTargetSubjectType(stCode);
                                  loadScopeIntoFormulaBuilder(
                                    courseWiseModalInfo.regCode,
                                    row.courseId,
                                    null,
                                    stCode,
                                  );
                                  setCourseWiseModalInfo(null);
                                }}
                                className="px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] cursor-pointer"
                              >
                                Configure
                              </button>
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
        })()}
      </Dialog>

      {/* INDIVIDUAL REVISION HISTORY MODAL */}
      <Dialog
        open={isHistoryModalOpen}
        onClose={() => setIsHistoryModalOpen(false)}
        title={`Audit History & Change Log: ${selectedHistoryRegulation?.code || 'Regulation'}`}
        size="4xl"
        className="max-w-[72rem]"
      >
        <div className="space-y-4">
          <div className="p-3.5 rounded-xl border border-indigo-200 bg-linear-to-r from-indigo-50/70 via-sky-50/50 to-white flex flex-wrap items-center justify-between gap-3 text-xs">
            <div>
              <p className="font-bold text-slate-900 text-sm flex items-center gap-2">
                <span>🕒</span> Change History for:
                <span className="font-mono bg-white px-2 py-0.5 rounded border border-indigo-200 text-indigo-900 font-black">
                  {selectedHistoryRegulation?.code}
                </span>
                {selectedHistoryRegulation?.name && (
                  <span className="text-slate-600 font-medium">({selectedHistoryRegulation.name})</span>
                )}
              </p>
              <p className="text-[11px] text-slate-500 mt-1">
                Chronological log of modifications showing parameter diffs from ➔ to.
              </p>
            </div>
            <span className="px-3 py-1 rounded-full text-xs font-black bg-indigo-100 text-indigo-900 border border-indigo-300">
              {individualHistoryLogs.length} Revisions Logged
            </span>
          </div>

          {loadingIndividualHistory ? (
            <div className="py-12 text-center text-slate-400 text-sm">
              <div className="inline-block h-6 w-6 animate-spin rounded-full border-2 border-slate-300 border-t-indigo-600 mb-2"></div>
              <p>Fetching revision history…</p>
            </div>
          ) : individualHistoryLogs.length === 0 ? (
            <div className="py-12 text-center text-slate-500 text-sm rounded-xl border border-dashed border-slate-200 p-8 space-y-1">
              <p className="font-bold text-slate-800 text-base">No history records found</p>
              <p className="text-xs text-slate-400">Any updates to this regulation's schemes will be displayed here.</p>
            </div>
          ) : (
            <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-1">
              {individualHistoryLogs.map((log) => (
                <div
                  key={log.id}
                  className="p-3.5 rounded-xl border border-slate-200 bg-white hover:border-slate-300 transition-colors shadow-2xs space-y-2.5"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 border-b border-slate-100 pb-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                          log.action === 'CREATED'
                            ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                            : log.action === 'RESET_TO_DEFAULT'
                            ? 'bg-amber-100 text-amber-800 border border-amber-300'
                            : 'bg-sky-100 text-sky-800 border border-sky-300'
                        }`}
                      >
                        {log.action}
                      </span>
                      {log.remarks && <span className="text-xs text-slate-700 font-semibold">{log.remarks}</span>}
                    </div>
                    <span className="text-[11px] text-slate-400 font-mono">
                      {log.formattedDate || log.createdAt} · By {log.changedByName || log.changedByEmail || 'Admin'}
                    </span>
                  </div>

                  {Array.isArray(log.changes) && log.changes.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 pt-1 text-xs">
                      {log.changes.map((ch, idx) => (
                        <div key={idx} className="p-2 rounded bg-slate-50 border border-slate-200">
                          <span className="text-[10px] font-bold text-slate-500 uppercase block">{ch.label}</span>
                          <div className="flex items-center gap-1.5 mt-0.5 font-mono text-[11px]">
                            <span className="text-rose-600 line-through">{String(ch.from ?? 'None')}</span>
                            <span className="text-slate-400">➔</span>
                            <span className="text-emerald-700 font-bold">{String(ch.to ?? 'None')}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </Dialog>
    </div>
  );
}
