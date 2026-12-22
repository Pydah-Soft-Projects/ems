'use strict';

const { Router } = require('express');
const { asyncHandler } = require('../common/asyncHandler');
const { requireStaff, requirePrivilege } = require('../middleware/auth');
const { AppError } = require('../common/errors');

function parseId(value) {
  const parsed = parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw AppError.badRequest('Invalid room id');
  }
  return parsed;
}

function createSeatingRoutes(services) {
  const router = Router();
  router.use(requireStaff);

  router.get(
    '/rooms',
    requirePrivilege('seating:read'),
    asyncHandler(async (req, res) => {
      const rooms = await services.seating.listRooms({
        collegeId: req.query.collegeId,
        collegeName: req.query.collegeName,
        status: req.query.status,
      });
      res.json(rooms);
    }),
  );

  router.post(
    '/rooms',
    requirePrivilege('seating:write'),
    asyncHandler(async (req, res) => {
      const created = await services.seating.createRoom(req.body);
      res.status(201).json(created);
    }),
  );

  router.patch(
    '/rooms/:id',
    requirePrivilege('seating:write'),
    asyncHandler(async (req, res) => {
      const updated = await services.seating.updateRoom(
        parseId(req.params.id),
        req.body,
      );
      res.json(updated);
    }),
  );

  router.delete(
    '/rooms/:id',
    requirePrivilege('seating:write'),
    asyncHandler(async (req, res) => {
      const result = await services.seating.deleteRoom(parseId(req.params.id));
      res.json(result);
    }),
  );

  // Date-wise Seating Plans
  router.get(
    '/plans',
    requirePrivilege('seating:read'),
    asyncHandler(async (req, res) => {
      const plans = await services.seating.listPlans({
        examDate: req.query.examDate,
        session: req.query.session,
        collegeName: req.query.collegeName,
      });
      res.json(plans);
    }),
  );

  router.get(
    '/plans/:id',
    requirePrivilege('seating:read'),
    asyncHandler(async (req, res) => {
      const plan = await services.seating.getPlan(parseId(req.params.id));
      res.json(plan);
    }),
  );

  router.post(
    '/plans',
    requirePrivilege('seating:write'),
    asyncHandler(async (req, res) => {
      const saved = await services.seating.savePlan(req.body, req.user);
      res.status(201).json(saved);
    }),
  );

  router.delete(
    '/plans/:id',
    requirePrivilege('seating:write'),
    asyncHandler(async (req, res) => {
      const result = await services.seating.deletePlan(parseId(req.params.id));
      res.json(result);
    }),
  );

  return router;
}

module.exports = { createSeatingRoutes };
