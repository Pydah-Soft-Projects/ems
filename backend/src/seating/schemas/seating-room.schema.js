'use strict';

const { EntitySchema } = require('typeorm');

/**
 * Examination seating room configuration per college.
 */
const SeatingRoom = new EntitySchema({
  name: 'SeatingRoom',
  tableName: 'seating_rooms',
  indices: [
    {
      name: 'IDX_seating_rooms_college_room',
      columns: ['collegeName', 'roomNumber'],
      unique: true,
    },
    {
      name: 'IDX_seating_rooms_college',
      columns: ['collegeName'],
    },
  ],
  columns: {
    id: { type: 'int', primary: true, generated: true },
    collegeId: { type: 'int', nullable: true },
    collegeName: { type: 'varchar', length: 255 },
    roomNumber: { type: 'varchar', length: 80 },
    rowsCount: { type: 'int' },
    columnsCount: { type: 'int' },
    seatsPerBench: { type: 'int', default: 2 },
    totalCapacity: { type: 'int' },
    status: { type: 'varchar', length: 20, default: 'active' },
    createdAt: { type: 'datetime', createDate: true },
    updatedAt: { type: 'datetime', updateDate: true },
  },
});

module.exports = { SeatingRoom };
