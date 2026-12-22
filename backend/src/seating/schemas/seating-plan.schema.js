'use strict';

const { EntitySchema } = require('typeorm');
const { config } = require('../../config');

const largeTextType = config.dbType === 'sqlite' ? 'text' : 'longtext';

/**
 * Persisted date-wise seating plan snapshot containing selected rooms,
 * uploaded appearing students, and complete room/bench/seat allocations.
 */
const SeatingPlan = new EntitySchema({
  name: 'SeatingPlan',
  tableName: 'seating_plans',
  indices: [
    {
      name: 'IDX_seating_plans_date_session_college',
      columns: ['examDate', 'session', 'collegeName'],
      unique: true,
    },
    {
      name: 'IDX_seating_plans_date',
      columns: ['examDate'],
    },
  ],
  columns: {
    id: { type: 'int', primary: true, generated: true },
    examDate: { type: 'varchar', length: 20 },
    session: { type: 'varchar', length: 40, default: 'FN' },
    collegeName: { type: 'varchar', length: 255, default: '' },
    title: { type: 'varchar', length: 255, nullable: true },
    totalRooms: { type: 'int', default: 0 },
    totalCapacity: { type: 'int', default: 0 },
    totalStudents: { type: 'int', default: 0 },
    allocatedCount: { type: 'int', default: 0 },
    overflowCount: { type: 'int', default: 0 },
    selectedRoomsJson: { type: largeTextType },
    subjectsJson: { type: largeTextType },
    allocationsJson: { type: largeTextType },
    createdBy: { type: 'varchar', length: 180, nullable: true },
    createdAt: { type: 'datetime', createDate: true },
    updatedAt: { type: 'datetime', updateDate: true },
  },
});

module.exports = { SeatingPlan };
