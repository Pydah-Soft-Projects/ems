'use strict';

/**
 * Apply student 196T1A0403 for 1-2 exam notification (12JNTUK26 - Exam ID 62, R19, ECE, 2019 batch)
 * 1 subject only, no payment records (fee status: pending, 0 payments).
 */

require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
const { createExamPortalDataSource } = require('../src/database/data-source');
const { createStudentDataSource } = require('../src/database/student-data-source');

async function main() {
  const studentPin = '196T1A0403';
  const examCode = '12JNTUK26';
  const subjectCount = 1;

  console.log('===============================================================');
  console.log('Applying Student 196T1A0403 for 1-2 Exam (1 Subject, No Payment)');
  console.log(`Student PIN    : ${studentPin}`);
  console.log(`Exam Code      : ${examCode}`);
  console.log(`No of Subjects : ${subjectCount}`);
  console.log('===============================================================\n');

  const examDs = await createExamPortalDataSource();
  await examDs.initialize();

  const studentDs = await createStudentDataSource();
  await studentDs.initialize();

  try {
    // 1. Fetch or Ensure Student in SDMS
    console.log(`--- 1. Checking SDMS Student Profile (${studentPin}) ---`);
    let rawStudents = await studentDs.query(
      `SELECT id, college, course, branch, batch, pin_no as pinNo, 
              admission_number as admissionNumber, student_name as studentName, 
              current_year as currentYear, current_semester as currentSemester, 
              section 
       FROM students 
       WHERE LOWER(pin_no) = LOWER(?) OR LOWER(admission_number) = LOWER(?) 
       LIMIT 1`,
      [studentPin, studentPin]
    );

    let student;
    if (rawStudents.length === 0) {
      console.log(`Student ${studentPin} not found in SDMS. Creating student record in SDMS students table...`);
      const insertStudentRes = await studentDs.query(
        `INSERT INTO students (
          admission_number, admission_no, pin_no, student_name, college, course, branch, batch, 
          current_year, current_semester, student_status, college_id, course_id, branch_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 'Pydah College of Engineering', 'B.Tech', 'ECE', '2019', 4, 2, 'Course Completed', 1, 1, 40, NOW(), NOW())`,
        [studentPin, studentPin, studentPin, studentPin]
      );
      console.log(`Created SDMS student with ID: ${insertStudentRes.insertId}`);
      student = {
        id: insertStudentRes.insertId,
        pinNo: studentPin,
        admissionNumber: studentPin,
        studentName: studentPin,
        college: 'Pydah College of Engineering',
        course: 'B.Tech',
        branch: 'ECE',
        batch: '2019',
        currentYear: 4,
        currentSemester: 2,
        section: null,
      };
    } else {
      student = rawStudents[0];
    }

    const rollNumber = (student.pinNo || student.admissionNumber).trim().toUpperCase();
    console.log(`Student Profile:`);
    console.log(`- ID       : ${student.id}`);
    console.log(`- Name     : ${student.studentName}`);
    console.log(`- Roll     : ${rollNumber}`);
    console.log(`- Branch   : ${student.branch}`);
    console.log(`- Batch    : ${student.batch}`);
    console.log(`- Course   : ${student.course}`);

    // 2. Fetch Target 1-2 Exam (Exam 62: 12JNTUK26, R19, ECE, batch 2019)
    console.log(`\n--- 2. Fetching Target Exam Notification (12JNTUK26, R19, ECE) ---`);
    const exams = await examDs.query(
      `SELECT * FROM exams 
       WHERE name = ? AND yearOfStudy = 1 AND semester = 2 AND regulationId = 5 AND branch LIKE '%ECE%'
       ORDER BY id DESC LIMIT 1`,
      [examCode]
    );

    if (exams.length === 0) {
      throw new Error(`Exam 12JNTUK26 (1-2, R19, ECE) not found.`);
    }

    const exam = exams[0];
    const examId = exam.id;
    console.log(`Target Exam Found:`);
    console.log(`- Exam ID     : ${examId}`);
    console.log(`- Name        : ${exam.name}`);
    console.log(`- Regulation  : ID ${exam.regulationId} (R19)`);
    console.log(`- Batch       : ${exam.batch}`);
    console.log(`- Branch      : ${exam.branch}`);
    console.log(`- Status      : ${exam.status}`);

    // 3. Verify Exam Scopes
    console.log(`\n--- 3. Verifying Exam Scopes ---`);
    const scopes = await examDs.query('SELECT * FROM exam_scopes WHERE examId = ?', [examId]);
    console.log(`Existing scopes count: ${scopes.length}`);
    const matchingScope = scopes.find(
      (s) => s.branch === 'ECE' && (s.batch === '2019' || !s.batch)
    );
    if (!matchingScope) {
      console.log(`Adding scope for branch ECE, batch 2019...`);
      await examDs.query(
        `INSERT INTO exam_scopes (examId, college, course, branch, branchId, batch, yearOfStudy, semester, section) 
         VALUES (?, ?, ?, 'ECE', 40, '2019', 1, 2, NULL)`,
        [examId, exam.college || 'Pydah College of Engineering', exam.course || 'B.Tech']
      );
      console.log('Scope added.');
    } else {
      console.log(`Scope already covers student (Scope ID: ${matchingScope.id}).`);
    }

    // 4. Resolve Subjects configured for Exam 62
    console.log(`\n--- 4. Resolving 1 Subject for Exam ---`);
    const examSubjects = await examDs.query(
      `SELECT es.id as esId, es.subjectId, s.code, s.name 
       FROM exam_subjects es 
       JOIN subjects s ON es.subjectId = s.id 
       WHERE es.examId = ? AND es.branch = 'ECE'
       ORDER BY es.id ASC`,
      [examId]
    );

    console.log(`Found ${examSubjects.length} subjects configured for ECE in Exam ${examId}:`);
    examSubjects.forEach((es, i) => {
      console.log(`  ${i + 1}. [${es.code}] ${es.name} (Subject ID: ${es.subjectId})`);
    });

    if (examSubjects.length === 0) {
      throw new Error(`No subjects configured for Exam ${examId}.`);
    }

    // Pick 1 subject (first one: R2022015 MANAGERIAL ECONOMICS & FINANCIAL ANALYSIS)
    const selectedSubjects = examSubjects.slice(0, subjectCount);
    const selectedSubjectIds = selectedSubjects.map((s) => s.subjectId);
    console.log(`Selected ${subjectCount} subject:`);
    selectedSubjects.forEach((s, i) => {
      console.log(`  ${i + 1}. [${s.code}] ${s.name} (ID: ${s.subjectId})`);
    });

    // 5. Fee Breakdown
    const supplyFees = JSON.parse(exam.supplyFeeByCount || '[320,520,770,970]');
    const baseFee = Number(supplyFees[subjectCount - 1] || 320);
    const lateFee = 0.0;
    const totalAmount = baseFee + lateFee;
    const feeBreakdown = [
      { subjectId: 0, subjectCode: `${subjectCount} subject`, fee: totalAmount },
    ];

    // 6. Fee Record (Status: PENDING, NO PAYMENT)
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
          exam.applicationEndDate || '2026-11-28',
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
          exam.applicationEndDate || '2026-11-28',
        ]
      );
      feeRecordId = insertFeeRes.insertId;
      console.log(`Created Fee Record (ID: ${feeRecordId}) with status 'pending'.`);
    }

    console.log(`Note: Zero payment records added to 'payments' table as requested.`);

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
             studentBranch = 'ECE',
             studentSection = NULL,
             selectedSubjectIds = ?,
             feeBreakdown = ?,
             declarationAccepted = 1,
             consentAccepted = 1,
             feeRecordId = ? 
         WHERE id = ?`,
        [
          student.studentName,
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
         VALUES (?, 'supply', ?, ?, 'ECE', NULL, ?, ?, 1, 1, ?, NOW())`,
        [
          examId,
          rollNumber,
          student.studentName,
          JSON.stringify(selectedSubjectIds),
          JSON.stringify(feeBreakdown),
          feeRecordId,
        ]
      );
      applicationId = insertAppRes.insertId;
      console.log(`Created Exam Application (ID: ${applicationId}).`);
    }

    // 8. Summary
    console.log('\n===============================================================');
    console.log(' 1-2 EXAM APPLICATION APPLIED SUCCESSFULLY');
    console.log('===============================================================');
    console.log(`Application ID    : ${applicationId}`);
    console.log(`Fee Record ID     : ${feeRecordId} (Status: pending)`);
    console.log(`Payments Added    : NONE (0 payments)`);
    console.log(`Student Roll No   : ${rollNumber}`);
    console.log(`Student Name      : ${student.studentName}`);
    console.log(`Branch            : ECE`);
    console.log(`Exam Notification : ${exam.name} (Exam ID: ${examId})`);
    console.log(`Regulation        : R19 (ID: ${exam.regulationId})`);
    console.log(`Batch             : 2019`);
    console.log(`Semester          : Year ${exam.yearOfStudy}, Semester ${exam.semester} (1-2)`);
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
