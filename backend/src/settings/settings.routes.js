'use strict';

const { Router } = require('express');
const { asyncHandler } = require('../common/asyncHandler');
const { requireStaff, requirePrivilege } = require('../middleware/auth');
const { AppError } = require('../common/errors');

function createSettingsRoutes(services) {
  const router = Router();
  router.use(requireStaff);

  router.get(
    '/payments',
    requirePrivilege('settings:payments'),
    asyncHandler(async (_req, res) => {
      res.json(await services.settings.getPaymentSettingsPublic());
    }),
  );

  router.put(
    '/payments',
    requirePrivilege('settings:payments'),
    asyncHandler(async (req, res) => {
      res.json(await services.settings.updatePaymentSettings(req.body ?? {}));
    }),
  );

  /** Dedicated Canara settings — table: canara_payment_settings (NOT payment_gateway_settings) */
  router.get(
    '/canara',
    requirePrivilege('settings:payments'),
    asyncHandler(async (_req, res) => {
      res.json(await services.canaraSettings.getCanaraSettingsPublic());
    }),
  );

  router.put(
    '/canara',
    requirePrivilege('settings:payments'),
    asyncHandler(async (req, res) => {
      res.json(
        await services.canaraSettings.updateSettings(req.body ?? {}),
      );
    }),
  );

  router.get(
    '/canara/vpas',
    requirePrivilege('settings:payments'),
    asyncHandler(async (_req, res) => {
      res.json(await services.canaraVpas.listVpas());
    }),
  );

  router.post(
    '/canara/vpas',
    requirePrivilege('settings:payments'),
    asyncHandler(async (req, res) => {
      const payload = req.body ?? {};
      console.log('===== Canara VPA route received =====');
      console.log('Route path: /canara/vpas');
      console.log('Incoming payload:', JSON.stringify(payload, null, 2));
      const sid = String(payload.sid || '').trim();
      if (!sid) {
        console.log('Canara VPA create rejected: sid missing');
        throw AppError.badRequest('sid is required');
      }
      console.log('SID present, resolving Canara config...');
      const settings = await services.canaraSettings.getConfig({ requireLive: false });
      console.log('Canara settings resolved from backend config:', JSON.stringify(settings, null, 2));
      const createInput = {
        sid,
        name: payload.name || null,
        mobileNumber: payload.mobileNumber || null,
        additionalNumber: payload.additionalNumber || null,
        usedFor: payload.usedFor || null,
        status: 'PENDING',
      };
      console.log('Calling createVpa with payload:', JSON.stringify(createInput, null, 2));
      const created = await services.canaraVpas.createVpa(createInput);
      console.log('createVpa result:', JSON.stringify(created, null, 2));
      res.status(created?.status === 'FAILED' ? 400 : 201).json({
        created,
        settings,
      });
    }),
  );

  router.post(
    '/canara/vpas/:id/activate',
    requirePrivilege('settings:payments'),
    asyncHandler(async (req, res) => {
      const id = parseInt(String(req.params.id), 10);
      res.json(await services.canaraVpas.setActiveVpa(id));
    }),
  );

  router.post(
    '/canara/vpas/:id/enquire',
    requirePrivilege('settings:payments'),
    asyncHandler(async (req, res) => {
      const id = parseInt(String(req.params.id), 10);
      res.json(await services.canaraVpas.inquireVpa(id));
    }),
  );

  router.delete(
    '/canara/vpas/:id',
    requirePrivilege('settings:payments'),
    asyncHandler(async (req, res) => {
      const id = parseInt(String(req.params.id), 10);
      res.json(await services.canaraVpas.deleteVpa(id));
    }),
  );

  /**
   * Regulation-Based Marks Calculation & Pass Rules Settings (Internal, External & Combo)
   */
  router.get(
    ['/regulation-internals', '/regulation-marks'],
    requirePrivilege(
      'regulations:internals:read',
      'regulations:internals:write',
      'settings:payments',
      'regulations:read',
      'regulations:write',
      'marks:read',
      'marks:upload',
      'internal_exams:read',
      'internal_exams:write',
    ),
    asyncHandler(async (_req, res) => {
      res.json(await services.regulationInternalSettings.getAllSettings());
    }),
  );

  router.get(
    ['/regulation-internals/history', '/regulation-marks/history'],
    requirePrivilege(
      'regulations:internals:read',
      'regulations:internals:write',
      'settings:payments',
      'regulations:read',
      'regulations:write',
      'marks:read',
      'marks:upload',
      'internal_exams:read',
      'internal_exams:write',
    ),
    asyncHandler(async (req, res) => {
      res.json(await services.regulationInternalSettings.getHistory(req.query));
    }),
  );

  router.get(
    [
      '/regulation-internals/history/:regulationIdOrCode',
      '/regulation-marks/history/:regulationIdOrCode',
    ],
    requirePrivilege(
      'regulations:internals:read',
      'regulations:internals:write',
      'settings:payments',
      'regulations:read',
      'regulations:write',
      'marks:read',
      'marks:upload',
      'internal_exams:read',
      'internal_exams:write',
    ),
    asyncHandler(async (req, res) => {
      const { regulationIdOrCode } = req.params;
      res.json(
        await services.regulationInternalSettings.getHistoryForRegulation(
          regulationIdOrCode,
        ),
      );
    }),
  );

  router.get(
    ['/regulation-internals/:regulationIdOrCode', '/regulation-marks/:regulationIdOrCode'],
    requirePrivilege(
      'regulations:internals:read',
      'regulations:internals:write',
      'settings:payments',
      'regulations:read',
      'regulations:write',
      'marks:read',
      'marks:upload',
      'internal_exams:read',
      'internal_exams:write',
    ),
    asyncHandler(async (req, res) => {
      const { regulationIdOrCode } = req.params;
      const { courseId, courseName, yearOfStudy, subjectType } = req.query;
      res.json(
        await services.regulationInternalSettings.getSettingForRegulation(
          regulationIdOrCode,
          courseId || courseName || null,
          yearOfStudy || null,
          subjectType || null,
        ),
      );
    }),
  );

  router.post(
    ['/regulation-internals', '/regulation-marks'],
    requirePrivilege(
      'regulations:internals:write',
      'settings:payments',
      'regulations:write',
      'marks:upload',
      'internal_exams:write',
    ),
    asyncHandler(async (req, res) => {
      res.json(
        await services.regulationInternalSettings.saveSetting(
          req.body ?? {},
          req.user,
        ),
      );
    }),
  );

  router.delete(
    ['/regulation-internals/:id', '/regulation-marks/:id'],
    requirePrivilege(
      'regulations:internals:write',
      'settings:payments',
      'regulations:write',
      'marks:upload',
      'internal_exams:write',
    ),
    asyncHandler(async (req, res) => {
      const id = parseInt(String(req.params.id), 10);
      res.json(await services.regulationInternalSettings.resetSetting(id, req.user));
    }),
  );

  router.post(
    ['/regulation-internals/simulate', '/regulation-marks/simulate'],
    requirePrivilege(
      'regulations:internals:read',
      'regulations:internals:write',
      'settings:payments',
      'regulations:read',
      'regulations:write',
      'marks:read',
      'marks:upload',
      'internal_exams:read',
      'internal_exams:write',
    ),
    asyncHandler(async (req, res) => {
      res.json(services.regulationInternalSettings.simulate(req.body ?? {}));
    }),
  );

  router.post(
    ['/regulation-internals/validate-formula', '/regulation-marks/validate-formula'],
    asyncHandler(async (req, res) => {
      const { expression, variables } = req.body ?? {};
      res.json(services.regulationInternalSettings.validateAndEvaluateFormula(expression, variables));
    }),
  );

  return router;
}

module.exports = { createSettingsRoutes };
