'use strict';

const { createHmac, timingSafeEqual } = require('crypto');
let Razorpay;
try {
  Razorpay = require('razorpay');
} catch {
  Razorpay = null;
}
const { In } = require('typeorm');
const { AppError } = require('../common/errors');
const { config } = require('../config');
const { operationLogger } = require('../common/logger');
const { hasPrivilege } = require('../auth/permissions');
const {
    ExamStatus,
    ExamType,
    FeeStatus,
    PaymentMethod,
    PaymentMode,
    PaymentStatus,
    UPI_CONVENIENCE_FEE_RATE,
} = require('./schemas/exam.enums');
const log = operationLogger('examinations');

function isDuplicateHallTicketBreakdown(feeBreakdown) {
    return (feeBreakdown ?? []).some((item) => {
        const code = String(item?.subjectCode ?? '').trim().toUpperCase();
        return code === 'DHT' || code.includes('DUPLICATE');
    });
}

function isExamFeeConnected(exam) {
    if (!exam) return false;
    if (exam.examCategory === 'INTERNAL') return false;
    if (typeof exam.instructions === 'string' && exam.instructions.includes('[NO_FEE]')) return false;
    return Boolean(
        exam.applicationStartDate ||
        exam.applicationEndDate ||
        (exam.packageFee != null && Number(exam.packageFee) > 0) ||
        (Array.isArray(exam.supplyFeeByCount) && exam.supplyFeeByCount.length > 0) ||
        (Array.isArray(exam.lateFeeSlabs) && exam.lateFeeSlabs.length > 0)
    );
}

class ExamService {
    constructor(examRepo, examSubjectRepo, feeRecordRepo, paymentRepo, examScopeRepo, applicationRepo, subjectResultRepo, subjectsService, regulationsService, sdms, settings, feeManagement) {
        this.examRepo = examRepo;
        this.examSubjectRepo = examSubjectRepo;
        this.feeRecordRepo = feeRecordRepo;
        this.paymentRepo = paymentRepo;
        this.examScopeRepo = examScopeRepo;
        this.applicationRepo = applicationRepo;
        this.subjectResultRepo = subjectResultRepo;
        // EntitySchema entities are not constructible classes; use a repo to
        // instantiate late-fee slab rows.
        this.lateFeeSlabRepo = examRepo.manager.getRepository('LateFeeSlab');
        this.subjectsService = subjectsService;
        this.regulationsService = regulationsService;
        this.sdms = sdms;
        this.settings = settings;
        this.feeManagement = feeManagement;
        this.feeRecordRelations = [
            'exam',
            'exam.lateFeeSlabs',
            'exam.examSubjects',
            'exam.examSubjects.subject',
            'payments',
        ];
        this.verificationLocks = new Map();
    }
    parseGateway(raw) {
        if (!raw)
            return null;
        try {
            return JSON.parse(raw);
        }
        catch {
            return null;
        }
    }
    async getRazorpayClient() {
        const cfg = await this.settings.getRazorpayConfig();
        return {
            cfg,
            client: new Razorpay({
                key_id: cfg.keyId,
                key_secret: cfg.keySecret,
            }),
        };
    }
    safeEqualHex(a, b) {
        const ba = Buffer.from(a);
        const bb = Buffer.from(b);
        if (ba.length !== bb.length)
            return false;
        return timingSafeEqual(ba, bb);
    }
    roundMoney(amount) {
        return Math.round(Number(amount) * 100) / 100;
    }
    applyUpiConvenienceFee(baseAmount, _paymentMethod) {
        const base = this.roundMoney(baseAmount);
        return {
            base,
            convenienceFee: 0,
            total: base,
            applies: false,
            rate: 0,
        };
    }
    isExamFeeLine(gw) {
        return !gw?.lineType || gw.lineType === 'exam_fee';
    }
    async getLinkedPayment(paymentId) {
        if (!paymentId)
            return null;
        return this.paymentRepo.findOne({ where: { id: paymentId } });
    }
    async validateExamSubjects(regulationId, course, branch, batch, yearOfStudy, semester, subjectFees) {
        const mapped = await this.subjectsService.getMappedSubjectsForExam({
            regulationId,
            course,
            branch,
            batch,
            yearOfStudy,
            semester,
        });
        const mappedIds = new Set(mapped.map((s) => s.id));
        for (const sf of subjectFees) {
            if (!mappedIds.has(sf.subjectId)) {
                throw AppError.badRequest(`Subject ${sf.subjectId} is not mapped for this academic scope`);
            }
        }
    }
    /**
     * Subjects may be grouped per branch (and optionally per section):
     * - entries carrying a `branch` validate against that branch's mappings;
     * - entries also carrying a `section` validate against mappings that
     *   apply to that section (mapped to all sections or listing it);
     * - entries without a branch are common papers and must be mapped for
     *   every branch in the exam scope.
     */
    async validateExamSubjectsPerBranch(regulationId, course, branches, batch, yearOfStudy, semester, subjectFees, batches, yearOfStudies, semesters, courses) {
        const branchSet = new Set(branches.map((b) => b.trim().toLowerCase()));
        const common = [];
        const byBranch = new Map();
        for (const sf of subjectFees) {
            const branch = (sf.branch ?? '').trim();
            if (!branch) {
                common.push(sf);
                continue;
            }
            if (!branchSet.has(branch.toLowerCase())) {
                throw AppError.badRequest(`Subject ${sf.subjectId} is grouped under branch "${branch}", which is not in the exam scope`);
            }
            const list = byBranch.get(branch) ?? [];
            list.push(sf);
            byBranch.set(branch, list);
        }
        const finalCourses = (Array.isArray(courses) && courses.length > 0)
            ? courses
            : (course ? String(course).split(',').map((c) => c.trim()).filter(Boolean) : []);
        const finalBatches = (Array.isArray(batches) && batches.length > 0)
            ? batches
            : (batch ? String(batch).split(',').map((b) => b.trim()).filter(Boolean) : []);
        const finalYears = (Array.isArray(yearOfStudies) && yearOfStudies.length > 0)
            ? yearOfStudies.map(Number)
            : (yearOfStudy != null ? [Number(yearOfStudy)] : []);
        const finalSemesters = (Array.isArray(semesters) && semesters.length > 0)
            ? semesters.map(Number)
            : (semester != null ? [Number(semester)] : []);

        for (const branch of branches) {
            const own = byBranch.get(branch) ?? [];
            const toCheck = [...own, ...common];
            if (toCheck.length === 0) {
                throw AppError.badRequest(`No subjects selected for branch "${branch}" — every branch in scope needs at least one paper`);
            }
            const entries = await this.subjectsService.getMappedSubjectEntriesForExam({
                regulationId,
                course: finalCourses.length > 0 ? finalCourses : course,
                branch,
                batch: finalBatches.length > 0 ? finalBatches : batch,
                yearOfStudy: finalYears.length > 0 ? finalYears : yearOfStudy,
                semester: finalSemesters.length > 0 ? finalSemesters : semester,
            });
            const allMappedIds = new Set(entries.map((e) => e.subjectId));
            const idsForSection = (section) => {
                const wanted = section.trim().toLowerCase();
                return new Set(entries
                    .filter((e) => e.sectionMode !== 'selected' ||
                    (e.sections ?? []).some((x) => x.trim().toLowerCase() === wanted))
                    .map((e) => e.subjectId));
            };
            const sectionIdCache = new Map();
            for (const sf of toCheck) {
                const section = (sf.section ?? '').trim();
                if (!section || !(sf.branch ?? '').trim()) {
                    if (!allMappedIds.has(sf.subjectId)) {
                        throw AppError.badRequest(`Subject ${sf.subjectId} is not mapped for ${branch} in this academic scope`);
                    }
                    continue;
                }
                const key = section.toLowerCase();
                if (!sectionIdCache.has(key)) {
                    sectionIdCache.set(key, idsForSection(section));
                }
                if (!sectionIdCache.get(key).has(sf.subjectId)) {
                    throw AppError.badRequest(`Subject ${sf.subjectId} is not mapped for ${branch} section ${section} in this academic scope`);
                }
            }
        }
    }
    /**
     * Normalize a date value to YYYY-MM-DD string.
     * Handles Date objects, ISO strings, and date strings.
     * Uses UTC methods to avoid timezone shifts.
     */
    normalizeDateToString(value) {
        if (!value) return value;
        if (typeof value === 'string') {
            const trimmed = value.trim();
            const match = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
            if (match) return match[1];
            const d = new Date(trimmed);
            if (!Number.isNaN(d.getTime())) {
                return new Intl.DateTimeFormat('en-CA', {
                    timeZone: 'Asia/Kolkata',
                    year: 'numeric',
                    month: '2-digit',
                    day: '2-digit',
                }).format(d);
            }
            return trimmed;
        }
        if (value instanceof Date && !Number.isNaN(value.getTime())) {
            return new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Kolkata',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
            }).format(value);
        }
        return value;
    }
    validateDates(dto) {
        if (dto.applicationEndDate &&
            dto.examinationStartDate &&
            dto.applicationEndDate >= dto.examinationStartDate) {
            throw AppError.badRequest('Application end date must be earlier than examination start date');
        }
        if (dto.examinationStartDate &&
            dto.examinationEndDate &&
            dto.examinationStartDate > dto.examinationEndDate) {
            throw AppError.badRequest('Examination start date cannot be after end date');
        }
    }
    normalizeSubjectFees(subjects) {
        if (!subjects?.length) {
            throw AppError.badRequest('Select at least one subject');
        }
        const timeToMinutes = (value) => {
            const [h, m] = value.split(':').map((x) => parseInt(x, 10));
            return h * 60 + m;
        };
        return subjects.map((s) => {
            const rawExamDate = (s.examDate ?? '').trim();
            const examDate = rawExamDate || null;
            if (examDate && !/^\d{4}-\d{2}-\d{2}$/.test(examDate)) {
                throw AppError.badRequest(`Invalid exam date for subject ${s.subjectId} (use YYYY-MM-DD)`);
            }
            const branch = (s.branch ?? '').trim() || null;
            const section = (s.section ?? '').trim() || null;
            if (section && !branch) {
                throw AppError.badRequest(`Subject ${s.subjectId} has a section but no branch — section-specific papers must be grouped under a branch`);
            }
            let session = (s.session ?? '').trim().toUpperCase() || null;
            if (session && session !== 'FN' && session !== 'AN') {
                throw AppError.badRequest(`Session for subject ${s.subjectId} must be FN (forenoon) or AN (afternoon)`);
            }
            const startTime = (s.startTime ?? '').trim() || null;
            const endTime = (s.endTime ?? '').trim() || null;
            for (const [label, value] of [['start', startTime], ['end', endTime]]) {
                if (value && !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
                    throw AppError.badRequest(`Invalid ${label} time for subject ${s.subjectId} (use HH:MM, 24-hour)`);
                }
            }
            let durationMinutes = s.durationMinutes != null && s.durationMinutes !== ''
                ? parseInt(String(s.durationMinutes), 10)
                : null;
            if (durationMinutes != null && (Number.isNaN(durationMinutes) || durationMinutes <= 0)) {
                throw AppError.badRequest(`Duration for subject ${s.subjectId} must be a positive number of minutes`);
            }
            if (startTime && endTime) {
                const diff = timeToMinutes(endTime) - timeToMinutes(startTime);
                if (diff <= 0) {
                    throw AppError.badRequest(`End time must be after start time for subject ${s.subjectId}`);
                }
                if (durationMinutes == null)
                    durationMinutes = diff;
            }
            if (!session && startTime) {
                session = timeToMinutes(startTime) < 12 * 60 ? 'FN' : 'AN';
            }
            return {
                ...s,
                fee: Number.isFinite(Number(s.fee)) && Number(s.fee) >= 0 ? Number(s.fee) : 0,
                examDate,
                branch,
                section,
                session,
                startTime,
                endTime,
                durationMinutes,
            };
        });
    }
    /**
     * Normalizes branch/section-wise package fees:
     * [{ branch, section|null, amount }]. Branch must be in the exam scope.
     */
    normalizePackageFees(packageFees, branches) {
        if (!packageFees)
            return null;
        if (!Array.isArray(packageFees)) {
            throw AppError.badRequest('packageFees must be an array');
        }
        const branchSet = new Set(branches.map((b) => b.trim().toLowerCase()));
        const seen = new Set();
        const rows = [];
        for (const pf of packageFees) {
            const branch = (pf.branch ?? '').trim();
            if (!branch) {
                throw AppError.badRequest('Each package fee needs a branch');
            }
            if (!branchSet.has(branch.toLowerCase())) {
                throw AppError.badRequest(`Package fee branch "${branch}" is not in the exam scope`);
            }
            const section = (pf.section ?? '').trim() || null;
            const amount = Number(pf.amount);
            if (Number.isNaN(amount) || amount < 0) {
                throw AppError.badRequest(`Package fee for ${branch}${section ? ` / ${section}` : ''} must be a non-negative number`);
            }
            const key = `${branch.toLowerCase()}|${(section ?? '').toLowerCase()}`;
            if (seen.has(key)) {
                throw AppError.badRequest(`Duplicate package fee for ${branch}${section ? ` / ${section}` : ''}`);
            }
            seen.add(key);
            rows.push({ branch, section, amount });
        }
        return rows.length ? rows : null;
    }
    /**
     * Package fee applicable to a student: section-specific first, then
     * branch-wide, then the exam-level default.
     */
    packageFeeForScope(exam, branch, section) {
        const fees = Array.isArray(exam.packageFees) ? exam.packageFees : [];
        const b = (branch ?? '').trim().toLowerCase();
        const s = (section ?? '').trim().toLowerCase();
        if (b && s) {
            const exact = fees.find((f) => (f.branch ?? '').trim().toLowerCase() === b &&
                (f.section ?? '').trim().toLowerCase() === s);
            if (exact)
                return Number(exact.amount);
        }
        if (b) {
            const branchWide = fees.find((f) => (f.branch ?? '').trim().toLowerCase() === b && !f.section);
            if (branchWide)
                return Number(branchWide.amount);
        }
        return exam.packageFee != null ? Number(exam.packageFee) : null;
    }
    /** Supply / improvement / special_supply use count-tier fees + subject pick. */
    isCountBasedExamType(examType) {
        return (examType === ExamType.SUPPLY ||
            examType === ExamType.IMPROVEMENT ||
            examType === ExamType.SPECIAL_SUPPLY);
    }
    /**
     * Normalizes default supply fee tiers: [feeFor1, feeFor2, ...].
     * When requiredLength is set, the array must match that length.
     */
    normalizeSupplyFeeByCount(raw, { required = false, requiredLength } = {}) {
        if (raw == null || raw === '') {
            if (required) {
                throw AppError.badRequest('Supply fee schedule (by subject count) is required');
            }
            return null;
        }
        if (!Array.isArray(raw)) {
            throw AppError.badRequest('supplyFeeByCount must be an array');
        }
        if (raw.length === 0) {
            if (required) {
                throw AppError.badRequest('Supply fee schedule must include at least one tier');
            }
            return null;
        }
        if (requiredLength != null && raw.length !== requiredLength) {
            throw AppError.badRequest(`Supply fee schedule must have exactly ${requiredLength} tier(s) (1…${requiredLength} subjects)`);
        }
        const fees = raw.map((value, index) => {
            const amount = Number(value);
            if (Number.isNaN(amount) || amount < 0) {
                throw AppError.badRequest(`Supply fee for ${index + 1} subject(s) must be a non-negative number`);
            }
            return amount;
        });
        return fees;
    }
    /**
     * Normalizes per-branch supply fee overrides:
     * [{ branch, feesByCount: number[] }].
     */
    normalizeSupplyFeesByBranch(raw, branches, { defaultLength } = {}) {
        if (raw == null || raw === '')
            return null;
        if (!Array.isArray(raw)) {
            throw AppError.badRequest('supplyFeesByBranch must be an array');
        }
        const branchSet = new Set(branches.map((b) => b.trim().toLowerCase()));
        const seen = new Set();
        const rows = [];
        for (const entry of raw) {
            const branch = (entry?.branch ?? '').trim();
            if (!branch) {
                throw AppError.badRequest('Each supply fee branch override needs a branch');
            }
            if (!branchSet.has(branch.toLowerCase())) {
                throw AppError.badRequest(`Supply fee branch "${branch}" is not in the exam scope`);
            }
            const key = branch.toLowerCase();
            if (seen.has(key)) {
                throw AppError.badRequest(`Duplicate supply fee schedule for branch ${branch}`);
            }
            seen.add(key);
            const feesByCount = this.normalizeSupplyFeeByCount(entry.feesByCount, {
                required: true,
                requiredLength: defaultLength,
            });
            rows.push({ branch, feesByCount });
        }
        return rows.length ? rows : null;
    }
    /**
     * Supply fee tiers for a student's branch: branch override → exam default.
     */
    supplyFeeForScope(exam, branch) {
        const overrides = Array.isArray(exam.supplyFeesByBranch)
            ? exam.supplyFeesByBranch
            : [];
        const b = (branch ?? '').trim().toLowerCase();
        if (b) {
            const match = overrides.find((f) => (f.branch ?? '').trim().toLowerCase() === b);
            if (match && Array.isArray(match.feesByCount) && match.feesByCount.length > 0) {
                return match.feesByCount.map((n) => Number(n));
            }
        }
        if (Array.isArray(exam.supplyFeeByCount) && exam.supplyFeeByCount.length > 0) {
            return exam.supplyFeeByCount.map((n) => Number(n));
        }
        return null;
    }
    maxSubjectCountAcrossBranches(examSubjects, branches) {
        let max = 0;
        for (const branch of branches) {
            const ids = new Set(this.examSubjectsForBranch({ examSubjects }, branch, null).map((es) => es.subjectId));
            if (ids.size > max)
                max = ids.size;
        }
        if (max === 0 && Array.isArray(examSubjects)) {
            max = new Set(examSubjects.map((es) => es.subjectId)).size;
        }
        return max;
    }
    /** Supply tiers cover 1 … (N − 1) papers; N = max papers on the exam. */
    supplyTierCountFromMaxPapers(maxPapers) {
        const n = Number(maxPapers) || 0;
        if (n <= 0)
            return 0;
        if (n === 1)
            return 1;
        return n - 1;
    }
    assertSubjectDatesInWindow(subjects, examinationStartDate, examinationEndDate) {
        for (const s of subjects) {
            if (!s.examDate) continue;
            if (examinationStartDate && s.examDate < examinationStartDate) {
                throw AppError.badRequest(`Subject ${s.subjectId} exam date is before examination start`);
            }
            if (examinationEndDate && s.examDate > examinationEndDate) {
                throw AppError.badRequest(`Subject ${s.subjectId} exam date is after examination end`);
            }
        }
    }
    resolveCreateTypes(dto) {
        const fromList = (dto.types ?? []).filter(Boolean);
        if (fromList.length > 0) {
            return [...new Set(fromList)];
        }
        return [dto.type ?? ExamType.REGULAR];
    }
    getAllowedTypes(exam) {
        const raw = exam.allowedTypes;
        if (Array.isArray(raw) && raw.length > 0) {
            return [...new Set(raw.filter(Boolean))];
        }
        return [exam.type ?? ExamType.REGULAR];
    }
    resolveEnrollmentType(allowed, requested) {
        if (requested) {
            if (!allowed.includes(requested)) {
                throw AppError.badRequest(`This examination does not allow enrollment as ${this.typeLabel(requested)} for this student`);
            }
            return requested;
        }
        if (allowed.length === 1)
            return allowed[0];
        throw AppError.badRequest('Select whether you are applying for Regular or Supply');
    }
    resolveCreateScopes(dto) {
        if (dto.scopes?.length) {
            return dto.scopes.filter((s) => s.branch?.trim());
        }
        if (dto.branch?.trim()) {
            return [{ branch: dto.branch.trim() }];
        }
        throw AppError.badRequest('Select at least one branch');
    }
    expandScopeRows(dto, scopeInputs) {
        const rows = [];
        const batches = Array.isArray(dto.batches) && dto.batches.length > 0
            ? dto.batches
            : (dto.batch ? String(dto.batch).split(',').map((b) => b.trim()).filter(Boolean) : []);
        const yearOfStudies = Array.isArray(dto.yearOfStudies) && dto.yearOfStudies.length > 0
            ? dto.yearOfStudies.map(Number)
            : (dto.yearOfStudy != null ? [Number(dto.yearOfStudy)] : []);
        const semesters = Array.isArray(dto.semesters) && dto.semesters.length > 0
            ? dto.semesters.map(Number)
            : (dto.semester != null ? [Number(dto.semester)] : []);

        const finalBatches = batches.length > 0 ? batches : [dto.batch];
        const finalYears = yearOfStudies.length > 0 ? yearOfStudies : [Number(dto.yearOfStudy)];
        const finalSemesters = semesters.length > 0 ? semesters : [Number(dto.semester)];

        for (const s of scopeInputs) {
            const branch = s.branch.trim();
            const sections = (s.sections ?? [])
                .map((x) => x.trim())
                .filter(Boolean);

            const branchBatches = s.batches?.length ? s.batches : (s.batch ? [s.batch] : finalBatches);
            const branchYears = s.yearOfStudies?.length ? s.yearOfStudies.map(Number) : (s.yearOfStudy ? [Number(s.yearOfStudy)] : finalYears);
            const branchSemesters = s.semesters?.length ? s.semesters.map(Number) : (s.semester ? [Number(s.semester)] : finalSemesters);

            const courseVal = (s.course ?? (Array.isArray(dto.courses) && dto.courses.length > 0 ? dto.courses.join(', ') : dto.course) ?? '').trim();

            for (const b of branchBatches) {
                for (const y of branchYears) {
                    for (const sem of branchSemesters) {
                        if (sections.length === 0) {
                            rows.push({
                                college: s.college ?? dto.college,
                                course: courseVal,
                                branch,
                                branchId: s.branchId ?? null,
                                batch: b,
                                yearOfStudy: y,
                                semester: sem,
                                section: null,
                            });
                        } else {
                            for (const section of sections) {
                                rows.push({
                                    college: s.college ?? dto.college,
                                    course: courseVal,
                                    branch,
                                    branchId: s.branchId ?? null,
                                    batch: b,
                                    yearOfStudy: y,
                                    semester: sem,
                                    section,
                                });
                            }
                        }
                    }
                }
            }
        }
        if (rows.length === 0) {
            throw AppError.badRequest('Select at least one branch');
        }
        return rows;
    }
    typeLabel(type) {
        return String(type).replace(/_/g, ' ');
    }
    async create(dto) {
        const examCategory = String(dto.examCategory ?? 'EXTERNAL').toUpperCase();
        if (!['EXTERNAL', 'INTERNAL'].includes(examCategory)) {
            throw AppError.badRequest('Invalid examination category');
        }
        if (!dto.college?.trim()) {
            throw AppError.badRequest('College is required');
        }
        await this.regulationsService.findOne(dto.regulationId);
        const allowedTypes = examCategory === 'INTERNAL'
            ? [ExamType.REGULAR]
            : this.resolveCreateTypes(dto);
        if (allowedTypes.length === 0) {
            throw AppError.badRequest('Select at least one exam type');
        }
        const scopeInputs = this.resolveCreateScopes(dto);
        const scopeRows = this.expandScopeRows(dto, scopeInputs);
        const uniqueBranches = [...new Set(scopeRows.map((r) => r.branch))];
        const uniqueCourses = Array.isArray(dto.courses) && dto.courses.length > 0
            ? dto.courses
            : (dto.course ? String(dto.course).split(',').map((c) => c.trim()).filter(Boolean) : []);
        const courseSummary = uniqueCourses.length > 0
            ? uniqueCourses.join(', ')
            : (dto.course || '');
        const uniqueBatches = Array.isArray(dto.batches) && dto.batches.length > 0
            ? dto.batches
            : (dto.batch ? String(dto.batch).split(',').map((b) => b.trim()).filter(Boolean) : []);
        const uniqueYears = Array.isArray(dto.yearOfStudies) && dto.yearOfStudies.length > 0
            ? dto.yearOfStudies.map(Number)
            : (dto.yearOfStudy != null ? [Number(dto.yearOfStudy)] : []);
        const uniqueSemesters = Array.isArray(dto.semesters) && dto.semesters.length > 0
            ? dto.semesters.map(Number)
            : (dto.semester != null ? [Number(dto.semester)] : []);

        await this.validateExamSubjectsPerBranch(
            dto.regulationId,
            courseSummary || dto.course,
            uniqueBranches,
            dto.batch,
            dto.yearOfStudy,
            dto.semester,
            dto.subjects,
            uniqueBatches,
            uniqueYears,
            uniqueSemesters,
            uniqueCourses,
        );
        this.validateDates(dto);
        const subjectFees = this.normalizeSubjectFees(dto.subjects);
        this.assertSubjectDatesInWindow(subjectFees, dto.examinationStartDate, dto.examinationEndDate);
        const allowsRegular = allowedTypes.includes(ExamType.REGULAR);
        const allowsSupply = allowedTypes.some((t) => this.isCountBasedExamType(t));
        const hasFee = dto.hasFee !== false && dto.isFeeConnected !== false;
        const packageFees = hasFee
            ? this.normalizePackageFees(dto.packageFees, uniqueBranches)
            : null;
        const packageFee = hasFee && dto.packageFee != null && dto.packageFee !== ''
            ? Number(dto.packageFee)
            : null;
        const duplicateHallTicketFeeRaw = hasFee && dto.duplicateHallTicketFee != null && dto.duplicateHallTicketFee !== ''
            ? Number(dto.duplicateHallTicketFee)
            : null;
        if (duplicateHallTicketFeeRaw != null && (!Number.isFinite(duplicateHallTicketFeeRaw) || duplicateHallTicketFeeRaw < 0)) {
            throw AppError.badRequest('Duplicate hall ticket fee must be a non-negative number');
        }
        if (hasFee && examCategory !== 'INTERNAL' && allowsRegular) {
            const hasDefault = packageFee != null && !Number.isNaN(packageFee) && packageFee >= 0;
            const hasScoped = Array.isArray(packageFees) && packageFees.length > 0;
            if (!hasDefault && !hasScoped) {
                throw AppError.badRequest('Package fee is required when Regular enrollment is allowed');
            }
        }
        const maxSupplyTiers = this.supplyTierCountFromMaxPapers(this.maxSubjectCountAcrossBranches(subjectFees.map((s) => ({
            ...s,
            subjectId: s.subjectId,
        })), uniqueBranches));
        const supplyFeeByCount = hasFee
            ? this.normalizeSupplyFeeByCount(dto.supplyFeeByCount, {
                required: allowsSupply,
                requiredLength: allowsSupply ? Math.max(maxSupplyTiers, 1) : undefined,
            })
            : null;
        const supplyFeesByBranch = hasFee && allowsSupply
            ? this.normalizeSupplyFeesByBranch(dto.supplyFeesByBranch, uniqueBranches, {
                defaultLength: supplyFeeByCount?.length,
            })
            : null;
        const primaryBranch = scopeRows[0].branch;
        const branchSummary = uniqueBranches.length === 1
            ? uniqueBranches[0]
            : uniqueBranches.join(', ');
        const batchSummary = uniqueBatches.length > 0
            ? uniqueBatches.join(', ')
            : dto.batch;
        const exam = this.examRepo.create({
            name: dto.name.trim(),
            examCategory,
            type: allowedTypes[0],
            allowedTypes,
            regulationId: dto.regulationId,
            college: dto.college,
            course: (courseSummary || dto.course || '').slice(0, 100),
            branch: branchSummary.slice(0, 100) || primaryBranch,
            batch: (batchSummary || '').slice(0, 50),
            yearOfStudy: uniqueYears[0] ?? dto.yearOfStudy ?? 1,
            semester: uniqueSemesters[0] ?? dto.semester ?? 1,
            packageFee,
            duplicateHallTicketFee: duplicateHallTicketFeeRaw,
            packageFees,
            supplyFeeByCount,
            supplyFeesByBranch,
            examinationStartDate: dto.examinationStartDate || null,
            examinationEndDate: dto.examinationEndDate || null,
            applicationStartDate: hasFee ? (dto.applicationStartDate || null) : null,
            applicationEndDate: hasFee ? (dto.applicationEndDate || null) : null,
            lateFeeStartDate: hasFee ? (dto.lateFeeStartDate || null) : null,
            instructions: hasFee
                ? (dto.instructions || null)
                : (dto.instructions ? `${dto.instructions} [NO_FEE]` : '[NO_FEE]'),
            status: dto.submitForApproval
                ? ExamStatus.PENDING_APPROVAL
                : ExamStatus.DRAFT,
            hallTicketsReleasedAt: null,
            examSubjects: subjectFees.map((s) => this.examSubjectRepo.create({
                subjectId: s.subjectId,
                branch: s.branch,
                section: s.section,
                fee: hasFee ? s.fee : 0,
                examDate: s.examDate || null,
                marksEntryDeadline: s.marksEntryDeadline || null,
                session: s.session || null,
                startTime: s.startTime || null,
                endTime: s.endTime || null,
                durationMinutes: s.durationMinutes || null,
            })),
            lateFeeSlabs: hasFee ? this.normalizeLateFeeSlabs(dto.lateFeeSlabs ?? []).map((slab) => this.lateFeeSlabRepo.create({ ...slab })) : [],
            scopes: scopeRows.map((row) => this.examScopeRepo.create({ ...row })),
        });
        const saved = await this.examRepo.save(exam);
        saved.hasFee = isExamFeeConnected(saved);
        return saved;
    }
    async findAll(status, examCategory = 'EXTERNAL', actor) {
        const qb = this.examRepo
            .createQueryBuilder('exam')
            .leftJoinAndSelect('exam.scopes', 'scopes')
            .leftJoinAndSelect('exam.examSubjects', 'examSubjects')
            .leftJoinAndSelect('examSubjects.subject', 'subject')
            .leftJoinAndSelect('exam.lateFeeSlabs', 'lateFeeSlabs')
            .where('exam.examCategory = :examCategory', { examCategory })
            .orderBy('exam.createdAt', 'DESC');

        if (status) {
            qb.andWhere('exam.status = :status', { status });
        }

        if (actor && !actor.isSuperAdmin) {
            const collegeNames = Array.isArray(actor.collegeNames) ? actor.collegeNames.filter(Boolean) : [];
            if (collegeNames.length > 0) {
                qb.andWhere('(exam.college IN (:...actorCollegeNames) OR scopes.college IN (:...actorCollegeNames))', {
                    actorCollegeNames: collegeNames,
                });
            }
            const courseNames = Array.isArray(actor.courseNames) ? actor.courseNames.filter(Boolean) : [];
            if (courseNames.length > 0) {
                qb.andWhere('(exam.course IN (:...actorCourseNames) OR scopes.course IN (:...actorCourseNames))', {
                    actorCourseNames: courseNames,
                });
            }
        }

        const exams = await qb.getMany();
        for (const exam of exams) {
            exam.hasFee = isExamFeeConnected(exam);
        }
        return exams;
    }
    async getInternalNotificationOptions(regulationId, actor) {
        await this.regulationsService.findOne(Number(regulationId), actor);
        const mappings = await this.subjectsService.findAllMappings({ regulationId: Number(regulationId) });
        // Exclude external-only subjects (internalMarks <= 0) from internal exam notifications
        return (mappings || []).filter((m) => Number(m.subject?.internalMarks ?? 0) > 0);
    }
    async findOne(id, actor) {
        const exam = await this.examRepo.findOne({
            where: { id },
            relations: ['regulation', 'examSubjects', 'examSubjects.subject', 'scopes', 'lateFeeSlabs'],
        });
        if (!exam)
            throw AppError.notFound('Examination not found');

        if (actor && !actor.isSuperAdmin) {
            const collegeNames = Array.isArray(actor.collegeNames) ? actor.collegeNames.filter(Boolean) : [];
            if (collegeNames.length > 0) {
                const examColleges = new Set([
                    exam.college,
                    ...(exam.scopes || []).map((s) => s.college),
                ].filter(Boolean));
                if (examColleges.size > 0) {
                    const hasMatch = collegeNames.some((c) => examColleges.has(c));
                    if (!hasMatch) {
                        throw AppError.forbidden('You do not have access to this examination');
                    }
                }
            }
        }

        exam.hasFee = isExamFeeConnected(exam);
        return exam;
    }
    assertExternalExam(exam) {
        if (exam.examCategory === 'INTERNAL') {
            throw AppError.badRequest('Internal examination notifications do not use the external examination workflow');
        }
    }
    async update(id, dto, actor = {}) {
        const exam = await this.findOne(id);
        if (exam.examCategory === 'INTERNAL') {
            return this.updateInternal(id, dto);
        }
        this.assertExternalExam(exam);
        if (exam.status === ExamStatus.ARCHIVED) {
            throw AppError.badRequest('Archived examinations cannot be updated');
        }
        if (dto.subjects) {
            const branch = dto.branch ??
                exam.scopes?.[0]?.branch ??
                exam.branch;
            const branches = dto.scopes?.map((s) => s.branch).filter(Boolean) ??
                (exam.scopes?.length
                    ? [...new Set(exam.scopes.map((s) => s.branch))]
                    : [branch]);
            const uniqueCourses = Array.isArray(dto.courses) && dto.courses.length > 0
                ? dto.courses
                : (dto.course ? String(dto.course).split(',').map((c) => c.trim()).filter(Boolean) : (exam.course ? [exam.course] : []));
            await this.validateExamSubjectsPerBranch(
                dto.regulationId ?? exam.regulationId,
                dto.course ?? exam.course,
                branches,
                dto.batch ?? exam.batch,
                dto.yearOfStudy ?? exam.yearOfStudy,
                dto.semester ?? exam.semester,
                dto.subjects,
                dto.batches,
                dto.yearOfStudies,
                dto.semesters,
                uniqueCourses,
            );
            await this.examSubjectRepo.delete({ examId: id });
            const subjectFees = this.normalizeSubjectFees(dto.subjects);
            this.assertSubjectDatesInWindow(subjectFees, dto.examinationStartDate ?? exam.examinationStartDate, dto.examinationEndDate ?? exam.examinationEndDate);
            exam.examSubjects = subjectFees.map((s) => this.examSubjectRepo.create({
                examId: id,
                subjectId: s.subjectId,
                branch: s.branch,
                section: s.section,
                fee: s.fee,
                examDate: s.examDate,
                marksEntryDeadline: s.marksEntryDeadline || null,
                session: s.session,
                startTime: s.startTime,
                endTime: s.endTime,
                durationMinutes: s.durationMinutes,
            }));
        }
        if (dto.scopes?.length) {
            await this.examScopeRepo.delete({ examId: id });
            const scopeRows = this.expandScopeRows({
                ...dto,
                college: dto.college ?? exam.college ?? '',
                course: dto.course ?? exam.course,
                batch: dto.batch ?? exam.batch,
                yearOfStudy: dto.yearOfStudy ?? exam.yearOfStudy,
                semester: dto.semester ?? exam.semester,
                regulationId: dto.regulationId ?? exam.regulationId,
                name: dto.name ?? exam.name,
                subjects: dto.subjects ?? [],
            }, dto.scopes);
            exam.scopes = scopeRows.map((row) => this.examScopeRepo.create({ ...row, examId: id }));
            const uniqueBranches = [...new Set(scopeRows.map((r) => r.branch))];
            exam.branch =
                uniqueBranches.length === 1
                    ? uniqueBranches[0]
                    : uniqueBranches.join(', ').slice(0, 100);
        }
        if (dto.lateFeeSlabs) {
            await this.lateFeeSlabRepo.delete({ examId: id });
            exam.lateFeeSlabs = this.normalizeLateFeeSlabs(dto.lateFeeSlabs).map((slab) => this.lateFeeSlabRepo.create({ ...slab, examId: id }));
        }
        this.validateDates({
            applicationEndDate: dto.applicationEndDate ?? exam.applicationEndDate,
            examinationStartDate: dto.examinationStartDate ?? exam.examinationStartDate,
            examinationEndDate: dto.examinationEndDate ?? exam.examinationEndDate,
        });
        if (dto.types?.length || dto.type) {
            const allowed = this.resolveCreateTypes({
                name: exam.name,
                regulationId: exam.regulationId,
                college: exam.college ?? '',
                course: exam.course,
                batch: exam.batch,
                yearOfStudy: exam.yearOfStudy,
                semester: exam.semester,
                subjects: [],
                type: dto.type,
                types: dto.types,
            });
            exam.allowedTypes = allowed;
            exam.type = allowed[0];
        }
        const nextAllowed = this.getAllowedTypes(exam);
        const scopeBranches = exam.scopes?.length
            ? [...new Set(exam.scopes.map((s) => s.branch))]
            : [exam.branch];
        const hasFee = (dto.hasFee !== undefined ? dto.hasFee : isExamFeeConnected(exam)) !== false;
        const nextPackageFees = dto.packageFees !== undefined
            ? (hasFee ? this.normalizePackageFees(dto.packageFees, scopeBranches) : null)
            : exam.packageFees;
        const nextPackageFee = dto.packageFee !== undefined
            ? (hasFee && dto.packageFee != null && dto.packageFee !== ''
                ? Number(dto.packageFee)
                : null)
            : exam.packageFee;
        const nextDuplicateHallTicketFee = dto.duplicateHallTicketFee !== undefined
            ? (hasFee && dto.duplicateHallTicketFee != null && dto.duplicateHallTicketFee !== ''
                ? Number(dto.duplicateHallTicketFee)
                : null)
            : exam.duplicateHallTicketFee;
        if (nextDuplicateHallTicketFee != null && (!Number.isFinite(Number(nextDuplicateHallTicketFee)) || Number(nextDuplicateHallTicketFee) < 0)) {
            throw AppError.badRequest('Duplicate hall ticket fee must be a non-negative number');
        }
        if (hasFee && nextAllowed.includes(ExamType.REGULAR)) {
            const hasDefault = nextPackageFee != null &&
                !Number.isNaN(Number(nextPackageFee)) &&
                Number(nextPackageFee) >= 0;
            const hasScoped = Array.isArray(nextPackageFees) && nextPackageFees.length > 0;
            if (!hasDefault && !hasScoped) {
                throw AppError.badRequest('Package fee is required when Regular enrollment is allowed');
            }
        }
        let nextSupplyFeeByCount = exam.supplyFeeByCount;
        let nextSupplyFeesByBranch = exam.supplyFeesByBranch;
        const allowsSupply = nextAllowed.some((t) => this.isCountBasedExamType(t));
        if (hasFee && (dto.supplyFeeByCount !== undefined ||
            dto.supplyFeesByBranch !== undefined ||
            allowsSupply)) {
            const maxSupplyTiers = this.supplyTierCountFromMaxPapers(this.maxSubjectCountAcrossBranches(exam.examSubjects, scopeBranches));
            nextSupplyFeeByCount = this.normalizeSupplyFeeByCount(dto.supplyFeeByCount !== undefined
                ? dto.supplyFeeByCount
                : exam.supplyFeeByCount, {
                required: allowsSupply,
                requiredLength: allowsSupply ? Math.max(maxSupplyTiers, 1) : undefined,
            });
            nextSupplyFeesByBranch = this.normalizeSupplyFeesByBranch(dto.supplyFeesByBranch !== undefined
                ? dto.supplyFeesByBranch
                : exam.supplyFeesByBranch, scopeBranches, {
                defaultLength: nextSupplyFeeByCount?.length,
            });
        }
        if (!hasFee || !allowsSupply) {
            nextSupplyFeeByCount = null;
            nextSupplyFeesByBranch = null;
        }
        Object.assign(exam, {
            name: dto.name ?? exam.name,
            type: exam.type,
            regulationId: dto.regulationId ?? exam.regulationId,
            college: dto.college ?? exam.college,
            course: (Array.isArray(dto.courses) && dto.courses.length > 0 ? dto.courses.join(', ') : (dto.course ?? exam.course)).slice(0, 100),
            branch: dto.branch ?? exam.branch,
            batch: dto.batch ?? exam.batch,
            yearOfStudy: dto.yearOfStudy ?? exam.yearOfStudy,
            semester: dto.semester ?? exam.semester,
            packageFee: nextPackageFee,
            duplicateHallTicketFee: nextDuplicateHallTicketFee,
            packageFees: nextPackageFees,
            supplyFeeByCount: nextSupplyFeeByCount,
            supplyFeesByBranch: nextSupplyFeesByBranch,
            examinationStartDate: dto.examinationStartDate ?? exam.examinationStartDate,
            examinationEndDate: dto.examinationEndDate ?? exam.examinationEndDate,
            applicationStartDate: dto.applicationStartDate ?? exam.applicationStartDate,
            applicationEndDate: dto.applicationEndDate ?? exam.applicationEndDate,
            lateFeeStartDate: dto.lateFeeStartDate ?? exam.lateFeeStartDate,
            instructions: dto.instructions ?? exam.instructions,
            rejectionRemarks: null,
            status: dto.submitForApproval === true
                ? ExamStatus.PENDING_APPROVAL
                : exam.status === ExamStatus.REJECTED
                    ? ExamStatus.DRAFT
                    : exam.status,
        });
        const savedExam = await this.examRepo.save(exam);
        savedExam.hasFee = isExamFeeConnected(savedExam);
        if (savedExam.status === ExamStatus.PUBLISHED) {
            try {
                const fullExam = await this.findOne(id);
                await this.sdms.createOrReplaceExamEventsForPublishedExam(fullExam, actor);
            } catch (err) {
                log.error({ err, examId: id }, 'Failed to sync SDMS exam events on update');
            }
        }
        return savedExam;
    }
    async updateExamDates(id, dto, actor = {}) {
        const exam = await this.findOne(id, actor);
        if (exam.status === ExamStatus.ARCHIVED) {
            throw AppError.badRequest('Archived examinations cannot be updated');
        }
        const examinationStartDate = dto.examinationStartDate !== undefined
            ? (dto.examinationStartDate?.trim() || null)
            : exam.examinationStartDate;
        const examinationEndDate = dto.examinationEndDate !== undefined
            ? (dto.examinationEndDate?.trim() || null)
            : exam.examinationEndDate;

        this.validateDates({
            applicationEndDate: exam.applicationEndDate,
            examinationStartDate,
            examinationEndDate,
        });

        exam.examinationStartDate = examinationStartDate;
        exam.examinationEndDate = examinationEndDate;

        if (Array.isArray(dto.subjects) && dto.subjects.length > 0) {
            const timeToMinutes = (value) => {
                const [h, m] = value.split(':').map((x) => parseInt(x, 10));
                return h * 60 + m;
            };

            const existingSubjects = exam.examSubjects || [];
            for (const input of dto.subjects) {
                const rawDate = (input.examDate ?? '').trim();
                const examDate = rawDate || null;
                if (examDate && !/^\d{4}-\d{2}-\d{2}$/.test(examDate)) {
                    throw AppError.badRequest(`Invalid exam date for subject ${input.subjectId} (use YYYY-MM-DD)`);
                }
                if (examDate && examinationStartDate && examDate < examinationStartDate) {
                    throw AppError.badRequest(`Subject exam date ${examDate} is before examination start ${examinationStartDate}`);
                }
                if (examDate && examinationEndDate && examDate > examinationEndDate) {
                    throw AppError.badRequest(`Subject exam date ${examDate} is after examination end ${examinationEndDate}`);
                }
                if (examDate && exam.applicationEndDate && examDate <= exam.applicationEndDate) {
                    throw AppError.badRequest(`Subject exam date ${examDate} must be strictly after application closing date ${exam.applicationEndDate}`);
                }

                let session = (input.session ?? '').trim().toUpperCase() || null;
                if (session && session !== 'FN' && session !== 'AN') {
                    throw AppError.badRequest('Session must be FN or AN');
                }

                const startTime = (input.startTime ?? '').trim() || null;
                const endTime = (input.endTime ?? '').trim() || null;
                for (const [label, val] of [['start', startTime], ['end', endTime]]) {
                    if (val && !/^([01]\d|2[0-3]):[0-5]\d$/.test(val)) {
                        throw AppError.badRequest(`Invalid ${label} time (use HH:MM)`);
                    }
                }

                let durationMinutes = input.durationMinutes != null && input.durationMinutes !== ''
                    ? parseInt(String(input.durationMinutes), 10)
                    : null;
                if (startTime && endTime) {
                    const diff = timeToMinutes(endTime) - timeToMinutes(startTime);
                    if (diff <= 0) {
                        throw AppError.badRequest('End time must be after start time');
                    }
                    if (durationMinutes == null) durationMinutes = diff;
                }
                if (!session && startTime) {
                    session = timeToMinutes(startTime) < 12 * 60 ? 'FN' : 'AN';
                }

                const target = existingSubjects.find((es) => {
                    if (input.id && es.id === input.id) return true;
                    const b1 = (es.branch || '').trim();
                    const b2 = (input.branch || '').trim();
                    const s1 = (es.section || '').trim();
                    const s2 = (input.section || '').trim();
                    return es.subjectId === input.subjectId && b1 === b2 && s1 === s2;
                });

                if (target) {
                    target.examDate = examDate;
                    target.session = session;
                    target.startTime = startTime;
                    target.endTime = endTime;
                    target.durationMinutes = durationMinutes;
                    await this.examSubjectRepo.save(target);
                }
            }
        }

        const savedExam = await this.examRepo.save(exam);
        if (savedExam.status === ExamStatus.PUBLISHED) {
            try {
                const fullExam = await this.findOne(id, actor);
                await this.sdms.createOrReplaceExamEventsForPublishedExam(fullExam, actor);
            } catch (err) {
                log.error({ err, examId: id }, 'Failed to sync SDMS exam events on dates update');
            }
        }
        return this.findOne(id, actor);
    }
    async updateInternal(id, dto) {
        const exam = await this.findOne(id);
        if (exam.examCategory !== 'INTERNAL') {
            throw AppError.badRequest('Only internal examinations can use this update operation');
        }
        if (exam.status !== ExamStatus.DRAFT && exam.status !== ExamStatus.REJECTED) {
            throw AppError.badRequest('Only draft or rejected internal examinations can be edited');
        }
        const name = String(dto.name ?? '').trim();
        if (!name) {
            throw AppError.badRequest('Examination name is required');
        }
        const regulationId = Number(dto.regulationId);
        await this.regulationsService.findOne(regulationId);
        const scopeInputs = this.resolveCreateScopes(dto);
        const scopeRows = this.expandScopeRows(dto, scopeInputs);
        const scopeBranches = [...new Set(scopeRows.map((row) => row.branch))];
        const courses = Array.isArray(dto.courses) && dto.courses.length > 0
            ? dto.courses
            : (dto.course ? String(dto.course).split(',').map((value) => value.trim()).filter(Boolean) : []);
        const batches = Array.isArray(dto.batches) && dto.batches.length > 0
            ? dto.batches
            : (dto.batch ? String(dto.batch).split(',').map((value) => value.trim()).filter(Boolean) : []);
        const years = Array.isArray(dto.yearOfStudies) && dto.yearOfStudies.length > 0
            ? dto.yearOfStudies.map(Number)
            : [Number(dto.yearOfStudy)];
        const semesters = Array.isArray(dto.semesters) && dto.semesters.length > 0
            ? dto.semesters.map(Number)
            : [Number(dto.semester)];
        await this.validateExamSubjectsPerBranch(
            regulationId,
            courses.join(', '),
            scopeBranches,
            batches[0],
            years[0],
            semesters[0],
            dto.subjects,
            batches,
            years,
            semesters,
            courses,
        );
        this.validateDates(dto);
        const subjectRows = this.normalizeSubjectFees(dto.subjects);
        this.assertSubjectDatesInWindow(
            subjectRows,
            dto.examinationStartDate,
            dto.examinationEndDate,
        );

        await this.examSubjectRepo.delete({ examId: id });
        await this.examScopeRepo.delete({ examId: id });
        exam.name = name;
        exam.regulationId = regulationId;
        exam.college = String(dto.college ?? '').trim().slice(0, 150);
        exam.course = courses.join(', ').slice(0, 100);
        exam.branch = scopeBranches.join(', ').slice(0, 100);
        exam.batch = batches.join(', ').slice(0, 50);
        exam.yearOfStudy = years[0];
        exam.semester = semesters[0];
        exam.examinationStartDate = dto.examinationStartDate;
        exam.examinationEndDate = dto.examinationEndDate;
        exam.rejectionRemarks = null;
        exam.examSubjects = subjectRows.map((subject) =>
            this.examSubjectRepo.create({
                examId: id,
                subjectId: subject.subjectId,
                branch: subject.branch,
                section: subject.section,
                fee: 0,
                examDate: subject.examDate,
                marksEntryDeadline: subject.marksEntryDeadline || null,
            }),
        );
        exam.scopes = scopeRows.map((scope) =>
            this.examScopeRepo.create({ ...scope, examId: id }),
        );
        return this.examRepo.save(exam);
    }
    async syncEventsForPublishedExams(actor = {}) {
        const publishedExams = await this.examRepo.find({
            where: { status: ExamStatus.PUBLISHED },
            relations: ['scopes', 'examSubjects', 'lateFeeSlabs'],
        });
        const externalExams = publishedExams.filter(
            (exam) => exam.examCategory !== 'INTERNAL',
        );
        let totalCreated = 0;
        for (const exam of externalExams) {
            try {
                const res = await this.sdms.createOrReplaceExamEventsForPublishedExam(exam, actor);
                totalCreated += res.created ?? 0;
            } catch (err) {
                log.error({ err, examId: exam.id }, 'Failed to sync exam events');
            }
        }
        return { syncedExams: externalExams.length, totalCreated };
    }
    async submitForApproval(id) {
        const exam = await this.findOne(id);
        if (exam.status !== ExamStatus.DRAFT && exam.status !== ExamStatus.REJECTED) {
            throw AppError.badRequest('Examination cannot be submitted');
        }
        if (!exam.examSubjects?.length) {
            throw AppError.badRequest('At least one subject is required');
        }
        exam.status = ExamStatus.PENDING_APPROVAL;
        exam.rejectionRemarks = null;
        return this.examRepo.save(exam);
    }
    async approve(id, approverName) {
        const exam = await this.findOne(id);
        if (exam.status !== ExamStatus.PENDING_APPROVAL) {
            throw AppError.badRequest('Examination is not pending approval');
        }
        exam.status = ExamStatus.APPROVED;
        exam.approvedBy = approverName;
        exam.approvedAt = new Date();
        exam.rejectionRemarks = null;
        return this.examRepo.save(exam);
    }
    async reject(id, dto) {
        const exam = await this.findOne(id);
        if (exam.status !== ExamStatus.PENDING_APPROVAL) {
            throw AppError.badRequest('Examination is not pending approval');
        }
        exam.status = ExamStatus.REJECTED;
        exam.rejectionRemarks = dto.remarks;
        return this.examRepo.save(exam);
    }
    async publish(id, _dto, actor) {
        const exam = await this.findOne(id);
        if (exam.status !== ExamStatus.APPROVED) {
            throw AppError.badRequest('Only approved examinations can be published');
        }
        exam.status = ExamStatus.PUBLISHED;
        exam.publishedAt = new Date();
        await this.examRepo.save(exam);
        const publishedExam = await this.findOne(id);
        if (exam.examCategory === 'INTERNAL') {
            return publishedExam;
        }
        // Create SDMS timeline events for scoped students (admin calendar).
        // Don't block publication if SDMS is temporarily unreachable.
        try {
            await this.sdms.createOrReplaceExamEventsForPublishedExam(publishedExam, actor);
        }
        catch (err) {
            log.error({ err, examId: id }, 'Failed to create SDMS exam events');
        }
        // Due clearance snapshot for eligible students (does not block publish).
        let dueSummary = null;
        try {
            const eligible = await this.listEligibleStudents(id);
            dueSummary = eligible.dueSummary ?? null;
        }
        catch (err) {
            log.error({ err, examId: id }, 'Failed to compute due clearance on publish');
        }
        return Object.assign(publishedExam, { dueSummary });
    }
    async releaseHallTickets(id) {
        const exam = await this.findOne(id);
        if (exam.status !== ExamStatus.PUBLISHED) {
            throw AppError.badRequest('Only published examinations can release hall tickets');
        }
        const missingDates = (exam.examSubjects ?? []).filter((es) => !es.examDate);
        if (missingDates.length) {
            throw AppError.badRequest('Every subject must have an exam date before releasing hall tickets');
        }
        if (!exam.hallTicketsReleasedAt) {
            exam.hallTicketsReleasedAt = new Date();
            await this.examRepo.save(exam);
        }
        return this.findOne(id);
    }
    async resolveExamCollege(exam) {
        if (exam.college?.trim())
            return exam.college.trim();
        try {
            const regulation = await this.regulationsService.findOne(exam.regulationId);
            const scopes = regulation.scopes ?? [];
            const match = scopes.find((s) => s.courseName === exam.course &&
                (s.batch === exam.batch || !exam.batch));
            if (match?.collegeName)
                return match.collegeName;
            const byCourse = scopes.find((s) => s.courseName === exam.course);
            if (byCourse?.collegeName)
                return byCourse.collegeName;
        }
        catch {
        }
        throw AppError.badRequest('Exam has no college set. Edit the examination and select a college before publishing.');
    }
    async isExamDueRestrictionEnabled() {
        if (!this.settings?.isExamDueRestrictionEnabled) return true;
        try {
            return await this.settings.isExamDueRestrictionEnabled();
        }
        catch {
            return true;
        }
    }
    async getDueClearanceForStudent(student) {
        const restrictionEnabled = await this.isExamDueRestrictionEnabled();
        const applyRestriction = (due) => {
            const hasOverdue = Boolean(due?.blocked);
            return {
                ...due,
                hasOverdue,
                restrictionEnabled,
                // canApply respects the Settings toggle; blocked still means overdue exists
                canApply: !restrictionEnabled || !hasOverdue,
                blocked: hasOverdue,
            };
        };
        if (typeof this.sdms?.evaluateStudentDueClearance === 'function') {
            try {
                const due = await this.sdms.evaluateStudentDueClearance(student);
                return applyRestriction(due);
            }
            catch (err) {
                log.error({ err, studentId: student?.id }, 'Due Management clearance check failed');
            }
        }
        if (!this.feeManagement?.getStudentDueClearance) {
            return applyRestriction({
                blocked: false,
                canApply: true,
                asOfDate: new Date().toISOString().slice(0, 10),
                totalDue: 0,
                currency: 'INR',
                byHead: [],
                byTerm: [],
                message: 'Due check unavailable.',
                verification: { matched: true, notes: [] },
                skipped: true,
                reason: 'fee_management_service_missing',
            });
        }
        try {
            const due = await this.feeManagement.getStudentDueClearance(student);
            return applyRestriction(due);
        }
        catch (err) {
            log.error({ err, studentId: student?.id }, 'Fee due clearance check failed');
            return applyRestriction({
                blocked: false,
                canApply: true,
                asOfDate: new Date().toISOString().slice(0, 10),
                totalDue: 0,
                currency: 'INR',
                byHead: [],
                byTerm: [],
                message: 'Due check failed; treating as clear.',
                verification: { matched: true, notes: [] },
                skipped: true,
                reason: 'due_check_failed',
            });
        }
    }
    async assertNoOverdueDues(student) {
        const dueClearance = await this.getDueClearanceForStudent(student);
        if (!dueClearance.restrictionEnabled) {
            return { ...dueClearance, canApply: true };
        }
        if (!dueClearance.hasOverdue && !dueClearance.blocked) {
            return dueClearance;
        }
        if (dueClearance.blocked || dueClearance.hasOverdue) {
            throw AppError.badRequest(dueClearance.message || 'Clear all overdue fee dues before continuing.');
        }
        return dueClearance;
    }
    summarizeDueClearance(studentsWithDue) {
        let blockedCount = 0;
        let clearCount = 0;
        let skippedCount = 0;
        let totalOverdue = 0;
        for (const row of studentsWithDue) {
            const d = row.dueClearance;
            if (!d || d.skipped) {
                skippedCount += 1;
                continue;
            }
            if (d.blocked) {
                blockedCount += 1;
                totalOverdue += Number(d.totalDue) || 0;
            }
            else {
                clearCount += 1;
            }
        }
        return {
            asOfDate: new Date().toISOString().slice(0, 10),
            eligible: studentsWithDue.length,
            clearCount,
            blockedCount,
            skippedCount,
            totalOverdueAmount: Math.round(totalOverdue * 100) / 100,
        };
    }
    async listEligibleStudents(examId) {
        const exam = await this.findOne(examId);
        const college = await this.resolveExamCollege(exam);
        const scopes = exam.scopes?.length > 0
            ? exam.scopes.map((s) => ({
                college: s.college,
                course: s.course,
                branch: s.branch,
                branchId: s.branchId,
                batch: s.batch,
                yearOfStudy: s.yearOfStudy,
                semester: s.semester,
                section: s.section,
            }))
            : [
                {
                    college: exam.college,
                    course: exam.course,
                    branch: exam.branch,
                    branchId: null,
                    batch: exam.batch,
                    yearOfStudy: exam.yearOfStudy,
                    semester: exam.semester,
                    section: null,
                },
            ];
        const byRoll = new Map();
        // Backlog-style exams (supply etc.) are also open to students who have
        // moved past the scoped semester, so widen the SDMS query and filter here.
        const includeAhead = this.getAllowedTypes(exam).some((t) => t !== ExamType.REGULAR);
        const fetchForScope = async (scope) => {
            let page = 1;
            let totalPages = 1;
            do {
                const result = await this.sdms.listStudents({
                    college,
                    course: scope.course || exam.course,
                    branch: scope.branch,
                    batch: scope.batch || exam.batch,
                    currentYear: includeAhead ? undefined : scope.yearOfStudy,
                    currentSemester: includeAhead ? undefined : scope.semester,
                    section: includeAhead ? undefined : scope.section || undefined,
                    page,
                    limit: 200,
                });
                totalPages = result.totalPages;
                for (const s of result.items) {
                    if (includeAhead) {
                        const year = Number(s.currentYear);
                        const sem = Number(s.currentSemester);
                        const scopeYear = Number(scope.yearOfStudy);
                        const scopeSem = Number(scope.semester);
                        const exact = year === scopeYear && sem === scopeSem;
                        const ahead = year > scopeYear ||
                            (year === scopeYear && sem > scopeSem);
                        if (!exact && !ahead)
                            continue;
                        if (exact &&
                            scope.section &&
                            (s.section ?? '').trim().toLowerCase() !==
                                scope.section.trim().toLowerCase()) {
                            continue;
                        }
                    }
                    const roll = (s.pinNo || s.admissionNumber || '').trim();
                    if (!roll)
                        continue;
                    const key = roll.toLowerCase();
                    if (byRoll.has(key))
                        continue;
                    byRoll.set(key, {
                        id: s.id,
                        rollNumber: roll,
                        name: s.studentName,
                        admissionNumber: s.admissionNumber,
                        section: s.section,
                        studentStatus: s.studentStatus,
                        college: s.college,
                        course: s.course,
                        branch: s.branch,
                        batch: s.batch,
                        currentYear: s.currentYear,
                        currentSemester: s.currentSemester,
                    });
                }
                page += 1;
            } while (page <= totalPages);
        };
        const byBranch = new Map();
        for (const s of scopes) {
            const list = byBranch.get(s.branch) ?? [];
            list.push(s);
            byBranch.set(s.branch, list);
        }
        for (const [, branchScopes] of byBranch) {
            const allSections = branchScopes.every((s) => !s.section);
            if (allSections) {
                await fetchForScope({
                    branch: branchScopes[0].branch,
                    section: null,
                    yearOfStudy: branchScopes[0].yearOfStudy,
                    semester: branchScopes[0].semester,
                    batch: branchScopes[0].batch,
                    course: branchScopes[0].course,
                });
            }
            else {
                for (const s of branchScopes) {
                    await fetchForScope({
                        branch: s.branch,
                        section: s.section,
                        yearOfStudy: s.yearOfStudy,
                        semester: s.semester,
                        batch: s.batch,
                        course: s.course,
                    });
                }
            }
        }
        const students = Array.from(byRoll.values()).sort((a, b) => a.rollNumber.localeCompare(b.rollNumber));
        const withDue = [];
        for (const s of students) {
            const dueClearance = await this.getDueClearanceForStudent(s);
            withDue.push({
                ...s,
                dueClearance: {
                    blocked: Boolean(dueClearance.blocked),
                    canApply: Boolean(dueClearance.canApply),
                    totalDue: Number(dueClearance.totalDue) || 0,
                    asOfDate: dueClearance.asOfDate,
                    message: dueClearance.message,
                    skipped: Boolean(dueClearance.skipped),
                    byHead: dueClearance.byHead ?? [],
                    byTerm: dueClearance.byTerm ?? [],
                },
            });
        }
        const dueSummary = this.summarizeDueClearance(withDue);
        return {
            exam: {
                id: exam.id,
                name: exam.name,
                college,
                course: exam.course,
                branch: exam.branch,
                batch: exam.batch,
                yearOfStudy: exam.yearOfStudy,
                semester: exam.semester,
                scopes: scopes.map((s) => ({
                    branch: s.branch,
                    section: s.section,
                    yearOfStudy: s.yearOfStudy,
                    semester: s.semester,
                })),
            },
            students: withDue,
            total: withDue.length,
            dueSummary,
        };
    }
    /**
     * The papers a given student sits for: common papers (no branch), their
     * branch's papers (no section), and their section's papers.
     */
    examSubjectsForBranch(exam, branch, section) {
        const wantedBranch = (branch ?? '').trim().toLowerCase();
        const wantedSection = (section ?? '').trim().toLowerCase();
        return (exam.examSubjects ?? []).filter((es) => {
            const b = (es.branch ?? '').trim().toLowerCase();
            const s = (es.section ?? '').trim().toLowerCase();
            if (b && wantedBranch && b !== wantedBranch)
                return false;
            if (s && s !== wantedSection)
                return false;
            return true;
        });
    }
    /**
     * Latest result for each paper in this exam's semester. Supply enrollment
     * is allowed only when the latest recorded attempt is explicitly failed.
     */
    async supplyResultStatus(exam, roll, branchSubjects) {
        const codeToSubjectIds = new Map();
        for (const es of branchSubjects) {
            const code = es.subject?.code?.trim().toLowerCase();
            if (!code)
                continue;
            const ids = codeToSubjectIds.get(code) ?? [];
            ids.push(es.subjectId);
            codeToSubjectIds.set(code, ids);
        }
        const statusBySubjectId = new Map();
        if (codeToSubjectIds.size === 0)
            return statusBySubjectId;
        const results = await this.subjectResultRepo
            .createQueryBuilder('r')
            .where('LOWER(r.studentRollNumber) = LOWER(:roll)', { roll })
            .andWhere('r.yearOfStudy = :yearOfStudy', { yearOfStudy: exam.yearOfStudy })
            .andWhere('r.semester = :semester', { semester: exam.semester })
            .andWhere('LOWER(r.subjectCode) IN (:...codes)', {
            codes: [...codeToSubjectIds.keys()],
        })
            .orderBy('r.attemptNumber', 'DESC')
            .addOrderBy('r.updatedAt', 'DESC')
            .addOrderBy('r.id', 'DESC')
            .getMany();
        const latestByCode = new Map();
        for (const result of results) {
            const code = result.subjectCode.trim().toLowerCase();
            if (!latestByCode.has(code))
                latestByCode.set(code, result);
        }
        for (const [code, subjectIds] of codeToSubjectIds) {
            const result = latestByCode.get(code);
            const status = result
                ? {
                    eligible: !result.passed,
                    grade: result.grade,
                    gradePoints: result.gradePoints == null ? null : Number(result.gradePoints),
                    passed: !!result.passed,
                    attemptNumber: result.attemptNumber,
                }
                : {
                    eligible: true,
                    grade: null,
                    gradePoints: null,
                    passed: null,
                    attemptNumber: null,
                };
            for (const subjectId of subjectIds)
                statusBySubjectId.set(subjectId, status);
        }
        return statusBySubjectId;
    }
    examScopeRows(exam) {
        if (exam.scopes?.length) {
            return exam.scopes.map((s) => ({
                college: s.college,
                course: s.course,
                branch: s.branch,
                batch: s.batch,
                yearOfStudy: s.yearOfStudy,
                semester: s.semester,
                section: s.section,
            }));
        }
        return [
            {
                college: exam.college,
                course: exam.course,
                branch: exam.branch,
                batch: exam.batch,
                yearOfStudy: exam.yearOfStudy,
                semester: exam.semester,
                section: null,
            },
        ];
    }
    /**
     * Where the student stands relative to the exam's scope rows:
     * - exact: same year/semester (and section when scoped)
     * - ahead: past the exam's semester — may hold backlogs from it
     * Section is ignored for "ahead" students since their current section
     * belongs to their current semester, not the scoped one.
     */
    studentScopePosition(exam, student) {
        const scopes = this.examScopeRows(exam);
        const studentBranch = (student.branch ?? '').trim().toLowerCase();
        const studentCourse = (student.course ?? '').trim().toLowerCase();
        const studentBatch = (student.batch ?? '').trim().toLowerCase();
        const studentSection = (student.section ?? '').trim().toLowerCase();
        const year = Number(student.currentYear);
        const sem = Number(student.currentSemester);
        let exact = false;
        let ahead = false;
        for (const s of scopes) {
            if (s.course?.trim() &&
                studentCourse &&
                s.course.trim().toLowerCase() !== studentCourse) {
                continue;
            }
            if (s.batch?.trim() &&
                studentBatch &&
                s.batch.trim().toLowerCase() !== studentBatch) {
                continue;
            }
            if (s.branch.trim().toLowerCase() !== studentBranch)
                continue;
            const scopeYear = Number(s.yearOfStudy);
            const scopeSem = Number(s.semester);
            if (scopeYear === year && scopeSem === sem) {
                if (s.section &&
                    s.section.trim().toLowerCase() !== studentSection) {
                    continue;
                }
                exact = true;
            }
            else if (year > scopeYear ||
                (year === scopeYear && sem > scopeSem)) {
                ahead = true;
            }
        }
        return { exact, ahead };
    }
    /**
     * Exam types this specific student may enroll as. Students exactly in
     * the scoped semester get every allowed type; students in a higher
     * semester get only the backlog-style types (supply / improvement /
     * special supply), never regular.
     */
    eligibleTypesForStudent(exam, student) {
        const allowed = this.getAllowedTypes(exam);
        const { exact, ahead } = this.studentScopePosition(exam, student);
        if (exact)
            return allowed;
        if (ahead)
            return allowed.filter((t) => t !== ExamType.REGULAR);
        return [];
    }
    studentMatchesExam(exam, student) {
        return this.eligibleTypesForStudent(exam, student).length > 0;
    }
    assertApplicationWindow(exam) {
        const today = new Date().toISOString().slice(0, 10);
        if (exam.applicationStartDate && today < exam.applicationStartDate) {
            throw AppError.badRequest('Applications have not opened yet');
        }
        if (exam.applicationEndDate && today > exam.applicationEndDate) {
            throw AppError.badRequest('Application window has closed');
        }
    }
    async loadStudentForEnrollment(studentId) {
        const student = await this.sdms.getStudent(studentId);
        if (!student)
            throw AppError.notFound('Student profile not found');
        const section = student.section?.trim() ||
            student.studentSection?.sectionName?.trim() ||
            null;
        return {
            id: student.id,
            studentName: student.studentName,
            photoUrl: student.photoUrl ?? null,
            pinNo: student.pinNo,
            admissionNumber: student.admissionNumber,
            college: student.college,
            course: student.course,
            branch: student.branch,
            batch: student.batch,
            section,
            currentYear: student.currentYear,
            currentSemester: student.currentSemester,
        };
    }
    resolveRoll(student) {
        const roll = (student.pinNo || student.admissionNumber || '').trim();
        if (!roll) {
            throw AppError.badRequest('Student has no PIN / roll number');
        }
        return roll;
    }
    async listPublishedExamsForStudent(studentId) {
        const [student, exams] = await Promise.all([
            this.loadStudentForEnrollment(studentId),
            this.examRepo
                .createQueryBuilder('e')
                .leftJoinAndSelect('e.scopes', 'scopes')
                .where('e.status = :status', { status: ExamStatus.PUBLISHED })
                .andWhere("(e.examCategory IS NULL OR e.examCategory != 'INTERNAL')")
                .orderBy('e.createdAt', 'DESC')
                .getMany(),
        ]);
        const inScope = exams.filter((e) =>
            isExamFeeConnected(e) && this.studentMatchesExam(e, student),
        );
        if (inScope.length === 0) {
            return [];
        }

        const inScopeIds = inScope.map((e) => e.id);
        const roll = this.resolveRoll(student);

        const [subjectRows, initialApps, dueClearance] = await Promise.all([
            this.examSubjectRepo.find({
                where: { examId: In(inScopeIds) },
                select: ['id', 'examId', 'subjectId', 'branch', 'section'],
            }),
            this.applicationRepo
                .createQueryBuilder('a')
                .leftJoinAndSelect('a.feeRecord', 'fee')
                .where('a.examId IN (:...ids)', { ids: inScopeIds })
                .andWhere('LOWER(a.studentRollNumber) = LOWER(:roll)', { roll })
                .getMany(),
            this.getDueClearanceForStudent(student),
        ]);

        const subjectsByExamId = new Map();
        for (const es of subjectRows) {
            if (!subjectsByExamId.has(es.examId)) subjectsByExamId.set(es.examId, []);
            subjectsByExamId.get(es.examId).push(es);
        }
        for (const exam of inScope) {
            exam.examSubjects = subjectsByExamId.get(exam.id) ?? [];
        }

        let allApps = initialApps;
        // Only sync with Fee Management if the student actually has a paid application to verify
        if (allApps.some((a) => a.feeRecord?.status === FeeStatus.PAID)) {
            const syncRes = await this.syncTransactionsWithFeeManagement({ studentRollNumber: roll }).catch(() => null);
            if (syncRes?.rolledBackCount > 0) {
                allApps = await this.applicationRepo
                    .createQueryBuilder('a')
                    .leftJoinAndSelect('a.feeRecord', 'fee')
                    .where('a.examId IN (:...ids)', { ids: inScopeIds })
                    .andWhere('LOWER(a.studentRollNumber) = LOWER(:roll)', { roll })
                    .getMany();
            }
        }

        const appsByExam = new Map();
        for (const app of allApps) {
            const list = appsByExam.get(app.examId) ?? [];
            list.push(app);
            appsByExam.set(app.examId, list);
        }
        return inScope.map((exam) => {
            const apps = appsByExam.get(exam.id) ?? [];
            const allowedTypes = this.eligibleTypesForStudent(exam, student);
            const hasPaidApp = apps.some((a) => a.feeRecord?.status === FeeStatus.PAID);
            const openTypes = hasPaidApp ? [] : allowedTypes;
            return {
                id: exam.id,
                name: exam.name,
                type: exam.type,
                allowedTypes,
                college: exam.college,
                course: exam.course,
                branch: exam.branch,
                batch: exam.batch,
                yearOfStudy: exam.yearOfStudy,
                semester: exam.semester,
                applicationStartDate: exam.applicationStartDate,
                applicationEndDate: exam.applicationEndDate,
                examinationStartDate: exam.examinationStartDate,
                examinationEndDate: exam.examinationEndDate,
                packageFee: this.packageFeeForScope(exam, student.branch, student.section),
                supplyFeeByCount: this.supplyFeeForScope(exam, student.branch),
                subjectCount: this.examSubjectsForBranch(exam, student.branch, student.section).length,
                alreadyApplied: hasPaidApp,
                openTypes,
                applications: apps.map((a) => ({
                    id: a.id,
                    examType: a.examType,
                    feeRecordId: a.feeRecordId,
                    feeStatus: a.feeRecord?.status ?? null,
                })),
                dueClearance,
                canApply: Boolean(dueClearance.canApply) && openTypes.length > 0,
            };
        });
    }
    async getPublishedExamForStudent(examId, studentId) {
        const student = await this.loadStudentForEnrollment(studentId);
        const exam = await this.findOne(examId);
        if (exam.examCategory === 'INTERNAL' || !isExamFeeConnected(exam)) {
            throw AppError.badRequest('This examination does not accept student applications');
        }
        if (exam.status !== ExamStatus.PUBLISHED) {
            throw AppError.badRequest('Examination is not published');
        }
        if (!this.studentMatchesExam(exam, student)) {
            throw AppError.forbidden('You are not in the scope of this examination');
        }
        const roll = this.resolveRoll(student);
        await this.syncTransactionsWithFeeManagement({ studentRollNumber: roll, examId }).catch(() => undefined);
        const applications = await this.applicationRepo
            .createQueryBuilder('a')
            .leftJoinAndSelect('a.feeRecord', 'fee')
            .where('a.examId = :examId', { examId })
            .andWhere('LOWER(a.studentRollNumber) = LOWER(:roll)', { roll })
            .getMany();
        const allowedTypes = this.eligibleTypesForStudent(exam, student);
        const hasPaidApp = applications.some((a) => a.feeRecord?.status === FeeStatus.PAID);
        const openTypes = hasPaidApp ? [] : allowedTypes;
        const branchSubjects = this.examSubjectsForBranch(exam, student.branch, student.section);
        const supplyStatuses = allowedTypes.includes(ExamType.SUPPLY)
            ? await this.supplyResultStatus(exam, roll, branchSubjects)
            : new Map();
        const subjects = branchSubjects.map((es) => ({
            subjectId: es.subjectId,
            fee: Number(es.fee),
            examDate: es.examDate,
            marksEntryDeadline: es.marksEntryDeadline ?? null,
            session: es.session ?? null,
            startTime: es.startTime ?? null,
            endTime: es.endTime ?? null,
            durationMinutes: es.durationMinutes ?? null,
            code: es.subject?.code ?? String(es.subjectId),
            name: es.subject?.name ?? '',
            supplyStatus: supplyStatuses.get(es.subjectId) ?? null,
        }));
        const dueClearance = await this.getDueClearanceForStudent(student);
        return {
            exam: {
                id: exam.id,
                name: exam.name,
                type: exam.type,
                allowedTypes,
                college: exam.college,
                course: exam.course,
                branch: exam.branch,
                batch: exam.batch,
                yearOfStudy: exam.yearOfStudy,
                semester: exam.semester,
                packageFee: this.packageFeeForScope(exam, student.branch, student.section),
                supplyFeeByCount: this.supplyFeeForScope(exam, student.branch),
                applicationStartDate: exam.applicationStartDate,
                applicationEndDate: exam.applicationEndDate,
                examinationStartDate: exam.examinationStartDate,
                examinationEndDate: exam.examinationEndDate,
                instructions: exam.instructions,
                subjects,
            },
            openTypes,
            alreadyApplied: openTypes.length === 0,
            dueClearance,
            canApply: Boolean(dueClearance.canApply) && openTypes.length > 0,
            applications: applications.map((a) => ({
                id: a.id,
                examType: a.examType,
                selectedSubjectIds: a.selectedSubjectIds,
                feeRecordId: a.feeRecordId,
                feeStatus: a.feeRecord?.status ?? null,
                submittedAt: a.submittedAt,
            })),
            application: applications[0]
                ? {
                    id: applications[0].id,
                    examType: applications[0].examType,
                    selectedSubjectIds: applications[0].selectedSubjectIds,
                    feeRecordId: applications[0].feeRecordId,
                    feeStatus: applications[0].feeRecord?.status ?? null,
                    submittedAt: applications[0].submittedAt,
                }
                : null,
        };
    }
    async createStudentApplication(examId, studentId, dto, options = {}) {
        if (!dto.declarationAccepted || !dto.consentAccepted) {
            throw AppError.badRequest('Declaration and consent are required');
        }
        const student = await this.loadStudentForEnrollment(studentId);
        const exam = await this.findOne(examId);
        this.assertExternalExam(exam);
        if (exam.status !== ExamStatus.PUBLISHED) {
            throw AppError.badRequest('Examination is not published');
        }
        const eligibleTypes = this.eligibleTypesForStudent(exam, student);
        if (eligibleTypes.length === 0) {
            throw AppError.forbidden('You are not in the scope of this examination');
        }
        this.assertApplicationWindow(exam);
        await this.assertNoOverdueDues(student);
        const examType = this.resolveEnrollmentType(eligibleTypes, dto.examType);
        const roll = this.resolveRoll(student);
        await this.syncTransactionsWithFeeManagement({ studentRollNumber: roll, examId }).catch(() => undefined);
        const existing = await this.applicationRepo
            .createQueryBuilder('a')
            .leftJoinAndSelect('a.feeRecord', 'fee')
            .where('a.examId = :examId', { examId })
            .andWhere('LOWER(a.studentRollNumber) = LOWER(:roll)', { roll })
            .getOne();
        const existingFee = await this.feeRecordRepo
            .createQueryBuilder('f')
            .where('f.examId = :examId', { examId })
            .andWhere('LOWER(f.studentRollNumber) = LOWER(:roll)', { roll })
            .getOne();

        if (existing?.fee?.status === FeeStatus.PAID || existingFee?.status === FeeStatus.PAID) {
            throw AppError.badRequest(`You have already applied and paid for this examination as ${this.typeLabel(existing?.examType || existingFee?.examType || examType)}.`);
        }
        // Students only sit for the papers grouped under their own branch
        // (and section, when papers are section-specific).
        const branchSubjects = this.examSubjectsForBranch(exam, student.branch, student.section);
        let allowedSubjects = branchSubjects;
        if (this.isCountBasedExamType(examType)) {
            const supplyStatuses = await this.supplyResultStatus(exam, roll, branchSubjects);
            // Supply: only failed papers. Improvement/special_supply: keep all scope papers
            // until those flows define their own filters (same selection UI as supply).
            if (examType === ExamType.SUPPLY) {
                allowedSubjects = branchSubjects.filter((es) => supplyStatuses.get(es.subjectId)?.eligible ?? true);
                if (allowedSubjects.length === 0) {
                    throw AppError.badRequest('You have no failed subjects eligible for Supply in this semester');
                }
            }
        }
        const allIds = [...new Set(allowedSubjects.map((es) => es.subjectId))];
        let selectedSubjectIds;
        if (examType === ExamType.REGULAR) {
            // Regular: no subject selection — enroll for every paper in scope.
            selectedSubjectIds = [...allIds];
        }
        else {
            const requestedIds = dto.selectedSubjectIds ?? [];
            const invalidIds = requestedIds.filter((id) => !allIds.includes(id));
            if (invalidIds.length > 0) {
                throw AppError.badRequest(examType === ExamType.SUPPLY
                    ? 'Supply applications may include only subjects whose latest result is not passed'
                    : `Subject ${invalidIds[0]} is not part of this exam`);
            }
            selectedSubjectIds = [...new Set(requestedIds)];
            if (selectedSubjectIds.length === 0) {
                selectedSubjectIds = [...allIds];
            }
        }
        if (selectedSubjectIds.length === 0) {
            throw AppError.badRequest('No subjects available for this examination');
        }
        const { breakdown, baseFee } = this.calculateFee(exam, selectedSubjectIds, branchSubjects, {
            examType,
            packageFee: this.packageFeeForScope(exam, student.branch, student.section),
            supplyFeesByCount: this.supplyFeeForScope(exam, student.branch),
        });
        // Save the fee and application atomically. The database uniqueness
        // constraint prevents concurrent Regular/Supply submissions for one
        // student on the same examination.
        let saved;
        try {
            saved = await this.applicationRepo.manager.transaction(async (manager) => {
                const feeRepo = manager.getRepository('ExamFeeRecord');
                const appRepo = manager.getRepository('ExamApplication');

                let targetFee = existingFee || (existing?.feeRecordId ? await feeRepo.findOne({ where: { id: existing.feeRecordId } }) : null);
                if (targetFee) {
                    targetFee.examType = examType;
                    targetFee.selectedSubjectIds = selectedSubjectIds;
                    targetFee.feeBreakdown = breakdown;
                    targetFee.baseFee = baseFee;
                    targetFee.lateFee = 0;
                    targetFee.totalAmount = baseFee;
                    targetFee.status = FeeStatus.PENDING;
                    targetFee.dueDate = exam.applicationEndDate;
                    await feeRepo.save(targetFee);
                } else {
                    targetFee = await feeRepo.save(feeRepo.create({
                        examId,
                        examType,
                        studentRollNumber: roll,
                        studentName: student.studentName,
                        selectedSubjectIds,
                        feeBreakdown: breakdown,
                        baseFee,
                        lateFee: 0,
                        totalAmount: baseFee,
                        status: FeeStatus.PENDING,
                        dueDate: exam.applicationEndDate,
                    }));
                }

                let targetApp = existing;
                if (targetApp) {
                    targetApp.examType = examType;
                    targetApp.studentBranch = student.branch ?? null;
                    targetApp.studentSection = student.section ?? null;
                    targetApp.selectedSubjectIds = selectedSubjectIds;
                    targetApp.feeBreakdown = breakdown;
                    targetApp.declarationAccepted = true;
                    targetApp.consentAccepted = true;
                    targetApp.feeRecordId = targetFee.id;
                    await appRepo.save(targetApp);
                } else {
                    targetApp = await appRepo.save(appRepo.create({
                        examId,
                        examType,
                        studentRollNumber: roll,
                        studentName: student.studentName,
                        studentBranch: student.branch ?? null,
                        studentSection: student.section ?? null,
                        selectedSubjectIds,
                        feeBreakdown: breakdown,
                        declarationAccepted: true,
                        consentAccepted: true,
                        feeRecordId: targetFee.id,
                    }));
                }
                return { feeRecord: targetFee, application: targetApp };
            });
        }
        catch (error) {
            if (error?.code === 'ER_DUP_ENTRY' ||
                error?.code === 'SQLITE_CONSTRAINT') {
                throw AppError.badRequest('You have already applied for this examination. Another enrollment type requires a separate examination');
            }
            throw error;
        }
        const { feeRecord, application } = saved;
        const refreshed = await this.getFeeRecord(feeRecord.id);
        return {
            application: {
                id: application.id,
                examId: application.examId,
                examType: application.examType,
                selectedSubjectIds: application.selectedSubjectIds,
                feeBreakdown: application.feeBreakdown,
                feeRecordId: application.feeRecordId,
                submittedAt: application.submittedAt,
            },
            feeRecord: refreshed,
        };
    }
    async getStudentPhotoForRoll(rollNumber) {
        if (!rollNumber)
            return null;
        try {
            const student = await this.sdms.findStudentByPin(rollNumber);
            if (!student?.id)
                return null;
            const studentWithPhoto = await this.sdms.getStudent(student.id);
            return studentWithPhoto?.photoUrl ?? null;
        }
        catch {
            return null;
        }
    }
    buildHallTicketPayload(exam, application, feeRecord, student = null, studentPhotoUrl = null) {
        // Prefer the paper row scoped to the applicant's branch/section so
        // branch- or section-specific schedules print correctly.
        const scoped = this.examSubjectsForBranch(exam, application.studentBranch, application.studentSection)
            .slice()
            .sort((a, b) => {
            const rank = (es) => (es.section ? 2 : es.branch ? 1 : 0);
            return rank(b) - rank(a);
        });
        const bySubjectId = new Map();
        for (const list of [scoped, exam.examSubjects ?? []]) {
            for (const es of list) {
                if (!bySubjectId.has(es.subjectId))
                    bySubjectId.set(es.subjectId, es);
            }
        }
        const papers = (application.selectedSubjectIds ?? [])
            .map((sid) => {
            const es = bySubjectId.get(sid);
            if (!es)
                return null;
            return {
                subjectId: sid,
                code: es.subject?.code ?? String(sid),
                name: es.subject?.name ?? '',
                examDate: es.examDate,
                marksEntryDeadline: es.marksEntryDeadline ?? null,
                session: es.session ?? null,
                startTime: es.startTime ?? null,
                endTime: es.endTime ?? null,
                durationMinutes: es.durationMinutes ?? null,
                fee: Number(es.fee),
            };
        })
            .filter((p) => !!p)
            .sort((a, b) => (a.examDate ?? '').localeCompare(b.examDate ?? '') ||
            a.code.localeCompare(b.code));
        return {
            applicationId: application.id,
            examId: exam.id,
            examName: exam.name,
            examType: application.examType,
            college: exam.college,
            center: exam.center || 'Pydah college of Engineering Main Block',
            course: exam.course,
            branch: application.studentBranch || exam.branch,
            batch: exam.batch,
            yearOfStudy: exam.yearOfStudy,
            semester: exam.semester,
            studentRollNumber: application.studentRollNumber,
            studentName: application.studentName,
            studentPhotoUrl: student?.photoUrl ?? studentPhotoUrl,
            hallTicketsReleasedAt: exam.hallTicketsReleasedAt,
            papers,
        };
    }
    async listHallTicketsForExam(examId) {
        const exam = await this.findOne(examId);
        const apps = await this.applicationRepo
            .createQueryBuilder('a')
            .leftJoinAndSelect('a.feeRecord', 'fee')
            .leftJoinAndSelect('fee.payments', 'payments')
            .where('a.examId = :examId', { examId })
            .andWhere('fee.status = :paid', { paid: FeeStatus.PAID })
            .orderBy('a.studentName', 'ASC')
            .addOrderBy('a.examType', 'ASC')
            .getMany();
        return {
            exam: {
                id: exam.id,
                name: exam.name,
                hallTicketsReleasedAt: exam.hallTicketsReleasedAt,
                status: exam.status,
            },
            tickets: await Promise.all(apps.map(async (a) => this.buildHallTicketPayload(
                exam,
                a,
                a.feeRecord,
                null,
                await this.getStudentPhotoForRoll(a.studentRollNumber),
            ))),
            total: apps.length,
        };
    }
    async getHallTicketForExam(examId, applicationId) {
        const exam = await this.findOne(examId);
        const application = await this.applicationRepo
            .createQueryBuilder('a')
            .leftJoinAndSelect('a.feeRecord', 'fee')
            .leftJoinAndSelect('fee.payments', 'payments')
            .where('a.id = :applicationId', { applicationId })
            .andWhere('a.examId = :examId', { examId })
            .getOne();
        if (!application)
            throw AppError.notFound('Application not found');
        if (application.feeRecord?.status !== FeeStatus.PAID) {
            throw AppError.badRequest('Hall ticket is only available after examination fee is paid');
        }
        return this.buildHallTicketPayload(
            exam,
            application,
            application.feeRecord,
            null,
            await this.getStudentPhotoForRoll(application.studentRollNumber),
        );
    }
    async listHallTicketsForStudent(studentId) {
        const student = await this.loadStudentForEnrollment(studentId);
        await this.assertNoOverdueDues(student);
        const roll = this.resolveRoll(student);
        const apps = await this.applicationRepo
            .createQueryBuilder('a')
            .leftJoinAndSelect('a.feeRecord', 'fee')
            .leftJoinAndSelect('fee.payments', 'payments')
            .leftJoinAndSelect('a.exam', 'exam')
            .leftJoinAndSelect('exam.examSubjects', 'examSubjects')
            .leftJoinAndSelect('examSubjects.subject', 'subject')
            .where('LOWER(a.studentRollNumber) = LOWER(:roll)', { roll })
            .andWhere('fee.status = :paid', { paid: FeeStatus.PAID })
            .andWhere('exam.hallTicketsReleasedAt IS NOT NULL')
            .orderBy('a.submittedAt', 'DESC')
            .getMany();
        return apps.map((a) => this.buildHallTicketPayload(a.exam, a, a.feeRecord, student));
    }
    async getHallTicketForStudent(applicationId, studentId) {
        const student = await this.loadStudentForEnrollment(studentId);
        await this.assertNoOverdueDues(student);
        const roll = this.resolveRoll(student);
        const application = await this.applicationRepo
            .createQueryBuilder('a')
            .leftJoinAndSelect('a.feeRecord', 'fee')
            .leftJoinAndSelect('fee.payments', 'payments')
            .leftJoinAndSelect('a.exam', 'exam')
            .leftJoinAndSelect('exam.examSubjects', 'examSubjects')
            .leftJoinAndSelect('examSubjects.subject', 'subject')
            .where('a.id = :applicationId', { applicationId })
            .getOne();
        if (!application)
            throw AppError.notFound('Application not found');
        if (application.studentRollNumber.toLowerCase() !== roll.toLowerCase()) {
            throw AppError.forbidden('Hall ticket not found for your account');
        }
        if (!application.exam?.hallTicketsReleasedAt) {
            throw AppError.badRequest('Hall tickets have not been released yet');
        }
        if (application.feeRecord?.status !== FeeStatus.PAID) {
            throw AppError.badRequest('Hall ticket is available only after the examination fee is paid');
        }
        return this.buildHallTicketPayload(application.exam, application, application.feeRecord, student);
    }
    async resolveDuplicateHallTicketFee(exam) {
        const fallback = await this.settings?.getPaymentSettingsPublic?.().then((row) => Number(row?.duplicateHallTicketFee ?? 250)).catch(() => 250);
        const raw = exam?.duplicateHallTicketFee;
        if (raw == null || raw === '' || Number.isNaN(Number(raw))) {
            return Number(fallback) || 0;
        }
        const value = Number(raw);
        return Number.isFinite(value) && value >= 0 ? value : Number(fallback) || 0;
    }
    async createDuplicateHallTicketFeeRecord(examId, rollNumber, studentName = null) {
        const exam = await this.findOne(examId);
        const roll = String(rollNumber ?? '').trim();
        if (!roll) {
            throw AppError.badRequest('Roll number is required');
        }
        const records = await this.listFeeRecords(examId, roll);
        const pendingDuplicate = records.find((record) => (
            record.status === FeeStatus.PENDING &&
            isDuplicateHallTicketBreakdown(record.feeBreakdown)
        ));
        if (pendingDuplicate) {
            return pendingDuplicate;
        }
        const fallbackValue = await this.resolveDuplicateHallTicketFee(exam);
        const displayName = (studentName ?? '').trim() || records[0]?.studentName || 'Student';
        const feeRecord = this.feeRecordRepo.create({
            examId,
            examType: exam.type || ExamType.REGULAR,
            studentRollNumber: roll,
            studentName: displayName,
            selectedSubjectIds: [],
            feeBreakdown: [{
                subjectId: 0,
                subjectCode: 'DHT',
                fee: fallbackValue,
            }],
            baseFee: fallbackValue,
            lateFee: 0,
            totalAmount: fallbackValue,
            status: FeeStatus.PENDING,
            dueDate: exam.applicationEndDate || null,
        });
        return this.feeRecordRepo.save(feeRecord);
    }
    async listDuplicateHallTicketFeeRecords({ examId, status, rollNumber } = {}) {
        const qb = this.feeRecordRepo
            .createQueryBuilder('fr')
            .leftJoinAndSelect('fr.exam', 'exam')
            .leftJoinAndSelect('fr.payments', 'payments')
            .orderBy('fr.createdAt', 'DESC');
        if (examId) {
            qb.andWhere('fr.examId = :examId', { examId });
        }
        if (rollNumber?.trim()) {
            qb.andWhere('LOWER(fr.studentRollNumber) = LOWER(:roll)', {
                roll: rollNumber.trim(),
            });
        }
        if (status) {
            qb.andWhere('fr.status = :status', { status });
        }
        qb.andWhere('LOWER(CAST(fr.feeBreakdown AS CHAR)) LIKE :dht', {
            dht: '%dht%',
        });
        const records = await qb.getMany();
        return records.filter((record) => isDuplicateHallTicketBreakdown(record.feeBreakdown));
    }
    async getExamAnalytics(examId) {
        const eligible = await this.listEligibleStudents(examId);
        const exam = await this.findOne(examId);
        const applications = await this.applicationRepo.find({
            where: { examId },
            relations: ['feeRecord'],
        });
        const feeRecords = await this.feeRecordRepo.find({ where: { examId } });
        const enrolledRolls = new Set(applications.map((a) => a.studentRollNumber.toLowerCase()));
        const paidRolls = new Set(feeRecords
            .filter((f) => f.status === FeeStatus.PAID)
            .map((f) => f.studentRollNumber.toLowerCase()));
        const pendingPayRolls = new Set(feeRecords
            .filter((f) => f.status === FeeStatus.PENDING)
            .map((f) => f.studentRollNumber.toLowerCase()));
        // Estimate per student against their own branch's papers (subjects may
        // be grouped per branch, so the union across branches would overcount).
        const branchFeeCache = new Map();
        const estimateForBranch = (branch, section) => {
            const key = `${(branch ?? '').trim().toLowerCase()}|${(section ?? '').trim().toLowerCase()}`;
            if (branchFeeCache.has(key))
                return branchFeeCache.get(key);
            const subjects = this.examSubjectsForBranch(exam, branch, section);
            const ids = [...new Set(subjects.map((es) => es.subjectId))];
            const allowed = this.getAllowedTypes(exam);
            const estimateType = allowed.includes(ExamType.REGULAR)
                ? ExamType.REGULAR
                : allowed.find((t) => this.isCountBasedExamType(t)) ?? allowed[0];
            const fee = ids.length
                ? this.calculateFee(exam, ids, subjects, {
                    examType: estimateType,
                    packageFee: this.packageFeeForScope(exam, branch, section),
                    supplyFeesByCount: this.supplyFeeForScope(exam, branch),
                }).baseFee
                : 0;
            branchFeeCache.set(key, fee);
            return fee;
        };
        const estimatedPerStudent = eligible.students.length
            ? this.roundMoney(eligible.students.reduce((sum, s) => sum + estimateForBranch(s.branch, s.section), 0) /
                eligible.students.length)
            : estimateForBranch(null, null);
        const eligibleCount = eligible.total;
        const enrolledCount = enrolledRolls.size;
        const paidCount = paidRolls.size;
        const pendingPaymentCount = pendingPayRolls.size;
        const notEnrolledCount = Math.max(0, eligibleCount - enrolledCount);
        const buckets = new Map();
        const keyFor = (s) => `${s.course ?? exam.course}|${s.branch ?? ''}|Y${s.currentYear}|S${s.currentSemester}`;
        for (const s of eligible.students) {
            const key = keyFor(s);
            let b = buckets.get(key);
            if (!b) {
                b = {
                    course: s.course ?? exam.course,
                    branch: s.branch ?? '',
                    semester: s.currentSemester,
                    yearOfStudy: s.currentYear,
                    eligible: 0,
                    enrolled: 0,
                    paid: 0,
                    pendingPayment: 0,
                    notEnrolled: 0,
                    estimatedRevenue: 0,
                    collectedRevenue: 0,
                };
                buckets.set(key, b);
            }
            b.eligible += 1;
            b.estimatedRevenue += estimateForBranch(s.branch, s.section);
            const roll = s.rollNumber.toLowerCase();
            if (enrolledRolls.has(roll))
                b.enrolled += 1;
            else
                b.notEnrolled += 1;
            if (paidRolls.has(roll))
                b.paid += 1;
            if (pendingPayRolls.has(roll))
                b.pendingPayment += 1;
        }
        let collectedRevenue = 0;
        const feeByRoll = new Map(feeRecords.map((f) => [f.studentRollNumber.toLowerCase(), f]));
        for (const s of eligible.students) {
            const fee = feeByRoll.get(s.rollNumber.toLowerCase());
            if (fee?.status === FeeStatus.PAID) {
                const b = buckets.get(keyFor(s));
                if (b)
                    b.collectedRevenue += Number(fee.totalAmount);
            }
        }
        collectedRevenue = [...buckets.values()].reduce((sum, b) => sum + b.collectedRevenue, 0);
        return {
            examId: exam.id,
            examName: exam.name,
            type: exam.type,
            eligibleCount,
            enrolledCount,
            paidCount,
            pendingPaymentCount,
            notEnrolledCount,
            estimatedPerStudent,
            estimatedRevenue: this.roundMoney([...buckets.values()].reduce((sum, b) => sum + b.estimatedRevenue, 0)),
            collectedRevenue: this.roundMoney(collectedRevenue),
            byScope: Array.from(buckets.values()).sort((a, b) => `${a.course}${a.branch}`.localeCompare(`${b.course}${b.branch}`)),
        };
    }
    calculateFee(exam, selectedSubjectIds, scopeSubjects, optionsOrPackage) {
        const pool = scopeSubjects ?? exam.examSubjects;
        const allExamSubjectIds = [...new Set(pool.map((es) => es.subjectId))];
        for (const sid of selectedSubjectIds) {
            if (!allExamSubjectIds.includes(sid)) {
                throw AppError.badRequest(`Subject ${sid} is not part of this exam`);
            }
        }
        const uniqueSelected = [...new Set(selectedSubjectIds)];
        // Support legacy 4th arg: packageFeeOverride number|null
        const options = typeof optionsOrPackage === 'number' || optionsOrPackage === null
            ? { packageFee: optionsOrPackage }
            : optionsOrPackage && typeof optionsOrPackage === 'object'
                ? optionsOrPackage
                : {};
        const examType = options.examType ??
            (Array.isArray(exam.allowedTypes) && exam.allowedTypes[0]) ??
            exam.type ??
            ExamType.REGULAR;
        const packageFee = options.packageFee !== undefined
            ? options.packageFee
            : exam.packageFee != null
                ? Number(exam.packageFee)
                : null;
        const supplyFeesByCount = options.supplyFeesByCount !== undefined
            ? options.supplyFeesByCount
            : Array.isArray(exam.supplyFeeByCount)
                ? exam.supplyFeeByCount.map((n) => Number(n))
                : null;
        if (this.isCountBasedExamType(examType)) {
            const n = uniqueSelected.length;
            if (n < 1) {
                throw AppError.badRequest('Select at least one subject');
            }
            const allSelected = n === allExamSubjectIds.length &&
                allExamSubjectIds.every((sid) => uniqueSelected.includes(sid));
            const hasValidPkg = packageFee != null && !Number.isNaN(Number(packageFee));
            const hasTierForN = Array.isArray(supplyFeesByCount) &&
                supplyFeesByCount.length >= n &&
                supplyFeesByCount[n - 1] != null &&
                !Number.isNaN(Number(supplyFeesByCount[n - 1])) &&
                Number(supplyFeesByCount[n - 1]) >= 0;

            // Selecting every paper in scope uses the package fee when multiple papers exist
            // and package fee is configured. For single-paper exams or when package fee is unset,
            // prefer the configured supply tier fee.
            if (allSelected) {
                if (allExamSubjectIds.length === 1 && hasTierForN) {
                    const baseFee = Number(supplyFeesByCount[0]);
                    return {
                        breakdown: [
                            {
                                subjectId: 0,
                                subjectCode: '1 subject',
                                fee: baseFee,
                            },
                        ],
                        baseFee,
                    };
                }
                if (hasValidPkg) {
                    const baseFee = Number(packageFee);
                    return {
                        breakdown: [
                            {
                                subjectId: 0,
                                subjectCode: 'Package fee (all subjects)',
                                fee: baseFee,
                            },
                        ],
                        baseFee,
                    };
                }
                if (hasTierForN) {
                    const baseFee = Number(supplyFeesByCount[n - 1]);
                    return {
                        breakdown: [
                            {
                                subjectId: 0,
                                subjectCode: `${n} subject${n === 1 ? '' : 's'}`,
                                fee: baseFee,
                            },
                        ],
                        baseFee,
                    };
                }
                throw AppError.badRequest('Package fee is required when all subjects are selected');
            }
            if (!Array.isArray(supplyFeesByCount) || supplyFeesByCount.length === 0) {
                throw AppError.badRequest('Supply fee schedule is not configured for this examination');
            }
            if (n > supplyFeesByCount.length) {
                throw AppError.badRequest(`Fee is not configured for ${n} subject(s) (schedule covers 1–${supplyFeesByCount.length}; all subjects use package fee)`);
            }
            const baseFee = Number(supplyFeesByCount[n - 1]);
            if (Number.isNaN(baseFee) || baseFee < 0) {
                throw AppError.badRequest(`Invalid supply fee for ${n} subject(s)`);
            }
            return {
                breakdown: [
                    {
                        subjectId: 0,
                        subjectCode: `${n} subject${n === 1 ? '' : 's'}`,
                        fee: baseFee,
                    },
                ],
                baseFee,
            };
        }
        // Regular (and any non-count type): flat package fee.
        if (packageFee == null || Number.isNaN(Number(packageFee))) {
            throw AppError.badRequest('Package fee is required for Regular enrollment');
        }
        const baseFee = Number(packageFee);
        return {
            breakdown: [
                {
                    subjectId: 0,
                    subjectCode: 'Regular package',
                    fee: baseFee,
                },
            ],
            baseFee,
        };
    }
    async generateFees(examId, students) {
        const exam = await this.findOne(examId);
        if (exam.status !== ExamStatus.PUBLISHED) {
            throw AppError.badRequest('Fee records can only be generated for published examinations');
        }
        const records = [];
        for (const student of students) {
            const existing = await this.feeRecordRepo.findOne({
                where: { examId, studentRollNumber: student.rollNumber },
            });
            if (existing) {
                throw AppError.badRequest(`Fee record already exists for student ${student.rollNumber}`);
            }
            const selectedSubjectIds = student.selectedSubjectIds ??
                exam.examSubjects.map((es) => es.subjectId);
            const examType = this.getAllowedTypes(exam)[0] ?? exam.type;
            const { breakdown, baseFee } = this.calculateFee(exam, selectedSubjectIds, exam.examSubjects, {
                examType,
                packageFee: this.packageFeeForScope(exam, null, null),
                supplyFeesByCount: this.supplyFeeForScope(exam, null),
            });
            const record = this.feeRecordRepo.create({
                examId,
                examType,
                studentRollNumber: student.rollNumber,
                studentName: student.name,
                selectedSubjectIds,
                feeBreakdown: breakdown,
                baseFee,
                lateFee: 0,
                totalAmount: baseFee,
                status: FeeStatus.PENDING,
                dueDate: exam.applicationEndDate,
            });
            records.push(await this.feeRecordRepo.save(record));
        }
        return records;
    }
    /**
     * Last slab may omit toDate (null) — late fee applies from fromDate until
     * application end. Earlier slabs must have an explicit toDate.
     */
    normalizeLateFeeSlabs(slabs) {
        if (!Array.isArray(slabs) || slabs.length === 0)
            return [];
        const toIso = (value) => {
            if (value === '' || value === null || value === undefined)
                return null;
            if (value instanceof Date && !Number.isNaN(value.getTime())) {
                const y = value.getFullYear();
                const m = String(value.getMonth() + 1).padStart(2, '0');
                const d = String(value.getDate()).padStart(2, '0');
                return `${y}-${m}-${d}`;
            }
            const s = String(value).trim().slice(0, 10);
            if (!/^\d{4}-\d{2}-\d{2}$/.test(s))
                return null;
            const parsed = new Date(`${s}T00:00:00`);
            if (Number.isNaN(parsed.getTime()))
                return null;
            return s;
        };
        const nextDate = (isoDate) => {
            const parsed = new Date(`${isoDate}T00:00:00`);
            parsed.setDate(parsed.getDate() + 1);
            const y = parsed.getFullYear();
            const m = String(parsed.getMonth() + 1).padStart(2, '0');
            const d = String(parsed.getDate()).padStart(2, '0');
            return `${y}-${m}-${d}`;
        };
        const normalized = slabs.map((s) => {
            const rawToDate = s?.toDate;
            const fromDate = toIso(s?.fromDate);
            const toDate = rawToDate == null || rawToDate === '' || String(rawToDate).trim().toLowerCase() === 'null'
                ? null
                : toIso(rawToDate);
            const amount = Number(s?.amount);
            return { fromDate, toDate, amount };
        });
        normalized.sort((a, b) => String(a.fromDate).localeCompare(String(b.fromDate)));
        for (let i = 0; i < normalized.length; i += 1) {
            const s = normalized[i];
            const isLast = i === normalized.length - 1;
            if (!s.fromDate) {
                throw AppError.badRequest('Late fee slab "from date" is required');
            }
            if (!Number.isFinite(s.amount) || s.amount < 0) {
                throw AppError.badRequest('Late fee slab amount must be a non-negative number');
            }
            if (!isLast && s.toDate == null) {
                throw AppError.badRequest('Only the last late fee slab may leave "to date" empty (until application end)');
            }
            if (s.toDate != null && s.fromDate > s.toDate) {
                throw AppError.badRequest('Late fee slab "from date" cannot be after "to date"');
            }
            if (i > 0) {
                const prev = normalized[i - 1];
                if (!prev.toDate) {
                    throw AppError.badRequest('Each late fee slab before the last one must have a "to date"');
                }
                const expectedFrom = nextDate(prev.toDate);
                if (s.fromDate !== expectedFrom) {
                    throw AppError.badRequest(`Late fee slab ${i + 1} must start on ${expectedFrom}, the day after the previous slab ends`);
                }
            }
        }
        return normalized;
    }
    dateOnly(value) {
        if (!value)
            return null;
        if (value instanceof Date && !Number.isNaN(value.getTime())) {
            const formatted = new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Asia/Kolkata',
                year: 'numeric',
                month: '2-digit',
                day: '2-digit',
            }).format(value);
            return new Date(`${formatted}T00:00:00`);
        }
        const s = String(value).slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(s))
            return null;
        const d = new Date(`${s}T00:00:00`);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    slabEffectiveToDate(slab, isLast, exam) {
        if (slab.toDate != null)
            return this.dateOnly(slab.toDate);
        if (isLast)
            return this.dateOnly(exam.applicationEndDate);
        return null;
    }
    calculateLateFee(exam, asOf = new Date()) {
        if (!exam.lateFeeSlabs?.length) {
            return { daysLate: 0, lateFee: 0, matchedSlab: null, beyondLastSlab: false };
        }
        const today = this.dateOnly(asOf);
        if (!today) {
            return { daysLate: 0, lateFee: 0, matchedSlab: null, beyondLastSlab: false };
        }
        const lateStart = this.dateOnly(exam.lateFeeStartDate);
        if (lateStart && today.getTime() < lateStart.getTime()) {
            return { daysLate: 0, lateFee: 0, matchedSlab: null, beyondLastSlab: false };
        }
        const appEnd = this.dateOnly(exam.applicationEndDate);
        if (appEnd && today.getTime() > appEnd.getTime()) {
            const daysLate = lateStart
                ? Math.floor((today.getTime() - lateStart.getTime()) / (24 * 60 * 60 * 1000)) + 1
                : 0;
            return { daysLate, lateFee: 0, matchedSlab: null, beyondLastSlab: true };
        }
        const daysLate = lateStart
            ? Math.max(0, Math.floor((today.getTime() - lateStart.getTime()) / (24 * 60 * 60 * 1000)) + 1)
            : 0;
        const slabs = [...exam.lateFeeSlabs].sort((a, b) => String(a.fromDate).localeCompare(String(b.fromDate)));
        for (let i = 0; i < slabs.length; i += 1) {
            const s = slabs[i];
            const isLast = i === slabs.length - 1;
            const from = this.dateOnly(s.fromDate);
            const end = this.slabEffectiveToDate(s, isLast, exam);
            if (!from)
                continue;
            if (today.getTime() < from.getTime())
                continue;
            if (end && today.getTime() > end.getTime())
                continue;
            if (!end && !isLast)
                continue;
            return {
                daysLate,
                lateFee: Number(s.amount),
                matchedSlab: s,
                beyondLastSlab: false,
            };
        }
        return { daysLate, lateFee: 0, matchedSlab: null, beyondLastSlab: false };
    }
    async refreshLateFee(record) {
        if (record.status === FeeStatus.PAID)
            return record;
        let exam = record.exam;
        if (!exam) {
            exam = await this.findOne(record.examId);
            record.exam = exam;
        }
        const { lateFee } = this.calculateLateFee(exam);
        const nextLate = Number(lateFee);
        const nextTotal = Number(record.baseFee) + nextLate;
        if (Number(record.lateFee) !== nextLate ||
            Number(record.totalAmount) !== nextTotal) {
            record.lateFee = nextLate;
            record.totalAmount = nextTotal;
            await this.feeRecordRepo.update(record.id, {
                lateFee: nextLate,
                totalAmount: nextTotal,
            });
        }
        return record;
    }
    async resolveFeeHeadAmount(head, regulationInput, scopeRepo) {
        if (!head) return null;
        const defaultAmt = Number(head.defaultAmount || 0);

        if (head.type === 'GLOBAL' || !Array.isArray(head.regulationAmounts) || head.regulationAmounts.length === 0) {
            return { amount: defaultAmt, appliedRegulation: 'GLOBAL' };
        }

        const inputRaw = String(regulationInput || '').trim();
        const inputUpper = inputRaw.toUpperCase();

        let match = (head.regulationAmounts || []).find(
            (r) =>
                String(r.regulationCode).trim().toUpperCase() === inputUpper ||
                String(r.regulationId).trim() === inputUpper,
        );

        if (!match && scopeRepo && inputRaw) {
            try {
                const scope = await scopeRepo
                    .createQueryBuilder('scope')
                    .leftJoinAndSelect('scope.regulation', 'regulation')
                    .where('LOWER(scope.batch) = LOWER(:b)', { b: inputRaw })
                    .getOne();

                if (scope && scope.regulation) {
                    const regCodeFromDb = String(scope.regulation.code).trim().toUpperCase();
                    const regIdFromDb = String(scope.regulation.id);

                    match = head.regulationAmounts.find(
                        (r) =>
                            String(r.regulationCode).trim().toUpperCase() === regCodeFromDb ||
                            String(r.regulationId).trim() === regIdFromDb,
                    );
                }
            } catch {
                // ignore scope lookup error
            }
        }

        if (!match && inputUpper) {
            let extractedYearDigits = null;
            const pinMatch = inputUpper.match(/^(\d{2})/);
            if (pinMatch) {
                extractedYearDigits = pinMatch[1];
            } else {
                const yearMatch = inputUpper.match(/(20)?(\d{2})/);
                if (yearMatch) {
                    extractedYearDigits = yearMatch[2];
                }
            }

            if (extractedYearDigits) {
                match = head.regulationAmounts.find((r) => {
                    const regCodeDigits = String(r.regulationCode).replace(/\D/g, '');
                    return regCodeDigits === extractedYearDigits;
                });
            }
        }

        if (!match && inputUpper) {
            match = head.regulationAmounts.find((r) => {
                const codeUpper = String(r.regulationCode).trim().toUpperCase();
                const codeClean = codeUpper.replace(/[^A-Z0-9]/g, '');
                const inputClean = inputUpper.replace(/[^A-Z0-9]/g, '');
                return inputClean.includes(codeClean) || codeClean.includes(inputClean);
            });
        }

        if (!match) {
            match = head.regulationAmounts[0];
        }

        let amount = match ? Number(match.amount) : defaultAmt;
        const now = new Date();

        if (match && Array.isArray(match.slabs) && match.slabs.length > 0) {
            let matchedSlab = null;
            for (const slab of match.slabs) {
                const start = slab.startDate ? new Date(`${slab.startDate}T00:00:00.000Z`) : null;
                const end = slab.endDate ? new Date(`${slab.endDate}T23:59:59.999Z`) : null;
                if ((!start || now >= start) && (!end || now <= end)) {
                    matchedSlab = slab;
                    break;
                }
            }
            if (matchedSlab) {
                amount = Number(matchedSlab.amount != null && !isNaN(Number(matchedSlab.amount)) && Number(matchedSlab.amount) > 0 ? matchedSlab.amount : match.amount);
            } else {
                const lastSlab = match.slabs[match.slabs.length - 1];
                if (lastSlab) {
                    amount = Number(lastSlab.amount != null && !isNaN(Number(lastSlab.amount)) && Number(lastSlab.amount) > 0 ? lastSlab.amount : (match.amountAfterEnd ?? match.amount));
                }
            }
        } else if (match && match.effectiveUntil) {
            const endDate = new Date(`${match.effectiveUntil}T23:59:59.999Z`);
            if (now > endDate && match.amountAfterEnd != null && !isNaN(Number(match.amountAfterEnd))) {
                amount = Number(match.amountAfterEnd);
            }
        }

        return {
            amount,
            appliedRegulation: match ? match.regulationCode : 'DEFAULT',
        };
    }

    async syncFeeHeadAmountsForRecord(record) {
        if (!record || record.status === FeeStatus.PAID)
            return false;
        let breakdown = [];
        try {
            breakdown = typeof record.feeBreakdown === 'string'
                ? JSON.parse(record.feeBreakdown)
                : (record.feeBreakdown || []);
        } catch {
            breakdown = [];
        }
        if (!Array.isArray(breakdown) || breakdown.length === 0)
            return false;

        let changed = false;
        const regCode = record.exam?.batch || record.studentRollNumber;
        const feeHeadRepo = this.feeRecordRepo.manager.getRepository('FeeHead');
        const scopeRepo = this.feeRecordRepo.manager.getRepository('RegulationScope');

        for (const item of breakdown) {
            const code = item.feeHeadCode || item.subjectCode;
            if (!code) continue;

            try {
                const head = await feeHeadRepo.findOne({
                    where: [{ code: String(code).trim().toUpperCase(), isActive: true }],
                });

                if (head) {
                    const resolvedAmount = await this.resolveFeeHeadAmount(head, regCode, scopeRepo);
                    if (resolvedAmount != null) {
                        const newAmt = Number(resolvedAmount.amount);
                        if (Number(item.amount) !== newAmt) {
                            item.amount = newAmt;
                            item.feeHeadName = head.name;
                            item.feeHeadType = head.type;
                            item.appliedRegulation = resolvedAmount.appliedRegulation;
                            changed = true;
                        }
                    }
                }
            } catch {
                // Ignore non-fee-head items
            }
        }

        if (changed) {
            const newBaseFee = breakdown.reduce((sum, it) => sum + Number(it.amount || 0), 0);
            const newTotalAmount = newBaseFee + Number(record.lateFee || 0);

            record.feeBreakdown = breakdown;
            record.baseFee = newBaseFee;
            record.totalAmount = newTotalAmount;

            await this.feeRecordRepo.save(record);
            return true;
        }

        return false;
    }

    async listFeeRecords(examId, rollNumber, status, page, limit, feeType, revaluationNotificationId, actor) {
        const qb = this.feeRecordRepo
            .createQueryBuilder('fr')
            .leftJoinAndSelect('fr.exam', 'exam')
            .leftJoinAndSelect('exam.lateFeeSlabs', 'slabs')
            .leftJoinAndSelect('exam.examSubjects', 'examSubjects')
            .leftJoinAndSelect('examSubjects.subject', 'subject')
            .leftJoinAndSelect('fr.payments', 'payments')
            .leftJoinAndSelect('fr.application', 'application')
            .orderBy('fr.status', 'DESC')
            .addOrderBy('fr.studentName', 'ASC')
            .addOrderBy('fr.createdAt', 'DESC');
        if (examId)
            qb.andWhere('fr.examId = :examId', { examId });
        if (rollNumber?.trim()) {
            qb.andWhere('LOWER(fr.studentRollNumber) = LOWER(:roll)', {
                roll: rollNumber.trim(),
            });
        }
        if (status) {
            qb.andWhere('fr.status = :status', { status });
        }
        if (feeType) qb.andWhere('fr.feeType = :feeType', { feeType });
        if (revaluationNotificationId) qb.andWhere('fr.revaluationNotificationId = :revaluationNotificationId', { revaluationNotificationId });
        if (actor && !actor.isSuperAdmin) {
            const collegeNames = Array.isArray(actor.collegeNames) ? actor.collegeNames.filter(Boolean) : [];
            if (collegeNames.length > 0) {
                qb.andWhere('exam.college IN (:...actorFeeCollegeNames)', { actorFeeCollegeNames: collegeNames });
            }
        }
        if (limit && limit > 0) {
            const take = Math.min(limit, 1000);
            const skip = Math.max((Math.max(page || 1, 1) - 1) * take, 0);
            qb.skip(skip).take(take);
        }
        const records = await qb.getMany();
        const updatePromises = [];
        for (const record of records) {
            if (record.status !== FeeStatus.PAID) {
                await this.syncFeeHeadAmountsForRecord(record);
                if (record.exam) {
                    const { lateFee } = this.calculateLateFee(record.exam);
                    const nextLate = Number(lateFee);
                    const nextTotal = Number(record.baseFee) + nextLate;
                    if (Number(record.lateFee) !== nextLate || Number(record.totalAmount) !== nextTotal) {
                        record.lateFee = nextLate;
                        record.totalAmount = nextTotal;
                        updatePromises.push(this.feeRecordRepo.update(record.id, {
                            lateFee: nextLate,
                            totalAmount: nextTotal,
                        }));
                    }
                } else {
                    updatePromises.push(this.refreshLateFee(record));
                }
            }
        }
        if (updatePromises.length > 0) {
            await Promise.all(updatePromises);
        }
        return records;
    }
    async getFeeRecord(id) {
        const record = await this.feeRecordRepo.findOne({
            where: { id },
            relations: [...this.feeRecordRelations],
        });
        if (!record)
            throw AppError.notFound('Fee record not found');
        if (record.status !== FeeStatus.PAID) {
            await this.syncFeeHeadAmountsForRecord(record);
            await this.refreshLateFee(record);
        }
        return record;
    }
    async lookupForCollection(rollNumber) {
        const roll = rollNumber.trim();
        if (!roll)
            throw AppError.badRequest('Roll number is required');
        await this.syncTransactionsWithFeeManagement({ studentRollNumber: roll }).catch((err) => {
            log.warn({ err, roll }, 'Auto-sync with Fee Management failed during fee lookup');
        });
        const records = await this.listFeeRecords(undefined, roll);
        return {
            rollNumber: roll,
            studentName: records[0]?.studentName ?? null,
            records,
            pendingCount: records.filter((r) => r.status === FeeStatus.PENDING).length,
            paidCount: records.filter((r) => r.status === FeeStatus.PAID).length,
        };
    }
    generateReceiptNumber() {
        return `RCP-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    }

    /**
     * Atomically allocates the next official receipt number from the Fees System API.
     * Endpoints: POST /api/public/transactions/next-receipt
     */
    async allocateNextReceiptNumber({ studentRollNumber, collegeCode, courseCode, feeHeadId, date = new Date() } = {}) {
        const feesBaseUrl = config.feeManagement?.backendUrl || process.env.FEES_BACKEND_URL || 'http://localhost:5001';
        try {
            const response = await fetch(`${feesBaseUrl}/api/public/transactions/next-receipt`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    studentId: studentRollNumber,
                    collegeCode: collegeCode || undefined,
                    courseCode: courseCode || undefined,
                    groupCode: 'EXAM',
                    feeHeadId: feeHeadId ? String(feeHeadId) : undefined,
                    date,
                    allocate: true,
                }),
            });
            if (response.ok) {
                const resJson = await response.json();
                if (resJson.success && resJson.receiptNumber) {
                    log.info({ receiptNumber: resJson.receiptNumber }, 'Allocated next receipt number from Fees API');
                    return resJson.receiptNumber;
                }
            } else {
                const errText = await response.text();
                log.warn({ status: response.status, body: errText }, 'Fees API returned non-OK for next-receipt');
            }
        } catch (err) {
            log.warn({ err: err.message }, 'Failed to fetch next receipt from Fees API, falling back');
        }
        if (this.feeManagement?.isEnabled?.()) {
            try {
                return await this.feeManagement.generateReceiptNumber(feeHeadId, collegeCode, courseCode);
            } catch (err) {
                log.warn({ err: err.message }, 'feeManagement.generateReceiptNumber failed');
            }
        }
        return `${collegeCode || 'PCE'}/${courseCode || 'GEN'}/EXAM/${Date.now().toString().slice(-6)}`;
    }

    /**
     * Read print type & layout defaults from Fee Management Settings, along with
     * the available print options defined by Fee Management.
     */
    async getFeeManagementPrintSettings() {
        const defaults = {
            printType: 'NORMAL',
            paperSize: 'A4',
            thermalPaperWidth: '80mm',
            copiesPerPage: 2,
        };

        if (this.feeManagement?.isEnabled?.()) {
            try {
                const { Settings } = this.feeManagement.getModels();
                const doc = await Settings.findOne().lean();
                if (doc) {
                    if (doc.printType === 'NORMAL' || doc.printType === 'THERMAL') {
                        defaults.printType = doc.printType;
                    }
                    if (doc.paperSize === 'A4' || doc.paperSize === 'A5') {
                        defaults.paperSize = doc.paperSize;
                    }
                    if (doc.thermalPaperWidth === '80mm' || doc.thermalPaperWidth === '58mm') {
                        defaults.thermalPaperWidth = doc.thermalPaperWidth;
                    }
                    const copies = Number(doc.copiesPerPage);
                    if (copies === 1 || copies === 2) {
                        defaults.copiesPerPage = copies;
                    }
                }
            } catch (err) {
                log.warn({ err: err.message }, 'Failed to read Fee Management print settings; using defaults');
            }
        }

        return {
            defaults,
            options: {
                printTypes: [
                    { value: 'NORMAL', label: 'Normal Print (A4 / A5)' },
                    { value: 'THERMAL', label: 'Thermal Print (Receipt Roll)' },
                ],
                paperSizes: ['A4', 'A5'],
                thermalPaperWidths: [
                    { value: '80mm', label: '80mm (Standard)' },
                    { value: '58mm', label: '58mm (Compact)' },
                ],
                copiesPerPage: [1, 2],
            },
        };
    }

    /**
     * Fetch rendered receipt HTML from the Fee Management Portal's print service API
     * (POST /api/print) so that all print settings configured in Fee Management
     * (paper size, thermal/normal mode, copies per page, header visibility, etc.)
     * are applied automatically to EMS receipts.
     */
    async fetchReceiptPrintHtml(
        paymentId,
        { publicOrigin, printType, paperSize, thermalPaperWidth, copiesPerPage } = {},
    ) {
        const payment = await this.getPayment(paymentId);
        const receiptNumber = String(payment?.receiptNumber || '').trim();
        if (!receiptNumber) {
            throw AppError.badRequest('Payment does not have a receipt number.');
        }

        const feesBaseUrl = String(
            config.feeManagement?.backendUrl ||
            process.env.FEES_BACKEND_URL ||
            'http://localhost:5000',
        ).replace(/\/+$/, '');
        const printApiKey = String(
            config.feeManagement?.printApiKey ||
            process.env.FEES_PRINT_API_KEY ||
            process.env.PRINT_API_KEY ||
            '',
        ).trim();

        if (!printApiKey) {
            throw AppError.serviceUnavailable(
                'Fee Management print API key (FEES_PRINT_API_KEY) is not configured.',
            );
        }

        const callFeesPrint = async () => {
            const data = {
                receiptNumber,
                ...(publicOrigin ? { publicOrigin } : {}),
            };
            if (printType === 'NORMAL' || printType === 'THERMAL') {
                data.printType = printType;
            }
            if (paperSize === 'A4' || paperSize === 'A5') {
                data.paperSize = paperSize;
            }
            if (thermalPaperWidth === '80mm' || thermalPaperWidth === '58mm') {
                data.thermalPaperWidth = thermalPaperWidth;
            }
            const parsedCopies = Number(copiesPerPage);
            if (parsedCopies === 1 || parsedCopies === 2) {
                data.copiesPerPage = parsedCopies;
            }
            const payload = {
                template: 'fee-receipt',
                data,
            };
            return fetch(`${feesBaseUrl}/api/print`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${printApiKey}`,
                },
                body: JSON.stringify(payload),
            });
        };

        let response;
        try {
            response = await callFeesPrint();
        } catch (err) {
            log.error(
                { err: err.message, feesBaseUrl, receiptNumber },
                'Failed to reach Fee Management print service',
            );
            throw new AppError(
                502,
                `Unable to connect to Fee Management print service (${err.message}).`,
            );
        }

        // If the transaction hasn't been synced to Fee Management yet, sync once and retry.
        if (response.status === 404 && this.feeManagement?.isEnabled?.() && payment.feeRecordId) {
            try {
                await this.syncTransactionsWithFeeManagement({
                    feeRecordId: payment.feeRecordId,
                });
                response = await callFeesPrint();
            } catch (syncErr) {
                log.warn(
                    { err: syncErr.message, paymentId, receiptNumber },
                    'Auto-sync before receipt print failed',
                );
            }
        }

        if (!response.ok) {
            let message = `Fee Management print service returned ${response.status}`;
            try {
                const ct = response.headers.get('content-type') || '';
                if (ct.includes('application/json')) {
                    const body = await response.json();
                    if (body?.message) message = body.message;
                } else {
                    const text = await response.text();
                    if (text?.trim()) message = text.trim();
                }
            } catch {
                // ignore parse error
            }
            const statusCode =
                response.status === 404 || response.status === 403 || response.status === 400
                    ? response.status
                    : 502;
            throw new AppError(statusCode, message);
        }

        return await response.text();
    }

    /**
     * Resolve Regulation IDs mapped to a student's batch (and college/course)
     * via RegulationScope.
     */
    async resolveStudentRegulationInfo(student) {
        const batch = String(student?.batch ?? '').trim();
        if (!batch) {
            return { regulationIds: new Set(), regulations: [] };
        }
        const scopeRepo = this.examRepo.manager.getRepository('RegulationScope');
        const scopes = await scopeRepo
            .createQueryBuilder('scope')
            .leftJoinAndSelect('scope.regulation', 'regulation')
            .where('LOWER(TRIM(scope.batch)) = LOWER(:batch)', { batch })
            .getMany();

        const studentCollege = String(student?.college ?? '').trim().toLowerCase();
        const studentCourse = String(student?.course ?? '').trim().toLowerCase();

        // Prefer scopes matching college + course + batch; fall back to batch-only if none match
        const exactScopes = scopes.filter((s) => {
            const cMatch = !studentCollege || !s.collegeName || s.collegeName.trim().toLowerCase() === studentCollege;
            const crMatch = !studentCourse || !s.courseName || s.courseName.trim().toLowerCase() === studentCourse;
            return cMatch && crMatch;
        });
        const chosen = exactScopes.length > 0 ? exactScopes : scopes;

        const regulationIds = new Set();
        const regMap = new Map();
        for (const s of chosen) {
            const regId = Number(s.regulationId);
            if (regId) regulationIds.add(regId);
            if (s.regulation && !regMap.has(regId)) {
                regMap.set(regId, {
                    id: s.regulation.id,
                    code: s.regulation.code,
                    name: s.regulation.name,
                });
            }
        }
        return { regulationIds, regulations: Array.from(regMap.values()) };
    }

    examMatchesStudentRegulationAndBatch(exam, student, studentRegulationIds) {
        const studentBatch = String(student?.batch ?? '').trim().toLowerCase();
        if (!studentBatch) return false;

        // 1. Strict batch check against exam scopes or exam.batch
        const scopes = this.examScopeRows(exam);
        const batchMatches = scopes.some((s) => {
            const sb = String(s.batch ?? '').trim().toLowerCase();
            return sb && sb === studentBatch;
        });
        if (!batchMatches) return false;

        // 2. Strict regulation check if student's batch is mapped to regulation(s)
        if (studentRegulationIds && studentRegulationIds.size > 0) {
            if (!studentRegulationIds.has(Number(exam.regulationId))) {
                return false;
            }
        }

        return true;
    }

    /**
     * Build a complete, SDMS-ready payload of a student's in-scope published exams,
     * subjects, fee structures, existing fee records, and dynamically calculated
     * late fees (as of `asOf`).
     */
    async getStudentExamsAndFeesForSdms(identifier, { asOf } = {}) {
        const asOfDate = asOf ? new Date(asOf) : new Date();
        if (Number.isNaN(asOfDate.getTime())) {
            throw AppError.badRequest('Invalid asOf date');
        }

        const student = await this.sdms.resolveStudentByIdentifier(identifier);
        const roll = this.resolveRoll(student);
        const { regulationIds, regulations } =
            await this.resolveStudentRegulationInfo(student);

        // Published external exams matching student's regulation, batch, and scope
        const publishedExams = await this.examRepo
            .createQueryBuilder('e')
            .leftJoinAndSelect('e.scopes', 'scopes')
            .leftJoinAndSelect('e.lateFeeSlabs', 'lateFeeSlabs')
            .leftJoinAndSelect('e.regulation', 'regulation')
            .where('e.status = :status', { status: ExamStatus.PUBLISHED })
            .andWhere("(e.examCategory IS NULL OR e.examCategory != 'INTERNAL')")
            .orderBy('e.createdAt', 'DESC')
            .getMany();

        const todayStr = asOfDate.toISOString().slice(0, 10);

        const inScopeExams = publishedExams.filter((e) => {
            if (!isExamFeeConnected(e)) return false;
            if (e.applicationStartDate && todayStr < e.applicationStartDate) return false;
            if (e.applicationEndDate && todayStr > e.applicationEndDate) return false;
            return (
                this.examMatchesStudentRegulationAndBatch(e, student, regulationIds) &&
                this.studentMatchesExam(e, student)
            );
        });
        const inScopeIds = inScopeExams.map((e) => e.id);

        if (inScopeIds.length > 0) {
            const subjectRows = await this.examSubjectRepo.find({
                where: { examId: In(inScopeIds) },
                relations: ['subject'],
            });
            const subjectsByExamId = new Map();
            for (const es of subjectRows) {
                if (!subjectsByExamId.has(es.examId)) {
                    subjectsByExamId.set(es.examId, []);
                }
                subjectsByExamId.get(es.examId).push(es);
            }
            for (const exam of inScopeExams) {
                exam.examSubjects = subjectsByExamId.get(exam.id) ?? [];
            }
        }

        // Refresh late fees & fetch all fee records for this student
        const allFeeRecords = await this.listFeeRecords(undefined, roll);
        const dueClearance = await this.getDueClearanceForStudent(student);

        const appsByExam = new Map();
        if (inScopeIds.length > 0) {
            const apps = await this.applicationRepo
                .createQueryBuilder('a')
                .leftJoinAndSelect('a.feeRecord', 'fee')
                .where('a.examId IN (:...ids)', { ids: inScopeIds })
                .andWhere('LOWER(a.studentRollNumber) = LOWER(:roll)', { roll })
                .getMany();
            for (const app of apps) {
                const list = appsByExam.get(app.examId) ?? [];
                list.push(app);
                appsByExam.set(app.examId, list);
            }
        }

        const feeRecordsByExam = new Map();
        for (const fr of allFeeRecords) {
            const list = feeRecordsByExam.get(fr.examId) ?? [];
            list.push(fr);
            feeRecordsByExam.set(fr.examId, list);
        }

        const exams = await Promise.all(
            inScopeExams.map(async (exam) => {
                const allowedTypes = this.eligibleTypesForStudent(exam, student);
                const apps = appsByExam.get(exam.id) ?? [];
                const examFeeRecords = feeRecordsByExam.get(exam.id) ?? [];
                const hasPaidApp = apps.some(
                    (a) => a.feeRecord?.status === FeeStatus.PAID,
                );
                const openTypes = hasPaidApp ? [] : allowedTypes;

                const branchSubjectsRaw = this.examSubjectsForBranch(
                    exam,
                    student.branch,
                    student.section,
                );
                const seenSubjectIds = new Set();
                const branchSubjects = branchSubjectsRaw.filter((es) => {
                    if (seenSubjectIds.has(es.subjectId)) return false;
                    seenSubjectIds.add(es.subjectId);
                    return true;
                });
                const supplyStatuses = allowedTypes.includes(ExamType.SUPPLY)
                    ? await this.supplyResultStatus(exam, roll, branchSubjects)
                    : new Map();

                const subjects = branchSubjects.map((es) => ({
                    subjectId: es.subjectId,
                    code: es.subject?.code ?? String(es.subjectId),
                    name: es.subject?.name ?? '',
                    fee: Number(es.fee),
                    examDate: es.examDate ?? null,
                    session: es.session ?? null,
                    startTime: es.startTime ?? null,
                    endTime: es.endTime ?? null,
                    durationMinutes: es.durationMinutes ?? null,
                    supplyStatus: supplyStatuses.get(es.subjectId) ?? null,
                }));

                const packageFee = this.packageFeeForScope(
                    exam,
                    student.branch,
                    student.section,
                );
                const supplyFeeByCount = this.supplyFeeForScope(
                    exam,
                    student.branch,
                );
                const lateFeeCalc = this.calculateLateFee(exam, asOfDate);

                // Compute estimated base fee for regular / single-type exams or existing fee record
                const pendingRecord = examFeeRecords.find(
                    (r) => r.status === FeeStatus.PENDING,
                );
                const paidRecord = examFeeRecords.find(
                    (r) => r.status === FeeStatus.PAID,
                );
                let estimatedBaseFee = null;
                let estimatedBreakdown = [];
                let startingFromFee = null;

                if (
                    Array.isArray(supplyFeeByCount) &&
                    supplyFeeByCount.length > 0 &&
                    supplyFeeByCount[0] != null &&
                    !Number.isNaN(Number(supplyFeeByCount[0]))
                ) {
                    startingFromFee = Number(supplyFeeByCount[0]);
                } else if (branchSubjects.length > 0) {
                    const validFees = branchSubjects
                        .map((s) => Number(s.fee))
                        .filter((f) => Number.isFinite(f) && f >= 0);
                    if (validFees.length > 0) {
                        startingFromFee = Math.min(...validFees);
                    }
                }

                if (pendingRecord) {
                    estimatedBaseFee = Number(pendingRecord.baseFee);
                    estimatedBreakdown = pendingRecord.feeBreakdown ?? [];
                } else if (paidRecord) {
                    estimatedBaseFee = Number(paidRecord.baseFee);
                    estimatedBreakdown = paidRecord.feeBreakdown ?? [];
                } else if (
                    branchSubjects.length > 0 &&
                    allowedTypes.includes(ExamType.REGULAR)
                ) {
                    const calc = this.calculateFee(
                        exam,
                        branchSubjects.map((s) => s.subjectId),
                        branchSubjects,
                        {
                            examType: ExamType.REGULAR,
                            packageFee,
                            supplyFeesByCount: supplyFeeByCount,
                        },
                    );
                    estimatedBaseFee = Number(calc.baseFee);
                    estimatedBreakdown = calc.breakdown;
                } else if (branchSubjects.length > 0 && allowedTypes.length > 0) {
                    const fallbackType = allowedTypes[0];
                    const eligibleSubs =
                        fallbackType === ExamType.SUPPLY
                            ? branchSubjects.filter(
                                  (es) => supplyStatuses.get(es.subjectId)?.eligible ?? true,
                              )
                            : branchSubjects;
                    if (eligibleSubs.length > 0) {
                        const calc = this.calculateFee(
                            exam,
                            eligibleSubs.map((s) => s.subjectId),
                            branchSubjects,
                            {
                                examType: fallbackType,
                                packageFee,
                                supplyFeesByCount: supplyFeeByCount,
                            },
                        );
                        estimatedBaseFee = Number(calc.baseFee);
                        estimatedBreakdown = calc.breakdown;
                    }
                }

                const effectiveLateFee = pendingRecord
                    ? Number(pendingRecord.lateFee)
                    : paidRecord
                        ? Number(paidRecord.lateFee)
                        : Number(lateFeeCalc.lateFee);

                const totalPayable =
                    estimatedBaseFee != null
                        ? this.roundMoney(estimatedBaseFee + effectiveLateFee)
                        : null;

                const latestApp = apps[0] || null;

                return {
                    id: exam.id,
                    name: exam.name,
                    type: exam.type,
                    allowedTypes,
                    openTypes,
                    alreadyApplied: hasPaidApp,
                    hasPendingApplication: Boolean(pendingRecord || (latestApp && latestApp.feeRecord?.status !== FeeStatus.PAID)),
                    application: latestApp
                        ? {
                              id: latestApp.id,
                              examType: latestApp.examType,
                              selectedSubjectIds: latestApp.selectedSubjectIds ?? [],
                              feeRecordId: latestApp.feeRecordId,
                              feeStatus: latestApp.feeRecord?.status ?? null,
                              submittedAt: latestApp.submittedAt,
                          }
                        : null,
                    canApply: Boolean(dueClearance.canApply) && openTypes.length > 0,
                    college: exam.college,
                    course: exam.course,
                    branch: exam.branch,
                    batch: exam.batch,
                    regulation: exam.regulation
                        ? {
                              id: exam.regulation.id,
                              code: exam.regulation.code,
                              name: exam.regulation.name,
                          }
                        : null,
                    yearOfStudy: exam.yearOfStudy,
                    semester: exam.semester,
                    applicationStartDate: exam.applicationStartDate,
                    applicationEndDate: exam.applicationEndDate,
                    lateFeeStartDate: exam.lateFeeStartDate,
                    examinationStartDate: exam.examinationStartDate,
                    examinationEndDate: exam.examinationEndDate,
                    instructions: exam.instructions ?? null,
                    subjects,
                    feeSummary: {
                        packageFee,
                        supplyFeeByCount,
                        startingFromFee,
                        baseFee: estimatedBaseFee,
                        breakdown: estimatedBreakdown,
                        lateFee: effectiveLateFee,
                        totalPayable,
                        lateFeeDetails: {
                            daysLate: lateFeeCalc.daysLate,
                            beyondLastSlab: lateFeeCalc.beyondLastSlab,
                            matchedSlab: lateFeeCalc.matchedSlab
                                ? {
                                      fromDate: lateFeeCalc.matchedSlab.fromDate,
                                      toDate: lateFeeCalc.matchedSlab.toDate,
                                      amount: Number(
                                          lateFeeCalc.matchedSlab.amount,
                                      ),
                                  }
                                : null,
                            slabs: (exam.lateFeeSlabs ?? []).map((s) => ({
                                fromDate: s.fromDate,
                                toDate: s.toDate,
                                amount: Number(s.amount),
                            })),
                        },
                    },
                    feeRecords: examFeeRecords.map((fr) => ({
                        id: fr.id,
                        feeType: fr.feeType,
                        status: fr.status,
                        baseFee: Number(fr.baseFee),
                        lateFee: Number(fr.lateFee),
                        totalAmount: Number(fr.totalAmount),
                        paidAt: fr.paidAt ?? null,
                        feeBreakdown: fr.feeBreakdown ?? [],
                    })),
                };
            }),
        );

        const formattedFeeRecords = allFeeRecords.map((fr) => ({
            id: fr.id,
            examId: fr.examId,
            examName: fr.exam?.name ?? null,
            feeType: fr.feeType,
            status: fr.status,
            baseFee: Number(fr.baseFee),
            lateFee: Number(fr.lateFee),
            totalAmount: Number(fr.totalAmount),
            paidAt: fr.paidAt ?? null,
            feeBreakdown: fr.feeBreakdown ?? [],
            payments: (fr.payments ?? []).map((p) => ({
                id: p.id,
                receiptNumber: p.receiptNumber,
                amountPaid: Number(p.amountPaid),
                paymentMode: p.paymentMode,
                paymentMethod: p.paymentMethod,
                status: p.status,
                paidAt: p.paidAt,
            })),
        }));

        const pendingRecords = formattedFeeRecords.filter(
            (r) => r.status === FeeStatus.PENDING,
        );
        const paidRecords = formattedFeeRecords.filter(
            (r) => r.status === FeeStatus.PAID,
        );

        return {
            asOf: asOfDate.toISOString(),
            examFeeHeadCode: config.feeManagement.examFeeHeadCode,
            student: {
                id: student.id,
                studentName: student.studentName,
                admissionNumber: student.admissionNumber,
                pinNo: student.pinNo,
                college: student.college,
                course: student.course,
                branch: student.branch,
                batch: student.batch,
                regulations,
                section: student.section ?? null,
                currentYear: student.currentYear ?? null,
                currentSemester: student.currentSemester ?? null,
            },
            dueClearance,
            summary: {
                examCount: exams.length,
                pendingCount: pendingRecords.length,
                paidCount: paidRecords.length,
                totalPendingAmount: this.roundMoney(
                    pendingRecords.reduce((s, r) => s + r.totalAmount, 0),
                ),
                totalPaidAmount: this.roundMoney(
                    paidRecords.reduce((s, r) => s + r.totalAmount, 0),
                ),
            },
            exams,
            feeRecords: formattedFeeRecords,
        };
    }

    /**
     * Dynamically calculate exam fee + late fee for a specific student, exam,
     * and optional subjectIds/examType selection (useful for supply exams).
     */
    async getStudentExamFeePreviewForSdms(
        identifier,
        examId,
        { subjectIds, examType, asOf } = {},
    ) {
        const asOfDate = asOf ? new Date(asOf) : new Date();
        if (Number.isNaN(asOfDate.getTime())) {
            throw AppError.badRequest('Invalid asOf date');
        }

        const student = await this.sdms.resolveStudentByIdentifier(identifier);
        const exam = await this.findOne(examId);
        if (exam.status !== ExamStatus.PUBLISHED) {
            throw AppError.badRequest('Examination is not published');
        }
        if (!this.studentMatchesExam(exam, student)) {
            throw AppError.forbidden('Student is not in the scope of this examination');
        }

        const branchSubjects = this.examSubjectsForBranch(
            exam,
            student.branch,
            student.section,
        );
        const allowedTypes = this.eligibleTypesForStudent(exam, student);
        const resolvedType =
            examType && allowedTypes.includes(examType)
                ? examType
                : allowedTypes[0] ?? exam.type ?? ExamType.REGULAR;

        const selectedIds =
            Array.isArray(subjectIds) && subjectIds.length > 0
                ? subjectIds.map((n) => Number(n)).filter(Boolean)
                : branchSubjects.map((s) => s.subjectId);

        const packageFee = this.packageFeeForScope(
            exam,
            student.branch,
            student.section,
        );
        const supplyFeesByCount = this.supplyFeeForScope(exam, student.branch);

        const { breakdown, baseFee } = this.calculateFee(
            exam,
            selectedIds,
            branchSubjects,
            {
                examType: resolvedType,
                packageFee,
                supplyFeesByCount,
            },
        );
        const lateFeeCalc = this.calculateLateFee(exam, asOfDate);
        const lateFee = Number(lateFeeCalc.lateFee);

        return {
            asOf: asOfDate.toISOString(),
            examId: exam.id,
            examName: exam.name,
            examType: resolvedType,
            selectedSubjectIds: selectedIds,
            baseFee: Number(baseFee),
            lateFee,
            totalPayable: this.roundMoney(Number(baseFee) + lateFee),
            breakdown,
            lateFeeDetails: {
                daysLate: lateFeeCalc.daysLate,
                beyondLastSlab: lateFeeCalc.beyondLastSlab,
                matchedSlab: lateFeeCalc.matchedSlab
                    ? {
                          fromDate: lateFeeCalc.matchedSlab.fromDate,
                          toDate: lateFeeCalc.matchedSlab.toDate,
                          amount: Number(lateFeeCalc.matchedSlab.amount),
                      }
                    : null,
            },
        };
    }

    /**
     * Submit or update an exam application for a student from SDMS.
     */
    async applyForExamFromSdms(
        identifier,
        examId,
        { examType, selectedSubjectIds, declarationAccepted, consentAccepted } = {},
    ) {
        const student = await this.sdms.resolveStudentByIdentifier(identifier);
        const result = await this.createStudentApplication(examId, student.id, {
            examType,
            selectedSubjectIds,
            declarationAccepted: declarationAccepted !== false,
            consentAccepted: consentAccepted !== false,
        });
        let feeRecord = result?.feeRecord || null;
        if (feeRecord && feeRecord.status !== FeeStatus.PAID) {
            try {
                feeRecord = await this.refreshLateFee(feeRecord);
            } catch {
                // ignore late fee refresh error
            }
        }
        return {
            success: true,
            application: result?.application || null,
            feeRecord: feeRecord
                ? {
                      id: feeRecord.id,
                      examId: feeRecord.examId,
                      examType: feeRecord.examType,
                      status: feeRecord.status,
                      baseFee: Number(feeRecord.baseFee),
                      lateFee: Number(feeRecord.lateFee),
                      totalAmount: Number(feeRecord.totalAmount),
                      feeBreakdown: feeRecord.feeBreakdown ?? [],
                  }
                : null,
        };
    }

    /**
     * Record an exam-fee payment completed in SDMS / Campo Buddy mobile app
     * into EMS MySQL (`payments` + `exam_fee_records`) idempotently.
     * Skips syncing back to Fee Management MongoDB since SDMS already wrote it.
     */
    async recordPaymentFromSdms(
        identifier,
        examId,
        {
            examType,
            amountPaid,
            transactionReference,
            receiptNumber,
            paymentMethod,
            collectedBy,
            mongoTransactionId,
            paidAt,
        } = {},
    ) {
        const cleanRef = transactionReference ? String(transactionReference).trim() : '';

        if (cleanRef) {
            const existingTxn = await this.paymentRepo.findOne({
                where: { transactionReference: cleanRef, status: PaymentStatus.SUCCESS },
                relations: ['feeRecord'],
            });
            if (existingTxn) {
                if (existingTxn.feeRecord && existingTxn.feeRecord.status !== FeeStatus.PAID) {
                    existingTxn.feeRecord.status = FeeStatus.PAID;
                    await this.feeRecordRepo.save(existingTxn.feeRecord);
                }
                return {
                    success: true,
                    alreadyRecorded: true,
                    paymentId: existingTxn.id,
                    feeRecordId: existingTxn.feeRecordId,
                    receiptNumber: existingTxn.receiptNumber,
                };
            }
        }

        const student = await this.sdms.resolveStudentByIdentifier(identifier);
        const rollCandidates = Array.from(
            new Set(
                [this.resolveRoll(student), student.pinNo, student.admissionNumber, identifier]
                    .map((v) => String(v || '').trim())
                    .filter(Boolean),
            ),
        );

        let feeRecord = null;
        if (rollCandidates.length > 0) {
            feeRecord = await this.feeRecordRepo
                .createQueryBuilder('f')
                .where('f.examId = :examId', { examId })
                .andWhere('LOWER(f.studentRollNumber) IN (:...rolls)', {
                    rolls: rollCandidates.map((r) => r.toLowerCase()),
                })
                .orderBy('f.id', 'DESC')
                .getOne();
        }

        if (!feeRecord) {
            const applied = await this.createStudentApplication(examId, student.id, {
                examType,
                declarationAccepted: true,
                consentAccepted: true,
            });
            feeRecord = applied?.feeRecord || null;
        }

        if (!feeRecord) {
            throw AppError.notFound('Exam fee record not found for student');
        }

        const existingPaid = await this.paymentRepo.findOne({
            where: { feeRecordId: feeRecord.id, status: PaymentStatus.SUCCESS },
            order: { id: 'DESC' },
        });
        if (existingPaid) {
            if (feeRecord.status !== FeeStatus.PAID) {
                feeRecord.status = FeeStatus.PAID;
                await this.feeRecordRepo.save(feeRecord);
            }
            return {
                success: true,
                alreadyRecorded: true,
                paymentId: existingPaid.id,
                feeRecordId: feeRecord.id,
                receiptNumber: existingPaid.receiptNumber,
            };
        }

        let resolvedReceipt = receiptNumber ? String(receiptNumber).trim() : '';
        if (!resolvedReceipt) {
            resolvedReceipt = `SDMS-${cleanRef || Date.now()}`;
        } else {
            const dupReceipt = await this.paymentRepo.findOne({
                where: { receiptNumber: resolvedReceipt },
            });
            if (dupReceipt) {
                resolvedReceipt = `${resolvedReceipt}-SDMS-${Date.now()}`;
            }
        }

        const paidAmount =
            Number(amountPaid) > 0 ? Number(amountPaid) : Number(feeRecord.totalAmount);

        const newPayment = this.paymentRepo.create({
            feeRecordId: feeRecord.id,
            amountPaid: paidAmount,
            paymentMode: PaymentMode.ONLINE,
            paymentMethod: paymentMethod || PaymentMethod.PAYMENT_GATEWAY,
            status: PaymentStatus.SUCCESS,
            paidAt: paidAt ? new Date(paidAt) : new Date(),
            receiptNumber: resolvedReceipt,
            transactionReference: cleanRef || null,
            collectedBy: collectedBy || 'SDMS Mobile App',
            collectorUsername: null,
            remarks: 'Synced from SDMS Mobile App',
            gatewayResponse: JSON.stringify({
                provider: 'ppg',
                source: 'sdms_app',
                paymentId: cleanRef || null,
                feeManagement: {
                    synced: true,
                    transactionId: mongoTransactionId || null,
                    receiptNumber: receiptNumber || null,
                    syncedAt: new Date().toISOString(),
                },
            }),
        });

        const savedPayment = await this.paymentRepo.save(newPayment);
        feeRecord.status = FeeStatus.PAID;
        await this.feeRecordRepo.save(feeRecord);

        return {
            success: true,
            alreadyRecorded: false,
            paymentId: savedPayment.id,
            feeRecordId: feeRecord.id,
            receiptNumber: savedPayment.receiptNumber,
        };
    }

    /**
     * Post exam-fee collection to Fee Management (append-only).
     * Exam-fee payments split into Exam Fee (EXM01) + Late Fee (LTF) lines;
     * UPI convenience-fee companion payments post under Bank Charges (BNKCH).
     * Updates EMS payment receipt to the Fee Mgmt sequence receipt when posted.
     * Never voids or modifies Fee Management transactions.
     */
    async syncPaymentToFeeManagement(payment, feeRecord, extras = {}) {
        if (!this.feeManagement?.isEnabled?.()) {
            return null;
        }
        const gw = this.parseGateway(payment.gatewayResponse) ?? {};
        const isBankCharges = gw.lineType === 'convenience_fee';
        let student = null;
        try {
            student = await this.sdms.findStudentByPin(feeRecord.studentRollNumber);
        } catch {
            student = null;
        }
        let subjectNames = [];
        const appliedExamType = String(feeRecord.examType || feeRecord.exam?.type || '').trim().toLowerCase();
        if (
            !isBankCharges &&
            (appliedExamType === ExamType.SUPPLY || appliedExamType === ExamType.SPECIAL_SUPPLY) &&
            Array.isArray(feeRecord.selectedSubjectIds) &&
            feeRecord.selectedSubjectIds.length > 0
        ) {
            const wantedIds = new Set(feeRecord.selectedSubjectIds.map((id) => Number(id)));
            const loadedSubjects = Array.isArray(feeRecord.exam?.examSubjects) && feeRecord.exam.examSubjects.length > 0
                ? feeRecord.exam.examSubjects
                : (feeRecord.examId
                    ? await this.examSubjectRepo.find({
                          where: { examId: feeRecord.examId },
                          relations: ['subject'],
                      })
                    : []);
            const seenNames = new Set();
            for (const es of loadedSubjects) {
                if (!wantedIds.has(Number(es.subjectId))) continue;
                const sName = es.subject?.name ? String(es.subject.name).trim() : null;
                if (sName && !seenNames.has(sName)) {
                    seenNames.add(sName);
                    subjectNames.push(sName);
                }
            }
        }
        try {
            const payload = {
                emsPaymentId: payment.id,
                emsFeeRecordId: feeRecord.id,
                amount: Number(payment.amountPaid),
                paymentMode: payment.paymentMode,
                paymentMethod: payment.paymentMethod,
                paymentDate: payment.paidAt || new Date(),
                student,
                studentName: feeRecord.studentName,
                studentRollNumber: feeRecord.studentRollNumber,
                exam: feeRecord.exam,
                examType: feeRecord.examType || feeRecord.exam?.type,
                feeType: feeRecord.feeType,
                feeLabel: feeRecord.feeLabel,
                feeBreakdown: feeRecord.feeBreakdown,
                subjectNames,
                collectedBy: payment.collectedBy,
                collectorUsername: payment.collectorUsername,
                referenceNo: extras.referenceNo || payment.transactionReference,
                gatewayPaymentId: extras.gatewayPaymentId || payment.transactionReference || undefined,
                ppgPaymentId: extras.ppgPaymentId || gw.ppgPaymentId || undefined,
                bankName: extras.bankName || gw.bankName || undefined,
                remarks: payment.remarks,
            };
            const result = isBankCharges
                ? await this.feeManagement.postBankChargesTransaction(payload)
                : await this.feeManagement.postExamFeeTransaction({
                    ...payload,
                    lateFeeAmount: Number(feeRecord.lateFee || 0),
                });
            if (result?.receiptNumber && !result.skipped) {
                payment.receiptNumber = result.receiptNumber;
                payment.gatewayResponse = JSON.stringify({
                    ...gw,
                    feeManagement: {
                        transactionId: result.transactionId,
                        receiptNumber: result.receiptNumber,
                        feeHeadCode: result.feeHeadCode,
                        alreadyPosted: result.alreadyPosted === true,
                        postedAt: new Date().toISOString(),
                    },
                });
                await this.paymentRepo.save(payment);
            } else if (result?.skipped) {
                payment.gatewayResponse = JSON.stringify({
                    ...gw,
                    feeManagement: {
                        skipped: true,
                        reason: result.reason,
                    },
                });
                await this.paymentRepo.save(payment);
            }
            return result;
        } catch (err) {
            log.error({
                event: 'fee_management.payment_post_failed',
                paymentId: payment.id,
                feeRecordId: payment.feeRecordId,
                err,
            }, 'Failed to post EMS payment to Fee Management');
            payment.gatewayResponse = JSON.stringify({
                ...gw,
                feeManagement: {
                    error: err.message,
                    failedAt: new Date().toISOString(),
                },
            });
            await this.paymentRepo.save(payment).catch(() => undefined);
            return { error: err.message };
        }
    }

    /**
     * Synchronize transaction status from Fee Management MongoDB back to EMS.
     * When transactions are cancelled or deleted in Fee Management, rolls back
     * the fee record status from 'paid' to 'pending' (unpaid), cancels the SQL
     * payments, and rolls back any associated RevaluationApplication or ExamApplication.
     */
    async syncTransactionsWithFeeManagement(filters = {}) {
        if (!this.feeManagement?.isEnabled?.()) {
            return { skipped: true, reason: 'fee_management_not_connected' };
        }

        const qb = this.feeRecordRepo
            .createQueryBuilder('fr')
            .leftJoinAndSelect('fr.payments', 'payments')
            .leftJoinAndSelect('fr.exam', 'exam')
            .where('fr.status = :status', { status: FeeStatus.PAID });

        if (filters.feeRecordId) {
            qb.andWhere('fr.id = :id', { id: Number(filters.feeRecordId) });
        }
        if (filters.studentRollNumber?.trim()) {
            qb.andWhere('LOWER(fr.studentRollNumber) = LOWER(:roll)', {
                roll: filters.studentRollNumber.trim(),
            });
        }
        if (filters.examId) {
            qb.andWhere('fr.examId = :examId', { examId: Number(filters.examId) });
        }
        if (filters.revaluationNotificationId) {
            qb.andWhere('fr.revaluationNotificationId = :revalId', {
                revalId: Number(filters.revaluationNotificationId),
            });
        }

        const paidRecords = await qb.getMany();
        const rolledBackRecords = [];

        for (const record of paidRecords) {
            const payments = record.payments || [];
            const paymentIds = payments.map((p) => p.id);
            const receiptNumbers = payments
                .map((p) => p.receiptNumber)
                .filter(Boolean);

            // Only treat a payment as previously posted to Fee Management if `gw.feeManagement` metadata exists.
            // Checking `p.receiptNumber` alone causes a false rollback if `postExamFeeTransaction` hasn't completed yet.
            const hasPostedMetadata = payments.some((p) => {
                const gw = this.parseGateway(p.gatewayResponse);
                return Boolean(
                    gw?.feeManagement?.transactionId ||
                    gw?.feeManagement?.synced ||
                    gw?.feeManagement?.postedAt
                );
            });

            const check = await this.feeManagement.checkTransactionStatusForFeeRecord({
                feeRecordId: record.id,
                paymentIds,
                receiptNumbers,
                hasPostedMetadata,
            });

            if (check.shouldRollback) {
                log.info(
                    {
                        feeRecordId: record.id,
                        rollNumber: record.studentRollNumber,
                        reason: check.reason,
                    },
                    'Rolling back fee record to unpaid because Fee Management transaction was cancelled or deleted',
                );

                record.status = FeeStatus.PENDING;
                await this.feeRecordRepo.update(record.id, {
                    status: FeeStatus.PENDING,
                });

                for (const payment of payments) {
                    if (payment.status !== 'cancelled') {
                        payment.status = 'cancelled';
                        const gw = this.parseGateway(payment.gatewayResponse) || {};
                        payment.gatewayResponse = JSON.stringify({
                            ...gw,
                            feeManagementSync: {
                                rolledBackToUnpaid: true,
                                reason: check.reason,
                                syncedAt: new Date().toISOString(),
                            },
                        });
                        await this.paymentRepo.save(payment);
                    }
                }

                // If linked to RevaluationApplication, roll back application to pending
                try {
                    const revalAppRepo = this.feeRecordRepo.manager.getRepository('RevaluationApplication');
                    const revalApps = await revalAppRepo.find({
                        where: [
                            { feeRecordId: record.id },
                            ...(record.revaluationNotificationId && record.studentRollNumber
                                ? [{ notificationId: record.revaluationNotificationId, studentRollNumber: record.studentRollNumber }]
                                : []),
                        ],
                    });
                    for (const app of revalApps) {
                        app.status = 'pending';
                        await revalAppRepo.save(app);
                    }
                } catch (err) {
                    log.warn({ err, feeRecordId: record.id }, 'Error updating linked RevaluationApplication on rollback');
                }

                rolledBackRecords.push({
                    feeRecordId: record.id,
                    studentRollNumber: record.studentRollNumber,
                    feeType: record.feeType,
                    reason: check.reason,
                });
            }
        }

        return {
            syncedCount: paidRecords.length,
            rolledBackCount: rolledBackRecords.length,
            rolledBackRecords,
        };
    }

    async payOnline(_feeRecordId, _dto) {
        throw AppError.badRequest('Simulated online pay is disabled. Use Razorpay Checkout (/fees/razorpay/order).');
    }
    async resolveCollegeAndCourseCodes(feeRecord, sdmsStudent) {
        const rawCollege = (sdmsStudent?.college || feeRecord.exam?.college || '').trim();
        const rawCourse = (sdmsStudent?.course || feeRecord.exam?.course || '').trim();

        let collegeCode = '';
        let courseCode = '';
        let collegeId = null;

        // 1. Resolve college dynamically from SDMS colleges repository
        try {
            if (rawCollege && typeof this.sdms?.collegeRepo?.findOne === 'function') {
                let collegeRow = await this.sdms.collegeRepo.findOne({
                    where: [{ code: rawCollege }, { name: rawCollege }],
                });
                if (!collegeRow && typeof this.sdms.collegeRepo.createQueryBuilder === 'function') {
                    collegeRow = await this.sdms.collegeRepo.createQueryBuilder('c')
                        .where('LOWER(c.code) = LOWER(:val)', { val: rawCollege })
                        .orWhere('LOWER(c.name) = LOWER(:val)', { val: rawCollege })
                        .orWhere('LOWER(:val) LIKE CONCAT(\'%\', LOWER(c.code), \'%\')', { val: rawCollege })
                        .orWhere('LOWER(c.name) LIKE CONCAT(\'%\', LOWER(:val), \'%\')', { val: rawCollege })
                        .getOne();
                }
                if (collegeRow) {
                    collegeCode = (collegeRow.code || '').trim().toUpperCase();
                    collegeId = collegeRow.id;
                }
            }
        } catch (err) {
            log.warn({ err, rawCollege }, 'Error resolving college code dynamically');
        }

        if (!collegeCode && rawCollege) {
            collegeCode = rawCollege.toUpperCase();
        }

        // 2. Resolve course dynamically from SDMS courses repository
        try {
            if (rawCourse && typeof this.sdms?.courseRepo?.findOne === 'function') {
                let courseRow = null;
                if (collegeId && typeof this.sdms.courseRepo.createQueryBuilder === 'function') {
                    courseRow = await this.sdms.courseRepo.createQueryBuilder('course')
                        .where('course.collegeId = :collegeId', { collegeId })
                        .andWhere('(LOWER(course.code) = LOWER(:val) OR LOWER(course.name) = LOWER(:val))', { val: rawCourse })
                        .getOne();
                }
                if (!courseRow) {
                    courseRow = await this.sdms.courseRepo.findOne({
                        where: [{ code: rawCourse }, { name: rawCourse }],
                    });
                }
                if (!courseRow && typeof this.sdms.courseRepo.createQueryBuilder === 'function') {
                    courseRow = await this.sdms.courseRepo.createQueryBuilder('course')
                        .where('LOWER(course.code) = LOWER(:val) OR LOWER(course.name) = LOWER(:val)', { val: rawCourse })
                        .orWhere('LOWER(:val) LIKE CONCAT(\'%\', LOWER(course.code), \'%\')', { val: rawCourse })
                        .orWhere('LOWER(:val) LIKE CONCAT(\'%\', LOWER(course.name), \'%\')', { val: rawCourse })
                        .getOne();
                }
                if (courseRow?.code) {
                    courseCode = courseRow.code.trim().toUpperCase();
                }
            }
        } catch (err) {
            log.warn({ err, rawCourse }, 'Error resolving course code dynamically');
        }

        if (!courseCode && rawCourse) {
            courseCode = rawCourse.toUpperCase();
        }

        return { collegeCode, courseCode };
    }
    async createPpgOrder(feeRecordId, opts = {}) {
        return this.createRazorpayOrder(feeRecordId, opts);
    }
    async createRazorpayOrder(feeRecordId, opts = {}) {
        const feeRecord = await this.getFeeRecord(feeRecordId);
        if (feeRecord.status === FeeStatus.PAID) {
            throw AppError.badRequest('Fee already paid');
        }
        if (opts.actor?.role === 'student') {
            const pin = opts.actor.pinNo?.toLowerCase() ?? '';
            if (feeRecord.studentRollNumber.toLowerCase() !== pin) {
                throw AppError.forbidden('This fee does not belong to your account');
            }
        }
        await this.refreshLateFee(feeRecord);

        const totalAmt = Number(feeRecord.totalAmount);
        const chargePaise = Math.round(totalAmt * 100);
        if (chargePaise < 100) {
            throw AppError.badRequest('Amount must be at least ₹1.00');
        }

        let studentContact = null;
        let studentEmail = null;
        let sdmsStudent = null;
        try {
            sdmsStudent = await this.sdms.findStudentByPin(feeRecord.studentRollNumber);
            if (sdmsStudent) {
                studentContact = this.sdms.resolveStudentContact(sdmsStudent);
                studentEmail = sdmsStudent.email?.trim() || null;
            }
        } catch {}

        if (String(feeRecord.feeType || '').toUpperCase() !== 'CONDONATION') {
            await this.assertNoOverdueDues(
                sdmsStudent || { pinNo: feeRecord.studentRollNumber, rollNumber: feeRecord.studentRollNumber },
            );
        }

        const { collegeCode, courseCode } = await this.resolveCollegeAndCourseCodes(feeRecord, sdmsStudent);
        const orderTimestamp = Date.now();
        const businessReference = `EMS-FEE-${feeRecordId}-${orderTimestamp}`;
        const ppgBaseUrl = config.ppg?.baseUrl || 'http://localhost:5005/api/v1';
        const appKey = config.ppg?.appKey || '';
        const appSecret = config.ppg?.appSecret || '';
        const returnUrl = opts.returnUrl || (opts.actor?.role === 'student'
            ? `${config.publicAppUrl}/student/receipt/ref/${businessReference}`
            : `${config.publicAppUrl}/dashboard/fees/receipt/ref/${businessReference}`);

        let checkoutUrl = '';
        let ppgPaymentId = '';

        if (appKey && appSecret && appKey !== 'app_key_xxxxxxxxxxxxxxxx') {
            try {
                const response = await fetch(`${ppgBaseUrl}/payments`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'X-App-Key': appKey,
                        'X-App-Secret': appSecret,
                        'X-Idempotency-Key': `idemp-${businessReference}`,
                    },
                    body: JSON.stringify({
                        businessReference,
                        amount: chargePaise,
                        currency: 'INR',
                        description: feeRecord.exam?.name
                            ? `Exam fee — ${feeRecord.exam.name}`
                            : `Exam fee #${feeRecordId}`,
                        college: collegeCode,
                        course: courseCode,
                        collegeCode: collegeCode,
                        courseCode: courseCode,
                        returnUrl,
                        customer: {
                            name: feeRecord.studentName || 'Student',
                            ...(studentEmail ? { email: studentEmail } : {}),
                            ...(studentContact ? { phone: studentContact } : {}),
                        },
                        notes: {
                            studentId: feeRecord.studentRollNumber,
                            feeRecordId: String(feeRecordId),
                            collectorUsername: opts.actor?.username || '',
                            collectorFullName: opts.actor?.fullName || '',
                            paymentMethod: opts.paymentMethod || PaymentMethod.UPI,
                        },
                    }),
                });
                const resJson = await response.json();
                if (!response.ok || resJson.success === false) {
                    const errDetail = resJson.error?.message || resJson.error || resJson.message || 'PPG Order Creation Failed';
                    throw new Error(errDetail);
                }
                const dataObj = resJson.data || resJson;
                checkoutUrl = dataObj.checkoutUrl;
                ppgPaymentId = dataObj.paymentId;
            } catch (err) {
                throw AppError.badRequest(`Payment Gateway Error: ${err.message}`);
            }
        } else {
            // PPG credentials placeholder / fallback mode for development
            ppgPaymentId = `PPG_${orderTimestamp}`;
            const fallbackCheckout = config.ppg?.checkoutUrl || `${ppgBaseUrl.replace('/api/v1', '')}/checkout`;
            checkoutUrl = `${fallbackCheckout.replace(/\/+$/, '')}/${ppgPaymentId}`;
        }

        
        return {
            success: true,
            orderId: ppgPaymentId,
            keyId: appKey,
            paymentId: null,
            ppgPaymentId,
            checkoutUrl,
            returnUrl,
            sdkUrl: config.ppg?.sdkUrl || 'http://localhost:5005/sdk/ppg.js',
            receiptNumber: null,
            feeRecordId,
            studentName: feeRecord.studentName,
            studentRollNumber: feeRecord.studentRollNumber,
            studentContact,
            studentEmail,
            amount: chargePaise,
            currency: 'INR',
            baseAmount: totalAmt,
            convenienceFee: 0,
            totalAmount: totalAmt,
            convenienceFeeApplied: false,
            convenienceFeeRate: 0,
            description: feeRecord.exam?.name
                ? `Exam fee — ${feeRecord.exam.name}`
                : `Exam fee #${feeRecordId}`,
        };
    }
    async verifyPpgPayment(dto) {
        return this.verifyRazorpayPayment(dto);
    }
    async verifyRazorpayPayment(dto) {
        const ppgPaymentId = dto.razorpayPaymentId || dto.ppgPaymentId || dto.razorpayOrderId;
        const lockKey = ppgPaymentId || dto.businessReference || (dto.feeRecordId ? `fee_${dto.feeRecordId}` : null);

        if (lockKey && this.verificationLocks.has(lockKey)) {
            return await this.verificationLocks.get(lockKey);
        }

        const task = this.executeVerifyRazorpayPayment(dto, ppgPaymentId);
        if (lockKey) {
            this.verificationLocks.set(lockKey, task);
        }
        try {
            return await task;
        } finally {
            if (lockKey) {
                this.verificationLocks.delete(lockKey);
            }
        }
    }

    async executeVerifyRazorpayPayment(dto, ppgPaymentId) {
        let payment = null;

        if (dto.paymentId) {
            payment = await this.paymentRepo.findOne({
                where: { id: dto.paymentId },
                relations: ['feeRecord', 'feeRecord.exam'],
            });
        }
        if (!payment && ppgPaymentId) {
            payment = await this.paymentRepo.findOne({
                where: { transactionReference: ppgPaymentId },
                relations: ['feeRecord', 'feeRecord.exam'],
            });
        }
        if (!payment && dto.razorpayOrderId) {
            payment = await this.findPaymentForRazorpayOrder(dto.razorpayOrderId, dto.paymentId);
        }

        // If payment already recorded as SUCCESS, return immediately
        if (payment && payment.status === PaymentStatus.SUCCESS) {
            const feeRecord = payment.feeRecord || await this.getFeeRecord(payment.feeRecordId);
            return {
                payment: this.withVerificationMeta(payment),
                feeRecord,
                alreadyPaid: true,
            };
        }

        // Determine feeRecord
        let feeRecord = payment?.feeRecord || null;
        if (!feeRecord && dto.feeRecordId) {
            feeRecord = await this.getFeeRecord(dto.feeRecordId);
        }
        if (!feeRecord && dto.businessReference) {
            const match = String(dto.businessReference).match(/EMS-FEE-(\d+)/);
            if (match && match[1]) {
                feeRecord = await this.getFeeRecord(parseInt(match[1], 10));
            }
        }

        // Query PPG API to verify payment and read notes/status
        let ppgObj = null;
        if (ppgPaymentId) {
            try {
                const ppgBaseUrl = config.ppg?.baseUrl || 'http://localhost:5005/api/v1';
                const appKey = config.ppg?.appKey || '';
                const appSecret = config.ppg?.appSecret || '';
                if (appKey && appSecret && appKey !== 'app_key_xxxxxxxxxxxxxxxx') {
                    const ppgRes = await fetch(`${ppgBaseUrl}/payments/${ppgPaymentId}`, {
                        headers: {
                            'X-App-Key': appKey,
                            'X-App-Secret': appSecret,
                        },
                    });
                    if (ppgRes.ok) {
                        const ppgData = await ppgRes.json();
                        ppgObj = ppgData.data || ppgData;
                        if (!feeRecord) {
                            const recId = ppgObj.notes?.feeRecordId || ppgObj.notes?.fee_record_id;
                            if (recId) {
                                feeRecord = await this.getFeeRecord(parseInt(recId, 10));
                            } else if (ppgObj.businessReference) {
                                const match = String(ppgObj.businessReference).match(/EMS-FEE-(\d+)/);
                                if (match && match[1]) {
                                    feeRecord = await this.getFeeRecord(parseInt(match[1], 10));
                                }
                            }
                        }
                    }
                }
            } catch (e) {
                log.warn({ err: e.message }, 'Failed to query PPG during payment verification');
            }
        }

        if (!feeRecord) {
            throw AppError.notFound('Fee record not found for payment verification');
        }

        // Idempotency: If fee record is already paid, return existing success payment
        const existingPaid = await this.paymentRepo.findOne({
            where: { feeRecordId: feeRecord.id, status: PaymentStatus.SUCCESS },
            relations: ['feeRecord', 'feeRecord.exam'],
            order: { id: 'DESC' },
        });
        if (existingPaid) {
            return {
                payment: this.withVerificationMeta(existingPaid),
                feeRecord,
                alreadyPaid: true,
            };
        }

        // Resolve providerPaymentId (e.g. Easebuzz easepayid) like Student App does
        const providerPaymentId = ppgObj?.providerPaymentId || dto.providerPaymentId || undefined;
        const resolvedGatewayRef = providerPaymentId || ppgPaymentId || undefined;

        // Idempotency check 2: Check by transactionReference right before allocation
        const refCandidates = [ppgPaymentId, providerPaymentId].filter(Boolean);
        for (const refCandidate of refCandidates) {
            const existingTxn = await this.paymentRepo.findOne({
                where: { transactionReference: refCandidate, status: PaymentStatus.SUCCESS },
                relations: ['feeRecord', 'feeRecord.exam'],
            });
            if (existingTxn) {
                return {
                    payment: this.withVerificationMeta(existingTxn),
                    feeRecord: existingTxn.feeRecord || feeRecord,
                    alreadyPaid: true,
                };
            }
        }

        // Resolve college and course codes
        let sdmsStudent = null;
        try {
            sdmsStudent = await this.sdms.findStudentByPin(feeRecord.studentRollNumber);
        } catch {}
        if (String(feeRecord.feeType || '').toUpperCase() !== 'CONDONATION') {
            await this.assertNoOverdueDues(
                sdmsStudent || { pinNo: feeRecord.studentRollNumber, rollNumber: feeRecord.studentRollNumber },
            );
        }
        const { collegeCode, courseCode } = await this.resolveCollegeAndCourseCodes(feeRecord, sdmsStudent);

        // Atomically allocate the next receipt number from Fees API on SUCCESS only
        const receiptNumber = await this.allocateNextReceiptNumber({
            studentRollNumber: feeRecord.studentRollNumber,
            collegeCode,
            courseCode,
            feeHeadId: feeRecord.examId,
            date: new Date(),
        });

        const newPayment = this.paymentRepo.create({
            feeRecordId: feeRecord.id,
            amountPaid: feeRecord.totalAmount,
            paymentMode: PaymentMode.ONLINE,
            paymentMethod: PaymentMethod.PAYMENT_GATEWAY,
            status: PaymentStatus.SUCCESS,
            paidAt: new Date(),
            receiptNumber,
            transactionReference: resolvedGatewayRef || `ppg_${Date.now()}`,
            collectedBy: dto.actor?.fullName || dto.actor?.username || ppgObj?.notes?.collectorFullName || ppgObj?.notes?.collectorUsername || 'Online Portal',
            collectorUsername: dto.actor?.role === 'student' ? null : (dto.actor?.username || ppgObj?.notes?.collectorUsername || null),
            remarks: null,
            gatewayResponse: JSON.stringify({
                provider: 'ppg',
                orderId: dto.razorpayOrderId || ppgPaymentId,
                paymentId: ppgPaymentId,
                ppgPaymentId: ppgPaymentId || null,
                providerPaymentId: providerPaymentId || null,
                signature: dto.razorpaySignature,
                event: 'checkout_verified',
            }),
        });
        const savedPayment = await this.paymentRepo.save(newPayment);

        await this.feeRecordRepo.update(feeRecord.id, { status: FeeStatus.PAID });

        await this.syncPaymentToFeeManagement(savedPayment, feeRecord, {
            gatewayPaymentId: resolvedGatewayRef,
            ppgPaymentId: ppgPaymentId || undefined,
            referenceNo: resolvedGatewayRef,
        });

        const refreshedPayment = await this.getPayment(savedPayment.id);
        const refreshedFeeRecord = await this.getFeeRecord(feeRecord.id);

        return {
            payment: this.withVerificationMeta(refreshedPayment),
            feeRecord: refreshedFeeRecord,
            alreadyPaid: false,
        };
    }
    async handleRazorpayWebhook(rawBody, signatureHeader) {
        let payload;
        try {
            payload = typeof rawBody === 'string' || Buffer.isBuffer(rawBody)
                ? JSON.parse(rawBody.toString('utf8'))
                : rawBody;
        } catch {
            return { ok: false, error: 'Invalid JSON payload' };
        }

        // Support PPG Webhook event format: { event: 'payment.succeeded', data: { paymentId, businessReference, notes, ... } }
        if (payload.event === 'payment.succeeded' || payload.event === 'payment.captured' || payload.event === 'order.paid') {
            const data = payload.data || payload.payload?.payment?.entity || {};
            const businessRef = data.businessReference || payload.businessReference;
            const ppgPaymentId = data.paymentId || data.id || '';
            const feeRecordIdFromNotes = data.notes?.feeRecordId || payload.notes?.feeRecordId;

            // If this exam payment originated from SDMS Mobile App (SDMS-...) and has no EMS feeRecordId,
            // forward the webhook to SDMS backend so SDMS records it in Fees & EMS instead of 404ing here.
            if (!feeRecordIdFromNotes && businessRef && String(businessRef).startsWith('SDMS-')) {
                const sdmsWebhookUrl = process.env.SDMS_PPG_WEBHOOK_URL || 'https://sdms-backend.pydah.edu.in/api/payments/webhook';
                try {
                    await fetch(sdmsWebhookUrl, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            ...(signatureHeader ? { 'x-ppg-signature': signatureHeader } : {}),
                        },
                        body: JSON.stringify(payload),
                    });
                } catch (fwdErr) {
                    log.warn({ err: fwdErr.message, businessRef }, 'Failed to forward SDMS exam webhook');
                }
                return { ok: true, forwardedToSdms: true, businessReference: businessRef };
            }

            const res = await this.verifyRazorpayPayment({
                businessReference: businessRef,
                feeRecordId: feeRecordIdFromNotes ? parseInt(String(feeRecordIdFromNotes), 10) : undefined,
                razorpayOrderId: businessRef || ppgPaymentId,
                razorpayPaymentId: ppgPaymentId,
                providerPaymentId: data.providerPaymentId || undefined,
                razorpaySignature: 'ppg_webhook',
                actor: {
                    fullName: data.notes?.collectorFullName || 'Online Portal',
                    username: data.notes?.collectorUsername || null,
                },
            });
            return { ok: true, paid: true, paymentId: res.payment?.id, alreadyPaid: res.alreadyPaid };
        }

        if (payload.event === 'payment.failed') {
            return { ok: true, failed: true };
        }

        return { ok: true, ignored: true, event: payload.event };
    }
    async resolveWebhookSecret() {
        return config.ppg?.webhookSecret || this.settings.getWebhookSecret();
    }
    async findPaymentForRazorpayOrder(orderId, paymentId) {
        if (paymentId) {
            const byId = await this.paymentRepo.findOne({
                where: { id: paymentId },
                relations: ['feeRecord', 'feeRecord.exam'],
            });
            if (byId) {
                const gw = this.parseGateway(byId.gatewayResponse);
                if (!gw?.orderId || gw.orderId === orderId)
                    return byId;
            }
        }
        const recent = await this.paymentRepo.find({
            where: { paymentMode: PaymentMode.ONLINE },
            relations: ['feeRecord', 'feeRecord.exam'],
            order: { id: 'DESC' },
            take: 200,
        });
        const match = recent.find((p) => {
            const gw = this.parseGateway(p.gatewayResponse);
            return gw?.orderId === orderId && this.isExamFeeLine(gw);
        }) ?? recent.find((p) => {
            const gw = this.parseGateway(p.gatewayResponse);
            return gw?.orderId === orderId;
        });
        return match || null;
    }
    async finalizeRazorpaySuccess(payment, meta) {
        const methodMap = {
            upi: PaymentMethod.UPI,
            card: PaymentMethod.DEBIT_CARD,
            netbanking: PaymentMethod.NET_BANKING,
        };
        const rzMethod = meta.method && methodMap[meta.method]
            ? methodMap[meta.method]
            : payment.paymentMethod;
        const applySuccess = async (row) => {
            const existing = this.parseGateway(row.gatewayResponse) ?? {
                provider: 'razorpay',
            };
            row.status = PaymentStatus.SUCCESS;
            row.paidAt = new Date();
            row.transactionReference =
                meta.paymentId || row.transactionReference;
            if (!row.receiptNumber || row.receiptNumber.startsWith('TMP-') || row.receiptNumber.startsWith('RCP-')) {
                const fr = row.feeRecord || await this.feeRecordRepo.findOne({ where: { id: row.feeRecordId } });
                let sdmsStudent = null;
                try {
                    sdmsStudent = await this.sdms.findStudentByPin(fr?.studentRollNumber);
                } catch {}
                const { collegeCode, courseCode } = await this.resolveCollegeAndCourseCodes(fr, sdmsStudent);
                row.receiptNumber = await this.allocateNextReceiptNumber({
                    studentRollNumber: fr?.studentRollNumber,
                    collegeCode,
                    courseCode,
                    feeHeadId: fr?.examId,
                    date: new Date(),
                });
            }
            if (this.isExamFeeLine(existing)) {
                row.paymentMethod = rzMethod;
            }
            row.gatewayResponse = JSON.stringify({
                ...existing,
                provider: 'razorpay',
                orderId: meta.orderId,
                paymentId: meta.paymentId,
                signature: meta.signature,
                event: meta.event ?? 'captured',
                method: meta.method,
            });
            await this.paymentRepo.save(row);
        };
        await applySuccess(payment);
        const gw = this.parseGateway(payment.gatewayResponse);
        const companionId = gw?.companionPaymentId;
        if (companionId) {
            const companion = await this.getLinkedPayment(companionId);
            if (companion && companion.status !== PaymentStatus.SUCCESS) {
                await applySuccess(companion);
            }
        }
        if (this.isExamFeeLine(gw)) {
            await this.feeRecordRepo.update(payment.feeRecordId, {
                status: FeeStatus.PAID,
            });
            const feeRecord = payment.feeRecord?.exam
                ? payment.feeRecord
                : await this.getFeeRecord(payment.feeRecordId);
            const refreshed = await this.getPayment(payment.id);
            await this.syncPaymentToFeeManagement(refreshed, feeRecord, {
                gatewayPaymentId: meta.paymentId,
            });
            // Convenience-fee companion posts to Fee Mgmt as Bank Charges
            if (companionId) {
                const companionRow = await this.getLinkedPayment(companionId);
                if (companionRow && companionRow.status === PaymentStatus.SUCCESS) {
                    await this.syncPaymentToFeeManagement(companionRow, feeRecord, {
                        gatewayPaymentId: meta.paymentId,
                    });
                }
            }
        }
    }
    async markRazorpaySuccess(payment, meta) {
        if (payment.status === PaymentStatus.SUCCESS) {
            return {
                payment: this.withVerificationMeta(payment),
                feeRecord: await this.getFeeRecord(payment.feeRecordId),
                alreadyPaid: true,
            };
        }
        const fee = await this.getFeeRecord(payment.feeRecordId);
        if (fee.status === FeeStatus.PAID) {
            await this.finalizeRazorpaySuccess(payment, meta);
            return {
                payment: this.withVerificationMeta(await this.getPayment(payment.id)),
                feeRecord: fee,
                alreadyPaid: true,
            };
        }
        await this.finalizeRazorpaySuccess(payment, meta);
        return {
            payment: this.withVerificationMeta(await this.getPayment(payment.id)),
            feeRecord: await this.getFeeRecord(payment.feeRecordId),
            alreadyPaid: false,
        };
    }
    async syncPpgPaymentStatus(payment) {
        if (!payment?.transactionReference || payment.status === PaymentStatus.SUCCESS) {
            return payment;
        }
        try {
            const ppgBaseUrl = config.ppg?.baseUrl || 'http://localhost:5005/api/v1';
            const appKey = config.ppg?.appKey || '';
            const appSecret = config.ppg?.appSecret || '';
            if (!appKey || !appSecret || appKey === 'app_key_xxxxxxxxxxxxxxxx') {
                return payment;
            }

            const res = await fetch(`${ppgBaseUrl}/payments/${payment.transactionReference}`, {
                headers: {
                    'X-App-Key': appKey,
                    'X-App-Secret': appSecret,
                },
            });
            if (!res.ok) return payment;
            const resJson = await res.json();
            const ppgData = resJson.data || resJson;
            if (ppgData?.status === 'SUCCEEDED') {
                await this.markRazorpaySuccess(payment, {
                    paymentId: payment.transactionReference,
                    orderId: payment.transactionReference,
                    signature: 'ppg_synced',
                    event: 'ppg_auto_synced',
                });
                payment.status = PaymentStatus.SUCCESS;
            }
        } catch (err) {
            log.warn({ err, paymentId: payment.id }, 'Failed to sync payment status with PPG');
        }
        return payment;
    }
    async getPaymentStatus(id) {
        let payment = await this.getPayment(id);
        if (payment.status === PaymentStatus.PROCESSING && payment.transactionReference) {
            await this.syncPpgPaymentStatus(payment);
            payment = await this.getPayment(id);
        }
        const fee = payment.feeRecord
            ? payment.feeRecord
            : await this.getFeeRecord(payment.feeRecordId);
        return {
            paymentId: payment.id,
            status: payment.status,
            feeRecordId: payment.feeRecordId,
            feeStatus: fee.status,
            receiptNumber: payment.receiptNumber,
            transactionReference: payment.transactionReference,
            paidAt: payment.paidAt,
        };
    }
    async payOffline(dto) {
        const collectedBy = dto.collectedBy?.trim();
        if (!collectedBy) {
            throw AppError.badRequest('Collector name (collectedBy) is required');
        }
        if (!dto.paymentMethod) {
            throw AppError.badRequest('Payment method is required');
        }
        if (dto.paymentMethod === PaymentMethod.UPI && !dto.transactionNumber?.trim()) {
            throw AppError.badRequest('Transaction / UTR is required for UPI Manual payment');
        }
        let feeRecord = null;
        if (dto.feeRecordId) {
            feeRecord = await this.feeRecordRepo.findOne({
                where: { id: dto.feeRecordId },
                relations: [...this.feeRecordRelations],
            });
        }
        else if (dto.examId && dto.studentRollNumber?.trim()) {
            feeRecord = await this.feeRecordRepo
                .createQueryBuilder('fr')
                .leftJoinAndSelect('fr.exam', 'exam')
                .leftJoinAndSelect('exam.lateFeeSlabs', 'slabs')
                .leftJoinAndSelect('exam.examSubjects', 'examSubjects')
                .leftJoinAndSelect('examSubjects.subject', 'subject')
                .leftJoinAndSelect('fr.payments', 'payments')
                .where('fr.examId = :examId', { examId: dto.examId })
                .andWhere('LOWER(fr.studentRollNumber) = LOWER(:roll)', {
                roll: dto.studentRollNumber.trim(),
            })
                .getOne();
        }
        else {
            throw AppError.badRequest('Provide feeRecordId, or examId with studentRollNumber');
        }
        if (!feeRecord) {
            throw AppError.notFound('Pending fee record not found for student');
        }
        if (feeRecord.status === FeeStatus.PAID) {
            throw AppError.badRequest('Fee already paid');
        }
        await this.refreshLateFee(feeRecord);
        let sdmsStudent = null;
        try {
            sdmsStudent = await this.sdms.findStudentByPin(feeRecord.studentRollNumber);
        } catch {}
        if (String(feeRecord.feeType || '').toUpperCase() !== 'CONDONATION') {
            await this.assertNoOverdueDues(
                sdmsStudent || { pinNo: feeRecord.studentRollNumber, rollNumber: feeRecord.studentRollNumber },
            );
        }
        const { collegeCode, courseCode } = await this.resolveCollegeAndCourseCodes(feeRecord, sdmsStudent);
        const receiptNumber = await this.allocateNextReceiptNumber({
            studentRollNumber: feeRecord.studentRollNumber,
            collegeCode,
            courseCode,
            feeHeadId: feeRecord.examId,
            date: new Date(),
        });
        const payment = this.paymentRepo.create({
            feeRecordId: feeRecord.id,
            amountPaid: feeRecord.totalAmount,
            paymentMode: PaymentMode.OFFLINE,
            paymentMethod: dto.paymentMethod,
            status: PaymentStatus.SUCCESS,
            paidAt: new Date(),
            receiptNumber,
            transactionReference: dto.transactionNumber?.trim() || null,
            collectedBy,
            collectorUsername: dto.collectorUsername?.trim() || null,
            remarks: dto.remarks?.trim() || null,
            gatewayResponse: JSON.stringify({
                bankName: dto.bankName?.trim() || null,
                offline: true,
            }),
        });
        await this.paymentRepo.save(payment);
        await this.feeRecordRepo.update(feeRecord.id, { status: FeeStatus.PAID });
        let bankName = null;
        try {
            bankName = dto.bankName?.trim() || null;
        } catch {
            bankName = null;
        }
        await this.syncPaymentToFeeManagement(payment, feeRecord, {
            bankName,
            referenceNo: dto.transactionNumber?.trim() || null,
        });
        const savedPayment = await this.getPayment(payment.id);
        return {
            payment: this.withVerificationMeta(savedPayment),
            feeRecord: await this.getFeeRecord(feeRecord.id),
        };
    }
    async voidPayment(_paymentId, _opts = {}) {
        throw AppError.badRequest(
            'Voiding or modifying payments is not allowed. Transactions are final in EMS and Fee Management.',
        );
    }
    async markFeeUnpaid(feeRecordId, opts = {}) {
        const id = Number(feeRecordId);
        if (!Number.isFinite(id) || id <= 0) {
            throw AppError.badRequest('Valid feeRecordId is required');
        }
        const record = await this.feeRecordRepo.findOne({
            where: { id },
            relations: ['payments'],
        });
        if (!record) {
            throw AppError.notFound('Fee record not found');
        }
        if (record.status !== FeeStatus.PAID) {
            return { success: true, message: 'Fee record is already unpaid', feeRecord: record };
        }

        // Cancel in Fee Management if connected
        if (this.feeManagement?.isEnabled?.()) {
            await this.feeManagement.cancelTransactionInFeeManagement(record.id, {
                cancelledBy: opts.cancelledBy || 'ems_staff',
                cancellationReason: opts.reason || 'Marked unpaid by EMS staff',
            }).catch((err) => {
                log.warn({ err, feeRecordId: id }, 'Failed to cancel transaction in Fee Management during markFeeUnpaid');
            });
        }

        record.status = FeeStatus.PENDING;
        await this.feeRecordRepo.update(record.id, { status: FeeStatus.PENDING });

        for (const payment of record.payments || []) {
            payment.status = 'cancelled';
            const gw = this.parseGateway(payment.gatewayResponse) || {};
            payment.gatewayResponse = JSON.stringify({
                ...gw,
                manualUnpaid: {
                    reason: opts.reason || 'Marked unpaid by staff',
                    unpaidAt: new Date().toISOString(),
                    by: opts.cancelledBy || null,
                },
            });
            await this.paymentRepo.save(payment);
        }

        try {
            const revalAppRepo = this.feeRecordRepo.manager.getRepository('RevaluationApplication');
            const revalApps = await revalAppRepo.find({
                where: [
                    { feeRecordId: record.id },
                    ...(record.revaluationNotificationId && record.studentRollNumber
                        ? [{ notificationId: record.revaluationNotificationId, studentRollNumber: record.studentRollNumber }]
                        : []),
                ],
            });
            for (const app of revalApps) {
                app.status = 'pending';
                await revalAppRepo.save(app);
            }
        } catch (err) {
            log.warn({ err, feeRecordId: id }, 'Error updating linked RevaluationApplication on markFeeUnpaid');
        }

        return {
            success: true,
            message: 'Fee record successfully rolled back to unpaid',
            feeRecord: record,
        };
    }
    listPayments(feeRecordId, status) {
        const qb = this.paymentRepo
            .createQueryBuilder('p')
            .leftJoinAndSelect('p.feeRecord', 'fr')
            .leftJoinAndSelect('fr.exam', 'exam')
            .leftJoinAndSelect('fr.application', 'application')
            .orderBy('p.paidAt', 'DESC');
        if (feeRecordId) {
            qb.andWhere('p.feeRecordId = :feeRecordId', { feeRecordId });
        }
        if (status) {
            const s = String(status).trim().toLowerCase();
            if (s === 'active' || s === 'paid' || s === 'success') {
                qb.andWhere(
                    '((LOWER(p.status) IN (:...activeStatuses)) OR (p.status IS NULL AND LOWER(fr.status) = :frPaid)) AND (p.status IS NULL OR LOWER(p.status) NOT IN (:...cancelledStatuses))',
                    {
                        activeStatuses: ['success', 'paid'],
                        frPaid: 'paid',
                        cancelledStatuses: ['cancelled', 'voided', 'failed', 'expired', 'refunded'],
                    }
                );
            } else if (s === 'cancelled') {
                qb.andWhere('LOWER(p.status) = :cancelledStatus', { cancelledStatus: 'cancelled' });
            } else {
                qb.andWhere('LOWER(p.status) = :status', { status: s });
            }
        }
        return qb.getMany();
    }
    async getPayment(id) {
        let payment = await this.paymentRepo.findOne({
            where: { id },
            relations: ['feeRecord', 'feeRecord.exam', 'feeRecord.exam.examSubjects'],
        });
        if (!payment)
            throw AppError.notFound('Payment / receipt not found');
        if (payment.status === PaymentStatus.PROCESSING && payment.transactionReference) {
            await this.syncPpgPaymentStatus(payment);
            payment = await this.paymentRepo.findOne({
                where: { id },
                relations: ['feeRecord', 'feeRecord.exam', 'feeRecord.exam.examSubjects'],
            });
        }
        try {
            const rollNumber = payment.feeRecord?.studentRollNumber;
            if (rollNumber) {
                const student = await this.sdms.findStudentByPin(rollNumber);
                if (student?.id) {
                    const studentWithPhoto = await this.sdms.getStudent(student.id);
                    payment.studentPhotoUrl = studentWithPhoto?.photoUrl ?? null;
                }
            }
        }
        catch {
            payment.studentPhotoUrl = null;
        }
        return payment;
    }
    async getPaymentByReceiptNumber(receiptNumber) {
        const receipt = receiptNumber.trim();
        if (!receipt)
            throw AppError.badRequest('Receipt number is required');
        const payment = await this.paymentRepo.findOne({
            where: { receiptNumber: receipt },
            relations: ['feeRecord', 'feeRecord.exam'],
        });
        if (!payment)
            throw AppError.notFound('Receipt not found');
        return payment;
    }
    makeReceiptVerifyToken(receiptNumber) {
        return createHmac('sha256', config.jwt.secret)
            .update(`receipt:${receiptNumber.trim()}`)
            .digest('hex')
            .slice(0, 16);
    }
    async verifyReceipt(receiptNumber, token) {
        const receipt = receiptNumber.trim();
        if (!receipt)
            throw AppError.badRequest('Receipt number is required');
        const expected = this.makeReceiptVerifyToken(receipt);
        const provided = token?.trim();
        if (provided && provided !== expected) {
            throw AppError.forbidden('Invalid receipt verification link');
        }
        const payment = await this.getPaymentByReceiptNumber(receipt);
        const fr = payment.feeRecord;
        const exam = fr?.exam;
        return {
            valid: true,
            receiptNumber: payment.receiptNumber,
            amountPaid: Number(payment.amountPaid),
            paymentMode: payment.paymentMode,
            paymentMethod: payment.paymentMethod,
            paidAt: payment.paidAt,
            studentName: fr?.studentName ?? '—',
            studentRollNumber: fr?.studentRollNumber ?? '—',
            examName: exam?.name ?? null,
            college: exam?.college ?? null,
            course: exam?.course ?? null,
            branch: exam?.branch ?? null,
            batch: exam?.batch ?? null,
            yearOfStudy: exam?.yearOfStudy ?? null,
            semester: exam?.semester ?? null,
            collectedBy: payment.collectedBy,
            status: payment.status,
            tokenValidated: Boolean(provided && provided === expected),
        };
    }
    withVerificationMeta(payment) {
        const token = this.makeReceiptVerifyToken(payment.receiptNumber);
        return {
            ...payment,
            verificationToken: token,
        };
    }
    async listPaymentsByRoll(rollNumber) {
        const roll = rollNumber.trim();
        return this.paymentRepo
            .createQueryBuilder('p')
            .leftJoinAndSelect('p.feeRecord', 'fr')
            .leftJoinAndSelect('fr.exam', 'exam')
            .where('LOWER(fr.studentRollNumber) = LOWER(:roll)', { roll })
            .orderBy('p.paidAt', 'DESC')
            .getMany();
    }

    async getExamApplicationReport(filters = {}) {
        const { examId, batch, branch, course, status, search } = filters;

        // Cache key for 5-second TTL cache to speed up repeated queries
        const cacheKey = `report_${examId || 'all'}_${search || ''}`;
        const now = Date.now();
        if (!this._reportCache) {
            this._reportCache = new Map();
        }

        const cached = this._reportCache.get(cacheKey);
        let records;
        if (cached && (now - cached.timestamp < 5000)) {
            records = cached.records;
        } else {
            const qb = this.feeRecordRepo
                .createQueryBuilder('fr')
                .leftJoinAndSelect('fr.exam', 'exam')
                .leftJoinAndSelect('fr.application', 'app')
                .leftJoinAndSelect('fr.payments', 'p')
                .where('fr.examId IS NOT NULL')
                .orderBy('fr.createdAt', 'DESC');

            if (examId) {
                qb.andWhere('fr.examId = :examId', { examId: Number(examId) });
            }

            if (search) {
                const term = `%${String(search).trim().toLowerCase()}%`;
                qb.andWhere('(LOWER(fr.studentRollNumber) LIKE :term OR LOWER(fr.studentName) LIKE :term)', { term });
            }

            records = await qb.getMany();
            this._reportCache.set(cacheKey, { timestamp: now, records });

            // Purge old cache entries older than 30s
            if (this._reportCache.size > 20) {
                for (const [k, v] of this._reportCache.entries()) {
                    if (now - v.timestamp > 30000) this._reportCache.delete(k);
                }
            }
        }

        const allPins = [...new Set(
            records
                .map((r) => r.studentRollNumber)
                .filter(Boolean)
        )];

        const studentMap = new Map();
        if (allPins.length > 0) {
            try {
                const chunkSize = 200;
                for (let i = 0; i < allPins.length; i += chunkSize) {
                    const chunk = allPins.slice(i, i + chunkSize);
                    const students = await this.sdms.studentRepo
                        .createQueryBuilder('s')
                        .select(['s.id', 's.pinNo', 's.batch', 's.branch', 's.course'])
                        .where('s.pinNo IN (:...chunk)', { chunk })
                        .getMany();
                    for (const s of students) {
                        if (s?.pinNo) {
                            studentMap.set(String(s.pinNo).trim().toUpperCase(), s);
                        }
                    }
                }
            } catch {
                // fallback to record values if SDMS lookup fails
            }
        }

        const items = records.map((r) => {
            const sdmsStudent = studentMap.get(String(r.studentRollNumber || '').trim().toUpperCase());
            const resolvedBranch = r.application?.studentBranch || sdmsStudent?.branch || r.exam?.branch || 'Unassigned';
            const resolvedCourse = sdmsStudent?.course || r.exam?.course || 'Unassigned';

            let resolvedBatch = sdmsStudent?.batch;
            if (!resolvedBatch) {
                const matchingScope = (r.exam?.scopes || []).find((sc) => sc.branch === resolvedBranch);
                if (matchingScope?.batch) {
                    resolvedBatch = matchingScope.batch;
                } else if (r.exam?.batch) {
                    const batches = String(r.exam.batch).split(',').map((s) => s.trim()).filter(Boolean);
                    if (batches.length === 1) {
                        resolvedBatch = batches[0];
                    } else {
                        const rollPrefix = String(r.studentRollNumber || '').substring(0, 2);
                        const matchedBatch = batches.find((b) => b.endsWith(rollPrefix));
                        resolvedBatch = matchedBatch || batches[0];
                    }
                } else {
                    resolvedBatch = 'Unassigned';
                }
            }
            const baseFee = Number(r.baseFee || 0);
            const lateFee = Number(r.lateFee || 0);
            const totalAmount = Number(r.totalAmount || 0);
            const isPaid = String(r.status || '').toLowerCase() === 'paid';
            const isPaidLateFee = isPaid && lateFee > 0;
            const successfulPayment =
                (r.payments || []).find((p) => ['success', 'paid'].includes(String(p.status || '').toLowerCase())) ||
                (r.payments || []).find((p) => !['cancelled', 'voided', 'failed', 'expired', 'refunded'].includes(String(p.status || '').toLowerCase())) ||
                null;

            return {
                id: r.id,
                examId: r.examId,
                examName: r.exam?.name || (r.examId ? `Exam #${r.examId}` : (r.feeLabel || 'N/A')),
                examCode: r.exam?.code || null,
                studentRollNumber: r.studentRollNumber,
                studentName: r.studentName,
                batch: resolvedBatch,
                branch: resolvedBranch,
                course: resolvedCourse,
                baseFee,
                lateFee,
                totalAmount,
                status: isPaid ? 'paid' : 'pending',
                isPaid,
                isPaidLateFee,
                paidAt: successfulPayment?.paidAt || null,
                submittedAt: r.application?.submittedAt || r.createdAt,
                paymentMode: successfulPayment?.paymentMode || null,
                paymentMethod: successfulPayment?.paymentMethod || null,
                receiptNumber: successfulPayment?.receiptNumber || null,
            };
        });

        let filteredItems = items;
        if (batch) {
            const b = String(batch).trim().toLowerCase();
            filteredItems = filteredItems.filter((i) => i.batch.toLowerCase() === b);
        }
        if (branch) {
            const br = String(branch).trim().toLowerCase();
            filteredItems = filteredItems.filter((i) => i.branch.toLowerCase() === br);
        }
        if (course) {
            const c = String(course).trim().toLowerCase();
            filteredItems = filteredItems.filter((i) => i.course.toLowerCase() === c);
        }

        const totalApplied = filteredItems.length;
        const paidCount = filteredItems.filter((i) => i.isPaid).length;
        const notPaidCount = filteredItems.filter((i) => !i.isPaid).length;
        const paidWithLateFeeCount = filteredItems.filter((i) => i.isPaidLateFee).length;
        const totalAmountCollected = filteredItems
            .filter((i) => i.isPaid)
            .reduce((sum, i) => sum + i.totalAmount, 0);
        const totalLateFeeCollected = filteredItems
            .filter((i) => i.isPaid)
            .reduce((sum, i) => sum + i.lateFee, 0);

        const breakdownMap = new Map();
        
        if (examId) {
            try {
                const examObj = await this.examRepo.findOne({
                    where: { id: Number(examId) },
                    relations: ['scopes']
                });
                if (examObj && examObj.scopes) {
                    for (const scope of examObj.scopes) {
                        const rawBatches = String(scope.batch || examObj.batch || '').split(',').map((s) => s.trim()).filter(Boolean);
                        const bBranch = scope.branch || examObj.branch;
                        const bCourse = scope.course || examObj.course;
                        const bExamName = examObj.name || `Exam #${examId}`;
                        for (const bBatch of (rawBatches.length > 0 ? rawBatches : ['Unassigned'])) {
                            if (bBatch && bBranch && bCourse) {
                                const key = `${bExamName}||${bBatch}||${bBranch}||${bCourse}`;
                                if (!breakdownMap.has(key)) {
                                    breakdownMap.set(key, {
                                        examName: bExamName,
                                        batch: bBatch,
                                        branch: bBranch,
                                        course: bCourse,
                                        totalApplied: 0,
                                        paidCount: 0,
                                        notPaidCount: 0,
                                        paidWithLateFeeCount: 0,
                                        totalAmountCollected: 0,
                                        totalLateFeeCollected: 0,
                                        totalEligible: 0
                                    });
                                }
                            }
                        }
                    }
                }
            } catch (err) {}
        }

        for (const item of filteredItems) {
            const bExamName = item.examName || 'Multiple/Unknown';
            const key = `${bExamName}||${item.batch}||${item.branch}||${item.course}`;
            if (!breakdownMap.has(key)) {
                breakdownMap.set(key, {
                    examName: bExamName,
                    batch: item.batch,
                    branch: item.branch,
                    course: item.course,
                    totalApplied: 0,
                    paidCount: 0,
                    notPaidCount: 0,
                    paidWithLateFeeCount: 0,
                    totalAmountCollected: 0,
                    totalLateFeeCollected: 0,
                    totalEligible: 0
                });
            }
            const b = breakdownMap.get(key);
            b.totalApplied += 1;
            if (item.isPaid) {
                b.paidCount += 1;
                b.totalAmountCollected += item.totalAmount;
                b.totalLateFeeCollected += item.lateFee;
                if (item.isPaidLateFee) {
                    b.paidWithLateFeeCount += 1;
                }
            } else {
                b.notPaidCount += 1;
            }
        }

        const breakdownArray = Array.from(breakdownMap.values()).sort((a, b) =>
            (a.examName || '').localeCompare(b.examName || '') || a.batch.localeCompare(b.batch) || a.branch.localeCompare(b.branch)
        );

        const appliedPins = new Set(filteredItems.map(i => String(i.studentRollNumber || '').trim().toUpperCase()).filter(Boolean));
        const appliedNames = new Set(filteredItems.map(i => String(i.studentName || '').trim().toUpperCase()).filter(Boolean));
        const notAppliedItems = [];

        let totalEligibleAll = 0;
        for (const b of breakdownArray) {
            if (b.batch === 'Unassigned' || b.branch === 'Unassigned' || b.course === 'Unassigned') {
                b.totalEligible = b.totalApplied;
            } else {
                try {
                    const batchList = String(b.batch).split(',').map((x) => x.trim()).filter(Boolean);
                    const qb = this.sdms.studentRepo.createQueryBuilder('s')
                        .select(['s.id', 's.pinNo', 's.studentName', 's.admissionNumber'])
                        .where('s.branch = :branch', { branch: b.branch })
                        .andWhere('s.course = :course', { course: b.course })
                        .andWhere('s.studentStatus = :status', { status: 'Regular' });

                    if (batchList.length === 1) {
                        qb.andWhere('s.batch = :batch', { batch: batchList[0] });
                    } else if (batchList.length > 1) {
                        qb.andWhere('s.batch IN (:...batches)', { batches: batchList });
                    }

                    const eligibleStudents = await qb.getMany();

                    let countEligible = eligibleStudents.length;
                    for (const s of eligibleStudents) {
                        const pin = String(s.pinNo || '').trim().toUpperCase();
                        const sName = String(s.studentName || '').trim().toUpperCase();
                        const hasApplied = (pin && appliedPins.has(pin)) || (sName && appliedNames.has(sName));

                        if (!hasApplied) {
                            const rollOrAdmission = s.pinNo || s.admissionNumber || `ID-${s.id}`;
                            notAppliedItems.push({
                                id: `not_applied_${rollOrAdmission}_${b.examName}`,
                                examId: examId ? Number(examId) : 0,
                                examName: b.examName || (examId ? `Exam #${examId}` : 'Multiple'),
                                examCode: null,
                                studentRollNumber: rollOrAdmission,
                                studentName: s.studentName,
                                batch: b.batch,
                                branch: b.branch,
                                course: b.course,
                                baseFee: 0,
                                lateFee: 0,
                                totalAmount: 0,
                                status: 'not_applied',
                                isPaid: false,
                                isPaidLateFee: false,
                                paidAt: null,
                                submittedAt: null,
                                paymentMode: null,
                                paymentMethod: null,
                                receiptNumber: null,
                            });
                        }
                    }
                    b.totalEligible = Math.max(countEligible, b.totalApplied);
                } catch (e) {
                    console.error('Error fetching eligible students from SDMS:', e);
                    b.totalEligible = b.totalApplied;
                }
            }
            totalEligibleAll += b.totalEligible;
        }
        
        const breakdown = breakdownArray;

        let itemsForList = [...filteredItems, ...notAppliedItems];
        if (status) {
            const s = String(status).toLowerCase().trim();
            if (s === 'paid') {
                itemsForList = itemsForList.filter((i) => i.isPaid);
            } else if (s === 'pending' || s === 'not_paid' || s === 'unpaid') {
                itemsForList = itemsForList.filter((i) => !i.isPaid);
            } else if (s === 'paid_with_late_fee') {
                itemsForList = itemsForList.filter((i) => i.isPaidLateFee);
            }
        }

        return {
            summary: {
                totalEligible: totalEligibleAll,
                totalApplied,
                paidCount,
                notPaidCount,
                paidWithLateFeeCount,
                totalAmountCollected,
                totalLateFeeCollected,
            },
            breakdown,
            items: itemsForList,
        };
    }
}
module.exports = { ExamService };
