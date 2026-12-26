'use strict';

const { In } = require('typeorm');
const { AppError } = require('../common/errors');
const { queryAcademic } = require('../database/academic-pool');
const { SdmsCollege } = require('./entities/college.entity');
const { SdmsCourse } = require('./entities/course.entity');
const { SdmsCourseBranch } = require('./entities/course-branch.entity');
const { SdmsAcademicYear } = require('./entities/academic-year.entity');
const { SdmsBranchAcademicYear } = require('./entities/branch-academic-year.entity');
const { SdmsSemester } = require('./entities/semester.entity');
const { SdmsStudent } = require('./entities/student.entity');
const { SdmsStudentSection } = require('./entities/student-section.entity');
const { SdmsStudentCredentials } = require('./entities/student-credentials.entity');
const { SdmsEvent } = require('./entities/event.entity');
const { DueManagementOverride } = require('./entities/due-override.entity');

function pad2(value) {
    return String(value).padStart(2, '0');
}

function toDateOnly(value) {
    if (!value)
        return null;
    if (typeof value === 'string') {
        const plain = value.match(/^\d{4}-\d{2}-\d{2}/);
        if (plain)
            return plain[0];
    }
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime()))
        return null;
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

class SdmsService {
    constructor(collegeRepo, courseRepo, branchRepo, academicYearRepo, branchAcademicYearRepo, semesterRepo, studentRepo, studentSectionRepo, credentialsRepo, dataSource, dueOverrideRepo = null) {
        this.collegeRepo = collegeRepo;
        this.courseRepo = courseRepo;
        this.branchRepo = branchRepo;
        this.academicYearRepo = academicYearRepo;
        this.branchAcademicYearRepo = branchAcademicYearRepo;
        this.semesterRepo = semesterRepo;
        this.studentRepo = studentRepo;
        this.studentSectionRepo = studentSectionRepo;
        this.credentialsRepo = credentialsRepo;
        this.dataSource = dataSource;
        this.dueOverrideRepo = dueOverrideRepo;
        this.studentPhotoColumn = undefined;
    }
    async getStatus() {
        await this.dataSource.query('SELECT 1');
        return {
            connected: true,
            database: this.dataSource.options.database,
            readOnly: true,
        };
    }
    listColleges(activeOnly = true) {
        const where = activeOnly ? { isActive: true } : {};
        return this.collegeRepo.find({
            where,
            order: { name: 'ASC' },
            select: ['id', 'name', 'code', 'isActive'],
        });
    }
    async getCollege(id) {
        const college = await this.collegeRepo.findOne({
            where: { id },
            select: ['id', 'name', 'code', 'isActive'],
        });
        if (!college)
            throw AppError.notFound('College not found');
        return college;
    }
    listCourses(collegeId, activeOnly = true) {
        const where = { collegeId };
        if (activeOnly)
            where.isActive = true;
        return this.courseRepo.find({
            where,
            order: { name: 'ASC' },
            select: [
                'id',
                'collegeId',
                'name',
                'code',
                'level',
                'totalYears',
                'semestersPerYear',
                'isActive',
            ],
        });
    }
    async getCourse(id) {
        const course = await this.courseRepo.findOne({
            where: { id },
            relations: ['college'],
            select: {
                id: true,
                collegeId: true,
                name: true,
                code: true,
                level: true,
                totalYears: true,
                semestersPerYear: true,
                yearSemesterConfig: true,
                isActive: true,
                college: { id: true, name: true, code: true },
            },
        });
        if (!course)
            throw AppError.notFound('Course not found');
        return course;
    }
    listBranches(courseId, activeOnly = true) {
        const where = { courseId };
        if (activeOnly)
            where.isActive = true;
        return this.branchRepo.find({
            where,
            order: { name: 'ASC' },
            select: ['id', 'courseId', 'name', 'code', 'isActive'],
        });
    }
    async getBranch(id) {
        const branch = await this.branchRepo.findOne({
            where: { id },
            relations: ['course', 'course.college'],
            select: {
                id: true,
                courseId: true,
                name: true,
                code: true,
                totalYears: true,
                semestersPerYear: true,
                yearSemesterConfig: true,
                metadata: true,
                isActive: true,
                course: {
                    id: true,
                    name: true,
                    code: true,
                    collegeId: true,
                    totalYears: true,
                    semestersPerYear: true,
                    yearSemesterConfig: true,
                    college: { id: true, name: true, code: true },
                },
            },
        });
        if (!branch)
            throw AppError.notFound('Branch not found');
        return branch;
    }
    async getBranchYearSemesters(branchId) {
        const branch = await this.getBranch(branchId);
        const course = branch.course;
        const metadata = branch.metadata;
        const config = this.normalizeYearSemesterConfig(branch.yearSemesterConfig) ??
            this.normalizeYearSemesterConfig(course.yearSemesterConfig);
        const semestersPerYear = branch.semestersPerYear ?? course.semestersPerYear ?? 2;
        const maxYear = this.resolveMaxProgramYear(branch.totalYears, course.totalYears, config, metadata);
        const additionalYear = metadata?.hasAdditionalYear && metadata.additionalYear
            ? Number(metadata.additionalYear)
            : null;
        const years = Array.from({ length: maxYear }, (_, index) => {
            const year = index + 1;
            const isAdditional = additionalYear === year;
            const configured = config?.find((item) => item.year === year);
            const semesterCount = configured?.semesters ??
                (isAdditional ? metadata?.additionalYearSemesters : undefined) ??
                semestersPerYear;
            return {
                yearOfStudy: year,
                isAdditional,
                label: isAdditional
                    ? `Year ${year} (optional / additional)`
                    : `Year ${year}`,
                semesters: Array.from({ length: semesterCount }, (_, semIndex) => ({
                    semesterNumber: semIndex + 1,
                    label: `Sem ${semIndex + 1}`,
                })),
            };
        });
        const sectionItems = (metadata?.sections?.items ?? [])
            .filter((item) => !!item.name)
            .map((item) => ({
            name: item.name,
            strength: item.strength,
        }));
        const sectionsEnabled = metadata?.sections?.enabled === true;
        const hasSections = sectionsEnabled && sectionItems.length > 0;
        return {
            branch: {
                id: branch.id,
                name: branch.name,
                code: branch.code,
                courseId: branch.courseId,
            },
            course: {
                id: course.id,
                name: course.name,
                code: course.code,
            },
            years,
            additionalYear,
            hasAdditionalYear: !!additionalYear,
            sections: {
                enabled: hasSections,
                items: hasSections ? sectionItems : [],
            },
        };
    }
    normalizeYearSemesterConfig(value) {
        if (!Array.isArray(value) || value.length === 0)
            return null;
        const normalized = value
            .map((item) => ({
            year: Number(item.year),
            semesters: Number(item.semesters),
        }))
            .filter((item) => Number.isInteger(item.year) &&
            item.year > 0 &&
            Number.isInteger(item.semesters) &&
            item.semesters > 0);
        return normalized.length > 0 ? normalized : null;
    }
    resolveMaxProgramYear(branchYears, courseYears, config, metadata) {
        const configuredMax = config?.length
            ? Math.max(...config.map((item) => item.year))
            : undefined;
        const additionalYear = metadata?.hasAdditionalYear && metadata.additionalYear
            ? Number(metadata.additionalYear)
            : undefined;
        return Math.max(configuredMax ?? 0, additionalYear ?? 0, branchYears ?? 0, courseYears ?? 0, 4);
    }
    listAcademicYears(activeOnly = true) {
        const where = activeOnly ? { isActive: true } : {};
        return this.academicYearRepo.find({
            where,
            order: { yearLabel: 'DESC' },
            select: ['id', 'yearLabel', 'startDate', 'endDate', 'isActive'],
        });
    }
    async listBranchAcademicYears(branchId) {
        await this.getBranch(branchId);
        const links = await this.branchAcademicYearRepo.find({
            where: { branchId },
            relations: ['academicYear'],
            order: { academicYear: { yearLabel: 'DESC' } },
        });
        return links.map((link) => link.academicYear);
    }
    async listBatches(filters = {}) {
        const scope = await this.resolveScopeNames(filters);
        const studentQb = this.studentRepo
            .createQueryBuilder('s')
            .select('DISTINCT s.batch', 'batch')
            .where("s.batch IS NOT NULL AND s.batch != ''");
        if (scope.collegeName) {
            studentQb.andWhere('s.college = :college', { college: scope.collegeName });
        }
        if (scope.courseName) {
            studentQb.andWhere('s.course = :course', { course: scope.courseName });
        }
        if (scope.branchName) {
            studentQb.andWhere('s.branch = :branch', { branch: scope.branchName });
        }
        const semesterQb = this.semesterRepo
            .createQueryBuilder('sem')
            .select('DISTINCT sem.batch', 'batch')
            .where("sem.batch IS NOT NULL AND sem.batch != ''");
        if (scope.collegeId) {
            semesterQb.andWhere('sem.college_id = :collegeId', {
                collegeId: scope.collegeId,
            });
        }
        if (scope.courseId) {
            semesterQb.andWhere('sem.course_id = :courseId', {
                courseId: scope.courseId,
            });
        }
        const [studentRows, semesterRows] = await Promise.all([
            studentQb.orderBy('batch', 'DESC').getRawMany(),
            semesterQb.orderBy('batch', 'DESC').getRawMany(),
        ]);
        const batches = new Set();
        for (const row of [...studentRows, ...semesterRows]) {
            if (row.batch)
                batches.add(row.batch);
        }
        return Array.from(batches).sort((a, b) => b.localeCompare(a));
    }
    async listBranchSections(branchId, batch) {
        const branch = await this.getBranch(branchId);
        const sections = new Map();
        const metadata = branch.metadata;
        if (metadata?.sections?.items) {
            for (const item of metadata.sections.items) {
                if (item.name) {
                    sections.set(item.name, {
                        name: item.name,
                        strength: item.strength,
                        source: 'metadata',
                    });
                }
            }
        }
        const assignedQb = this.studentSectionRepo
            .createQueryBuilder('ss')
            .select('DISTINCT ss.section_name', 'sectionName')
            .where('ss.branch_id = :branchId', { branchId });
        if (batch) {
            assignedQb.andWhere('ss.batch = :batch', { batch });
        }
        const assigned = await assignedQb.getRawMany();
        for (const row of assigned) {
            if (row.sectionName && !sections.has(row.sectionName)) {
                sections.set(row.sectionName, {
                    name: row.sectionName,
                    source: 'assigned',
                });
            }
        }
        return Array.from(sections.values()).sort((a, b) => a.name.localeCompare(b.name));
    }
    async listSemesters(filters) {
        const where = {};
        if (filters.collegeId)
            where.collegeId = filters.collegeId;
        if (filters.courseId)
            where.courseId = filters.courseId;
        if (filters.academicYearId)
            where.academicYearId = filters.academicYearId;
        if (filters.batch)
            where.batch = filters.batch;
        if (filters.yearOfStudy)
            where.yearOfStudy = filters.yearOfStudy;
        return this.semesterRepo.find({
            where,
            order: { yearOfStudy: 'ASC', semesterNumber: 'ASC' },
        });
    }
    async listStudentSections(filters = {}) {
        const qb = this.studentSectionRepo
            .createQueryBuilder('ss')
            .leftJoinAndSelect('ss.student', 'student')
            .leftJoinAndSelect('ss.branch', 'branch')
            .orderBy('ss.batch', 'DESC')
            .addOrderBy('ss.section_name', 'ASC');
        if (filters.branchId) {
            qb.andWhere('ss.branch_id = :branchId', { branchId: filters.branchId });
        }
        if (filters.batch) {
            qb.andWhere('ss.batch = :batch', { batch: filters.batch });
        }
        if (filters.sectionName) {
            qb.andWhere('ss.section_name = :sectionName', {
                sectionName: filters.sectionName,
            });
        }
        const rows = await qb.getMany();
        return rows.map((row) => ({
            id: row.id,
            studentId: row.studentId,
            branchId: row.branchId,
            batch: row.batch,
            sectionName: row.sectionName,
            isManual: row.isManual === 1,
            student: row.student
                ? {
                    id: row.student.id,
                    studentName: row.student.studentName,
                    admissionNumber: row.student.admissionNumber,
                    pinNo: row.student.pinNo,
                    college: row.student.college,
                    course: row.student.course,
                    branch: row.student.branch,
                }
                : null,
            branch: row.branch
                ? { id: row.branch.id, name: row.branch.name, code: row.branch.code }
                : null,
        }));
    }
    async listStudents(filters = {}) {
        const page = Math.max(filters.page ?? 1, 1);
        const limit = Math.min(Math.max(filters.limit ?? 50, 1), 5000);
        const skip = (page - 1) * limit;
        const qb = this.studentRepo
            .createQueryBuilder('s')
            .select([
            's.id',
            's.studentName',
            's.admissionNumber',
            's.pinNo',
            's.college',
            's.course',
            's.branch',
            's.batch',
            's.section',
            's.currentYear',
            's.currentSemester',
            's.studentStatus',
            's.feeStatus',
            's.studentData',
            's.studentMobile',
            's.preferredMobileNumber',
            's.email',
        ])
            .orderBy('s.student_name', 'ASC');
        if (Array.isArray(filters.colleges) && filters.colleges.length > 0) {
            qb.andWhere('s.college IN (:...sdmsColleges)', { sdmsColleges: filters.colleges });
        } else if (filters.college) {
            if (Array.isArray(filters.college)) {
                qb.andWhere('s.college IN (:...sdmsColleges)', { sdmsColleges: filters.college });
            } else {
                qb.andWhere('s.college = :college', { college: filters.college });
            }
        }
        if (Array.isArray(filters.courses) && filters.courses.length > 0) {
            qb.andWhere('s.course IN (:...sdmsCourses)', { sdmsCourses: filters.courses });
        } else if (filters.course) {
            if (Array.isArray(filters.course)) {
                qb.andWhere('s.course IN (:...sdmsCourses)', { sdmsCourses: filters.course });
            } else {
                qb.andWhere('s.course = :course', { course: filters.course });
            }
        }
        if (Array.isArray(filters.branches) && filters.branches.length > 0) {
            qb.andWhere('s.branch IN (:...sdmsBranches)', { sdmsBranches: filters.branches });
        } else if (filters.branch) {
            if (Array.isArray(filters.branch)) {
                qb.andWhere('s.branch IN (:...sdmsBranches)', { sdmsBranches: filters.branch });
            } else {
                qb.andWhere('s.branch = :branch', { branch: filters.branch });
            }
        }
        const ayMatch =
            filters.useAcademicYearBatch && filters.academicYear
                ? String(filters.academicYear).trim().match(/^(\d{4})/)
                : null;
        const ayStartYear = ayMatch ? Number(ayMatch[1]) : null;

        if (filters.batch) {
            qb.andWhere('s.batch = :batch', { batch: filters.batch });
        } else if (ayStartYear && filters.currentYear) {
            const derivedBatch = String(ayStartYear - Number(filters.currentYear) + 1);
            qb.andWhere('s.batch = :derivedBatch', { derivedBatch });
        } else if (ayStartYear) {
            qb.andWhere('CAST(s.batch AS UNSIGNED) <= :ayStartYear', { ayStartYear });
        }

        if (!ayStartYear) {
            if (filters.currentYear) {
                qb.andWhere('s.current_year = :currentYear', {
                    currentYear: filters.currentYear,
                });
            }
            if (filters.currentSemester) {
                qb.andWhere('s.current_semester = :currentSemester', {
                    currentSemester: filters.currentSemester,
                });
            }
        }
        if (filters.section) {
            qb.andWhere('s.section = :section', { section: filters.section });
        }
        if (filters.admissionNumber) {
            qb.andWhere('s.admission_number LIKE :admissionNumber', {
                admissionNumber: `%${filters.admissionNumber}%`,
            });
        }
        if (filters.pinNo) {
            qb.andWhere('s.pin_no LIKE :pinNo', { pinNo: `%${filters.pinNo}%` });
        }
        if (filters.feeStatus) {
            qb.andWhere('LOWER(s.fee_status) = LOWER(:feeStatus)', {
                feeStatus: String(filters.feeStatus).trim(),
            });
        }
        if (filters.excludeAdmissionCancelled) {
            qb.andWhere("(s.student_status IS NULL OR LOWER(TRIM(s.student_status)) != 'admission cancelled')");
        }
        if (filters.search) {
            qb.andWhere('(s.student_name LIKE :search OR s.pin_no LIKE :search OR s.admission_number LIKE :search)', { search: `%${filters.search}%` });
        }
        const summaryRows = await qb
            .clone()
            .select('LOWER(COALESCE(s.fee_status, \'\'))', 'feeStatus')
            .addSelect('COUNT(*)', 'cnt')
            .groupBy('LOWER(COALESCE(s.fee_status, \'\'))')
            .getRawMany();
        const feeStatusSummary = {
            noDue: 0,
            permitted: 0,
            due: 0,
            pending: 0,
        };
        for (const r of summaryRows) {
            const key = String(r.feeStatus || '').trim().toLowerCase();
            const count = Number(r.cnt) || 0;
            if (key === 'no due')
                feeStatusSummary.noDue += count;
            else if (key === 'permitted')
                feeStatusSummary.permitted += count;
            else if (key === 'due')
                feeStatusSummary.due += count;
            else
                feeStatusSummary.pending += count;
        }
        const [rawItems, total] = await qb.skip(skip).take(limit).getManyAndCount();
        const items = rawItems.map((row) => {
            let permitEndingDate = null;
            let permitRemarks = null;
            if (row.studentData) {
                try {
                    const parsed = JSON.parse(row.studentData);
                    permitEndingDate =
                        parsed.permit_ending_date ||
                        parsed['Permit Ending Date'] ||
                        null;
                    permitRemarks =
                        parsed.permit_remarks ||
                        parsed['Permit Remarks'] ||
                        null;
                }
                catch {
                    // ignore malformed student_data JSON
                }
            }
            const { studentData: _omit, ...rest } = row;
            return {
                ...rest,
                permitEndingDate,
                permitRemarks,
            };
        });

        let attendanceWarning = null;
        if (filters.includeAttendance && items.length > 0 && filters.currentSemester) {
            const studentIds = items
                .map((it) => Number(it.id))
                .filter((id) => Number.isInteger(id) && id > 0);
            const attendanceMap = await this.fetchStudentSemesterAttendanceMap(
                studentIds,
                filters.currentSemester,
                filters.currentYear,
                filters.academicYear,
            );
            if (attendanceMap.error) {
                attendanceWarning = attendanceMap.error;
            }
            for (const item of items) {
                const stats = attendanceMap.byStudentId.get(Number(item.id));
                if (stats && stats.totalConducted > 0) {
                    item.attendancePercentage =
                        Math.round((stats.presentCount / stats.totalConducted) * 1000) / 10;
                    item.attendancePresent = stats.presentCount;
                    item.attendanceTotal = stats.totalConducted;
                } else {
                    item.attendancePercentage = null;
                    item.attendancePresent = null;
                    item.attendanceTotal = null;
                }
            }
        }
        const allCollegeEntities = await this.listColleges(true);
        const collegeIdByName = new Map();
        for (const c of allCollegeEntities) {
            if (c.name) {
                collegeIdByName.set(String(c.name).trim().toLowerCase(), Number(c.id));
            }
        }
        for (const item of items) {
            const cName = item.college ? String(item.college).trim().toLowerCase() : '';
            item.collegeId = cName ? (collegeIdByName.get(cName) ?? null) : null;
        }
        const effectiveAllowedColleges =
            Array.isArray(filters.allowedColleges) && filters.allowedColleges.length > 0
                ? filters.allowedColleges
                : filters.colleges;
        const allowedCollegeSet =
            Array.isArray(effectiveAllowedColleges) && effectiveAllowedColleges.length > 0
                ? new Set(effectiveAllowedColleges.map((n) => String(n).trim().toLowerCase()))
                : null;
        const collegeEntities = allowedCollegeSet
            ? allCollegeEntities.filter((c) =>
                  allowedCollegeSet.has(String(c.name || '').trim().toLowerCase()),
              )
            : allCollegeEntities;

        const selectedCollegeObj = filters.college
            ? collegeEntities.find(
                  (c) =>
                      String(c.name || '').trim().toLowerCase() ===
                      String(filters.college).trim().toLowerCase(),
              )
            : null;
        const allCourseEntities = selectedCollegeObj
            ? await this.listCourses(selectedCollegeObj.id, true)
            : allowedCollegeSet && collegeEntities.length > 0
              ? (
                    await Promise.all(
                        collegeEntities.map((c) => this.listCourses(c.id, true)),
                    )
                ).flat()
              : await this.listCourses(undefined, true);
        const effectiveAllowedCourses =
            Array.isArray(filters.allowedCourses) && filters.allowedCourses.length > 0
                ? filters.allowedCourses
                : filters.courses;
        const allowedCourseSet =
            Array.isArray(effectiveAllowedCourses) && effectiveAllowedCourses.length > 0
                ? new Set(effectiveAllowedCourses.map((n) => String(n).trim().toLowerCase()))
                : null;
        const courseEntities = allowedCourseSet
            ? allCourseEntities.filter((c) =>
                  allowedCourseSet.has(String(c.name || '').trim().toLowerCase()),
              )
            : allCourseEntities;

        const selectedCourseObj = filters.course
            ? courseEntities.find(
                  (c) =>
                      String(c.name || '').trim().toLowerCase() ===
                      String(filters.course).trim().toLowerCase(),
              )
            : null;
        const allBranchEntities = selectedCourseObj
            ? await this.listBranches(selectedCourseObj.id, true)
            : filters.college || (allowedCourseSet && courseEntities.length > 0)
              ? (
                    await Promise.all(
                        courseEntities.map((c) => this.listBranches(c.id, true)),
                    )
                ).flat()
              : [];
        const effectiveAllowedBranches =
            Array.isArray(filters.allowedBranches) && filters.allowedBranches.length > 0
                ? filters.allowedBranches
                : filters.branches;
        const allowedBranchSet =
            Array.isArray(effectiveAllowedBranches) && effectiveAllowedBranches.length > 0
                ? new Set(effectiveAllowedBranches.map((n) => String(n).trim().toLowerCase()))
                : null;
        const branchEntities = allowedBranchSet
            ? allBranchEntities.filter((b) =>
                  allowedBranchSet.has(String(b.name || '').trim().toLowerCase()),
              )
            : allBranchEntities;

        const baseFilterQb = this.studentRepo.createQueryBuilder('sf');
        if (filters.excludeAdmissionCancelled) {
            baseFilterQb.andWhere("(sf.student_status IS NULL OR LOWER(TRIM(sf.student_status)) != 'admission cancelled')");
        }
        const sectionQb = baseFilterQb
            .clone()
            .select('DISTINCT sf.section', 'val')
            .andWhere("sf.section IS NOT NULL AND sf.section != ''")
            .orderBy('sf.section', 'ASC');
        if (Array.isArray(filters.colleges) && filters.colleges.length > 0) {
            sectionQb.andWhere('sf.college IN (:...secColleges)', { secColleges: filters.colleges });
        } else if (filters.college) {
            sectionQb.andWhere('sf.college = :college', { college: filters.college });
        }
        if (Array.isArray(filters.courses) && filters.courses.length > 0) {
            sectionQb.andWhere('sf.course IN (:...secCourses)', { secCourses: filters.courses });
        } else if (filters.course) {
            sectionQb.andWhere('sf.course = :course', { course: filters.course });
        }
        if (Array.isArray(filters.branches) && filters.branches.length > 0) {
            sectionQb.andWhere('sf.branch IN (:...secBranches)', { secBranches: filters.branches });
        } else if (filters.branch) {
            sectionQb.andWhere('sf.branch = :branch', { branch: filters.branch });
        }
        if (filters.currentYear) {
            sectionQb.andWhere('sf.current_year = :currentYear', { currentYear: filters.currentYear });
        }
        if (filters.currentSemester) {
            sectionQb.andWhere('sf.current_semester = :currentSemester', { currentSemester: filters.currentSemester });
        }
        const sectionRows = await sectionQb.getRawMany();
        const availableFilters = {
            colleges: [...new Set(collegeEntities.map((c) => c.name))].sort(),
            courses: [...new Set(courseEntities.map((c) => c.name))].sort(),
            branches: [...new Set(branchEntities.map((b) => b.name))].sort(),
            sections: sectionRows.map((r) => r.val),
        };
        return {
            items,
            total,
            page,
            limit,
            totalPages: Math.ceil(total / limit) || 1,
            feeStatusSummary,
            availableFilters,
            ...(attendanceWarning ? { attendanceWarning } : {}),
        };
    }
    async fetchStudentSemesterAttendanceMap(studentIds, semesterNumber, yearOfStudy = null, academicYearLabel = null) {
        const byStudentId = new Map();
        if (!Array.isArray(studentIds) || studentIds.length === 0 || !semesterNumber) {
            return { byStudentId, error: null };
        }
        try {
            for (let i = 0; i < studentIds.length; i += 500) {
                const chunk = studentIds.slice(i, i + 500);
                const placeholders = chunk.map(() => '?').join(',');
                const where = [
                    "cs.status <> 'cancelled'",
                    `aps.student_db_id IN (${placeholders})`,
                    'p.semester_number = ?',
                ];
                const params = [...chunk, Number(semesterNumber)];
                if (yearOfStudy != null && Number.isFinite(Number(yearOfStudy))) {
                    where.push('p.year_of_study = ?');
                    params.push(Number(yearOfStudy));
                }
                if (academicYearLabel && String(academicYearLabel).trim() !== '') {
                    where.push('p.academic_year_label = ?');
                    params.push(String(academicYearLabel).trim());
                }
                const rows = await queryAcademic(
                    `
                    SELECT
                      aps.student_db_id AS studentId,
                      COUNT(DISTINCT cs.id) AS totalConducted,
                      SUM(CASE WHEN aps.status IN ('present', 'od') THEN 1 ELSE 0 END) AS presentCount
                    FROM ap_attendance_post_students aps
                    INNER JOIN ap_attendance_posts ap ON ap.id = aps.attendance_post_id
                    INNER JOIN ap_class_sessions cs ON cs.id = ap.class_session_id
                    INNER JOIN ap_timetable_plans p ON p.id = cs.plan_id
                    WHERE ${where.join(' AND ')}
                    GROUP BY aps.student_db_id
                    `,
                    params,
                );
                for (const row of rows) {
                    byStudentId.set(Number(row.studentId), {
                        totalConducted: Number(row.totalConducted || 0),
                        presentCount: Number(row.presentCount || 0),
                    });
                }
            }
            return { byStudentId, error: null };
        } catch (err) {
            return {
                byStudentId,
                error: err?.message || 'Unable to fetch attendance from Academic Portal database.',
            };
        }
    }
    async findStudentByPin(pinNo) {
        const pin = pinNo.trim();
        if (!pin)
            return null;
        return this.studentRepo.findOne({
            where: { pinNo: pin },
            select: {
                id: true,
                studentName: true,
                admissionNumber: true,
                pinNo: true,
                college: true,
                course: true,
                branch: true,
                batch: true,
                section: true,
                currentYear: true,
                currentSemester: true,
                studentStatus: true,
                studentMobile: true,
                preferredMobileNumber: true,
                email: true,
            },
        });
    }
    resolveStudentContact(student) {
        const raw = student.preferredMobileNumber?.trim() ||
            student.studentMobile?.trim() ||
            '';
        if (!raw)
            return null;
        const digits = raw.replace(/\D/g, '');
        if (digits.length >= 10)
            return digits.slice(-10);
        return null;
    }
    async findStudentCredentials(loginId) {
        const id = loginId.trim();
        if (!id)
            return null;
        let credentials = await this.credentialsRepo
            .createQueryBuilder('c')
            .where('LOWER(c.username) = LOWER(:id)', { id })
            .orWhere('LOWER(c.admissionNumber) = LOWER(:id)', { id })
            .getOne();
        let student = null;
        if (credentials) {
            student = await this.studentRepo.findOne({
                where: { id: credentials.studentId },
                select: {
                    id: true,
                    studentName: true,
                    admissionNumber: true,
                    pinNo: true,
                    college: true,
                    course: true,
                    branch: true,
                    batch: true,
                    section: true,
                    currentYear: true,
                    currentSemester: true,
                    studentStatus: true,
                    studentMobile: true,
                    preferredMobileNumber: true,
                    email: true,
                },
            });
        }
        else {
            const byPin = await this.findStudentByPin(id);
            if (byPin) {
                student = byPin;
            }
            else {
                const result = await this.listStudents({ pinNo: id, limit: 20 });
                const found = result.items.find((s) => s.pinNo?.toLowerCase() === id.toLowerCase()) ?? null;
                if (found) {
                    student = {
                        id: found.id,
                        studentName: found.studentName,
                        admissionNumber: found.admissionNumber,
                        pinNo: found.pinNo,
                        college: found.college,
                        course: found.course,
                        branch: found.branch,
                        batch: found.batch,
                        section: found.section,
                        currentYear: found.currentYear,
                        currentSemester: found.currentSemester,
                        studentStatus: found.studentStatus,
                        studentMobile: found.studentMobile ?? null,
                        preferredMobileNumber: found.preferredMobileNumber ?? null,
                        email: found.email ?? null,
                    };
                }
            }
            if (!student)
                return null;
            credentials = await this.credentialsRepo.findOne({
                where: { studentId: student.id },
            });
        }
        if (!credentials?.passwordHash || !student)
            return null;
        return { credentials, student };
    }
    async getStudent(id) {
        const student = await this.studentRepo.findOne({
            where: { id },
            relations: ['studentSection', 'studentSection.branch'],
            select: {
                id: true,
                studentName: true,
                admissionNumber: true,
                pinNo: true,
                college: true,
                course: true,
                branch: true,
                batch: true,
                section: true,
                currentYear: true,
                currentSemester: true,
                studentStatus: true,
                studentSection: {
                    id: true,
                    branchId: true,
                    batch: true,
                    sectionName: true,
                    isManual: true,
                    branch: { id: true, name: true, code: true },
                },
            },
        });
        if (!student)
            throw AppError.notFound('Student not found');
        student.photoUrl = await this.getStudentPhotoUrl(id);
        return student;
    }

    /**
     * Resolve a student by numeric ID, PIN / roll number, or admission number.
     */
    async resolveStudentByIdentifier(identifier) {
        const raw = String(identifier ?? '').trim();
        if (!raw) {
            throw AppError.badRequest('Student identifier is required');
        }
        if (/^\d+$/.test(raw)) {
            const byId = await this.studentRepo.findOne({
                where: { id: Number(raw) },
                select: ['id', 'studentName', 'admissionNumber', 'pinNo'],
            });
            if (byId) return this.getStudent(byId.id);
        }
        const byPinOrAdm = await this.studentRepo
            .createQueryBuilder('s')
            .where('LOWER(s.pinNo) = LOWER(:raw)', { raw })
            .orWhere('LOWER(s.admissionNumber) = LOWER(:raw)', { raw })
            .select(['s.id'])
            .getOne();
        if (!byPinOrAdm) {
            throw AppError.notFound(`Student "${raw}" not found`);
        }
        return this.getStudent(byPinOrAdm.id);
    }
    async getStudentPhotoUrl(id) {
        if (this.studentPhotoColumn === undefined) {
            try {
                const columns = await this.dataSource.query('SHOW COLUMNS FROM students');
                const names = new Map(columns.map((column) => [String(column.Field).toLowerCase(), column.Field]));
                const candidates = ['photo_url', 'photo', 'image_url', 'image', 'student_photo', 'profile_photo'];
                this.studentPhotoColumn = candidates.find((name) => names.has(name))
                    ? names.get(candidates.find((name) => names.has(name)))
                    : null;
            }
            catch {
                this.studentPhotoColumn = null;
            }
        }
        if (!this.studentPhotoColumn)
            return null;
        const column = String(this.studentPhotoColumn).replace(/`/g, '``');
        try {
            const rows = await this.dataSource.query(`SELECT \`${column}\` AS photoUrl FROM students WHERE id = ? LIMIT 1`, [id]);
            return rows[0]?.photoUrl || null;
        }
        catch {
            return null;
        }
    }
    async getBatchScopeInsight(params) {
        const course = await this.getCourse(params.courseId);
        const college = course.college ?? (await this.getCollege(params.collegeId));
        const collegeName = college.name;
        const courseName = course.name;
        const totalStudents = await this.studentRepo.count({
            where: { college: collegeName, course: courseName, batch: params.batch },
        });
        const yearSemesterRows = await this.studentRepo
            .createQueryBuilder('s')
            .select('s.current_year', 'yearOfStudy')
            .addSelect('s.current_semester', 'semesterNumber')
            .addSelect('COUNT(*)', 'studentCount')
            .where('s.college = :college', { college: collegeName })
            .andWhere('s.course = :course', { course: courseName })
            .andWhere('s.batch = :batch', { batch: params.batch })
            .groupBy('s.current_year')
            .addGroupBy('s.current_semester')
            .orderBy('s.current_year', 'ASC')
            .addOrderBy('s.current_semester', 'ASC')
            .getRawMany();
        const statusRows = await this.studentRepo
            .createQueryBuilder('s')
            .select('s.current_year', 'yearOfStudy')
            .addSelect('s.current_semester', 'semesterNumber')
            .addSelect('COALESCE(NULLIF(TRIM(s.student_status), ""), "Unknown")', 'status')
            .addSelect('COUNT(*)', 'studentCount')
            .where('s.college = :college', { college: collegeName })
            .andWhere('s.course = :course', { course: courseName })
            .andWhere('s.batch = :batch', { batch: params.batch })
            .groupBy('s.current_year')
            .addGroupBy('s.current_semester')
            .addGroupBy('COALESCE(NULLIF(TRIM(s.student_status), ""), "Unknown")')
            .orderBy('s.current_year', 'ASC')
            .addOrderBy('s.current_semester', 'ASC')
            .addOrderBy('status', 'ASC')
            .getRawMany();
        const statusTotalsMap = new Map();
        const yearSemMap = new Map();
        for (const row of statusRows) {
            const count = Number(row.studentCount);
            const status = row.status || 'Unknown';
            statusTotalsMap.set(status, (statusTotalsMap.get(status) ?? 0) + count);
            const key = `${row.yearOfStudy}:${row.semesterNumber}`;
            if (!yearSemMap.has(key)) {
                yearSemMap.set(key, {
                    yearOfStudy: Number(row.yearOfStudy),
                    semesterNumber: Number(row.semesterNumber),
                    byStatus: [],
                });
            }
            yearSemMap.get(key).byStatus.push({ status, studentCount: count });
        }
        const yearSemesterStatusBreakdown = Array.from(yearSemMap.values())
            .map((entry) => ({
            ...entry,
            totalStudents: entry.byStatus.reduce((sum, s) => sum + s.studentCount, 0),
            byStatus: entry.byStatus.sort((a, b) => b.studentCount - a.studentCount),
        }))
            .sort((a, b) => a.yearOfStudy !== b.yearOfStudy
            ? a.yearOfStudy - b.yearOfStudy
            : a.semesterNumber - b.semesterNumber);
        const statusTotals = Array.from(statusTotalsMap.entries())
            .map(([status, studentCount]) => ({ status, studentCount }))
            .sort((a, b) => b.studentCount - a.studentCount);
        const sectionRows = await this.studentRepo
            .createQueryBuilder('s')
            .select('COALESCE(NULLIF(s.section, ""), "Unassigned")', 'section')
            .addSelect('COUNT(*)', 'studentCount')
            .where('s.college = :college', { college: collegeName })
            .andWhere('s.course = :course', { course: courseName })
            .andWhere('s.batch = :batch', { batch: params.batch })
            .groupBy('s.section')
            .orderBy('studentCount', 'DESC')
            .getRawMany();
        const branchRows = await this.studentRepo
            .createQueryBuilder('s')
            .select('s.branch', 'branch')
            .addSelect('COUNT(*)', 'studentCount')
            .where('s.college = :college', { college: collegeName })
            .andWhere('s.course = :course', { course: courseName })
            .andWhere('s.batch = :batch', { batch: params.batch })
            .andWhere('s.branch IS NOT NULL AND s.branch != ""')
            .groupBy('s.branch')
            .orderBy('studentCount', 'DESC')
            .getRawMany();
        const calendarSemesters = await this.semesterRepo.find({
            where: { courseId: params.courseId, batch: params.batch },
            order: { yearOfStudy: 'ASC', semesterNumber: 'ASC' },
        });
        const academicYearIds = [
            ...new Set(calendarSemesters.map((s) => s.academicYearId)),
        ];
        const academicYears = academicYearIds.length > 0
            ? await this.academicYearRepo.find({
                where: { id: In(academicYearIds) },
            })
            : [];
        const yearMap = new Map(academicYears.map((y) => [y.id, y.yearLabel]));
        return {
            college: { id: college.id, name: collegeName, code: college.code },
            course: { id: course.id, name: courseName, code: course.code },
            batch: params.batch,
            totalStudents,
            yearSemesterBreakdown: yearSemesterRows.map((row) => ({
                yearOfStudy: Number(row.yearOfStudy),
                semesterNumber: Number(row.semesterNumber),
                studentCount: Number(row.studentCount),
            })),
            yearSemesterStatusBreakdown,
            statusTotals,
            sectionBreakdown: sectionRows.map((row) => ({
                section: row.section,
                studentCount: Number(row.studentCount),
            })),
            branchBreakdown: branchRows.map((row) => ({
                branch: row.branch,
                studentCount: Number(row.studentCount),
            })),
            calendarSemesters: calendarSemesters.map((sem) => ({
                id: sem.id,
                yearOfStudy: sem.yearOfStudy,
                semesterNumber: sem.semesterNumber,
                academicYearLabel: yearMap.get(sem.academicYearId) ?? null,
                startDate: sem.startDate,
                endDate: sem.endDate,
            })),
        };
    }
    async resolveScopeNames(filters) {
        let collegeId = filters.collegeId;
        let courseId = filters.courseId;
        let collegeName;
        let courseName;
        let branchName;
        if (filters.branchId) {
            const branch = await this.getBranch(filters.branchId);
            branchName = branch.name;
            courseId = branch.courseId;
            courseName = branch.course.name;
            collegeId = branch.course.collegeId ?? undefined;
            collegeName = branch.course.college?.name;
        }
        else if (filters.courseId) {
            const course = await this.getCourse(filters.courseId);
            courseName = course.name;
            collegeId = course.collegeId ?? undefined;
            collegeName = course.college?.name;
        }
        else if (filters.collegeId) {
            const college = await this.getCollege(filters.collegeId);
            collegeName = college.name;
        }
        return { collegeId, courseId, collegeName, courseName, branchName };
    }

    async listEvents(filters = {}) {
        const eventRepo = this.dataSource.getRepository(SdmsEvent);
        const from = filters.from ? new Date(String(filters.from)) : null;
        const to = filters.to ? new Date(String(filters.to)) : null;

        // If the client didn't specify a range, default to a broad 1-month window around now.
        const now = new Date();
        const fromDate = from ?? new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        const toDate = to ?? new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

        const fromDateStr = toDateOnly(fromDate);
        const toDateStr = toDateOnly(toDate);

        const qb = eventRepo.createQueryBuilder('e')
            .select('e.id', 'id')
            .addSelect('e.title', 'title')
            .addSelect('e.description', 'description')
            .addSelect('e.event_date', 'event_date')
            .addSelect('e.end_date', 'end_date')
            .addSelect('e.start_time', 'start_time')
            .addSelect('e.end_time', 'end_time')
            .addSelect('e.event_type', 'event_type')
            .addSelect('e.created_by', 'created_by')
            .addSelect('e.target_college', 'target_college')
            .addSelect('e.target_course', 'target_course')
            .addSelect('e.target_branch', 'target_branch')
            .addSelect('e.target_batch', 'target_batch')
            .addSelect('e.target_year', 'target_year')
            .addSelect('e.target_semester', 'target_semester')
            .addSelect('e.is_active', 'is_active')
            .addSelect('e.created_at', 'created_at')
            .addSelect('e.updated_at', 'updated_at')
            .where('e.is_active = 1')
            .andWhere('e.event_date <= :toDate', { toDate: toDateStr })
            // Spanning events: included if end_date is NULL (open-ended) OR >= fromDate
            .andWhere('(e.end_date IS NULL OR e.end_date >= :fromDate)', { fromDate: fromDateStr })
            .orderBy('e.event_date', 'ASC')
            .addOrderBy('e.id', 'ASC');

        if (filters.targetCollege) qb.andWhere('e.target_college = :v', { v: String(filters.targetCollege) });
        if (filters.targetCourse) qb.andWhere('e.target_course = :v', { v: String(filters.targetCourse) });
        if (filters.targetBranch) qb.andWhere('e.target_branch = :v', { v: String(filters.targetBranch) });
        if (filters.targetBatch) qb.andWhere('e.target_batch = :v', { v: String(filters.targetBatch) });
        if (filters.targetYear) qb.andWhere('e.target_year = :v', { v: String(filters.targetYear) });
        if (filters.targetSemester) qb.andWhere('e.target_semester = :v', { v: String(filters.targetSemester) });

        const rows = await qb.getRawMany();
        return rows.map((r) => ({
            id: Number(r.id),
            title: r.title,
            description: r.description,
            eventDate: toDateOnly(r.event_date),
            endDate: toDateOnly(r.end_date),
            startTime: r.start_time,
            endTime: r.end_time,
            eventType: r.event_type,
            createdBy: r.created_by != null ? Number(r.created_by) : null,
            targetCollege: r.target_college,
            targetCourse: r.target_course,
            targetBranch: r.target_branch,
            targetBatch: r.target_batch,
            targetYear: r.target_year,
            targetSemester: r.target_semester,
            isActive: Number(r.is_active) === 1,
            createdAt: r.created_at,
            updatedAt: r.updated_at,
        }));
    }

    async createOrReplaceExamEventsForPublishedExam(exam, actor = {}) {
        const eventRepo = this.dataSource.getRepository(SdmsEvent);
        const examId = Number(exam.id);
        if (!examId) throw AppError.badRequest('Invalid exam id for SDMS event creation');

        const marker = `[ems_exam_id:${examId}]`;
        const descriptionBase = (suffix) => `${marker} ${suffix}`;

        // De-duplicate: delete all previously created events for this exam ID or exam name
        const deleteResult = await eventRepo.createQueryBuilder()
            .delete()
            .where('description LIKE :p', { p: `%${marker}%` })
            .orWhere('title LIKE :nameP', { nameP: `%${exam.name}%` })
            .execute();

        if (exam.status !== 'published') {
            return {
                deleted: deleteResult?.affectedRows ?? null,
                created: 0,
            };
        }

        const scopes = (exam.scopes && exam.scopes.length > 0)
            ? exam.scopes
            : [
                {
                    college: exam.college,
                    course: exam.course,
                    branch: exam.branch,
                    batch: exam.batch,
                    yearOfStudy: exam.yearOfStudy,
                    semester: exam.semester,
                    section: exam.section ?? null,
                },
            ];

        // Combine scope attributes into clean summary strings to prevent scope repetition
        const colleges = [...new Set(scopes.map((s) => s.college ?? exam.college).filter(Boolean))];
        const courses = [...new Set(scopes.map((s) => s.course ?? exam.course).filter(Boolean))];
        const branches = [...new Set(scopes.map((s) => s.branch ?? exam.branch).filter(Boolean))];
        const batches = [...new Set(scopes.map((s) => s.batch ?? exam.batch).filter(Boolean))];

        const targetCollege = colleges.join(', ') || null;
        const targetCourse = courses.join(', ') || null;
        const targetBranch = branches.join(', ') || null;
        const targetBatch = batches.join(', ') || null;
        const targetYear = exam.yearOfStudy != null ? String(exam.yearOfStudy) : null;
        const targetSemester = exam.semester != null ? String(exam.semester) : null;

        const createdBy = actor?.id ? Number(actor.id) : null;
        const createdAt = new Date();

        const saveEvent = (payload) => eventRepo.save(eventRepo.create({
            ...payload,
            createdBy,
            isActive: 1,
            createdAt,
            updatedAt: createdAt,
        }));

        const events = [];

        // 1) Application Start & Application Close milestones
        if (exam.applicationStartDate) {
            const startDateStr = toDateOnly(exam.applicationStartDate);
            const endDateStr = exam.applicationEndDate ? toDateOnly(exam.applicationEndDate) : null;
            const desc = endDateStr
                ? `Exam application opens on ${startDateStr}. Application window ends on ${endDateStr}.`
                : `Exam application opens on ${startDateStr}.`;

            events.push(
                await saveEvent({
                    title: `Application Open: ${exam.name}`,
                    description: descriptionBase(desc),
                    eventDate: startDateStr,
                    endDate: startDateStr,
                    eventType: 'exam',
                    targetCollege,
                    targetCourse,
                    targetBranch,
                    targetBatch,
                    targetYear,
                    targetSemester,
                    startTime: null,
                    endTime: null,
                }),
            );
        }

        if (exam.applicationEndDate && toDateOnly(exam.applicationEndDate) !== toDateOnly(exam.applicationStartDate)) {
            const startDateStr = exam.applicationStartDate ? toDateOnly(exam.applicationStartDate) : null;
            const endDateStr = toDateOnly(exam.applicationEndDate);
            const desc = startDateStr
                ? `Exam application closes on ${endDateStr} (Last Date). Application window started on ${startDateStr}.`
                : `Exam application closes on ${endDateStr} (Last Date).`;

            events.push(
                await saveEvent({
                    title: `Application Closing: ${exam.name}`,
                    description: descriptionBase(desc),
                    eventDate: endDateStr,
                    endDate: endDateStr,
                    eventType: 'exam',
                    targetCollege,
                    targetCourse,
                    targetBranch,
                    targetBatch,
                    targetYear,
                    targetSemester,
                    startTime: null,
                    endTime: null,
                }),
            );
        }

        // 2) Late fee slabs
        const slabs = Array.isArray(exam.lateFeeSlabs) ? exam.lateFeeSlabs : [];
        for (let i = 0; i < slabs.length; i++) {
            const slab = slabs[i];
            if (!slab?.fromDate) continue;
            const slabDateStr = toDateOnly(slab.fromDate);
            events.push(
                await saveEvent({
                    title: `Late Fee Slab ${i + 1} (${slab.amount ?? '—'}): ${exam.name}`,
                    description: descriptionBase(`Late fee slab amount=${slab.amount ?? null}`),
                    eventDate: slabDateStr,
                    endDate: slabDateStr,
                    eventType: 'exam',
                    targetCollege,
                    targetCourse,
                    targetBranch,
                    targetBatch,
                    targetYear,
                    targetSemester,
                    startTime: null,
                    endTime: null,
                }),
            );
        }

        // 3) Examination Start & Examination End milestones
        if (exam.examinationStartDate) {
            const examStartStr = toDateOnly(exam.examinationStartDate);
            events.push(
                await saveEvent({
                    title: `Examination Start: ${exam.name}`,
                    description: descriptionBase('Examination start date'),
                    eventDate: examStartStr,
                    endDate: examStartStr,
                    eventType: 'exam',
                    targetCollege,
                    targetCourse,
                    targetBranch,
                    targetBatch,
                    targetYear,
                    targetSemester,
                    startTime: null,
                    endTime: null,
                }),
            );
        }

        if (exam.examinationEndDate && toDateOnly(exam.examinationEndDate) !== toDateOnly(exam.examinationStartDate)) {
            const examEndStr = toDateOnly(exam.examinationEndDate);
            events.push(
                await saveEvent({
                    title: `Examination End: ${exam.name}`,
                    description: descriptionBase('Examination end date'),
                    eventDate: examEndStr,
                    endDate: examEndStr,
                    eventType: 'exam',
                    targetCollege,
                    targetCourse,
                    targetBranch,
                    targetBatch,
                    targetYear,
                    targetSemester,
                    startTime: null,
                    endTime: null,
                }),
            );
        }

        // 4) Individual Subject Exam Timetable (Deduplicated)
        const examSubjects = Array.isArray(exam.examSubjects) ? exam.examSubjects : [];
        const processedPapers = new Set();

        for (const es of examSubjects) {
            if (!es.examDate) continue;
            const dateStr = toDateOnly(es.examDate);
            const paperKey = `${es.subjectId}:${dateStr}:${es.session ?? ''}:${es.branch ?? ''}`;
            if (processedPapers.has(paperKey)) continue;
            processedPapers.add(paperKey);

            const subjectTitle = es.subject?.code && es.subject?.name
                ? `${es.subject.code} - ${es.subject.name}`
                : es.subject?.name ?? `Subject ${es.subjectId}`;

            events.push(
                await saveEvent({
                    title: `Paper: ${subjectTitle} (${exam.name})`,
                    description: descriptionBase(`Subject exam paper: ${subjectTitle}`),
                    eventDate: dateStr,
                    endDate: dateStr,
                    eventType: 'exam',
                    targetCollege,
                    targetCourse,
                    targetBranch: es.branch ?? targetBranch,
                    targetBatch,
                    targetYear,
                    targetSemester,
                    startTime: es.startTime ?? null,
                    endTime: es.endTime ?? null,
                }),
            );
        }

        return {
            deleted: deleteResult?.affectedRows ?? null,
            created: events.length,
        };
    }

    async ensureDueOverrideTable() {
        if (this._dueTableEnsured || !this.dataSource)
            return;
        await this.dataSource.query(`
            CREATE TABLE IF NOT EXISTS due_management_overrides (
                id INT AUTO_INCREMENT PRIMARY KEY,
                studentId INT NULL,
                academic_year_id INT NULL,
                academic_year_label VARCHAR(32) NULL,
                semester INT NULL,
                pinNo VARCHAR(80) NULL,
                admissionNumber VARCHAR(100) NULL,
                condonationEnabled TINYINT(1) NOT NULL DEFAULT 0,
                condonationAmount DECIMAL(10,2) NULL,
                condonationPaid TINYINT(1) NOT NULL DEFAULT 0,
                eligibility_status VARCHAR(20) NULL,
                updatedBy VARCHAR(180) NULL,
                createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updatedAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE KEY IDX_due_override_student_ay_sem (studentId, academic_year_id, semester),
                KEY IDX_due_override_pin (pinNo)
            )
        `);
        const cols = await this.dataSource.query('SHOW COLUMNS FROM due_management_overrides');
        const colNames = new Set(cols.map((c) => c.Field));
        if (!colNames.has('academic_year_id')) {
            await this.dataSource.query('ALTER TABLE due_management_overrides ADD COLUMN academic_year_id INT NULL AFTER studentId');
        }
        if (!colNames.has('academic_year_label')) {
            await this.dataSource.query('ALTER TABLE due_management_overrides ADD COLUMN academic_year_label VARCHAR(32) NULL AFTER academic_year_id');
        }
        if (!colNames.has('semester')) {
            await this.dataSource.query('ALTER TABLE due_management_overrides ADD COLUMN semester INT NULL AFTER academic_year_label');
        }
        if (!colNames.has('condonation_paid_amount')) {
            await this.dataSource.query('ALTER TABLE due_management_overrides ADD COLUMN condonation_paid_amount DECIMAL(10,2) NULL AFTER condonationPaid');
        }
        if (!colNames.has('condonation_remarks')) {
            await this.dataSource.query('ALTER TABLE due_management_overrides ADD COLUMN condonation_remarks VARCHAR(500) NULL AFTER condonation_paid_amount');
        }
        if (!colNames.has('edited_attendance_percentage')) {
            await this.dataSource.query('ALTER TABLE due_management_overrides ADD COLUMN edited_attendance_percentage DECIMAL(5,2) NULL AFTER condonation_remarks');
        }
        const indexes = await this.dataSource.query('SHOW INDEX FROM due_management_overrides');
        const indexNames = new Set(indexes.map((idx) => idx.Key_name));
        if (indexNames.has('IDX_due_override_student')) {
            await this.dataSource.query('ALTER TABLE due_management_overrides DROP INDEX IDX_due_override_student');
        }
        if (!indexNames.has('IDX_due_override_student_ay_sem')) {
            await this.dataSource.query('ALTER TABLE due_management_overrides ADD UNIQUE KEY IDX_due_override_student_ay_sem (studentId, academic_year_id, semester)');
        }
        this._dueTableEnsured = true;
    }

    async listDueOverrides(filters = {}) {
        if (!this.dueOverrideRepo)
            return [];
        await this.ensureDueOverrideTable();
        const where = {};
        if (filters.academicYearId != null && Number.isFinite(Number(filters.academicYearId))) {
            where.academicYearId = Number(filters.academicYearId);
        }
        if (filters.semester != null && Number.isFinite(Number(filters.semester))) {
            where.semester = Number(filters.semester);
        }
        return this.dueOverrideRepo.find({ where });
    }

    /**
     * Sync fee status and permit details directly onto the SDMS `students` row
     * and record an `UPDATE_FEE_STATUS` entry in SDMS `audit_logs`.
     */
    async syncSdmsStudentFeeStatus(sdmsLookup, nextStatus, permitEndingDate, permitRemarks, actor = null) {
        if (!sdmsLookup) return;
        const previousStatus = sdmsLookup.feeStatus || null;
        let parsedData = {};
        if (sdmsLookup.studentData) {
            try {
                parsedData = JSON.parse(sdmsLookup.studentData) || {};
            }
            catch {
                parsedData = {};
            }
        }
        parsedData.fee_status = nextStatus;
        parsedData['Fee Status'] = nextStatus;
        const pDate =
            nextStatus === 'permitted'
                ? permitEndingDate !== undefined && permitEndingDate !== null && String(permitEndingDate).trim() !== ''
                    ? String(permitEndingDate).trim()
                    : parsedData.permit_ending_date || parsedData['Permit Ending Date'] || null
                : null;
        const pReason =
            nextStatus === 'permitted'
                ? permitRemarks !== undefined && permitRemarks !== null && String(permitRemarks).trim() !== ''
                    ? String(permitRemarks).trim()
                    : parsedData.permit_remarks || parsedData['Permit Remarks'] || null
                : null;
        if (nextStatus === 'permitted') {
            parsedData.permit_ending_date = pDate;
            parsedData['Permit Ending Date'] = pDate;
            parsedData.permit_remarks = pReason;
            parsedData['Permit Remarks'] = pReason;
        }
        else {
            delete parsedData.permit_ending_date;
            delete parsedData['Permit Ending Date'];
            delete parsedData.permit_remarks;
            delete parsedData['Permit Remarks'];
        }
        const serializedData = JSON.stringify(parsedData);
        await this.studentRepo.update(
            { id: sdmsLookup.id },
            {
                feeStatus: nextStatus,
                studentData: serializedData,
            },
        );
        sdmsLookup.feeStatus = nextStatus;
        sdmsLookup.studentData = serializedData;

        if (this.dataSource) {
            try {
                const actorName =
                    typeof actor === 'string'
                        ? actor
                        : actor?.fullName || actor?.name || actor?.username || actor?.email || null;
                const actorEmail =
                    typeof actor === 'string'
                        ? (actor.includes('@') ? actor : null)
                        : actor?.email || null;
                const actorRole =
                    typeof actor === 'object' && actor
                        ? actor.emsRoleName || actor.role || null
                        : null;
                const updatedByLabel =
                    actorName && actorEmail && actorName !== actorEmail
                        ? `${actorName} (${actorEmail})`
                        : actorName || actorEmail || null;

                const entityId = sdmsLookup.admissionNumber || sdmsLookup.pinNo || String(sdmsLookup.id);
                const details = JSON.stringify({
                    source: 'ems_portal',
                    portal: 'EMS',
                    portal_label: 'EMS Portal',
                    fee_status: nextStatus,
                    previous_fee_status: previousStatus,
                    updated_by: updatedByLabel,
                    updated_by_name: actorName,
                    updated_by_email: actorEmail,
                    updated_by_role: actorRole,
                    permit_ending_date: pDate,
                    permit_remarks: pReason,
                });
                await this.dataSource.query(
                    'INSERT INTO audit_logs (action_type, entity_type, entity_id, details) VALUES (?, ?, ?, ?)',
                    ['UPDATE_FEE_STATUS', 'STUDENT', entityId, details],
                );
            }
            catch {
                // Non-fatal if audit_logs is unavailable in this environment
            }
        }
    }

    async saveDueOverride(payload = {}, user = null) {
        if (!this.dueOverrideRepo) {
            throw AppError.badRequest('Due override repository not configured');
        }
        await this.ensureDueOverrideTable();
        const studentId =
            payload.studentId !== undefined && payload.studentId !== null && payload.studentId !== ''
                ? Number(payload.studentId)
                : null;
        const academicYearId =
            payload.academicYearId !== undefined && payload.academicYearId !== null && payload.academicYearId !== ''
                ? Number(payload.academicYearId)
                : null;
        const academicYearLabel = payload.academicYearLabel ? String(payload.academicYearLabel).trim() : null;
        const semester =
            payload.semester !== undefined && payload.semester !== null && payload.semester !== ''
                ? Number(payload.semester)
                : null;
        const pinNo = payload.pinNo ? String(payload.pinNo).trim() : null;
        const admissionNumber = payload.admissionNumber ? String(payload.admissionNumber).trim() : null;
        if (!studentId && !pinNo && !admissionNumber) {
            throw AppError.badRequest('studentId, pinNo, or admissionNumber is required');
        }

        let existing = null;
        const scopeWhere = {};
        if (academicYearId != null) scopeWhere.academicYearId = academicYearId;
        if (semester != null) scopeWhere.semester = semester;

        if (studentId) {
            existing = await this.dueOverrideRepo.findOne({ where: { studentId, ...scopeWhere } });
        }
        if (!existing && pinNo) {
            existing = await this.dueOverrideRepo.findOne({ where: { pinNo, ...scopeWhere } });
        }
        if (!existing && admissionNumber) {
            existing = await this.dueOverrideRepo.findOne({ where: { admissionNumber, ...scopeWhere } });
        }

        const condonationEnabled =
            payload.condonationEnabled !== undefined
                ? Boolean(payload.condonationEnabled)
                : Boolean(existing?.condonationEnabled);
        const condonationAmount = condonationEnabled
            ? payload.condonationAmount !== undefined && payload.condonationAmount !== null && payload.condonationAmount !== ''
                ? Number(payload.condonationAmount)
                : existing?.condonationAmount ?? null
            : null;
        const condonationPaid = condonationEnabled
            ? payload.condonationPaid !== undefined
                ? Boolean(payload.condonationPaid)
                : Boolean(existing?.condonationPaid)
            : false;
        const condonationPaidAmount = condonationEnabled
            ? payload.condonationPaidAmount !== undefined && payload.condonationPaidAmount !== null && payload.condonationPaidAmount !== ''
                ? Number(payload.condonationPaidAmount)
                : existing?.condonationPaidAmount ?? null
            : null;
        let condonationRemarks = condonationEnabled
            ? payload.condonationRemarks !== undefined
                ? (payload.condonationRemarks ? String(payload.condonationRemarks).trim() : null)
                : existing?.condonationRemarks ?? null
            : null;
        const editedAttendancePercentage =
            payload.editedAttendancePercentage !== undefined
                ? (payload.editedAttendancePercentage !== null && String(payload.editedAttendancePercentage).trim() !== ''
                    ? Number(payload.editedAttendancePercentage)
                    : null)
                : (existing?.editedAttendancePercentage ?? null);

        const updatedBy = user?.fullName || user?.name || user?.email || user?.username || null;
        if (
            condonationEnabled &&
            condonationPaid &&
            condonationAmount != null &&
            condonationPaidAmount != null &&
            Number(condonationPaidAmount) < Number(condonationAmount) &&
            !condonationRemarks
        ) {
            throw AppError.badRequest('Remarks are mandatory when paid amount is less than the condonation amount.');
        }
        if (condonationRemarks && updatedBy && !condonationRemarks.includes(`— by ${updatedBy}`)) {
            condonationRemarks = `${condonationRemarks} — by ${updatedBy}`;
        }

        // If feeStatus is explicitly changed from Due Management, update SDMS students table directly
        let sdmsLookup = null;
        if (studentId || pinNo || admissionNumber) {
            sdmsLookup = studentId
                ? await this.studentRepo.findOne({ where: { id: studentId }, select: ['id', 'pinNo', 'admissionNumber', 'feeStatus', 'studentData'] })
                : pinNo
                  ? await this.studentRepo.findOne({ where: { pinNo }, select: ['id', 'pinNo', 'admissionNumber', 'feeStatus', 'studentData'] })
                  : await this.studentRepo.findOne({ where: { admissionNumber }, select: ['id', 'pinNo', 'admissionNumber', 'feeStatus', 'studentData'] });
        }

        if (payload.feeStatus !== undefined && payload.feeStatus !== null && sdmsLookup) {
            const nextStatus = String(payload.feeStatus).trim().toLowerCase();
            await this.syncSdmsStudentFeeStatus(
                sdmsLookup,
                nextStatus,
                payload.permitEndingDate,
                payload.permitRemarks,
                user || updatedBy,
            );
        }

        // Read SDMS direct fee_status & permit_ending_date to compute eligibilityStatus ('eligible' | 'blocked')
        let effectiveFeeStatus = sdmsLookup?.feeStatus || payload.feeStatus || null;
        let effectivePermitDate = payload.permitEndingDate || null;
        if (sdmsLookup?.studentData && !effectivePermitDate) {
            try {
                const parsed = JSON.parse(sdmsLookup.studentData);
                effectivePermitDate = parsed.permit_ending_date || parsed['Permit Ending Date'] || null;
            }
            catch {
                // ignore
            }
        }
        const today = new Date().toISOString().slice(0, 10);
        const normalizedFee = String(effectiveFeeStatus || '').trim().toLowerCase();
        let eligibilityStatus = 'blocked';
        if (condonationEnabled && condonationAmount != null && Number(condonationAmount) > 0 && !condonationPaid) {
            eligibilityStatus = 'blocked';
        }
        else if (normalizedFee === 'no due') {
            eligibilityStatus = 'eligible';
        }
        else if (normalizedFee === 'permitted') {
            eligibilityStatus = !effectivePermitDate || effectivePermitDate >= today ? 'eligible' : 'blocked';
        }

        if (existing) {
            existing.studentId = studentId ?? existing.studentId;
            existing.academicYearId = academicYearId ?? existing.academicYearId;
            existing.academicYearLabel = academicYearLabel ?? existing.academicYearLabel;
            existing.semester = semester ?? existing.semester;
            existing.pinNo = pinNo ?? existing.pinNo;
            existing.admissionNumber = admissionNumber ?? existing.admissionNumber;
            existing.condonationEnabled = condonationEnabled;
            existing.condonationAmount = condonationAmount;
            existing.condonationPaid = condonationPaid;
            existing.condonationPaidAmount = condonationPaidAmount;
            existing.condonationRemarks = condonationRemarks;
            existing.editedAttendancePercentage = editedAttendancePercentage;
            existing.eligibilityStatus = eligibilityStatus;
            existing.updatedBy = updatedBy;
            return this.dueOverrideRepo.save(existing);
        }

        const created = this.dueOverrideRepo.create({
            studentId,
            academicYearId,
            academicYearLabel,
            semester,
            pinNo,
            admissionNumber,
            condonationEnabled,
            condonationAmount,
            condonationPaid,
            condonationPaidAmount,
            condonationRemarks,
            editedAttendancePercentage,
            eligibilityStatus,
            updatedBy,
        });
        return this.dueOverrideRepo.save(created);
    }

    async saveDueOverridesBulk(items = [], user = null) {
        if (!this.dueOverrideRepo) {
            throw AppError.badRequest('Due override repository not configured');
        }
        await this.ensureDueOverrideTable();
        if (!Array.isArray(items)) {
            throw AppError.badRequest('items array is required');
        }
        if (items.length === 0)
            return [];

        const updatedBy = user?.fullName || user?.name || user?.email || user?.username || null;
        const today = new Date().toISOString().slice(0, 10);

        const studentIds = items
            .map((it) => (it.studentId != null && it.studentId !== '' ? Number(it.studentId) : null))
            .filter((id) => Number.isInteger(id) && id > 0);

        const existingByKey = new Map();
        const sdmsStudentById = new Map();
        if (studentIds.length > 0) {
            const [existingRows, sdmsRows] = await Promise.all([
                this.dueOverrideRepo.find({
                    where: { studentId: In(studentIds) },
                }),
                this.studentRepo.find({
                    where: { id: In(studentIds) },
                    select: ['id', 'pinNo', 'admissionNumber', 'feeStatus', 'studentData'],
                }),
            ]);
            for (const row of existingRows) {
                if (row.studentId != null) {
                    const k = `${row.studentId}|${row.academicYearId ?? ''}|${row.semester ?? ''}`;
                    existingByKey.set(k, row);
                }
            }
            for (const s of sdmsRows) {
                sdmsStudentById.set(Number(s.id), s);
            }
        }

        const toSave = [];
        for (const payload of items) {
            const studentId =
                payload.studentId !== undefined && payload.studentId !== null && payload.studentId !== ''
                    ? Number(payload.studentId)
                    : null;
            const academicYearId =
                payload.academicYearId !== undefined && payload.academicYearId !== null && payload.academicYearId !== ''
                    ? Number(payload.academicYearId)
                    : null;
            const academicYearLabel = payload.academicYearLabel ? String(payload.academicYearLabel).trim() : null;
            const semester =
                payload.semester !== undefined && payload.semester !== null && payload.semester !== ''
                    ? Number(payload.semester)
                    : null;
            const pinNo = payload.pinNo ? String(payload.pinNo).trim() : null;
            const admissionNumber = payload.admissionNumber ? String(payload.admissionNumber).trim() : null;
            if (!studentId && !pinNo && !admissionNumber)
                continue;

            const lookupKey = studentId
                ? `${studentId}|${academicYearId ?? ''}|${semester ?? ''}`
                : null;
            const existing = lookupKey ? existingByKey.get(lookupKey) : null;
            const sdmsRow = studentId ? sdmsStudentById.get(studentId) : null;
            if (payload.feeStatus !== undefined && payload.feeStatus !== null && sdmsRow) {
                const nextStatus = String(payload.feeStatus).trim().toLowerCase();
                const currentStatus = String(sdmsRow.feeStatus || '').trim().toLowerCase();
                const hasExplicitPermit =
                    nextStatus === 'permitted' &&
                    ((payload.permitEndingDate !== undefined && payload.permitEndingDate !== null && String(payload.permitEndingDate).trim() !== '') ||
                        (payload.permitRemarks !== undefined && payload.permitRemarks !== null && String(payload.permitRemarks).trim() !== ''));
                if (nextStatus !== currentStatus || hasExplicitPermit) {
                    await this.syncSdmsStudentFeeStatus(
                        sdmsRow,
                        nextStatus,
                        payload.permitEndingDate,
                        payload.permitRemarks,
                        user || updatedBy,
                    );
                }
            }
            const condonationEnabled =
                payload.condonationEnabled !== undefined
                    ? Boolean(payload.condonationEnabled)
                    : Boolean(existing?.condonationEnabled);
            const condonationAmount = condonationEnabled
                ? payload.condonationAmount !== undefined &&
                  payload.condonationAmount !== null &&
                  payload.condonationAmount !== ''
                    ? Number(payload.condonationAmount)
                    : existing?.condonationAmount ?? null
                : null;
            const condonationPaid = condonationEnabled
                ? payload.condonationPaid !== undefined
                    ? Boolean(payload.condonationPaid)
                    : Boolean(existing?.condonationPaid)
                : false;
            const condonationPaidAmount = condonationEnabled
                ? payload.condonationPaidAmount !== undefined &&
                  payload.condonationPaidAmount !== null &&
                  payload.condonationPaidAmount !== ''
                    ? Number(payload.condonationPaidAmount)
                    : existing?.condonationPaidAmount ?? null
                : null;
            let condonationRemarks = condonationEnabled
                ? payload.condonationRemarks !== undefined
                    ? (payload.condonationRemarks ? String(payload.condonationRemarks).trim() : null)
                    : existing?.condonationRemarks ?? null
                : null;
            if (
                condonationEnabled &&
                condonationPaid &&
                condonationAmount != null &&
                condonationPaidAmount != null &&
                Number(condonationPaidAmount) < Number(condonationAmount) &&
                !condonationRemarks
            ) {
                throw AppError.badRequest(
                    `Remarks are mandatory for ${pinNo || admissionNumber || `student #${studentId}`} when paid amount is less than condonation amount.`,
                );
            }
            if (condonationRemarks && updatedBy && !condonationRemarks.includes(`— by ${updatedBy}`)) {
                condonationRemarks = `${condonationRemarks} — by ${updatedBy}`;
            }
            const editedAttendancePercentage =
                payload.editedAttendancePercentage !== undefined
                    ? (payload.editedAttendancePercentage !== null && String(payload.editedAttendancePercentage).trim() !== ''
                        ? Number(payload.editedAttendancePercentage)
                        : null)
                    : (existing?.editedAttendancePercentage ?? null);

            let sdmsPermitDate = null;
            if (sdmsRow?.studentData) {
                try {
                    const parsed = JSON.parse(sdmsRow.studentData);
                    sdmsPermitDate = parsed.permit_ending_date || parsed['Permit Ending Date'] || null;
                }
                catch {
                    // ignore
                }
            }

            const normalizedFee = String(sdmsRow?.feeStatus ?? payload.feeStatus ?? '').trim().toLowerCase();
            const permitEndingDate = sdmsPermitDate || (payload.permitEndingDate ? String(payload.permitEndingDate).trim() : null);
            let eligibilityStatus = 'blocked';
            if (payload.eligibilityStatus === 'detained' || payload.isDetained) {
                eligibilityStatus = 'detained';
            }
            else if (condonationEnabled && condonationAmount != null && Number(condonationAmount) > 0 && !condonationPaid) {
                eligibilityStatus = 'blocked';
            }
            else if (normalizedFee === 'no due') {
                eligibilityStatus = 'eligible';
            }
            else if (normalizedFee === 'permitted') {
                eligibilityStatus = !permitEndingDate || permitEndingDate >= today ? 'eligible' : 'blocked';
            }

            if (existing) {
                existing.studentId = studentId ?? existing.studentId;
                existing.academicYearId = academicYearId ?? existing.academicYearId;
                existing.academicYearLabel = academicYearLabel ?? existing.academicYearLabel;
                existing.semester = semester ?? existing.semester;
                existing.pinNo = pinNo ?? existing.pinNo;
                existing.admissionNumber = admissionNumber ?? existing.admissionNumber;
                existing.condonationEnabled = condonationEnabled;
                existing.condonationAmount = condonationAmount;
                existing.condonationPaid = condonationPaid;
                existing.condonationPaidAmount = condonationPaidAmount;
                existing.condonationRemarks = condonationRemarks;
                existing.editedAttendancePercentage = editedAttendancePercentage;
                existing.eligibilityStatus = eligibilityStatus;
                existing.updatedBy = updatedBy;
                toSave.push(existing);
            }
            else {
                toSave.push(
                    this.dueOverrideRepo.create({
                        studentId,
                        academicYearId,
                        academicYearLabel,
                        semester,
                        pinNo,
                        admissionNumber,
                        condonationEnabled,
                        condonationAmount,
                        condonationPaid,
                        condonationPaidAmount,
                        condonationRemarks,
                        editedAttendancePercentage,
                        eligibilityStatus,
                        updatedBy,
                    }),
                );
            }
        }

        const saved = [];
        for (let i = 0; i < toSave.length; i += 200) {
            const chunk = toSave.slice(i, i + 200);
            const res = await this.dueOverrideRepo.save(chunk);
            saved.push(...res);
        }
        return saved;
    }

    async evaluateStudentDueClearance(student) {
        const asOf = new Date().toISOString().slice(0, 10);
        const studentId = student?.id ? Number(student.id) : null;
        const pinNo = String(student?.pinNo || student?.rollNumber || '').trim() || null;
        const admissionNumber = String(student?.admissionNumber || '').trim() || null;

        let sdmsStudent = null;
        if (studentId) {
            sdmsStudent = await this.studentRepo.findOne({
                where: { id: studentId },
                select: ['id', 'pinNo', 'admissionNumber', 'feeStatus', 'studentData'],
            });
        }
        if (!sdmsStudent && pinNo) {
            sdmsStudent = await this.studentRepo.findOne({
                where: { pinNo },
                select: ['id', 'pinNo', 'admissionNumber', 'feeStatus', 'studentData'],
            });
        }
        if (!sdmsStudent && admissionNumber) {
            sdmsStudent = await this.studentRepo.findOne({
                where: { admissionNumber },
                select: ['id', 'pinNo', 'admissionNumber', 'feeStatus', 'studentData'],
            });
        }

        let sdmsPermitDate = null;
        let sdmsPermitRemarks = null;
        if (sdmsStudent?.studentData) {
            try {
                const parsed = JSON.parse(sdmsStudent.studentData);
                sdmsPermitDate = parsed.permit_ending_date || parsed['Permit Ending Date'] || null;
                sdmsPermitRemarks = parsed.permit_remarks || parsed['Permit Remarks'] || null;
            }
            catch {
                // ignore malformed student_data
            }
        }

        let override = null;
        if (this.dueOverrideRepo) {
            await this.ensureDueOverrideTable();
            const lookupId = sdmsStudent?.id ?? studentId;
            const lookupPin = sdmsStudent?.pinNo ?? pinNo;
            const lookupAdm = sdmsStudent?.admissionNumber ?? admissionNumber;
            if (lookupId) {
                override = await this.dueOverrideRepo.findOne({ where: { studentId: lookupId } });
            }
            if (!override && lookupPin) {
                override = await this.dueOverrideRepo.findOne({ where: { pinNo: lookupPin } });
            }
            if (!override && lookupAdm) {
                override = await this.dueOverrideRepo.findOne({ where: { admissionNumber: lookupAdm } });
            }
        }

        // 0) Check Detained status first
        if (override?.eligibilityStatus === 'detained') {
            return {
                blocked: true,
                canApply: false,
                asOfDate: asOf,
                totalDue: 0,
                currency: 'INR',
                byHead: [],
                byTerm: [],
                message: 'Student is marked Detained due to attendance shortage in Dues & Condonations.',
                verification: { matched: true, notes: ['due_management_detained'] },
                skipped: false,
            };
        }

        // 1) Check Condonation first: if enabled with amount > 0 and Not Paid => Blocked
        if (
            override?.condonationEnabled &&
            override.condonationAmount !== null &&
            override.condonationAmount !== undefined &&
            Number(override.condonationAmount) > 0 &&
            !override.condonationPaid
        ) {
            const amt = Number(override.condonationAmount);
            return {
                blocked: true,
                canApply: false,
                asOfDate: asOf,
                totalDue: amt,
                currency: 'INR',
                byHead: [{ feeHeadId: 0, feeHeadName: 'Condonation Fee (Not Paid)', due: amt }],
                byTerm: [],
                message: `Condonation fee of ₹${amt.toLocaleString('en-IN')} is Not Paid. Mark Paid in Due Management before applying.`,
                verification: { matched: true, notes: ['due_management_condonation_unpaid'] },
                skipped: false,
            };
        }

        // 2) Check SDMS Fee Status directly
        const effectiveStatus = String(sdmsStudent?.feeStatus ?? '')
            .trim()
            .toLowerCase();
        const effectivePermitDate = sdmsPermitDate;
        const effectivePermitRemarks = sdmsPermitRemarks;

        if (effectiveStatus === 'no due') {
            return {
                blocked: false,
                canApply: true,
                asOfDate: asOf,
                totalDue: 0,
                currency: 'INR',
                byHead: [],
                byTerm: [],
                message: 'No overdue fee dues (Due Management: No Due).',
                verification: { matched: true, notes: ['due_management_no_due'] },
                skipped: false,
            };
        }

        if (effectiveStatus === 'permitted') {
            const isExpired = Boolean(effectivePermitDate && effectivePermitDate < asOf);
            if (!isExpired) {
                return {
                    blocked: false,
                    canApply: true,
                    asOfDate: asOf,
                    totalDue: 0,
                    currency: 'INR',
                    byHead: [],
                    byTerm: [],
                    message: effectivePermitDate
                        ? `Permitted until ${effectivePermitDate}${effectivePermitRemarks ? ` (${effectivePermitRemarks})` : ''}.`
                        : 'Permitted in Due Management.',
                    verification: { matched: true, notes: ['due_management_permitted'] },
                    skipped: false,
                };
            }
            return {
                blocked: true,
                canApply: false,
                asOfDate: asOf,
                totalDue: 0,
                currency: 'INR',
                byHead: [],
                byTerm: [],
                message: `Fee permit expired on ${effectivePermitDate}. Update Permit or mark No Due in Due Management.`,
                verification: { matched: true, notes: ['due_management_permit_expired'] },
                skipped: false,
            };
        }

        const statusLabel = effectiveStatus ? effectiveStatus.toUpperCase() : 'DUE';
        return {
            blocked: true,
            canApply: false,
            asOfDate: asOf,
            totalDue: 0,
            currency: 'INR',
            byHead: [],
            byTerm: [],
            message: `Student fee status in Due Management is ${statusLabel}. Clear dues or mark Permitted in Due Management before applying.`,
            verification: { matched: true, notes: [`due_management_${effectiveStatus || 'due'}`] },
            skipped: false,
        };
    }

    async ensureCondonationConfigTable() {
        if (this._condonationConfigTableEnsured || !this.dataSource)
            return;
        await this.dataSource.query(`
            CREATE TABLE IF NOT EXISTS due_condonation_configs (
                id INT AUTO_INCREMENT PRIMARY KEY,
                college_id INT NOT NULL,
                college_name VARCHAR(255) NULL,
                academic_year_id INT NOT NULL,
                academic_year_label VARCHAR(32) NULL,
                slabs_json LONGTEXT NOT NULL,
                mark_below_min_as_detained TINYINT(1) NOT NULL DEFAULT 0,
                detained_threshold DECIMAL(5,2) NULL,
                updated_by VARCHAR(180) NULL,
                created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
                UNIQUE KEY UQ_due_condonation_college_ay (college_id, academic_year_id)
            )
        `);
        const cols = await this.dataSource.query('SHOW COLUMNS FROM due_condonation_configs');
        const colNames = new Set(cols.map((c) => c.Field));
        if (!colNames.has('academic_year_id')) {
            await this.dataSource.query('ALTER TABLE due_condonation_configs ADD COLUMN academic_year_id INT NULL AFTER college_id');
        }
        if (!colNames.has('academic_year_label')) {
            await this.dataSource.query('ALTER TABLE due_condonation_configs ADD COLUMN academic_year_label VARCHAR(32) NULL AFTER academic_year_id');
        }
        // Backfill college_id or academic_year_id for any legacy rows
        await this.dataSource.query(`
            UPDATE due_condonation_configs c
            LEFT JOIN colleges col
              ON LOWER(TRIM(col.name)) COLLATE utf8mb4_unicode_ci = LOWER(TRIM(c.college_name)) COLLATE utf8mb4_unicode_ci
            SET c.college_id = col.id
            WHERE (c.college_id IS NULL OR c.college_id = 0) AND col.id IS NOT NULL
        `);
        const activeYears = await this.listAcademicYears(true);
        const fallbackYear = activeYears[0] || (await this.listAcademicYears(false))[0];
        if (fallbackYear) {
            await this.dataSource.query(
                `UPDATE due_condonation_configs SET academic_year_id = ?, academic_year_label = COALESCE(academic_year_label, ?) WHERE academic_year_id IS NULL OR academic_year_id = 0`,
                [fallbackYear.id, fallbackYear.yearLabel],
            );
        }
        const indexes = await this.dataSource.query('SHOW INDEX FROM due_condonation_configs');
        const indexNames = new Set(indexes.map((idx) => idx.Key_name));
        if (indexNames.has('UQ_due_condonation_college')) {
            await this.dataSource.query('ALTER TABLE due_condonation_configs DROP INDEX UQ_due_condonation_college');
        }
        if (!indexNames.has('UQ_due_condonation_college_ay')) {
            await this.dataSource.query('ALTER TABLE due_condonation_configs ADD UNIQUE KEY UQ_due_condonation_college_ay (college_id, academic_year_id)');
        }
        this._condonationConfigTableEnsured = true;
    }

    _mapCondonationConfigRow(row) {
        let slabs = [];
        try {
            const parsed = JSON.parse(row.slabs_json || '[]');
            if (Array.isArray(parsed)) {
                slabs = parsed
                    .map((s) => ({
                        minPercent: Number(s.minPercent),
                        maxPercent: Number(s.maxPercent),
                        amount: Number(s.amount),
                    }))
                    .filter(
                        (s) =>
                            Number.isFinite(s.minPercent) &&
                            Number.isFinite(s.maxPercent) &&
                            Number.isFinite(s.amount),
                    )
                    .sort((a, b) => b.minPercent - a.minPercent);
            }
        } catch {
            slabs = [];
        }
        return {
            id: row.id,
            collegeId: row.college_id != null ? Number(row.college_id) : null,
            collegeName: row.resolved_college_name || row.college_name || '',
            academicYearId: row.academic_year_id != null ? Number(row.academic_year_id) : null,
            academicYearLabel: row.resolved_year_label || row.academic_year_label || null,
            slabs,
            markBelowMinAsDetained: Boolean(row.mark_below_min_as_detained),
            detainedThreshold:
                row.detained_threshold != null ? Number(row.detained_threshold) : null,
            updatedBy: row.updated_by || null,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }

    async listCondonationConfigs(filters = {}) {
        if (!this.dataSource) return [];
        await this.ensureCondonationConfigTable();
        const where = [];
        const params = [];
        if (filters.academicYearId != null && Number.isFinite(Number(filters.academicYearId))) {
            where.push('c.academic_year_id = ?');
            params.push(Number(filters.academicYearId));
        }
        const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
        const rows = await this.dataSource.query(
            `
            SELECT c.*,
                   col.name AS resolved_college_name,
                   ay.year_label AS resolved_year_label
            FROM due_condonation_configs c
            LEFT JOIN colleges col ON col.id = c.college_id
            LEFT JOIN academic_years ay ON ay.id = c.academic_year_id
            ${whereSql}
            ORDER BY COALESCE(col.name, c.college_name) ASC, ay.year_label DESC
            `,
            params,
        );
        return rows.map((row) => this._mapCondonationConfigRow(row));
    }

    async saveCondonationConfig(payload = {}, user = null) {
        if (!this.dataSource) {
            throw AppError.badRequest('Student database not configured');
        }
        await this.ensureCondonationConfigTable();
        let collegeId =
            payload.collegeId !== undefined && payload.collegeId !== null && payload.collegeId !== ''
                ? Number(payload.collegeId)
                : null;
        let collegeName = payload.collegeName ? String(payload.collegeName).trim() : '';

        if (!collegeId && collegeName) {
            const collegeEntity = await this.collegeRepo.findOne({
                where: { name: collegeName },
                select: ['id', 'name'],
            });
            if (collegeEntity) {
                collegeId = Number(collegeEntity.id);
                collegeName = collegeEntity.name;
            }
        } else if (collegeId && !collegeName) {
            const collegeEntity = await this.collegeRepo.findOne({
                where: { id: collegeId },
                select: ['id', 'name'],
            });
            if (collegeEntity) {
                collegeName = collegeEntity.name;
            }
        }
        if (!collegeId || !Number.isInteger(collegeId)) {
            throw AppError.badRequest('collegeId is required');
        }

        const academicYearId =
            payload.academicYearId !== undefined && payload.academicYearId !== null && payload.academicYearId !== ''
                ? Number(payload.academicYearId)
                : null;
        if (!academicYearId || !Number.isInteger(academicYearId)) {
            throw AppError.badRequest('academicYearId is required');
        }
        let academicYearLabel = payload.academicYearLabel ? String(payload.academicYearLabel).trim() : null;
        if (!academicYearLabel) {
            const ay = await this.academicYearRepo.findOne({
                where: { id: academicYearId },
                select: ['id', 'yearLabel'],
            });
            academicYearLabel = ay ? ay.yearLabel : null;
        }

        const rawSlabs = Array.isArray(payload.slabs) ? payload.slabs : [];
        const normalizedSlabs = rawSlabs.map((slab, idx) => {
            const minPercent = Number(slab?.minPercent);
            const maxPercent = Number(slab?.maxPercent);
            const amount = Number(slab?.amount);
            if (!Number.isFinite(minPercent) || minPercent < 0 || minPercent > 100) {
                throw AppError.badRequest(`Slab #${idx + 1}: minPercent must be between 0 and 100`);
            }
            if (!Number.isFinite(maxPercent) || maxPercent <= minPercent || maxPercent > 100) {
                throw AppError.badRequest(`Slab #${idx + 1}: maxPercent must be greater than minPercent and at most 100`);
            }
            if (!Number.isFinite(amount) || amount < 0) {
                throw AppError.badRequest(`Slab #${idx + 1}: amount must be 0 or greater`);
            }
            return {
                minPercent: Math.round(minPercent * 100) / 100,
                maxPercent: Math.round(maxPercent * 100) / 100,
                amount: Math.round(amount * 100) / 100,
            };
        });
        normalizedSlabs.sort((a, b) => b.minPercent - a.minPercent);

        const markBelowMinAsDetained = Boolean(payload.markBelowMinAsDetained);
        let detainedThreshold = null;
        if (
            payload.detainedThreshold !== undefined &&
            payload.detainedThreshold !== null &&
            String(payload.detainedThreshold).trim() !== ''
        ) {
            const val = Number(payload.detainedThreshold);
            if (!Number.isFinite(val) || val < 0 || val > 100) {
                throw AppError.badRequest('detainedThreshold must be between 0 and 100');
            }
            detainedThreshold = Math.round(val * 100) / 100;
        } else if (markBelowMinAsDetained && normalizedSlabs.length > 0) {
            detainedThreshold = normalizedSlabs[normalizedSlabs.length - 1].minPercent;
        }

        const updatedBy =
            user?.fullName || user?.name || user?.email || user?.username || null;

        await this.dataSource.query(
            `
            INSERT INTO due_condonation_configs
                (college_id, college_name, academic_year_id, academic_year_label, slabs_json, mark_below_min_as_detained, detained_threshold, updated_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON DUPLICATE KEY UPDATE
                college_name = VALUES(college_name),
                academic_year_label = VALUES(academic_year_label),
                slabs_json = VALUES(slabs_json),
                mark_below_min_as_detained = VALUES(mark_below_min_as_detained),
                detained_threshold = VALUES(detained_threshold),
                updated_by = VALUES(updated_by)
            `,
            [
                collegeId,
                collegeName || null,
                academicYearId,
                academicYearLabel,
                JSON.stringify(normalizedSlabs),
                markBelowMinAsDetained ? 1 : 0,
                detainedThreshold,
                updatedBy,
            ],
        );

        const rows = await this.dataSource.query(
            `
            SELECT c.*,
                   col.name AS resolved_college_name,
                   ay.year_label AS resolved_year_label
            FROM due_condonation_configs c
            LEFT JOIN colleges col ON col.id = c.college_id
            LEFT JOIN academic_years ay ON ay.id = c.academic_year_id
            WHERE c.college_id = ? AND c.academic_year_id = ?
            LIMIT 1
            `,
            [collegeId, academicYearId],
        );
        return rows[0] ? this._mapCondonationConfigRow(rows[0]) : null;
    }

    async deleteCondonationConfig(collegeId, academicYearId) {
        if (!this.dataSource) {
            throw AppError.badRequest('Student database not configured');
        }
        await this.ensureCondonationConfigTable();
        const cid = Number(collegeId);
        const ayId = Number(academicYearId);
        if (!Number.isInteger(cid) || !Number.isInteger(ayId)) {
            throw AppError.badRequest('Valid collegeId and academicYearId are required');
        }
        await this.dataSource.query(
            'DELETE FROM due_condonation_configs WHERE college_id = ? AND academic_year_id = ?',
            [cid, ayId],
        );
        return { deleted: true, collegeId: cid, academicYearId: ayId };
    }
}
function createSdmsService(dataSource) {
    return new SdmsService(dataSource.getRepository(SdmsCollege), dataSource.getRepository(SdmsCourse), dataSource.getRepository(SdmsCourseBranch), dataSource.getRepository(SdmsAcademicYear), dataSource.getRepository(SdmsBranchAcademicYear), dataSource.getRepository(SdmsSemester), dataSource.getRepository(SdmsStudent), dataSource.getRepository(SdmsStudentSection), dataSource.getRepository(SdmsStudentCredentials), dataSource, dataSource.getRepository(DueManagementOverride));
}

module.exports = { createSdmsService };
