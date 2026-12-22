'use strict';

const { AppError } = require('../common/errors');

function parsePositiveInt(value, fieldLabel, max = 100) {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 1 || num > max) {
    throw AppError.badRequest(
      `${fieldLabel} must be a whole number between 1 and ${max}`,
    );
  }
  return num;
}

function normalizeStatus(status) {
  if (status === undefined || status === null || status === '') return 'active';
  const normalized = String(status).trim().toLowerCase();
  if (normalized !== 'active' && normalized !== 'inactive') {
    throw AppError.badRequest('Status must be either active or inactive');
  }
  return normalized;
}

class SeatingService {
  constructor(roomRepo, planRepo = null) {
    this.roomRepo = roomRepo;
    this.planRepo = planRepo;
  }

  async listRooms(filters = {}) {
    const qb = this.roomRepo
      .createQueryBuilder('r')
      .orderBy('r.collegeName', 'ASC')
      .addOrderBy('r.roomNumber', 'ASC');

    if (filters.collegeId !== undefined && filters.collegeId !== null && filters.collegeId !== '') {
      const parsedId = Number(filters.collegeId);
      if (Number.isInteger(parsedId)) {
        qb.andWhere('r.collegeId = :collegeId', { collegeId: parsedId });
      }
    }

    if (filters.collegeName && String(filters.collegeName).trim()) {
      qb.andWhere('LOWER(r.collegeName) = LOWER(:collegeName)', {
        collegeName: String(filters.collegeName).trim(),
      });
    }

    if (filters.status && String(filters.status).trim()) {
      qb.andWhere('r.status = :status', {
        status: String(filters.status).trim().toLowerCase(),
      });
    }

    return qb.getMany();
  }

  async createRoom(payload = {}) {
    const collegeName = String(payload.collegeName || '').trim();
    if (!collegeName) {
      throw AppError.badRequest('College is required');
    }

    const roomNumber = String(payload.roomNumber || '').trim();
    if (!roomNumber) {
      throw AppError.badRequest('Room number is required');
    }

    const collegeId =
      payload.collegeId !== undefined &&
      payload.collegeId !== null &&
      payload.collegeId !== ''
        ? Number(payload.collegeId)
        : null;
    if (collegeId !== null && !Number.isInteger(collegeId)) {
      throw AppError.badRequest('Invalid collegeId');
    }

    const rowsCount = parsePositiveInt(payload.rowsCount, 'Rows', 100);
    const columnsCount = parsePositiveInt(payload.columnsCount, 'Columns', 100);
    const seatsPerBench =
      payload.seatsPerBench === undefined ||
      payload.seatsPerBench === null ||
      payload.seatsPerBench === ''
        ? 2
        : parsePositiveInt(payload.seatsPerBench, 'Seating arrangement', 10);
    const status = normalizeStatus(payload.status);
    const totalCapacity = rowsCount * columnsCount * seatsPerBench;

    const existing = await this.roomRepo
      .createQueryBuilder('r')
      .where('LOWER(r.collegeName) = LOWER(:collegeName)', { collegeName })
      .andWhere('LOWER(r.roomNumber) = LOWER(:roomNumber)', { roomNumber })
      .getOne();

    if (existing) {
      throw AppError.conflict(
        `Room "${roomNumber}" already exists for ${collegeName}`,
      );
    }

    const entity = this.roomRepo.create({
      collegeId,
      collegeName,
      roomNumber,
      rowsCount,
      columnsCount,
      seatsPerBench,
      totalCapacity,
      status,
    });

    return this.roomRepo.save(entity);
  }

  async updateRoom(id, payload = {}) {
    const existing = await this.roomRepo.findOne({ where: { id } });
    if (!existing) {
      throw AppError.notFound('Room not found');
    }

    const collegeName =
      payload.collegeName !== undefined
        ? String(payload.collegeName || '').trim()
        : existing.collegeName;
    if (!collegeName) {
      throw AppError.badRequest('College is required');
    }

    const roomNumber =
      payload.roomNumber !== undefined
        ? String(payload.roomNumber || '').trim()
        : existing.roomNumber;
    if (!roomNumber) {
      throw AppError.badRequest('Room number is required');
    }

    let collegeId = existing.collegeId;
    if (payload.collegeId !== undefined) {
      collegeId =
        payload.collegeId !== null && payload.collegeId !== ''
          ? Number(payload.collegeId)
          : null;
      if (collegeId !== null && !Number.isInteger(collegeId)) {
        throw AppError.badRequest('Invalid collegeId');
      }
    }

    const rowsCount =
      payload.rowsCount !== undefined
        ? parsePositiveInt(payload.rowsCount, 'Rows', 100)
        : existing.rowsCount;
    const columnsCount =
      payload.columnsCount !== undefined
        ? parsePositiveInt(payload.columnsCount, 'Columns', 100)
        : existing.columnsCount;
    const seatsPerBench =
      payload.seatsPerBench !== undefined
        ? parsePositiveInt(payload.seatsPerBench, 'Seating arrangement', 10)
        : existing.seatsPerBench;
    const status =
      payload.status !== undefined
        ? normalizeStatus(payload.status)
        : existing.status;

    const duplicate = await this.roomRepo
      .createQueryBuilder('r')
      .where('LOWER(r.collegeName) = LOWER(:collegeName)', { collegeName })
      .andWhere('LOWER(r.roomNumber) = LOWER(:roomNumber)', { roomNumber })
      .andWhere('r.id != :id', { id })
      .getOne();

    if (duplicate) {
      throw AppError.conflict(
        `Room "${roomNumber}" already exists for ${collegeName}`,
      );
    }

    existing.collegeId = collegeId;
    existing.collegeName = collegeName;
    existing.roomNumber = roomNumber;
    existing.rowsCount = rowsCount;
    existing.columnsCount = columnsCount;
    existing.seatsPerBench = seatsPerBench;
    existing.totalCapacity = rowsCount * columnsCount * seatsPerBench;
    existing.status = status;

    return this.roomRepo.save(existing);
  }

  async deleteRoom(id) {
    const existing = await this.roomRepo.findOne({ where: { id } });
    if (!existing) {
      throw AppError.notFound('Room not found');
    }
    await this.roomRepo.delete({ id });
    return { deleted: true, id };
  }

  _serializePlanSummary(plan) {
    return {
      id: plan.id,
      examDate: plan.examDate,
      session: plan.session,
      collegeName: plan.collegeName,
      title: plan.title,
      totalRooms: plan.totalRooms,
      totalCapacity: plan.totalCapacity,
      totalStudents: plan.totalStudents,
      allocatedCount: plan.allocatedCount,
      overflowCount: plan.overflowCount,
      createdBy: plan.createdBy,
      createdAt: plan.createdAt,
      updatedAt: plan.updatedAt,
    };
  }

  _serializePlanDetail(plan) {
    return {
      ...this._serializePlanSummary(plan),
      selectedRooms: JSON.parse(plan.selectedRoomsJson || '[]'),
      subjects: JSON.parse(plan.subjectsJson || '[]'),
      allocations: JSON.parse(plan.allocationsJson || '{}'),
    };
  }

  async listPlans(filters = {}) {
    if (!this.planRepo) return [];
    const qb = this.planRepo
      .createQueryBuilder('p')
      .orderBy('p.examDate', 'DESC')
      .addOrderBy('p.updatedAt', 'DESC');

    if (filters.examDate && String(filters.examDate).trim()) {
      qb.andWhere('p.examDate = :examDate', {
        examDate: String(filters.examDate).trim(),
      });
    }

    if (filters.session && String(filters.session).trim()) {
      qb.andWhere('p.session = :session', {
        session: String(filters.session).trim(),
      });
    }

    if (filters.collegeName && String(filters.collegeName).trim()) {
      qb.andWhere('LOWER(p.collegeName) = LOWER(:collegeName)', {
        collegeName: String(filters.collegeName).trim(),
      });
    }

    const plans = await qb.getMany();
    return plans.map((p) => this._serializePlanSummary(p));
  }

  async getPlan(id) {
    if (!this.planRepo) {
      throw AppError.notFound('Seating plan repository not configured');
    }
    const plan = await this.planRepo.findOne({ where: { id } });
    if (!plan) {
      throw AppError.notFound('Seating plan not found');
    }
    return this._serializePlanDetail(plan);
  }

  async savePlan(payload = {}, user = null) {
    if (!this.planRepo) {
      throw AppError.badRequest('Seating plan repository not configured');
    }

    const examDate = String(payload.examDate || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(examDate)) {
      throw AppError.badRequest('Valid examDate (YYYY-MM-DD) is required');
    }

    const session = String(payload.session || 'FN').trim() || 'FN';
    const collegeName = String(payload.collegeName || '').trim();
    const title = payload.title ? String(payload.title).trim() : null;

    const selectedRooms = Array.isArray(payload.selectedRooms)
      ? payload.selectedRooms
      : [];
    const subjects = Array.isArray(payload.subjects) ? payload.subjects : [];
    const allocations =
      payload.allocations && typeof payload.allocations === 'object'
        ? payload.allocations
        : {};

    if (selectedRooms.length === 0) {
      throw AppError.badRequest('At least one selected room is required');
    }
    if (subjects.length === 0) {
      throw AppError.badRequest('Appearing students list is required');
    }

    const totalRooms = selectedRooms.length;
    const totalCapacity = selectedRooms.reduce(
      (sum, r) => sum + (Number(r.strength) || 0),
      0,
    );
    const totalStudents = Number(allocations.totalStudents) || 0;
    const allocatedCount = Number(allocations.allocatedCount) || 0;
    const overflowCount = Array.isArray(allocations.overflowStudents)
      ? allocations.overflowStudents.length
      : Math.max(0, totalStudents - allocatedCount);

    const createdBy = user?.email || user?.name || null;

    // Upsert by (examDate, session, collegeName) or update by payload.id
    let existing = null;
    if (payload.id) {
      const parsedId = Number(payload.id);
      if (Number.isInteger(parsedId) && parsedId > 0) {
        existing = await this.planRepo.findOne({ where: { id: parsedId } });
      }
    }
    if (!existing) {
      existing = await this.planRepo
        .createQueryBuilder('p')
        .where('p.examDate = :examDate', { examDate })
        .andWhere('p.session = :session', { session })
        .andWhere('LOWER(p.collegeName) = LOWER(:collegeName)', { collegeName })
        .getOne();
    }

    const data = {
      examDate,
      session,
      collegeName,
      title,
      totalRooms,
      totalCapacity,
      totalStudents,
      allocatedCount,
      overflowCount,
      selectedRoomsJson: JSON.stringify(selectedRooms),
      subjectsJson: JSON.stringify(subjects),
      allocationsJson: JSON.stringify(allocations),
      createdBy,
    };

    if (existing) {
      Object.assign(existing, data);
      const saved = await this.planRepo.save(existing);
      return this._serializePlanDetail(saved);
    }

    const created = this.planRepo.create(data);
    const saved = await this.planRepo.save(created);
    return this._serializePlanDetail(saved);
  }

  async deletePlan(id) {
    if (!this.planRepo) {
      throw AppError.notFound('Seating plan repository not configured');
    }
    const existing = await this.planRepo.findOne({ where: { id } });
    if (!existing) {
      throw AppError.notFound('Seating plan not found');
    }
    await this.planRepo.delete({ id });
    return { deleted: true, id };
  }
}

module.exports = { SeatingService };
