'use strict';

/**
 * Apply student 236T1A4309 for 1-1 exam notification (11JNTUK26) with 3 subjects
 * No payment / fee collection records added (status: pending, 0 payments).
 */

require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const { createExamPortalDataSource } = require('../src/database/data-source');
const { createStudentDataSource } = require('../src/database/student-data-source');

async function main() {
  const studentPin = '236T1A4309';
  const examCode = '11JNTUK26';
  const subjectCount = 3;

  console.log('===============================================================');
  console.log('Applying Student for 1-1 Exam Notification (No Payment Records)');
  console.log(`Student PIN    : ${studentPin}`);
  console.log(`Exam Code      : ${examCode}`);
  console.log(`No of Subjects : ${subjectCount}`);
  console.log('===============================================================\n');

  const examDs = await createExamPortalDataSource();
  await examDs.initialize();

  const studentDs = await createStudentDataSource();
  await studentDs.initialize();

  try {
    // 1. Fetch Student from SDMS
    console.log(`--- 1. Fetching Student Profile (${studentPin}) ---`);
    const students = await studentDs.query(
      `SELECT id, college, course, branch, batch, pin_no as pinNo, 
              admission_number as admissionNumber, student_name as studentName, 
              current_year as currentYear, current_semester as currentSemester, 
              section 
       FROM students 
       WHERE LOWER(pin_no) = LOWER(?) OR LOWER(admission_number) = LOWER(?) 
       LIMIT 1`,
      [studentPin, studentPin]
    );

    if (students.length === 0) {
      throw new Error(`Student ${studentPin} not found in SDMS.`);
    }

    const student = students[0];
    const rollNumber = (student.pinNo || student.admissionNumber).trim().toUpperCase();
    console.log(`Student Found:`);
    console.log(`- ID       : ${student.id}`);
    console.log(`- Name     : ${student.studentName}`);
    console.log(`- Roll     : ${rollNumber}`);
    console.log(`- Branch   : ${student.branch}`);
    console.log(`- Batch    : ${student.batch}`);
    console.log(`- Section  : ${student.section}`);

    // 2. Fetch 1-1 Exam (11JNTUK26, R23)
    console.log(`\n--- 2. Fetching 1-1 Exam Notification (${examCode}) ---`);
    const exams = await examDs.query(
      `SELECT * FROM exams 
       WHERE name = ? AND yearOfStudy = 1 AND semester = 1 AND regulationId = 6
       ORDER BY id DESC LIMIT 1`,
      [examCode]
    );

    if (exams.length === 0) {
      throw new Error(`1-1 Exam Notification '${examCode}' (R23) not found.`);
    }

    const exam = exams[0];
    const examId = exam.id;
    console.log(`Target Exam Found:`);
    console.log(`- Exam ID     : ${examId}`);
    console.log(`- Name        : ${exam.name}`);
    console.log(`- Regulation  : ID ${exam.regulationId} (R23)`);
    console.log(`- Current Batch in Exam: ${exam.batch}`);
    console.log(`- Status      : ${exam.status}`);
    console.log(`- AllowedTypes: ${exam.allowedTypes}`);

    // 3. Ensure Exam Scope covers batch 2024
    console.log(`\n--- 3. Verifying and Updating Exam Scopes for Batch 2024 ---`);
    const studentBranch = (student.branch || 'CSE(AI)').trim();
    const studentBatch = (student.batch || '2024').trim();

    const existingScopes = await examDs.query(
      `SELECT * FROM exam_scopes WHERE examId = ?`,
      [examId]
    );

    const branchScope2024 = existingScopes.find(
      (s) => s.branch === studentBranch && s.batch === studentBatch
    );

    if (!branchScope2024) {
      console.log(`Adding exam_scopes row for Branch "${studentBranch}", Batch "${studentBatch}"...`);
      await examDs.query(
        `INSERT INTO exam_scopes (examId, college, course, branch, branchId, batch, yearOfStudy, semester, section) 
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
        [
          examId,
          exam.college || student.college || 'Pydah College of Engineering',
          exam.course || student.course || 'B.Tech',
          studentBranch,
          42, // CSE(AI)
          studentBatch,
          exam.yearOfStudy,
          exam.semester,
        ]
      );
      console.log(`Scope added for ${studentBranch} batch ${studentBatch}.`);
    } else {
      console.log(`Scope for ${studentBranch} batch ${studentBatch} already exists (ID: ${branchScope2024.id}).`);
    }

    // Add for companion branches as well
    for (const b of [
      { name: 'CSE', id: 39 },
      { name: 'CSEAI ML', id: 43 },
      { name: 'ECE', id: 40 },
      { name: 'MEC', id: 41 },
    ]) {
      const exists = existingScopes.find((s) => s.branch === b.name && s.batch === studentBatch);
      if (!exists) {
        await examDs.query(
          `INSERT INTO exam_scopes (examId, college, course, branch, branchId, batch, yearOfStudy, semester, section) 
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          [
            examId,
            exam.college || 'Pydah College of Engineering',
            exam.course || 'B.Tech',
            b.name,
            b.id,
            studentBatch,
            exam.yearOfStudy,
            exam.semester,
          ]
        );
        console.log(`Scope added for ${b.name} batch ${studentBatch}.`);
      }
    }

    // Update exams.batch to include 2024 if not present
    if (!exam.batch.includes(studentBatch)) {
      const updatedBatch = `${exam.batch}, ${studentBatch}`;
      await examDs.query(`UPDATE exams SET batch = ? WHERE id = ?`, [updatedBatch, examId]);
      console.log(`Updated exams.batch to "${updatedBatch}"`);
    }

    // 4. Resolve 3 Subjects for CSE(AI)
    console.log(`\n--- 4. Resolving 3 Subjects for Branch ${studentBranch} ---`);
    const examSubjects = await examDs.query(
      `SELECT es.id as esId, es.subjectId, s.code, s.name 
       FROM exam_subjects es 
       JOIN subjects s ON es.subjectId = s.id 
       WHERE es.examId = ? AND es.branch = ?
       ORDER BY es.id ASC`,
      [examId, studentBranch]
    );

    console.log(`Found ${examSubjects.length} subjects configured for ${studentBranch}:`);
    examSubjects.forEach((es, i) => {
      console.log(`  ${i + 1}. [${es.code}] ${es.name} (Subject ID: ${es.subjectId})`);
    });

    if (examSubjects.length < subjectCount) {
      throw new Error(`Exam has only ${examSubjects.length} subjects, needed ${subjectCount}.`);
    }

    // Select the first 3 subjects (Theory papers)
    const selectedSubjects = examSubjects.slice(0, subjectCount);
    const selectedSubjectIds = selectedSubjects.map((s) => s.subjectId);
    console.log(`Selected ${subjectCount} subjects:`);
    selectedSubjects.forEach((s, i) => {
      console.log(`  ${i + 1}. [${s.code}] ${s.name} (ID: ${s.subjectId})`);
    });

    // 5. Fee breakdown
    const supplyFees = JSON.parse(exam.supplyFeeByCount || '[320,520,770,970]');
    const baseFee = Number(supplyFees[subjectCount - 1] || 770);
    const lateFee = 0.0;
    const totalAmount = baseFee + lateFee;
    const feeBreakdown = [
      { subjectId: 0, subjectCode: `${subjectCount} subjects`, fee: totalAmount },
    ];

    // 6. Fee Record (status: PENDING, no payment added)
    console.log(`\n--- 5. Fee Record (Status: PENDING, NO PAYMENT) ---`);
    const existingFeeRecords = await examDs.query(
      `SELECT id, status FROM exam_fee_records 
       WHERE examId = ? AND LOWER(studentRollNumber) = LOWER(?)`,
      [examId, rollNumber]
    );

    let feeRecordId;
    if (existingFeeRecords.length > 0) {
      feeRecordId = existingFeeRecords[0].id;
      console.log(`Existing Fee Record found (ID: ${feeRecordId}). Updating with status PENDING...`);
      await examDs.query(
        `UPDATE exam_fee_records 
         SET feeType = 'EXAM',
             feeLabel = NULL,
             examType = 'supply',
             selectedSubjectIds = ?,
             feeBreakdown = ?,
             baseFee = ?,
             lateFee = ?,
             totalAmount = ?,
             status = 'pending',
             dueDate = ?
         WHERE id = ?`,
        [
          JSON.stringify(selectedSubjectIds),
          JSON.stringify(feeBreakdown),
          baseFee,
          lateFee,
          totalAmount,
          exam.applicationEndDate || '2026-12-05',
          feeRecordId,
        ]
      );
      console.log(`Fee record ID ${feeRecordId} set to PENDING.`);
    } else {
      console.log(`Inserting Fee Record with status PENDING (required by DB foreign key)...`);
      const insertFeeRes = await examDs.query(
        `INSERT INTO exam_fee_records (examId, feeType, feeLabel, examType, studentRollNumber, studentName, selectedSubjectIds, feeBreakdown, baseFee, lateFee, totalAmount, status, dueDate, createdAt) 
         VALUES (?, 'EXAM', NULL, 'supply', ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NOW())`,
        [
          examId,
          rollNumber,
          student.studentName,
          JSON.stringify(selectedSubjectIds),
          JSON.stringify(feeBreakdown),
          baseFee,
          lateFee,
          totalAmount,
          exam.applicationEndDate || '2026-12-05',
        ]
      );
      feeRecordId = insertFeeRes.insertId;
      console.log(`Created Fee Record (ID: ${feeRecordId}) with status 'pending'.`);
    }

    // Confirm: NO payment entry added
    console.log(`Note: No payment / counter fee records added to 'payments' table as requested.`);

    // 7. Exam Application
    console.log(`\n--- 6. Creating / Updating Exam Application ---`);
    const existingApps = await examDs.query(
      `SELECT id FROM exam_applications 
       WHERE examId = ? AND LOWER(studentRollNumber) = LOWER(?)`,
      [examId, rollNumber]
    );

    let applicationId;
    if (existingApps.length > 0) {
      applicationId = existingApps[0].id;
      console.log(`Existing Application found (ID: ${applicationId}). Updating...`);
      await examDs.query(
        `UPDATE exam_applications 
         SET examType = 'supply',
             studentName = ?,
             studentBranch = ?,
             studentSection = ?,
             selectedSubjectIds = ?,
             feeBreakdown = ?,
             declarationAccepted = 1,
             consentAccepted = 1,
             feeRecordId = ? 
         WHERE id = ?`,
        [
          student.studentName,
          studentBranch,
          student.section || null,
          JSON.stringify(selectedSubjectIds),
          JSON.stringify(feeBreakdown),
          feeRecordId,
          applicationId,
        ]
      );
      console.log(`Application ID ${applicationId} updated.`);
    } else {
      console.log(`Inserting Exam Application...`);
      const insertAppRes = await examDs.query(
        `INSERT INTO exam_applications (examId, examType, studentRollNumber, studentName, studentBranch, studentSection, selectedSubjectIds, feeBreakdown, declarationAccepted, consentAccepted, feeRecordId, submittedAt) 
         VALUES (?, 'supply', ?, ?, ?, ?, ?, ?, 1, 1, ?, NOW())`,
        [
          examId,
          rollNumber,
          student.studentName,
          studentBranch,
          student.section || null,
          JSON.stringify(selectedSubjectIds),
          JSON.stringify(feeBreakdown),
          feeRecordId,
        ]
      );
      applicationId = insertAppRes.insertId;
      console.log(`Created Exam Application (ID: ${applicationId}).`);
    }

    // 8. Verification Summary
    console.log('\n===============================================================');
    console.log(' 1-1 EXAM APPLICATION APPLIED SUCCESSFULLY');
    console.log('===============================================================');
    console.log(`Application ID    : ${applicationId}`);
    console.log(`Fee Record ID     : ${feeRecordId} (Status: pending)`);
    console.log(`Payments Added    : NONE (0 payments)`);
    console.log(`Student Roll No   : ${rollNumber}`);
    console.log(`Student Name      : ${student.studentName}`);
    console.log(`Branch            : ${studentBranch}`);
    console.log(`Section           : ${student.section || 'A'}`);
    console.log(`Exam Notification : ${exam.name} (Exam ID: ${examId})`);
    console.log(`Semester          : Year ${exam.yearOfStudy}, Semester ${exam.semester} (1-1)`);
    console.log(`Exam Type         : Supply`);
    console.log(`Applied Subjects (${selectedSubjects.length}):`);
    selectedSubjects.forEach((s, idx) => {
      console.log(`  ${idx + 1}. [${s.code}] ${s.name} (Subject ID: ${s.subjectId})`);
    });
    console.log('===============================================================\n');

  } catch (err) {
    console.error('\nERROR:', err.message);
    if (err.stack) console.error(err.stack);
    process.exit(1);
  } finally {
    await examDs.destroy();
    await studentDs.destroy();
  }
}

main();
