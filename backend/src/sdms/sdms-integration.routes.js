'use strict';

const { Router } = require('express');
const { config } = require('../config');
const { asyncHandler } = require('../common/asyncHandler');
const { AppError } = require('../common/errors');

function normalizeExamType(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return normalized || undefined;
}

function requireSdmsApiKey(req, _res, next) {
  const configuredKey = String(
    config.sdmsIntegration?.apiKey || process.env.SDMS_API_KEY || '',
  ).trim();
  if (!configuredKey) {
    return next(
      AppError.serviceUnavailable(
        'SDMS_API_KEY is not configured on EMS backend.',
      ),
    );
  }

  const headerKey = String(req.headers['x-api-key'] || '').trim();
  const authHeader = String(req.headers.authorization || '').trim();
  const bearerKey = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : '';

  const provided = headerKey || bearerKey;
  if (!provided || provided !== configuredKey) {
    return next(AppError.unauthorized('Invalid or missing SDMS API key'));
  }

  return next();
}

function createSdmsIntegrationRoutes(services) {
  const router = Router();
  router.use(requireSdmsApiKey);

  /**
   * GET /api/sdms-integration/students/:identifier/exams-and-fees
   * identifier: student PIN / rollNumber, admissionNumber, or numeric studentId.
   * Optional query: ?asOf=YYYY-MM-DD
   */
  router.get(
    '/students/:identifier/exams-and-fees',
    asyncHandler(async (req, res) => {
      const asOf = req.query.asOf ? String(req.query.asOf) : undefined;
      res.json(
        await services.exam.getStudentExamsAndFeesForSdms(
          decodeURIComponent(String(req.params.identifier)),
          { asOf },
        ),
      );
    }),
  );

  /**
   * GET /api/sdms-integration/students/:identifier/exams/:examId/fee-preview
   * Optional query: ?subjectIds=1,2,3&examType=REGULAR|SUPPLY&asOf=YYYY-MM-DD
   */
  router.get(
    '/students/:identifier/exams/:examId/fee-preview',
    asyncHandler(async (req, res) => {
      const examId = parseInt(String(req.params.examId), 10);
      if (!examId) {
        throw AppError.badRequest('Invalid examId');
      }
      const subjectIdsRaw = req.query.subjectIds
        ? String(req.query.subjectIds)
        : '';
      const subjectIds = subjectIdsRaw
        ? subjectIdsRaw
            .split(',')
            .map((v) => parseInt(v.trim(), 10))
            .filter((n) => Number.isFinite(n) && n > 0)
        : undefined;
      const examType = req.query.examType
        ? normalizeExamType(req.query.examType)
        : undefined;
      const asOf = req.query.asOf ? String(req.query.asOf) : undefined;

      res.json(
        await services.exam.getStudentExamFeePreviewForSdms(
          decodeURIComponent(String(req.params.identifier)),
          examId,
          { subjectIds, examType, asOf },
        ),
      );
    }),
  );

  /**
   * POST /api/sdms-integration/students/:identifier/exams/:examId/apply
   * Body: { examType?, selectedSubjectIds?, declarationAccepted?, consentAccepted? }
   */
  router.post(
    '/students/:identifier/exams/:examId/apply',
    asyncHandler(async (req, res) => {
      const examId = parseInt(String(req.params.examId), 10);
      if (!examId) {
        throw AppError.badRequest('Invalid examId');
      }
      const selectedSubjectIds = Array.isArray(req.body?.selectedSubjectIds)
        ? req.body.selectedSubjectIds
            .map((n) => parseInt(String(n), 10))
            .filter((n) => Number.isFinite(n) && n > 0)
        : undefined;
      const examType = req.body?.examType
        ? normalizeExamType(req.body.examType)
        : undefined;
      res.status(201).json(
        await services.exam.applyForExamFromSdms(
          decodeURIComponent(String(req.params.identifier)),
          examId,
          {
            examType,
            selectedSubjectIds,
            declarationAccepted: req.body?.declarationAccepted,
            consentAccepted: req.body?.consentAccepted,
          },
        ),
      );
    }),
  );

  /**
   * POST /api/sdms-integration/students/:identifier/exams/:examId/record-payment
   * Records a completed SDMS/mobile app exam payment in EMS MySQL idempotently.
   */
  router.post(
    '/students/:identifier/exams/:examId/record-payment',
    asyncHandler(async (req, res) => {
      const examId = parseInt(String(req.params.examId), 10);
      if (!examId) {
        throw AppError.badRequest('Invalid examId');
      }
      const examType = req.body?.examType
        ? normalizeExamType(req.body.examType)
        : undefined;

      res.json(
        await services.exam.recordPaymentFromSdms(
          decodeURIComponent(String(req.params.identifier)),
          examId,
          {
            examType,
            amountPaid: req.body?.amountPaid,
            transactionReference: req.body?.transactionReference,
            receiptNumber: req.body?.receiptNumber,
            paymentMethod: req.body?.paymentMethod,
            collectedBy: req.body?.collectedBy,
            mongoTransactionId: req.body?.mongoTransactionId,
            paidAt: req.body?.paidAt,
          },
        ),
      );
    }),
  );

  return router;
}

module.exports = { createSdmsIntegrationRoutes, normalizeExamType };
