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
      name: 'IDX_due_override_student_ay_sem',
      columns: ['studentId', 'academicYearId', 'semester'],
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
    academicYearId: { type: 'int', name: 'academic_year_id', nullable: true },
    academicYearLabel: { type: 'varchar', length: 32, name: 'academic_year_label', nullable: true },
    semester: { type: 'int', nullable: true },
    pinNo: { type: 'varchar', length: 80, nullable: true },
    admissionNumber: { type: 'varchar', length: 100, nullable: true },
    condonationEnabled: { type: 'boolean', default: false },
    condonationAmount: { type: 'decimal', precision: 10, scale: 2, nullable: true },
    condonationPaid: { type: 'boolean', default: false },
    condonationPaidAmount: { type: 'decimal', precision: 10, scale: 2, name: 'condonation_paid_amount', nullable: true },
    condonationRemarks: { type: 'varchar', length: 500, name: 'condonation_remarks', nullable: true },
    editedAttendancePercentage: { type: 'decimal', precision: 5, scale: 2, name: 'edited_attendance_percentage', nullable: true },
    eligibilityStatus: { type: 'varchar', length: 20, name: 'eligibility_status', nullable: true },
    updatedBy: { type: 'varchar', length: 180, nullable: true },
    createdAt: { type: 'datetime', createDate: true },
    updatedAt: { type: 'datetime', updateDate: true },
  },
});

module.exports = { DueManagementOverride };
