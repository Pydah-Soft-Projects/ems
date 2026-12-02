'use strict';
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const { createExamPortalDataSource } = require('../src/database/data-source');

async function verify() {
  const ds = await createExamPortalDataSource();
  await ds.initialize();

  console.log('=== APPLICATION RECORD 3172 ===');
  const app = await ds.query(
    `SELECT a.*, f.status as feeStatus, f.baseFee, f.totalAmount
     FROM exam_applications a
     LEFT JOIN exam_fee_records f ON a.feeRecordId = f.id
     WHERE a.id = 3172`
  );
  console.log('Application:', JSON.stringify(app, null, 2));

  console.log('=== ZERO PAYMENTS CONFIRMATION ===');
  const payments = await ds.query('SELECT * FROM payments WHERE feeRecordId = 3218');
  console.log(`Payments count for feeRecordId 3218: ${payments.length}`);

  console.log('=== EXAM 62 APPLICATIONS ===');
  const all62 = await ds.query('SELECT a.id, a.studentRollNumber, a.studentName, a.studentBranch, a.selectedSubjectIds, f.status as feeStatus FROM exam_applications a LEFT JOIN exam_fee_records f ON a.feeRecordId = f.id WHERE a.examId = 62');
  console.log('Exam 62 Applications:', all62);

  await ds.destroy();
}

verify().catch(console.error);
