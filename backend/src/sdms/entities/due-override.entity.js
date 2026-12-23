'use strict';

const { EntitySchema } = require('typeorm');

/**
 * Stores Due Management overrides (Due / No Due / Permitted with date & reason)
 * and Condonation fee status (enabled, amount, paid) per SDMS student.
 */
const DueManagementOverride = new EntitySchema({
  name: 'DueManagementOverride',
  tableName: 'due_management_overrides',
  indices: [
    {
      name: 'IDX_due_override_student',
      columns: ['studentId'],
      unique: true,
    },
    {
      name: 'IDX_due_override_pin',
      columns: ['pinNo'],
    },
  ],
  columns: {
    id: { type: 'int', primary: true, generated: true },
    studentId: { type: 'int', nullable: true },
    pinNo: { type: 'varchar', length: 80, nullable: true },
    admissionNumber: { type: 'varchar', length: 100, nullable: true },
    feeStatus: { type: 'varchar', length: 20, nullable: true },
    permitEndingDate: { type: 'varchar', length: 20, nullable: true },
    permitRemarks: { type: 'text', nullable: true },
    condonationEnabled: { type: 'boolean', default: false },
    condonationAmount: { type: 'decimal', precision: 10, scale: 2, nullable: true },
    condonationPaid: { type: 'boolean', default: false },
    eligibilityStatus: { type: 'varchar', length: 20, name: 'eligibility_status', nullable: true },
    updatedBy: { type: 'varchar', length: 180, nullable: true },
    createdAt: { type: 'datetime', createDate: true },
    updatedAt: { type: 'datetime', updateDate: true },
  },
});

module.exports = { DueManagementOverride };
