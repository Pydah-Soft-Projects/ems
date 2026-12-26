'use strict';

const { Router } = require('express');
const { asyncHandler } = require('../common/asyncHandler');
const { requireStaff, requirePrivilege } = require('../middleware/auth');

function parseId(value) {
  return parseInt(value, 10);
}

function parseOptionalInt(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const n = parseInt(String(value), 10);
  return Number.isNaN(n) ? undefined : n;
}

function parseBool(value, defaultValue = true) {
  if (value === undefined || value === null || value === '') return defaultValue;
  return String(value).toLowerCase() !== 'false';
}

function createSdmsRoutes(services) {
  const router = Router();
  router.use(requireStaff);
  const sdms = services.sdms;

  router.get(
    '/status',
    requirePrivilege('organization:read', 'students:read'),
    asyncHandler(async (_req, res) => {
      res.json(await sdms.getStatus());
    }),
  );
  router.get(
    '/colleges',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      let colleges = await sdms.listColleges(parseBool(req.query.activeOnly));
      if (
        !req.user?.isSuperAdmin &&
        Array.isArray(req.user?.collegeIds) &&
        req.user.collegeIds.length > 0 &&
        req.query.unscoped !== 'true'
      ) {
        const allowed = new Set(req.user.collegeIds.map(Number));
        colleges = colleges.filter((c) => allowed.has(Number(c.id)));
      }
      res.json(colleges);
    }),
  );
  router.get(
    '/colleges/:id',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      const collegeId = parseId(req.params.id);
      if (
        !req.user?.isSuperAdmin &&
        Array.isArray(req.user?.collegeIds) &&
        req.user.collegeIds.length > 0
      ) {
        const allowed = new Set(req.user.collegeIds.map(Number));
        if (!allowed.has(collegeId)) {
          return res.status(403).json({ message: 'Access denied to this college' });
        }
      }
      res.json(await sdms.getCollege(collegeId));
    }),
  );
  router.get(
    '/colleges/:id/courses',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      const collegeId = parseId(req.params.id);
      if (
        !req.user?.isSuperAdmin &&
        Array.isArray(req.user?.collegeIds) &&
        req.user.collegeIds.length > 0
      ) {
        const allowed = new Set(req.user.collegeIds.map(Number));
        if (!allowed.has(collegeId)) {
          return res.json([]);
        }
      }
      let courses = await sdms.listCourses(
        collegeId,
        parseBool(req.query.activeOnly),
      );
      if (
        !req.user?.isSuperAdmin &&
        Array.isArray(req.user?.courseIds) &&
        req.user.courseIds.length > 0
      ) {
        const allowedCourses = new Set(req.user.courseIds.map(Number));
        courses = courses.filter((c) => allowedCourses.has(Number(c.id)));
      }
      res.json(courses);
    }),
  );
  router.get(
    '/courses/:id',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      res.json(await sdms.getCourse(parseId(req.params.id)));
    }),
  );
  router.get(
    '/courses/:id/branches',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      const courseId = parseId(req.params.id);
      if (
        !req.user?.isSuperAdmin &&
        Array.isArray(req.user?.courseIds) &&
        req.user.courseIds.length > 0
      ) {
        const allowedCourses = new Set(req.user.courseIds.map(Number));
        if (!allowedCourses.has(courseId)) {
          return res.json([]);
        }
      }
      let branches = await sdms.listBranches(
        courseId,
        parseBool(req.query.activeOnly),
      );
      if (
        !req.user?.isSuperAdmin &&
        Array.isArray(req.user?.branchIds) &&
        req.user.branchIds.length > 0
      ) {
        const allowedBranches = new Set(req.user.branchIds.map(Number));
        branches = branches.filter((b) => allowedBranches.has(Number(b.id)));
      }
      res.json(branches);
    }),
  );
  router.get(
    '/branches/:id',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      res.json(await sdms.getBranch(parseId(req.params.id)));
    }),
  );
  router.get(
    '/branches/:id/academic-years',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      res.json(await sdms.listBranchAcademicYears(parseId(req.params.id)));
    }),
  );
  router.get(
    '/branches/:id/year-semesters',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      res.json(await sdms.getBranchYearSemesters(parseId(req.params.id)));
    }),
  );
  router.get(
    '/branches/:id/sections',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      res.json(
        await sdms.listBranchSections(parseId(req.params.id), req.query.batch),
      );
    }),
  );
  router.get(
    '/academic-years',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      res.json(await sdms.listAcademicYears(parseBool(req.query.activeOnly)));
    }),
  );
  router.get(
    '/batches',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      res.json(
        await sdms.listBatches({
          collegeId: parseOptionalInt(req.query.collegeId),
          courseId: parseOptionalInt(req.query.courseId),
          branchId: parseOptionalInt(req.query.branchId),
        }),
      );
    }),
  );
  router.get(
    '/semesters',
    requirePrivilege('organization:read'),
    asyncHandler(async (req, res) => {
      res.json(
        await sdms.listSemesters({
          collegeId: parseOptionalInt(req.query.collegeId),
          courseId: parseOptionalInt(req.query.courseId),
          academicYearId: parseOptionalInt(req.query.academicYearId),
          batch: req.query.batch,
          yearOfStudy: parseOptionalInt(req.query.yearOfStudy),
        }),
      );
    }),
  );
  router.get(
    '/student-sections',
    requirePrivilege('organization:read', 'students:read'),
    asyncHandler(async (req, res) => {
      res.json(
        await sdms.listStudentSections({
          branchId: parseOptionalInt(req.query.branchId),
          batch: req.query.batch,
          sectionName: req.query.sectionName,
        }),
      );
    }),
  );
  router.get(
    '/students',
    requirePrivilege('students:read', 'due_management:read', 'due_management:write'),
    asyncHandler(async (req, res) => {
      const user = req.user;
      let targetCollege = req.query.college;
      let targetColleges = undefined;
      let targetCourse = req.query.course;
      let targetCourses = undefined;
      let targetBranch = req.query.branch;
      let targetBranches = undefined;

      let allowedColleges = [];
      let allowedCourses = [];
      let allowedBranches = [];

      if (!user?.isSuperAdmin) {
        allowedColleges = Array.isArray(user?.collegeNames)
          ? user.collegeNames.filter(Boolean)
          : [];
        if (
          allowedColleges.length === 0 &&
          Array.isArray(user?.collegeIds) &&
          user.collegeIds.length > 0
        ) {
          const idSet = new Set(user.collegeIds.map(Number));
          const allColleges = await sdms.listColleges(false);
          allowedColleges = allColleges
            .filter((c) => idSet.has(Number(c.id)))
            .map((c) => c.name)
            .filter(Boolean);
        }
        if (allowedColleges.length > 0) {
          const allowedLower = new Set(
            allowedColleges.map((n) => String(n).trim().toLowerCase()),
          );
          if (targetCollege) {
            if (!allowedLower.has(String(targetCollege).trim().toLowerCase())) {
              return res.json({ items: [], total: 0, page: 1, limit: 50, totalPages: 0 });
            }
          } else {
            targetColleges = allowedColleges;
          }
        }

        allowedCourses = Array.isArray(user?.courseNames)
          ? user.courseNames.filter(Boolean)
          : [];
        if (
          allowedCourses.length === 0 &&
          Array.isArray(user?.courseIds) &&
          user.courseIds.length > 0
        ) {
          const idSet = new Set(user.courseIds.map(Number));
          const allCourses = await sdms.listCourses(undefined, false);
          allowedCourses = allCourses
            .filter((c) => idSet.has(Number(c.id)))
            .map((c) => c.name)
            .filter(Boolean);
        }
        if (allowedCourses.length > 0) {
          const allowedLower = new Set(
            allowedCourses.map((n) => String(n).trim().toLowerCase()),
          );
          if (targetCourse) {
            if (!allowedLower.has(String(targetCourse).trim().toLowerCase())) {
              return res.json({ items: [], total: 0, page: 1, limit: 50, totalPages: 0 });
            }
          } else {
            targetCourses = allowedCourses;
          }
        }

        allowedBranches = Array.isArray(user?.branchNames)
          ? user.branchNames.filter(Boolean)
          : [];
        if (
          allowedBranches.length === 0 &&
          Array.isArray(user?.branchIds) &&
          user.branchIds.length > 0
        ) {
          const idSet = new Set(user.branchIds.map(Number));
          const allBranches = await sdms.listBranches(undefined, false);
          allowedBranches = allBranches
            .filter((b) => idSet.has(Number(b.id)))
            .map((b) => b.name)
            .filter(Boolean);
        }
        if (allowedBranches.length > 0) {
          const allowedLower = new Set(
            allowedBranches.map((n) => String(n).trim().toLowerCase()),
          );
          if (targetBranch) {
            if (!allowedLower.has(String(targetBranch).trim().toLowerCase())) {
              return res.json({ items: [], total: 0, page: 1, limit: 50, totalPages: 0 });
            }
          } else {
            targetBranches = allowedBranches;
          }
        }
      }

      res.json(
        await sdms.listStudents({
          college: targetCollege,
          colleges: targetColleges,
          allowedColleges: allowedColleges.length > 0 ? allowedColleges : undefined,
          course: targetCourse,
          courses: targetCourses,
          allowedCourses: allowedCourses.length > 0 ? allowedCourses : undefined,
          branch: targetBranch,
          branches: targetBranches,
          allowedBranches: allowedBranches.length > 0 ? allowedBranches : undefined,
          batch: req.query.batch,
          academicYear: req.query.academicYear,
          currentYear: parseOptionalInt(req.query.currentYear),
          currentSemester: parseOptionalInt(req.query.currentSemester),
          section: req.query.section,
          admissionNumber: req.query.admissionNumber,
          pinNo: req.query.pinNo,
          feeStatus: req.query.feeStatus,
          excludeAdmissionCancelled: req.query.excludeAdmissionCancelled === 'true',
          includeAttendance: req.query.includeAttendance === 'true',
          useAcademicYearBatch: req.query.useAcademicYearBatch === 'true',
          search: req.query.search,
          page: parseOptionalInt(req.query.page),
          limit: parseOptionalInt(req.query.limit),
        }),
      );
    }),
  );
  router.get(
    '/students/:id',
    requirePrivilege('students:read'),
    asyncHandler(async (req, res) => {
      res.json(await sdms.getStudent(parseId(req.params.id)));
    }),
  );
  router.get(
    '/due-overrides',
    requirePrivilege('due_management:read', 'due_management:write', 'fees:read', 'students:read'),
    asyncHandler(async (req, res) => {
      res.json(
        await sdms.listDueOverrides({
          academicYearId: parseOptionalInt(req.query.academicYearId),
          semester: parseOptionalInt(req.query.semester),
        }),
      );
    }),
  );
  router.put(
    '/due-overrides/student',
    requirePrivilege('due_management:write', 'fees:collect'),
    asyncHandler(async (req, res) => {
      res.json(await sdms.saveDueOverride(req.body, req.user));
    }),
  );
  router.post(
    '/due-overrides/bulk',
    requirePrivilege('due_management:write', 'fees:collect'),
    asyncHandler(async (req, res) => {
      res.json(await sdms.saveDueOverridesBulk(req.body?.items, req.user));
    }),
  );
  router.get(
    '/condonation-configs',
    requirePrivilege('due_management:read', 'due_management:write', 'fees:read', 'students:read'),
    asyncHandler(async (req, res) => {
      res.json(
        await sdms.listCondonationConfigs({
          academicYearId: parseOptionalInt(req.query.academicYearId),
        }),
      );
    }),
  );
  router.put(
    '/condonation-configs',
    requirePrivilege('due_management:write', 'fees:collect'),
    asyncHandler(async (req, res) => {
      res.json(await sdms.saveCondonationConfig(req.body, req.user));
    }),
  );
  router.delete(
    '/condonation-configs/:collegeId/:academicYearId',
    requirePrivilege('due_management:write', 'fees:collect'),
    asyncHandler(async (req, res) => {
      res.json(
        await sdms.deleteCondonationConfig(
          parseId(req.params.collegeId),
          parseId(req.params.academicYearId),
        ),
      );
    }),
  );
  router.get(
    '/events',
    requirePrivilege('exams:read'),
    asyncHandler(async (req, res) => {
      res.json(
        await sdms.listEvents({
          from: req.query.from,
          to: req.query.to,
          targetCollege: req.query.targetCollege,
          targetCourse: req.query.targetCourse,
          targetBranch: req.query.targetBranch,
          targetBatch: req.query.targetBatch,
          targetYear: req.query.targetYear,
          targetSemester: req.query.targetSemester,
        }),
      );
    }),
  );
  router.post(
    '/events/sync',
    requirePrivilege('exams:write', 'exams:read'),
    asyncHandler(async (req, res) => {
      if (services.exam && typeof services.exam.syncEventsForPublishedExams === 'function') {
        const result = await services.exam.syncEventsForPublishedExams(req.user);
        res.json({ success: true, ...result });
      } else {
        res.json({ success: false, message: 'Exam service unavailable' });
      }
    }),
  );
  return router;
}

module.exports = { createSdmsRoutes };
