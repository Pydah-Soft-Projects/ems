'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import * as XLSX from 'xlsx';
import { api, ApiError } from '@/lib/api';
import { Regulation } from '@/types/regulation';
import {
  CreateSubjectInput,
  Subject,
  SubjectStatus,
  SubjectTypeOption,
} from '@/types/subject';
import { RegulationInternalSetting } from '@/types/regulation-internals';
import { Dialog } from '@/components/ui/Dialog';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { useToast } from '@/components/ui/Toast';

interface ParsedBulkSubjectRow {
  rowNumber: number;
  code: string;
  name: string;
  typeInput: string;
  matchedTypeCode: string | null;
  matchedTypeName: string | null;
  credits: number;
  internalMarks: number;
  externalMarks: number;
  status: SubjectStatus;
  expectedInternal: number | null;
  expectedExternal: number | null;
  expectedTotal: number | null;
  error: string | null;
}

interface SubjectBulkUploadModalProps {
  open: boolean;
  onClose: () => void;
  regulations: Regulation[];
  defaultRegulationId?: number;
  existingSubjects: Subject[];
  onUploaded: () => Promise<void> | void;
}

function normalizeHeader(h: string): string {
  return String(h || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function SubjectBulkUploadModal({
  open,
  onClose,
  regulations,
  defaultRegulationId,
  existingSubjects,
  onUploaded,
}: SubjectBulkUploadModalProps) {
  const toast = useToast();
  const [regulationId, setRegulationId] = useState<string>('');
  const [types, setTypes] = useState<SubjectTypeOption[]>([]);
  const [regSetting, setRegSetting] = useState<RegulationInternalSetting | null>(null);
  const [loadingRules, setLoadingRules] = useState(false);

  const [fileName, setFileName] = useState('');
  const [rawRows, setRawRows] = useState<
    Array<{
      rowNumber: number;
      code: string;
      name: string;
      typeInput: string;
      credits: number;
      internalMarks: number;
      externalMarks: number;
      status: SubjectStatus;
    }>
  >([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  useEffect(() => {
    if (!open) return;
    setSubmitError('');
    if (defaultRegulationId) {
      setRegulationId(String(defaultRegulationId));
    } else if (regulations.length === 1) {
      setRegulationId(String(regulations[0].id));
    }
  }, [open, defaultRegulationId, regulations]);

  useEffect(() => {
    if (!open) return;
    let mounted = true;
    api
      .getSubjectTypes(true)
      .then((list) => {
        if (mounted) setTypes(Array.isArray(list) ? list : []);
      })
      .catch(() => {
        if (mounted) setTypes([]);
      });
    return () => {
      mounted = false;
    };
  }, [open]);

  const loadRegulationRules = useCallback(async (regIdStr: string) => {
    if (!regIdStr) {
      setRegSetting(null);
      return;
    }
    setLoadingRules(true);
    try {
      const overview = await api.getRegulationInternalSettings();
      const matched =
        overview.regulations.find(
          (r) => String(r.regulationId) === regIdStr,
        ) || overview.globalDefault;
      setRegSetting(matched || null);
    } catch {
      setRegSetting(null);
    } finally {
      setLoadingRules(false);
    }
  }, []);

  useEffect(() => {
    if (open && regulationId) {
      void loadRegulationRules(regulationId);
    } else {
      setRegSetting(null);
    }
  }, [open, regulationId, loadRegulationRules]);

  const selectedReg = useMemo(
    () => regulations.find((r) => String(r.id) === regulationId) || null,
    [regulations, regulationId],
  );

  const regulationTypes = useMemo(() => {
    const regTypes = regSetting?.availableSubjectTypes;
    if (Array.isArray(regTypes) && regTypes.length > 0) {
      const allowed = new Set(regTypes.map((st) => st.trim().toLowerCase()));
      const filtered = types.filter((t) => allowed.has(t.code.trim().toLowerCase()));
      if (filtered.length > 0) return filtered;
    }
    return types;
  }, [types, regSetting?.availableSubjectTypes]);

  // Build effective regulation-based marks rules per subject type
  const typeRulesMap = useMemo(() => {
    const map = new Map<
      string,
      {
        code: string;
        name: string;
        maxInternalMarks: number;
        maxExternalMarks: number;
        maxTotalMarks: number;
        isCustom: boolean;
      }
    >();

    const baseInt = Number(regSetting?.maxInternalMarks ?? 30);
    const baseExt = Number(regSetting?.maxExternalMarks ?? 70);
    const baseTot = Number(regSetting?.maxTotalMarks ?? baseInt + baseExt);

    for (const t of regulationTypes) {
      const codeLower = t.code.trim().toLowerCase();
      const override = (regSetting?.subjectTypeSettings || []).find(
        (st) =>
          (st.subjectType || '').trim().toLowerCase() === codeLower &&
          !st.courseId &&
          !st.yearOfStudy,
      );
      const maxInt = Number(override?.maxInternalMarks ?? baseInt);
      const maxExt = Number(override?.maxExternalMarks ?? baseExt);
      map.set(codeLower, {
        code: t.code,
        name: t.name,
        maxInternalMarks: maxInt,
        maxExternalMarks: maxExt,
        maxTotalMarks: Number(override?.maxTotalMarks ?? (override ? maxInt + maxExt : baseTot)),
        isCustom: Boolean(override),
      });
    }
    return map;
  }, [regulationTypes, regSetting]);

  const existingCodesInReg = useMemo(() => {
    const regIdNum = Number(regulationId);
    return new Set(
      existingSubjects
        .filter((s) => Number(s.regulationId) === regIdNum)
        .map((s) => s.code.trim().toUpperCase()),
    );
  }, [existingSubjects, regulationId]);

  // Real-time validation of parsed rows against selected regulation & subject types
  const validatedRows = useMemo<ParsedBulkSubjectRow[]>(() => {
    const typeLookup = new Map<string, SubjectTypeOption>();
    for (const t of regulationTypes) {
      typeLookup.set(t.code.trim().toLowerCase(), t);
      typeLookup.set(t.name.trim().toLowerCase(), t);
    }

    const seenCodes = new Set<string>();
    return rawRows.map((row) => {
      const code = row.code.trim().toUpperCase();
      const name = row.name.trim();
      const typeKey = row.typeInput.trim().toLowerCase();
      const matchedType = typeLookup.get(typeKey) || null;
      const rule = matchedType
        ? typeRulesMap.get(matchedType.code.trim().toLowerCase()) || null
        : null;

      let error: string | null = null;
      if (!regulationId) {
        error = 'Select a regulation first.';
      } else if (!code || !name) {
        error = 'Subject code and name are required.';
      } else if (existingCodesInReg.has(code)) {
        error = `Code '${code}' already exists in ${selectedReg?.code || 'this regulation'}.`;
      } else if (seenCodes.has(code)) {
        error = `Duplicate code '${code}' in uploaded file.`;
      } else if (!matchedType) {
        error = `Invalid type '${row.typeInput || ''}'. Allowed: ${types.map((t) => t.name).join(', ')}.`;
      } else if (Number.isNaN(row.credits) || row.credits < 0) {
        error = 'Credits must be >= 0.';
      } else if (
        Number.isNaN(row.internalMarks) ||
        row.internalMarks < 0 ||
        Number.isNaN(row.externalMarks) ||
        row.externalMarks < 0
      ) {
        error = 'Marks cannot be negative.';
      } else if (rule) {
        const expInt = rule.maxInternalMarks;
        const expExt = rule.maxExternalMarks;
        const expTot = rule.maxTotalMarks || expInt + expExt;
        const exact =
          row.internalMarks === expInt && row.externalMarks === expExt;
        const extOnly =
          row.internalMarks === 0 && row.externalMarks === expTot;
        if (!exact && !extOnly) {
          error = `Expected ${expInt} Int / ${expExt} Ext (or 0 / ${expTot}) for ${selectedReg?.code || 'Reg'} ${matchedType.name}`;
        }
      }

      if (code) seenCodes.add(code);

      return {
        ...row,
        code,
        name,
        matchedTypeCode: matchedType?.code ?? null,
        matchedTypeName: matchedType?.name ?? null,
        expectedInternal: rule?.maxInternalMarks ?? null,
        expectedExternal: rule?.maxExternalMarks ?? null,
        expectedTotal: rule?.maxTotalMarks ?? null,
        error,
      };
    });
  }, [rawRows, types, typeRulesMap, regulationId, existingCodesInReg, selectedReg]);

  const invalidCount = validatedRows.filter((r) => Boolean(r.error)).length;
  const validCount = validatedRows.length - invalidCount;

  const handleDownloadTemplate = () => {
    if (!selectedReg) {
      toast.push('Select a regulation first to download its template.', 'warning');
      return;
    }

    const sampleRows =
      regulationTypes.length > 0
        ? regulationTypes.map((t, idx) => {
            const rule = typeRulesMap.get(t.code.trim().toLowerCase());
            return {
              'Subject Code': `${selectedReg.code}SUB0${idx + 1}`,
              'Subject Name': `Sample ${t.name} Subject`,
              Type: t.name,
              Credits: t.code.toLowerCase() === 'theory' ? 3 : 1.5,
              'Internal Marks': rule?.maxInternalMarks ?? 30,
              'External Marks': rule?.maxExternalMarks ?? 70,
              Status: 'active',
            };
          })
        : [
            {
              'Subject Code': `${selectedReg.code}SUB01`,
              'Subject Name': 'Sample Theory Subject',
              Type: 'Theory',
              Credits: 3,
              'Internal Marks': Number(regSetting?.maxInternalMarks ?? 30),
              'External Marks': Number(regSetting?.maxExternalMarks ?? 70),
              Status: 'active',
            },
          ];

    const rulesRows = regulationTypes.map((t) => {
      const rule = typeRulesMap.get(t.code.trim().toLowerCase());
      return {
        Regulation: selectedReg.code,
        'Subject Type': t.name,
        'Type Code': t.code,
        'Internal Marks': rule?.maxInternalMarks ?? 30,
        'External Marks': rule?.maxExternalMarks ?? 70,
        'Total Marks': rule?.maxTotalMarks ?? 100,
        Source: rule?.isCustom ? 'Subject-Type Setup' : 'Regulation Baseline',
      };
    });

    const wb = XLSX.utils.book_new();
    const wsSubjects = XLSX.utils.json_to_sheet(sampleRows);
    wsSubjects['!cols'] = [
      { wch: 16 },
      { wch: 32 },
      { wch: 14 },
      { wch: 10 },
      { wch: 15 },
      { wch: 15 },
      { wch: 10 },
    ];
    XLSX.utils.book_append_sheet(wb, wsSubjects, 'Subjects');

    const wsRules = XLSX.utils.json_to_sheet(rulesRows);
    wsRules['!cols'] = [
      { wch: 14 },
      { wch: 16 },
      { wch: 14 },
      { wch: 15 },
      { wch: 15 },
      { wch: 14 },
      { wch: 22 },
    ];
    XLSX.utils.book_append_sheet(wb, wsRules, 'Regulation Type Rules');

    XLSX.writeFile(wb, `${selectedReg.code}_Subjects_Bulk_Template.xlsx`);
  };

  const handleFileChange = async (file: File | null) => {
    setSubmitError('');
    if (!file) return;
    setFileName(file.name);

    try {
      const buffer = await file.arrayBuffer();
      const wb = XLSX.read(buffer, { type: 'array' });
      const firstSheet = wb.SheetNames[0];
      if (!firstSheet) {
        setSubmitError('The uploaded Excel file has no sheets.');
        setRawRows([]);
        return;
      }

      const sheet = wb.Sheets[firstSheet];
      const jsonRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        defval: '',
      });

      if (jsonRows.length === 0) {
        setSubmitError('No subject rows found in the first sheet.');
        setRawRows([]);
        return;
      }

      const parsed = jsonRows.map((obj, idx) => {
        const byNorm = new Map<string, unknown>();
        for (const [k, v] of Object.entries(obj)) {
          byNorm.set(normalizeHeader(k), v);
        }

        const getVal = (...keys: string[]) => {
          for (const k of keys) {
            if (byNorm.has(k)) return byNorm.get(k);
          }
          return '';
        };

        const code = String(getVal('subjectcode', 'code', 'subcode')).trim();
        const name = String(getVal('subjectname', 'name', 'title', 'subname')).trim();
        const typeInput = String(getVal('type', 'subjecttype', 'category')).trim();
        const creditsRaw = getVal('credits', 'credit');
        const intRaw = getVal('internalmarks', 'internal', 'intmarks', 'cie');
        const extRaw = getVal('externalmarks', 'external', 'extmarks', 'see');
        const statusRaw = String(getVal('status')).trim().toLowerCase();

        return {
          rowNumber: idx + 2,
          code,
          name,
          typeInput,
          credits: creditsRaw !== '' ? Number(creditsRaw) : 0,
          internalMarks: intRaw !== '' ? Number(intRaw) : 0,
          externalMarks: extRaw !== '' ? Number(extRaw) : 0,
          status: (statusRaw === 'inactive' ? 'inactive' : 'active') as SubjectStatus,
        };
      });

      setRawRows(parsed);
    } catch {
      setSubmitError('Could not read the Excel/CSV file. Please use the template format.');
      setRawRows([]);
    }
  };

  const handleApplyRegulationMarksToRow = (rowIndex: number) => {
    const validated = validatedRows[rowIndex];
    if (!validated || validated.expectedInternal == null || validated.expectedExternal == null) {
      return;
    }
    setRawRows((prev) =>
      prev.map((r, i) =>
        i === rowIndex
          ? {
              ...r,
              internalMarks: validated.expectedInternal!,
              externalMarks: validated.expectedExternal!,
            }
          : r,
      ),
    );
  };

  const handleApplyRegulationMarksToAll = () => {
    setRawRows((prev) =>
      prev.map((r, i) => {
        const v = validatedRows[i];
        if (!v || v.expectedInternal == null || v.expectedExternal == null) return r;
        // Keep external-only (0 + total) rows untouched
        if (r.internalMarks === 0 && r.externalMarks === v.expectedTotal) return r;
        return {
          ...r,
          internalMarks: v.expectedInternal,
          externalMarks: v.expectedExternal,
        };
      }),
    );
  };

  const handleUploadSubmit = async () => {
    setSubmitError('');
    if (!regulationId) {
      setSubmitError('Please select a regulation.');
      return;
    }
    if (validatedRows.length === 0) {
      setSubmitError('Please upload an Excel/CSV file first.');
      return;
    }
    if (invalidCount > 0) {
      setSubmitError(
        `Fix ${invalidCount} invalid row${invalidCount === 1 ? '' : 's'} before uploading.`,
      );
      return;
    }

    const payload: CreateSubjectInput[] = validatedRows.map((r) => ({
      regulationId: Number(regulationId),
      code: r.code,
      name: r.name,
      type: r.matchedTypeCode || r.typeInput.toLowerCase(),
      credits: r.credits,
      internalMarks: r.internalMarks,
      externalMarks: r.externalMarks,
      status: r.status,
    }));

    setSubmitting(true);
    try {
      const res = await api.bulkCreateSubjects({
        regulationId: Number(regulationId),
        subjects: payload,
      });
      toast.push(
        `Uploaded ${res.createdCount} subject${res.createdCount === 1 ? '' : 's'} to ${selectedReg?.code || 'regulation'}.`,
        'success',
      );
      setRawRows([]);
      setFileName('');
      await onUploaded();
      onClose();
    } catch (err) {
      setSubmitError(
        err instanceof ApiError ? err.message : 'Bulk subject upload failed.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => !submitting && onClose()}
      title="Bulk Upload Subjects (Excel / CSV)"
      size="4xl"
      className="max-w-[68rem]"
    >
      <div className="space-y-4 text-xs">
        {/* Step 1: Regulation + Template */}
        <div className="grid gap-3 sm:grid-cols-2 items-end rounded-lg border border-slate-200 bg-slate-50/70 p-3">
          <label className="block space-y-1">
            <span className="font-bold text-slate-700">Regulation *</span>
            <select
              value={regulationId}
              onChange={(e) => {
                setRegulationId(e.target.value);
                setSubmitError('');
              }}
              className="h-9 w-full rounded-md border border-[var(--border)] bg-white px-3 text-xs font-semibold text-slate-900 outline-none focus:border-[var(--primary)]"
            >
              <option value="">Select regulation</option>
              {regulations.map((reg) => (
                <option key={reg.id} value={reg.id}>
                  {reg.code} — {reg.name}
                </option>
              ))}
            </select>
          </label>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleDownloadTemplate}
              disabled={!regulationId || loadingRules}
            >
              Download Excel Template
            </Button>
            <label className="inline-flex items-center gap-1.5 rounded-md bg-[var(--primary)] px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90 cursor-pointer">
              <span>{fileName ? 'Change Excel / CSV' : 'Choose Excel / CSV'}</span>
              <input
                type="file"
                accept=".xlsx,.xls,.csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] || null;
                  void handleFileChange(f);
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>

        {/* Strict Regulation Subject-Type Marks Reference */}
        {regulationId && (
          <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-indigo-950">
                {selectedReg?.code} — Regulation Subject-Type Internal &amp; External Marks Rules
              </span>
              {loadingRules && (
                <span className="text-[11px] text-indigo-700">Loading rules…</span>
              )}
            </div>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from(typeRulesMap.values()).map((rule) => (
                <div
                  key={rule.code}
                  className="flex items-center justify-between gap-2 rounded-md border border-indigo-200 bg-white px-2.5 py-1.5"
                >
                  <div>
                    <span className="font-bold text-slate-900">{rule.name}</span>
                    <span className="ml-1.5 font-mono text-[10px] text-slate-500 uppercase">
                      ({rule.code})
                    </span>
                  </div>
                  <div className="text-right font-mono font-bold text-indigo-900">
                    {rule.maxInternalMarks} Int + {rule.maxExternalMarks} Ext = {rule.maxTotalMarks}
                  </div>
                </div>
              ))}
            </div>
            <p className="text-[11px] text-indigo-900/80">
              Columns: <strong>Subject Code</strong>, <strong>Subject Name</strong>,{' '}
              <strong>Type</strong>, <strong>Credits</strong>,{' '}
              <strong>Internal Marks</strong>, <strong>External Marks</strong>,{' '}
              <strong>Status</strong>. Uploaded marks must match the regulation&apos;s subject-type rules (or <code>0 Int / Total Ext</code> for external-only subjects).
            </p>
          </div>
        )}

        {submitError && <Alert tone="danger">{submitError}</Alert>}

        {/* Preview Grid */}
        {validatedRows.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-bold text-slate-800">
                  File: {fileName} ({validatedRows.length} rows)
                </span>
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-bold text-[10px]">
                  {validCount} Valid
                </span>
                {invalidCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 font-bold text-[10px]">
                    {invalidCount} Invalid
                  </span>
                )}
              </div>
              {invalidCount > 0 && (
                <button
                  type="button"
                  onClick={handleApplyRegulationMarksToAll}
                  className="px-2.5 py-1 rounded-md border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-900 font-bold text-[11px] cursor-pointer"
                >
                  Apply Regulation Marks to All
                </button>
              )}
            </div>

            <div className="max-h-72 overflow-auto rounded-lg border border-slate-200">
              <table className="w-full border-collapse text-left text-[11px]">
                <thead className="sticky top-0 bg-slate-100 border-b border-slate-200 text-slate-700 uppercase">
                  <tr>
                    <th className="px-2.5 py-2">Row</th>
                    <th className="px-2.5 py-2">Code</th>
                    <th className="px-2.5 py-2">Name</th>
                    <th className="px-2.5 py-2">Type</th>
                    <th className="px-2.5 py-2">Credits</th>
                    <th className="px-2.5 py-2">Int</th>
                    <th className="px-2.5 py-2">Ext</th>
                    <th className="px-2.5 py-2">Total</th>
                    <th className="px-2.5 py-2">Validation</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 bg-white">
                  {validatedRows.map((row, idx) => (
                    <tr
                      key={`${row.rowNumber}_${idx}`}
                      className={row.error ? 'bg-rose-50/60' : 'hover:bg-slate-50/60'}
                    >
                      <td className="px-2.5 py-1.5 font-mono text-slate-500">{row.rowNumber}</td>
                      <td className="px-2.5 py-1.5 font-mono font-bold text-slate-900">{row.code || '—'}</td>
                      <td className="px-2.5 py-1.5 text-slate-800">{row.name || '—'}</td>
                      <td className="px-2.5 py-1.5 font-semibold text-slate-700">
                        {row.matchedTypeName || row.typeInput || '—'}
                      </td>
                      <td className="px-2.5 py-1.5 font-mono">{row.credits}</td>
                      <td className="px-2.5 py-1.5 font-mono font-bold">{row.internalMarks}</td>
                      <td className="px-2.5 py-1.5 font-mono font-bold">{row.externalMarks}</td>
                      <td className="px-2.5 py-1.5 font-mono font-bold">
                        {row.internalMarks + row.externalMarks}
                      </td>
                      <td className="px-2.5 py-1.5">
                        {row.error ? (
                          <div className="flex items-center gap-1.5">
                            <span className="text-rose-700 font-semibold">{row.error}</span>
                            {row.expectedInternal != null && row.expectedExternal != null && (
                              <button
                                type="button"
                                onClick={() => handleApplyRegulationMarksToRow(idx)}
                                className="shrink-0 px-1.5 py-0.5 rounded bg-indigo-100 hover:bg-indigo-200 text-indigo-900 font-bold text-[10px] cursor-pointer"
                              >
                                Fix ({row.expectedInternal}/{row.expectedExternal})
                              </button>
                            )}
                          </div>
                        ) : (
                          <span className="text-emerald-700 font-bold">Valid</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
          <Button
            type="button"
            variant="secondary"
            onClick={onClose}
            disabled={submitting}
          >
            Cancel
          </Button>
          <Button
            type="button"
            onClick={() => void handleUploadSubmit()}
            disabled={submitting || validCount === 0 || invalidCount > 0}
          >
            {submitting
              ? 'Uploading…'
              : `Upload ${validCount} Subject${validCount === 1 ? '' : 's'}`}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
