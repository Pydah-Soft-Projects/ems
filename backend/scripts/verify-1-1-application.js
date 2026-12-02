'use strict';
require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const { createExamPortalDataSource } = require('../src/database/data-source');

async function verify() {
  const ds = await createExamPortalDataSource();
  await ds.initialize();

  console.log('=== APPLICATION VERIFICATION ===');
  const app = await ds.query(
    `SELECT a.*, f.status as feeStatus, f.baseFee, f.totalAmount
     FROM exam_applications a
     LEFT JOIN exam_fee_records f ON a.feeRecordId = f.id
     WHERE a.id = 3171`
  );
  console.log('Application:', JSON.stringify(app, null, 2));

  console.log('=== CONFIRM ZERO PAYMENTS ===');
  const payments = await ds.query(
    `SELECT * FROM payments WHERE feeRecordId = 3217`
  );
  console.log(`Payment records count for feeRecordId 3217: ${payments.length}`);

  console.log('=== ALL APPLICATIONS FOR 236T1A4309 ACROSS ALL EXAMS ===');
  const allApps = await ds.query(
    `SELECT a.id, a.examId, e.name as examName, e.yearOfStudy, e.semester, a.examType, a.selectedSubjectIds, f.status as feeStatus
     FROM exam_applications a
     JOIN exams e ON a.examId = e.id
     LEFT JOIN exam_fee_records f ON a.feeRecordId = f.id
     WHERE LOWER(a.studentRollNumber) = '236t1a4309'
     ORDER BY a.id ASC`
  );
  console.log('All student applications:', JSON.stringify(allApps, null, 2));

  await ds.destroy();
}

verify().catch(console.error);
